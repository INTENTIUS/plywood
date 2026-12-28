/**
 * One rule over every job plywood writes, on GitHub, Forgejo and GitLab, in
 * each delivery mode, with review stacks, drift, the review, the agent, the
 * commit command, day-2 actions and `apply.runtime` on: a job that runs a
 * pull request's code can obtain no up identity, no forge token that writes,
 * no protected variable and no model key.
 *
 * The pipelines are `plywood init`'s and `plywood ci`'s, from chant's real
 * generators, and the trust is the one `plywood config identities` prints
 * for the same plywood.yml. A job in neither list below fails.
 *
 * The exceptions are named: the update that runs the approved commit after
 * its gate, a review stack's update after its own, the agent's own model key
 * beside the change's tree, and the two jobs GitLab keeps in a pipeline of
 * the default branch (`GITLAB_ON_DEFAULT`), which stop before the change's
 * code where a secret reaches them.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORGE_TOKEN_VARS } from "@intentius/chant/ci-handover";
import { parseYAML } from "@intentius/chant/yaml";
import { beforeAll, describe, expect, it } from "vitest";
import { setChantProductForTests, type ForgeKind } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { configIdentities } from "../src/identities";
import { runInit } from "../src/init";
import { ci, type StageIo } from "../src/stages";

const FORGES = ["github", "forgejo", "gitlab"] as const;
const ROLE = "arn:aws:iam::111111111111:role";
const YML = [
  'stacks: { shop/dev: { actions: [{ name: rotate, urn: "urn:pulumi:dev::shop::command:local:Command::rotate" }] }, shop/prod: {} }',
  "identity:",
  `  preview: { aws: "${ROLE}/preview" }`,
  `  up: { aws: "${ROLE}/up" }`,
  "  stacks:",
  `    "**": { preview: { aws: "${ROLE}/review-preview" }, up: { aws: "${ROLE}/review-up" }, environments: ["pr-*"] }`,
  "review: { key_secret: REVIEW_KEY }",
  "agent: { comment: true, key_secret: AGENT_KEY, max_runs: 5, wave-refused: { key_secret: SUMMARY_KEY } }",
  "respond: { wave-refused: summary, commit: true, drift: up }",
  "drift: { schedule: '0 6 * * *' }",
];
const REVIEW_STACKS = "review_stacks: { template: shop/dev }";
/** Each delivery mode and what changes the jobs' tokens in it. */
const SETUPS: Record<string, { yml: string[]; forges?: readonly ForgeKind[] }> = {
  "an update on merge": { yml: [REVIEW_STACKS, "apply: { when: merge }"] },
  "an update on merge in a forge environment": { yml: [REVIEW_STACKS, "apply: { when: merge }", "forge_environments: { shop/prod: live }"], forges: ["github", "gitlab"] },
  "an update on merge that tells a control repo": { yml: [REVIEW_STACKS, "apply: { when: merge }", "control: { repo: github.com/acme/control }"] },
  "an update on merge on a Fly machine": { yml: [REVIEW_STACKS, "apply: { when: merge, runtime: { on: fly, profile: prod } }"] },
  "an update on merge on a Fly machine from a forge environment": { yml: [REVIEW_STACKS, "apply: { when: merge, runtime: { on: fly, profile: prod } }", "forge_environments: { shop/dev: live, shop/prod: live }"], forges: ["github", "gitlab"] },
  "an update on merge with prod alone on a Fly machine": { yml: [REVIEW_STACKS, "apply: { when: merge, runtime: { on: fly, stacks: [shop/prod], profile: prod } }"] },
  "a promotion with prod alone on a Fly machine": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "apply: { runtime: { on: fly, stacks: [shop/prod], profile: prod } }"] },
  "an update on merge on a cluster": { yml: [REVIEW_STACKS, "apply: { when: merge, runtime: { on: k8s, profile: prod, secrets: [KUBECONFIG_START] } }"] },
  "a promotion on a Fly machine from a forge environment": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "apply: { when: merge, runtime: { on: fly, profile: prod } }", "forge_environments: { shop/prod: live }"], forges: ["github", "gitlab"] },
  "a promotion on a Fly machine from its stage's environment": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "environments: { dev: { gate: never }, prod: { forge_environment: live } }", "apply: { runtime: { on: fly, profile: prod } }"], forges: ["github", "gitlab"] },
  "an update on merge in a CodeBuild build": { yml: [REVIEW_STACKS, `apply: { when: merge, runtime: { on: aws, profile: prod, role: "${ROLE}/start" } }`] },
  "an update before merge": { yml: [REVIEW_STACKS, "apply: { when: pull-request, requires: [approved, checks], merge: auto, merge_token_env: MERGE_TOKEN }"] },
  "an update before merge on a Fly machine": { yml: [REVIEW_STACKS, "apply: { when: pull-request, runtime: { on: fly, profile: prod } }"] },
  "an update before merge in a CodeBuild build": { yml: [REVIEW_STACKS, `apply: { when: pull-request, runtime: { on: aws, role: "${ROLE}/start" } }`] },
  "a promotion from a merge": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "apply: { when: merge }"] },
  "a promotion from a release": { yml: [REVIEW_STACKS, "promotion: [dev, prod]"] },
  "a promotion from a release in its stage's environment": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "environments: { dev: { gate: never }, prod: { forge_environment: live } }"], forges: ["github", "gitlab"] },
  "a promotion from a release in a forge environment": { yml: [REVIEW_STACKS, "promotion: [dev, prod]", "forge_environments: { shop/prod: live }"], forges: ["github", "gitlab"] },
  "review stacks one job updates": { yml: ["review_stacks: { template: shop/dev, identity: apply }"] },
};

interface Step { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }
interface Job {
  if?: string;
  needs?: string | Array<string | { job: string }>;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: Step[];
  script?: string[];
  rules?: Array<{ if?: string; when?: string }>;
  variables?: Record<string, unknown>;
  id_tokens?: Record<string, { aud: string | string[] }>;
  environment?: { name?: string };
}
interface Found { name: string; job: Job; on: string[] }
interface Rendered { jobs: Found[]; said: string; trust: Map<string, (c: Claims) => boolean> }
interface Claims { aud: string; sub: string; ref: string }

/** The jobs that run a pull request's code, by the names each forge gives them without the member's. */
const CHANGE: Record<ForgeKind, RegExp> = {
  github: /^(plan|check|comment-preview|env-plan|env-up|apply-plan|record-plans|plywood-(review|fmt|agent))$/,
  forgejo: /^(plan|check|comment-preview|env-plan|env-up|apply-plan|record-plans|plywood-(review|fmt|agent))$/,
  gitlab: /^(plan|check|env-plan|env-up|apply-plan-run|(pulumi-up|plywood-dev)-record-plans|plywood-(review|fmt-run|agent))$/,
};
/** Forgejo's jobs that trade a token for the job after them. */
const IDENTITY = /^(comment-preview|env-plan|env-up|apply-plan)-identity$/;
/** The jobs that run the target branch's commit, a merged or a released one, or nothing of the repository. */
const TARGET: Record<ForgeKind, RegExp> = (() => {
  const shared = "action|apply-(check|gate|record|model|summary|status-\\d+)|control-dispatch|env-(check|post|down|sweep|record)|plan-note|plywood-(review-(model|note)|(fmt|agent)-push|drift-shop-(dev|prod)(-update)?)|promote-(dev|prod)(-wave-\\d+-dev(-decide|-share-1)|-finish)?|record|release-cut|stale-notes|wave-\\d+-(dev|prod)(-decide|-share-1)?";
  const actions = new RegExp(`^(${shared}|approval-status|comment-preview-(start|note)|record-plans-write|reject)$`);
  // On Forgejo a job of its own takes the identity of each job that runs the change on the default branch.
  const forgejo = new RegExp(`${actions.source}|${IDENTITY.source}`);
  // On GitLab apply-plan and plywood-fmt play the job that runs the change, and run none of it.
  return { github: actions, forgejo, gitlab: new RegExp(`^(${shared}|apply-plan|plywood-fmt|plywood-agent-prepare|note-commands|(pulumi-up|plywood-dev)-(record-plans-write|approval-status))$`) };
})();
/** The update before a merge: the approved commit with the up identity after `apply-gate`, or the machine's start, which runs none of it. */
const runsTheChange = (forge: ForgeKind, setup: string, name: string): boolean => (name === "apply" ? setup === "an update before merge" : CHANGE[forge].test(name));
const AFTER_GATE = "apply";
/** GitLab's jobs that run a merge request's code in a pipeline of the default branch, which is given the protected variables. */
const GITLAB_ON_DEFAULT = ["apply", "plywood-agent"];

const MODEL_KEYS = ["REVIEW_KEY", "AGENT_KEY", "SUMMARY_KEY"];
const OWN_KEY: Record<string, string | undefined> = { "plywood-agent": "AGENT_KEY" };
const FORGE_TOKEN = new RegExp(`github\\.token|secrets\\.(${[...FORGE_TOKEN_VARS, "CHANT_GIT_TOKEN"].join("|")})\\b`);

async function render(forge: ForgeKind, setup: string): Promise<Rendered> {
  setChantProductForTests("reset");
  const { yml } = SETUPS[setup]!;
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-tokens-")), "shop");
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), [`forge: ${forge}`, ...YML, ...yml, ""].join("\n"));
  const said: string[] = [];
  const io: StageIo = { cwd: dir, env: {}, out: () => {}, err: (s) => said.push(s) };
  const was = process.cwd();
  process.chdir(dir);
  const trust = new Map<string, (c: Claims) => boolean>();
  try {
    const init = await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, io);
    expect(init.ok, [...said, ...init.notes].join("\n")).toBe(true);
    said.length = 0;
    expect(await ci([], false, EXIT, io), said.join("\n")).toBe(EXIT.done);
    for (const env of yml.some((l) => l.startsWith("promotion")) ? ["dev", "prod"] : ["production"]) {
      const out: string[] = [];
      expect(await configIdentities(["--forge", forge, "--repo", REPO, "--env", env], true, EXIT, { ...io, out: (s) => out.push(s) })).toBe(EXIT.done);
      for (const a of (JSON.parse(out[0]!) as { trust: { aws: Array<{ role: string; policy: string }> } }).trust.aws) {
        const role = a.role.split("/").pop()!;
        const [before, admits] = [trust.get(role), admitted(a.policy)];
        trust.set(role, (c) => (before?.(c) ?? false) || admits(c));
      }
    }
  } finally {
    process.chdir(was);
  }
  const files = forge === "gitlab" ? [".gitlab/plywood.yml", ...readdirSync(dir).filter((f) => f.endsWith(".gitlab-ci.yml") && f !== ".gitlab-ci.yml")] : readdirSync(join(dir, `.${forge}/workflows`)).map((f) => `.${forge}/workflows/${f}`);
  const jobs = files.filter((f) => statSync(join(dir, f)).isFile()).flatMap((f): Found[] => {
    const doc = parseYAML(readFileSync(join(dir, f), "utf8")) as Record<string, unknown> & { on?: Record<string, unknown>; jobs?: Record<string, Job>; env?: Record<string, string>; permissions?: Record<string, string> };
    if (forge === "gitlab") return Object.entries(doc as Record<string, Job>).filter(([, j]) => Array.isArray(j?.script)).map(([name, job]) => ({ name: name.replace(/^shop-/, ""), job, on: [] }));
    // A workflow's own variables and token scopes reach each job of the file.
    return Object.entries(doc.jobs!).map(([name, job]) => ({ name, on: Object.keys(doc.on!), job: { ...job, ...(job.permissions ?? doc.permissions ? { permissions: job.permissions ?? doc.permissions! } : {}), env: { ...doc.env, ...job.env } } }));
  });
  return { jobs, said: said.join("\n"), trust };
}

/** An IAM trust policy as a test of a token's claims. */
function admitted(policy: string): (c: Claims) => boolean {
  const { Statement } = JSON.parse(policy) as { Statement: Array<{ Condition: Record<string, Record<string, string>> }> };
  const claim = (c: Claims, key: string): string => c[key.split(":").at(-1) as keyof Claims];
  return (c) =>
    Statement.some(({ Condition }) =>
      Object.entries(Condition).every(([op, wants]) =>
        Object.entries(wants).every(([key, want]) => {
          if (op === "StringEquals") return claim(c, key) === want;
          expect(op).toBe("StringLike");
          return new RegExp(`^${want.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(claim(c, key));
        }),
      ),
    );
}

const REPO = "acme/infra";
const AUD = "sts.amazonaws.com";
const needsOf = (job: Job): string[] => [job.needs ?? []].flat().map((n) => (typeof n === "string" ? n : n.job.replace(/^shop-/, "")));
/** The conditions a job starts under, its own and those of the jobs it needs. */
const startedBy = (jobs: Found[], job: Job): string => [job.if ?? "", ...needsOf(job).map((n) => { const by = jobs.find((j) => j.name === n); return by ? startedBy(jobs, by.job) : ""; })].join(" ");
const inMergeRequest = (job: Job): boolean => (job.rules ?? []).length > 0 && job.rules!.every((r) => r.if?.includes('$CI_PIPELINE_SOURCE == "merge_request_event"'));

/** Every token the code in a job can hold or mint: on GitHub and Forgejo one with any audience, on GitLab those its file declares. */
function tokensOf(forge: ForgeKind, jobs: Found[], { job, on }: Found): Claims[] {
  if (forge === "gitlab") {
    const auds = Object.values(job.id_tokens ?? {}).flatMap((t) => [t.aud].flat());
    return auds.map((aud) => (inMergeRequest(job) ? "topic" : "main")).flatMap((ref, i) => [{ aud: auds[i]!, sub: `project_path:${REPO}:ref_type:branch:ref:${ref}`, ref }]);
  }
  if (job.permissions?.["id-token"] !== "write" && (job as Record<string, unknown>)["enable-openid-connect"] !== true) return [];
  const base = forge === "github" ? `repo:${REPO}` : "repo:acme-<owner-id>/infra-<repo-id>";
  const named = [...startedBy(jobs, job).matchAll(/github\.event_name == '(\w+)'/g)].map((m) => m[1]!);
  const subs = (named.length ? named : on).flatMap((e): Array<Omit<Claims, "aud">> => {
    const main = { ref: "refs/heads/main" };
    if (forge === "github" && job.environment?.name) return [{ sub: `${base}:environment:${job.environment.name}`, ref: e === "pull_request" ? "refs/pull/1/merge" : main.ref }];
    if (e.startsWith("pull_request") && e !== "pull_request_target") return [{ sub: `${base}:pull_request`, ref: "refs/pull/1/merge" }];
    return [{ sub: `${base}:ref:refs/heads/main`, ...main }, ...(e === "pull_request_target" ? [{ sub: `${base}:pull_request`, ...main }] : [])];
  });
  return subs.flatMap((s) => [AUD, `${AUD}/apply`, `${AUD}/review`].map((aud) => ({ ...s, aud })));
}
const rolesOf = (job: Job): string[] => [...new Set(JSON.stringify(job).match(/:role\/[a-z-]+/g) ?? [])].map((r) => r.slice(":role/".length));

/** What is wrong with a GitHub or Forgejo job that runs the change's code. */
function actionsProblems(forge: ForgeKind, { name, job }: Found): string[] {
  const out: string[] = [];
  // With no scopes named, the repository's setting may let the token write. Forgejo reads none.
  if (forge === "github") out.push(...(job.permissions === undefined ? ["names no scopes"] : Object.entries(job.permissions).filter(([s, v]) => v === "write" && s !== "id-token").map(([s]) => `asks for ${s}: write`)));
  const { steps = [], ...rest } = job;
  if (FORGE_TOKEN.test(JSON.stringify(rest))) out.push("its environment holds a forge token");
  if (steps.some((s) => /\/checkout@/.test(s.uses ?? "") && s.with?.["persist-credentials"] !== false)) out.push("keeps the checkout's token");
  const checkout = steps.findIndex((s) => /\/checkout@/.test(s.uses ?? "") || s.env?.CHANT_CHECKOUT_TOKEN !== undefined);
  if (checkout < 0) out.push("has no checkout");
  for (const s of steps.slice(checkout + 1)) {
    // The agent and the commit command read their comment with the token, at the target branch's commit.
    if (s.run === undefined || / (agent|commit) prepare\b/.test(s.run)) continue;
    const at = s.name ?? s.run.slice(0, 40);
    if (FORGE_TOKEN.test(JSON.stringify(s))) out.push(`${at}: holds a forge token`);
    const guard = s.run.split("\n")[0]!;
    for (const v of FORGE_TOKEN_VARS) if (!new RegExp(`-u ${v}\\b|\\bunset [^\\n]*\\b${v}\\b`).test(guard)) out.push(`${at}: starts with ${v}`);
  }
  for (const k of MODEL_KEYS.filter((k) => k !== OWN_KEY[name])) if (JSON.stringify(job).includes(`secrets.${k}`)) out.push(`holds ${k}`);
  return out;
}

/** What is wrong with a GitLab job that runs the change's code: it has the project's variables until its script drops them. */
function gitlabProblems({ name, job }: Found): string[] {
  const script = job.script!;
  // The agent starts at the target branch's commit, so its setup lines are that branch's.
  const runs = script.findIndex((l) => (name === "plywood-agent" ? /plywood agent run / : /command -v pulumi|--no-install plywood|(^|\s)chant (run|components|commit)\b/).test(l));
  if (runs < 1) return ["runs none of the change's code"];
  const unset = new Set(script.slice(0, runs).flatMap((l) => /(?:^|\|\| |; )unset ([A-Z_a-z0-9 ]+)$/.exec(l)?.[1]!.split(" ") ?? []));
  const own = GITLAB_ON_DEFAULT.includes(name) && name === AFTER_GATE ? ["MERGE_TOKEN", "CHANT_GIT_TOKEN"] : [];
  const out = [...FORGE_TOKEN_VARS, ...MODEL_KEYS.filter((k) => k !== OWN_KEY[name]), ...own].filter((v) => !unset.has(v)).map((v) => `runs the change's code with ${v}`);
  if (!GITLAB_ON_DEFAULT.includes(name) && !inMergeRequest(job)) out.push("runs in a pipeline of the default branch, which is given the protected variables");
  return out;
}

describe.each(FORGES)("on %s", (forge) => {
  describe.each(Object.keys(SETUPS).filter((s) => SETUPS[s]!.forges?.includes(forge) ?? true))("%s", (setup) => {
    let r: Rendered;
    beforeAll(async () => {
      r = await render(forge, setup);
    }, 120_000);
    const change = (): Found[] => r.jobs.filter((j) => runsTheChange(forge, setup, j.name));

    it("has every job in a list", () => {
      expect(r.jobs.map((j) => j.name).filter((n) => n !== AFTER_GATE && CHANGE[forge].test(n) === TARGET[forge].test(n))).toEqual([]);
      expect(change().map((j) => j.name)).toEqual(expect.arrayContaining(["plan", "check", "env-up", "plywood-review", "plywood-agent"]));
    });

    it("gives no job that runs the change a forge token that writes, a protected variable or a model key", () => {
      for (const found of change()) expect(forge === "gitlab" ? gitlabProblems(found) : actionsProblems(forge, found), found.name).toEqual([]);
    });

    it("names no up identity in a job that runs the change, but after its gate", () => {
      for (const { name, job } of change()) {
        const roles = rolesOf(job).filter((role) => ["up", "start", "review-up"].includes(role));
        // On Forgejo the job before env-up trades for it, and env-up is handed the credentials.
        if (name === "env-up") expect(roles, name).toEqual(forge === "forgejo" ? [] : ["review-up"]);
        else if (name === AFTER_GATE) {
          expect(roles).toEqual(["up"]);
          expect(needsOf(job)).toContain("apply-gate");
        } else expect(roles, name).toEqual([]);
      }
    });

    it("prints a trust for the up identity that refuses every token those jobs can obtain", () => {
      for (const role of ["up", "start"]) {
        const admits = r.trust.get(role);
        if (!admits) continue;
        for (const found of change().filter((j) => j.name !== AFTER_GATE)) {
          expect(tokensOf(forge, r.jobs, found).filter(admits), `${role} for ${found.name}`).toEqual([]);
        }
      }
    });

    it.runIf(/ runtime: /.test(SETUPS[setup]!.yml.join("\n")))("starts a machine from the applying job alone, after its decision, and gives the start credential to no job that runs the change", () => {
      const text = (j: Found): string => JSON.stringify(j.job);
      const starts = r.jobs.filter((j) => / --on (fly|aws|k8s)\b/.test(text(j)));
      const secret = setup.includes("cluster") ? "KUBECONFIG_START" : "FLY_API_TOKEN";
      const early = setup.startsWith("an update before merge");
      const aws = setup.includes("CodeBuild");
      expect(starts.length).toBeGreaterThan(0);
      for (const { name, job } of starts) {
        expect(name).toMatch(early ? /^apply$/ : /-share-1$/);
        expect(runsTheChange(forge, setup, name), name).toBe(false);
        expect(needsOf(job), name).toContain(early ? "apply-gate" : name.replace(/share-1$/, "decide"));
        // The environment forge_environments or the stage gives it, else chant's default. A promote on GitLab adds -apply, since the job that decides is in the stage's own.
        const promoted = name.startsWith("promote-");
        const live = setup.startsWith("a promotion") ? setup.endsWith("environment") && name.startsWith("promote-prod-") : setup.endsWith("from a forge environment");
        expect(job.environment?.name, name).toBe(forge === "forgejo" ? undefined : !live ? "plywood-apply" : promoted && forge === "gitlab" ? "live-apply" : "live");
      }
      const names = starts.map((j) => j.name);
      const holds = r.jobs.filter((j) => (aws ? rolesOf(j.job).includes("start") : new RegExp(`secrets\\.${secret}\\b|\\$${secret}\\b`).test(text(j))));
      expect(holds.map((j) => j.name)).toEqual(names);
      if (forge === "gitlab" && !aws) {
        // GitLab hands a variable to each job of the environments it is scoped to, named or not, so the applying jobs are alone in theirs.
        const scopes = new RegExp(`${secret} to ([^;]+?)(?:;|\\. )`).exec(r.said)![1]!.split(" and to ");
        expect(scopes.sort()).toEqual([...new Set(starts.map((j) => j.job.environment!.name!))].sort());
        expect(r.jobs.filter((j) => scopes.includes(j.job.environment?.name ?? "")).map((j) => j.name)).toEqual(names);
        // One left unscoped ends the deciding job.
        for (const name of names) {
          const decides = r.jobs.find((j) => j.name === (early ? "apply-gate" : name.replace(/share-1$/, "decide")))!;
          expect(decides.job.script!.join("\n"), decides.name).toContain(`chant_start="\${${secret}:+ ${secret}}"`);
        }
      }
      // The machine reads the deciding job's run record.
      for (const j of r.jobs) expect(text(j), j.name).not.toMatch(/--no-record|CHANT_NO_RECORD/);
    });

    it.runIf(forge === "forgejo")("takes the identity of a job that runs the change on the default branch in a job that runs none of it", () => {
      const own = r.jobs.filter((j) => IDENTITY.test(j.name));
      expect(own.map((j) => j.name)).toEqual(expect.arrayContaining(["comment-preview-identity", "env-plan-identity", "env-up-identity", ...(setup.startsWith("an update before merge") ? ["apply-plan-identity"] : [])].filter((n) => r.jobs.some((j) => j.name === n.replace(/-identity$/, "")))));
      expect(own.length).toBeGreaterThan(1);
      for (const { name, job } of own) {
        // One step, chant's own: no checkout, no action, no forge token and no model key.
        expect(job.steps!.map((s) => s.uses ?? s.name), name).toEqual(["Trade the job's OIDC token for the cloud identity of the job that runs the change's code"]);
        expect(/git (init|fetch|checkout)|CHANT_CHECKOUT_TOKEN|npx |\{\{ secrets\./.test(JSON.stringify(job)), name).toBe(false);
        expect(FORGE_TOKEN.test(JSON.stringify(job)), name).toBe(false);
        const after = r.jobs.find((j) => j.name === name.replace(/-identity$/, ""))!;
        expect(needsOf(after.job), name).toContain(name);
        expect(tokensOf(forge, r.jobs, after), after.name).toEqual([]);
      }
    });

    it.runIf(forge === "gitlab")("scopes each secret to an environment, and stops a job that works on the change where one reaches it", () => {
      const own = new Set([...(/environment/.test(SETUPS[setup]!.yml.join()) ? ["live", "live-apply"] : []), ...(/ runtime: /.test(SETUPS[setup]!.yml.join()) ? ["plywood-apply"] : []),"shop-plywood-agent-push", "shop-plywood-fmt-push"]);
      for (const { name, job } of r.jobs) {
        const script = job.script!;
        const at = job.environment?.name;
        const held = script.findIndex((l) => l.startsWith("chant_held="));
        if (inMergeRequest(job)) {
          // The review's model job checks nothing out; its key is the one variable of the two environments a merge request's pipeline reads.
          if (name === "plywood-review-model") expect(at, name).toBe("plywood-model");
          else expect([undefined, "pr-$CI_MERGE_REQUEST_IID"], name).toContain(at);
          continue;
        }
        if (held < 0) {
          expect(at === "plywood-forge" || at === "plywood-model" || own.has(at ?? ""), `${name}: ${at}`).toBe(true);
          expect(runsTheChange(forge, setup, name), name).toBe(false);
          continue;
        }
        expect(GITLAB_ON_DEFAULT, name).toContain(name);
        expect(at, name).toBe(name === "plywood-agent" ? "plywood-model" : undefined);
        const refused = [...script[held]!.matchAll(/\$\{(\w+):\+/g)].map((m) => m[1]!);
        const keys = MODEL_KEYS.filter((k) => name === AFTER_GATE && k !== "REVIEW_KEY");
        expect(refused, name).toEqual(expect.arrayContaining([...FORGE_TOKEN_VARS.filter((v) => v !== "CI_JOB_TOKEN"), ...keys, ...(name === AFTER_GATE ? ["MERGE_TOKEN"] : [])]));
        const runs = script.findIndex((l) => /command -v pulumi|--no-install plywood|git checkout/.test(l));
        expect(held, name).toBeLessThan(runs);
      }
      expect(r.said).toMatch(/CHANT_FORGE_TOKEN to plywood-forge/);
      expect(r.said).toMatch(/AGENT_KEY to plywood-model/);
      expect(r.said).toContain("REVIEW_KEY to plywood-model and left unprotected");
      expect(r.said).toContain("PLYWOOD_COMMIT_TOKEN to *plywood-fmt-push");
      if (r.jobs.some((j) => j.job.environment?.name === "live") && SETUPS[setup]!.yml.some((l) => l.startsWith("forge_environments"))) expect(r.said).toMatch(/CHANT_FORGE_TOKEN to plywood-forge and to live and to ((plywood|live)-apply and to )*\*-agent-push/);
    });

    it("prints a trust that admits each job that takes the identity", () => {
      let taken = 0;
      for (const { name, job, on } of r.jobs) {
        const trade = JSON.stringify(job).match(/\{\\"aws\\":.*?\\"audience\\":\\"([^"\\]+)\\"/)?.[1];
        for (const role of rolesOf(job).filter((x) => r.trust.has(x))) {
          expect(trade, name).toBeDefined();
          const mine = tokensOf(forge, r.jobs, { name, job, on }).filter((t) => t.aud === trade);
          expect(mine.some(r.trust.get(role)!), `${role} for ${name}: ${JSON.stringify(mine)}`).toBe(true);
          taken++;
        }
      }
      expect(taken).toBeGreaterThan(3);
    });

    it("keeps a review stack's up identity to itself, and says where the pull request's file can take it", () => {
      const admits = r.trust.get("review-up")!;
      // On Forgejo the update before a merge may ask for any audience, so after its gate it can take this identity beside its own.
      const others = change().filter((j) => j.name !== "env-up" && !(forge === "forgejo" && j.name === AFTER_GATE));
      const line = `review_stacks on ${forge}`;
      for (const found of others) expect(tokensOf(forge, r.jobs, found).filter(admits), found.name).toEqual([]);
      if (forge !== "gitlab") {
        // The default branch's workflow runs these jobs, for a pull request of the same repository.
        const takes = forge === "forgejo" && r.jobs.some((j) => j.name === "env-up-identity") ? "env-up-identity" : "env-up";
        const up = r.jobs.find((j) => j.name === takes)!.job;
        expect(up.if).toContain("github.event_name == 'pull_request_target'");
        expect(up.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
        if (setup !== "review stacks one job updates") expect(up.if).toContain("needs.env-check.outputs.CHANT_PR_ENV_APPROVED == 'true'");
        expect(r.said).not.toContain(line);
        // A workflow file on the pull request's branch gets a token of that branch or of the pull request, whatever audience it asks for.
        for (const aud of [AUD, `${AUD}/apply`, `${AUD}/review`]) {
          if (forge === "forgejo") {
            for (const sub of ["pull_request", "ref:refs/heads/topic"]) expect(admits({ aud, sub: `repo:acme-<owner-id>/infra-<repo-id>:${sub}`, ref: "refs/heads/topic" }), sub).toBe(false);
          } else expect(admits({ aud, sub: `repo:${REPO}:environment:plywood-review`, ref: "refs/pull/1/merge" })).toBe(false);
        }
        if (forge === "github") {
          expect(up.environment).toEqual({ name: "plywood-review" });
          return;
        }
      } else expect(r.said).toContain(`${line}: the merge request's own branch holds the file these jobs run from`);
      // The identity of every other stack refuses the review stacks' token.
      const main = forge === "gitlab" ? `project_path:${REPO}:ref_type:branch:ref:main` : "repo:acme-<owner-id>/infra-<repo-id>:ref:refs/heads/main";
      expect(r.trust.get("up")?.({ aud: `${AUD}/review`, sub: main, ref: "main" }) ?? false).toBe(false);
    });

    it.skipIf(forge === "gitlab")("previews on a comment at the head the first job read, with a job of its own that decides", () => {
      const job = (name: string): Job => r.jobs.find((j) => j.name === name)!.job;
      expect(needsOf(job("comment-preview"))).toEqual(["comment-preview-start", ...(forge === "forgejo" ? ["comment-preview-identity"] : [])]);
      expect(job("comment-preview").if).toContain("needs.comment-preview-start.outputs.go == '1'");
      expect(job("comment-preview").steps!.find((s) => s.env?.CHANT_CHECKOUT_TOKEN)!.env!.CHANT_REPLAN_REF).toBe("${{ needs.comment-preview-start.outputs.head }}");
      expect(job("comment-preview-start").steps!.map((s) => s.run).join("\n")).toMatch(/fork/);
      expect(rolesOf(job("comment-preview-start"))).toEqual([]);
    });

    it.runIf(forge === "gitlab")("starts the change's code in the merge request's pipeline, from a job that runs none of it, and says which token does", () => {
      const played = r.jobs.filter((j) => j.job.variables?.CHANT_MERGE_REQUEST_JOB !== undefined);
      expect(played.map((j) => j.name).sort()).toEqual([...(setup.startsWith("an update before merge") ? ["apply-plan"] : []), "plywood-fmt"]);
      for (const { name, job } of played) {
        expect((JSON.parse(String(job.variables!.CHANT_MERGE_REQUEST_JOB)) as { job: string }).job).toBe(`shop-${name}-run`);
        expect(job.id_tokens, name).toBeUndefined();
        expect(job.script!.join("\n"), name).not.toMatch(/git checkout|commit run|--phase plan/);
        expect(r.jobs.find((j) => j.name === `${name}-run`)!.job.rules, name).toEqual([expect.objectContaining({ when: "manual" })]);
        expect(r.said).toContain(`${name}-run`);
      }
      expect(r.said).toMatch(/starts a pipeline of the merge request with CHANT_FORGE_TOKEN.*with the api scope/);
      expect(r.jobs.map((j) => j.name).filter((n) => /^(comment-preview|replan)/.test(n))).toEqual([]);
    });
  });
});
