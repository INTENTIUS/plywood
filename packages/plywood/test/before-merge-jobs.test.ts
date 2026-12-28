/**
 * An update before the merge (`apply.when: pull-request`), on the workflow
 * files `plywood init` and `plywood ci` write from chant's real generators,
 * for each forge, on the forge's runner and on a machine (`apply.runtime`).
 * Which jobs run a pull request's code, and the tokens, identities and keys
 * each of them can reach. A job this file cannot place fails.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORGE_TOKEN_VARS } from "@intentius/chant/ci-handover";
import { fakeRunMachineHost, memoryRunLedger } from "@intentius/chant/op/host/fake";
import { createMachinePerRunRuntime } from "@intentius/chant/op/host/machine-runtime";
import { parseYAML } from "@intentius/chant/yaml";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { setChantProductForTests, type ForgeKind } from "../src/chant-product";
import { main } from "../src/cli";
import { configCheck } from "../src/config-check";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { configIdentities } from "../src/identities";
import { runInit } from "../src/init";
import { ci, type StageIo } from "../src/stages";
import { CHANT_DEFAULTS } from "./chant-defaults";
import { fakeOf } from "./fake-of";

afterEach(() => setChantProductForTests("reset"));

const FORGES = ["github", "forgejo", "gitlab"] as const;
const ROLE = "arn:aws:iam::111111111111:role";
const RUNTIMES = {
  "the forge's runner": "",
  "a Fly machine": "runtime: { on: fly, profile: prod }",
  "a CodeBuild build": `runtime: { on: aws, role: "${ROLE}/start", secrets: [START_KEY] }`,
} as const;
type Runtime = keyof typeof RUNTIMES;
const RUNNER: Runtime = "the forge's runner";
/** Every key and token a repository can name beside the update. */
const yml = (forge: ForgeKind, runtime: string, more = ""): string => [
  `forge: ${forge}`,
  "stacks: { shop/dev: {}, shop/prod: {} }",
  "identity:",
  `  preview: { aws: "${ROLE}/preview" }`,
  `  up: { aws: "${ROLE}/up" }`,
  "review: { key_secret: REVIEW_KEY }",
  "agent:",
  "  comment: true",
  "  key_secret: AGENT_KEY",
  "  max_runs: 5",
  "  apply-failed: { relay_key_secret: RELAY_KEY }",
  "  wave-refused: { key_secret: SUMMARY_KEY }",
  "respond: { wave-refused: summary, commit: true }",
  `apply: { when: pull-request, requires: [approved, checks], merge: auto, merge_token_env: MERGE_TOKEN${runtime ? `, ${runtime}` : ""} }`,
  more,
  "",
].join("\n");

interface Step { id?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }
interface Job {
  needs?: Array<string | { job: string }>;
  if?: string;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: Step[];
  script?: string[];
  variables?: Record<string, string>;
}

function stageIo(cwd: string): { io: StageIo; said: string[] } {
  const said: string[] = [];
  return { io: { cwd, env: {}, out: (s) => said.push(s), err: (s) => said.push(s) }, said };
}

function project(text: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-early-")), "shop");
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), text);
  return dir;
}

interface Rendered { dir: string; text: string; jobs: Map<string, Job> }

/** The jobs of every workflow file plywood writes, by name, without the member's name GitLab puts first. */
async function render(forge: ForgeKind, text: string, config?: string): Promise<Rendered> {
  const dir = project(text);
  if (config) writeFileSync(join(dir, "chant.config.ts"), config);
  const { io, said } = stageIo(dir);
  const was = process.cwd();
  process.chdir(dir);
  try {
    expect((await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, io)).ok, said.join("\n")).toBe(true);
    expect(await ci([], false, EXIT, io), said.join("\n")).toBe(EXIT.done);
  } finally {
    process.chdir(was);
  }
  const files = forge === "gitlab" ? [".gitlab/plywood.yml", ...readdirSync(dir).filter((f) => f.endsWith(".gitlab-ci.yml") && f !== ".gitlab-ci.yml")] : readdirSync(join(dir, `.${forge}/workflows`)).map((f) => `.${forge}/workflows/${f}`);
  const jobs = new Map<string, Job>();
  const texts = files.map((f) => readFileSync(join(dir, f), "utf8"));
  for (const t of texts) {
    const doc = parseYAML(t) as Record<string, unknown> & { jobs?: Record<string, Job>; env?: Record<string, string>; permissions?: Record<string, string> };
    // A workflow's own variables and token scopes reach each job of the file.
    if (forge !== "gitlab") for (const [name, job] of Object.entries(doc.jobs!)) jobs.set(name, { ...job, ...(job.permissions ?? doc.permissions ? { permissions: job.permissions ?? doc.permissions! } : {}), env: { ...doc.env, ...job.env } });
    else for (const [name, job] of Object.entries(doc as Record<string, Job>)) if (Array.isArray(job?.script)) jobs.set(name.replace(/^shop-/, ""), job);
  }
  return { dir, text: texts.join("\n"), jobs };
}

const cache = new Map<string, Promise<Rendered>>();
const rendered = (forge: ForgeKind, runtime: Runtime): Promise<Rendered> => {
  const key = `${forge} ${runtime}`;
  if (!cache.has(key)) cache.set(key, render(forge, yml(forge, RUNTIMES[runtime])));
  return cache.get(key)!;
};

/** Runs the pull request's code, with or without a runtime. */
const changeJobs = (forge: ForgeKind): string[] => (forge === "gitlab" ? ["plan", "check", "apply-plan-run", "plywood-review", "plywood-fmt-run"] : ["plan", "check", "comment-preview", "apply-plan", "plywood-review", "plywood-fmt"]);
/** Runs the target branch's commit, a merged one, or nothing of the repository. */
const TARGET = [
  "plan-note", "comment-preview-start", "comment-preview-note", "record", "stale-notes", "note-commands", "apply-check", "apply-gate", "apply-record", "apply-model", "apply-summary",
  "plywood-review-model", "plywood-review-note", "plywood-fmt-push", "plywood-agent", "plywood-agent-push", "plywood-apply-failed-agent", "plywood-apply-failed-agent-push",
];
/** On GitLab these play the job of the merge request's pipeline that runs the change, and run none of it. */
const PLAYS = ["apply-plan", "plywood-fmt"];
/** The other jobs one forge has alone: the agent's first job on GitLab, and on Forgejo the ones that log in for the job after them. */
const OWN: Record<ForgeKind, string[]> = { github: [], forgejo: ["comment-preview-identity", "apply-plan-identity"], gitlab: [...PLAYS, "plywood-agent-prepare", "plywood-apply-failed-agent-prepare"] };
/** The one job a runtime moves from the first list to the second. */
const runsTheChange = (forge: ForgeKind, name: string, runtime: Runtime): boolean => {
  if (name === "apply") return runtime === RUNNER;
  const change = changeJobs(forge);
  expect([...change, ...TARGET, ...OWN[forge]], `${name} is in neither list`).toContain(name);
  return change.includes(name);
};

const needsOf = (job: Job): string[] => (job.needs ?? []).map((n) => (typeof n === "string" ? n : n.job.replace(/^shop-/, "")));
const FORGE_TOKEN = new RegExp(`github\\.token|secrets\\.(${[...FORGE_TOKEN_VARS, "CHANT_GIT_TOKEN"].join("|")})\\b`);
const OWN_SECRETS = /\b(REVIEW_KEY|AGENT_KEY|SUMMARY_KEY|MERGE_TOKEN|RELAY_KEY|CHANT_RELAY_KEY|FLY_API_TOKEN|START_KEY)\b/;
/** What `unset` lines before `end` drop. */
const dropped = (script: readonly string[], end: number): Set<string> => new Set(script.slice(0, end).flatMap((l) => /(?:^|\|\| )unset ([A-Z_a-z0-9 ]+)$/.exec(l)?.[1]!.split(" ") ?? []));

describe.each(FORGES)("an update before the merge on %s", (forge) => {
  describe.each(Object.keys(RUNTIMES) as Runtime[])("on %s", (runtime) => {
    let all: Map<string, Job>;
    beforeAll(async () => {
      all = (await rendered(forge, runtime)).jobs;
    }, 120_000);

    it("has every job in a list, and a job for each part of the update", () => {
      expect([...all.keys()].filter((name) => runsTheChange(forge, name, runtime))).toEqual(expect.arrayContaining([...changeJobs(forge), ...(runtime === RUNNER ? ["apply"] : [])]));
      expect([...all.keys()]).toEqual(expect.arrayContaining(["apply-check", "apply-plan", "apply-gate", "apply", "apply-record", "apply-model", "apply-summary"]));
    });

    it("gives no job that runs the change a forge token, a kept checkout token, a model key or another job's secret", () => {
      for (const [name, job] of all) {
        if (!runsTheChange(forge, name, runtime)) continue;
        if (forge === "gitlab") {
          const script = job.script!;
          // The first line that runs the merge request's checkout.
          const runs = script.findIndex((l) => /command -v pulumi|--no-install plywood|^chant run/.test(l));
          expect(runs, name).toBeGreaterThan(0);
          // A pipeline of the default branch is given the protected variables too, and the update after its gate is the one job there.
          const onDefault = name === "apply";
          const unset = dropped(script, runs);
          for (const v of [...FORGE_TOKEN_VARS, "REVIEW_KEY", "AGENT_KEY", "SUMMARY_KEY", ...(onDefault ? ["CHANT_GIT_TOKEN", "MERGE_TOKEN",...(runtime === "a Fly machine" ? ["FLY_API_TOKEN"] : runtime === RUNNER ? [] : ["START_KEY"])] : [])]) expect(unset, `${name} ${v}`).toContain(v);
          if (onDefault) expect(script.slice(0, runs).join("\n"), name).toContain("git remote set-url origin");
          expect(JSON.stringify(job.variables ?? {}), name).not.toMatch(OWN_SECRETS);
          continue;
        }
        const { steps, ...rest } = job;
        expect(JSON.stringify(rest), name).not.toMatch(FORGE_TOKEN);
        expect(JSON.stringify(job), name).not.toMatch(OWN_SECRETS);
        if (forge === "github") {
          // With no scopes named, the repository's setting may let the token write.
          expect(job.permissions, name).toBeDefined();
          expect(Object.entries(job.permissions!).filter(([scope, v]) => v === "write" && scope !== "id-token"), name).toEqual([]);
        }
        // An action's checkout keeps the token in the clone. chant's script passes it to one fetch.
        expect(steps!.filter((s) => /\/checkout@/.test(s.uses ?? "")), name).toEqual([]);
        const from = steps!.findIndex((s) => (name === "plywood-fmt" ? /plywood commit prepare/ : /git checkout -q --force/).test(s.run ?? ""));
        expect(from, name).toBeGreaterThanOrEqual(0);
        const after = steps!.slice(from + 1).filter((s) => s.run !== undefined);
        expect(after.length, name).toBeGreaterThan(0);
        for (const s of after) {
          expect(JSON.stringify(s), name).not.toMatch(FORGE_TOKEN);
          expect(s.run, name).toMatch(/^if \[ -z "\$\{CHANT_NO_FORGE_TOKEN:-\}" \]/);
        }
      }
    });

    it("previews with the preview identity, and lets the up identity in after the gate", () => {
      const role = (name: string): string[] => [...new Set(JSON.stringify(all.get(name)).match(/:role\/[a-z]+/g) ?? [])];
      expect(role({ github: "apply-plan", forgejo: "apply-plan-identity", gitlab: "apply-plan-run" }[forge])).toEqual([":role/preview"]);
      if (forge === "forgejo") expect(role("apply-plan")).toEqual([]);
      if (forge === "gitlab") for (const name of PLAYS) expect(role(name), name).toEqual([]);
      expect([...all.keys()].filter((name) => role(name).includes(":role/up"))).toEqual(runtime === RUNNER ? ["apply"] : []);
      expect([...all.keys()].filter((name) => role(name).includes(":role/start"))).toEqual(runtime === "a CodeBuild build" ? ["apply"] : []);
      expect(needsOf(all.get("apply")!)).toEqual(["apply-check", "apply-gate"]);
      if (forge === "gitlab") expect(all.get("apply")!.script![0]).toBe('if [ ! -f "$CI_PROJECT_DIR/.chant/pr-apply/gate/decision.json" ]; then echo "the gate decided nothing to apply"; exit 0; fi');
      else expect(all.get("apply")!.if).toBe("needs.apply-gate.outputs.CHANT_APPLY_APPROVED == 'true'");
      for (const name of ["apply-check", "apply-gate", "apply-record", "apply-model", "apply-summary"]) expect(role(name), name).toEqual([]);
    });

    it("asks apply.requires twice, merges and relays from the jobs that run the target branch's code, and hands a refusal on", () => {
      const holding = (what: RegExp): string[] => [...all].filter(([name, job]) => name.startsWith("apply") && what.test(JSON.stringify(job))).map(([name]) => name);
      expect(holding(/--requires approved,checks/)).toEqual(["apply-check", "apply-gate"]);
      expect(holding(/--merge auto --merge-token-env MERGE_TOKEN/)).toEqual(["apply-record"]);
      expect(holding(/"CHANT_AGENT_FACTS":"apply-failed"/)).toEqual(["apply-gate", "apply-record"]);
      expect(needsOf(all.get("apply-gate")!)).toEqual(["apply-check", "apply-plan"]);
      expect(needsOf(all.get("apply-record")!)).toEqual(["apply-check", "apply-gate", "apply"]);
      expect(needsOf(all.get("apply-model")!)).toEqual(["apply-gate", "apply-record"]);
      expect(needsOf(all.get("apply-summary")!)).toEqual(["apply-gate", "apply-record", "apply-model"]);
      // The two that post plywood/up, which a branch rule can require, hold the token that writes it.
      if (forge === "github") for (const name of ["apply-gate", "apply-record"]) expect(all.get(name)!.permissions, name).toMatchObject({ statuses: "write", "pull-requests": "write" });
    });

    it.skipIf(runtime === RUNNER)("starts the machine from the target branch's code, with a token that only reads", () => {
      const job = all.get("apply")!;
      const on = runtime === "a Fly machine" ? "--on fly --profile prod" : "--on aws";
      if (forge === "gitlab") {
        const script = job.script!;
        expect(script.at(-1)).toContain(`--phase apply `);
        expect(script.at(-1)).toContain(on);
        expect(script.join("\n")).not.toMatch(/git checkout|refs\/merge-requests/);
        expect(Object.keys(job.variables!).sort()).toEqual(["BASE_SHA", ...(runtime === "a CodeBuild build" ? ["CHANT_CLOUD_TRADE", "PR_NUMBER", "START_KEY"] : ["FLY_API_TOKEN", "PR_NUMBER"])]);
        // The secret that starts the machine stays in this job.
        expect(script.join("\n")).not.toMatch(/unset .*(FLY_API_TOKEN|START_KEY)/);
        return;
      }
      const checkout = job.steps!.filter((s) => /\/checkout@/.test(s.uses ?? ""));
      expect(checkout.map((s) => s.with)).toEqual([{ "fetch-depth": 0, "persist-credentials": false }]);
      const start = job.steps!.find((s) => s.id === "apply")!;
      expect(start.run).toContain(on);
      expect(start.env).toEqual({
        BASE_SHA: "${{ github.sha }}",
        PR_NUMBER: "${{ github.event.issue.number }}",
        // GitHub's job token is held to contents: read. Forgejo has no such token, and a private repository names one of its own.
        ...(forge === "github" ? { CHANT_GIT_READ_TOKEN: "${{ github.token }}" } : {}),
        ...(runtime === "a Fly machine" ? { FLY_API_TOKEN: "${{ secrets.FLY_API_TOKEN }}" } : { START_KEY: "${{ secrets.START_KEY }}" }),
      });
      if (forge === "github") expect(job.permissions).toEqual({ contents: "read", ...(runtime === "a CodeBuild build" ? { "id-token": "write" } : {}) });
      expect(JSON.stringify(job.steps!.filter((s) => s !== start))).not.toMatch(FORGE_TOKEN);
    });
  });
});

it("hands the machine no token that writes, whatever the starting job and the profile hold", async () => {
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const git: Record<string, string> = { "remote get-url origin": "https://github.com/acme/infra", "rev-parse HEAD": commit, "rev-parse --show-prefix": "", "status --porcelain --untracked-files=no": "" };
  const host = fakeRunMachineHost({ onStart: (m) => m.end({ kind: "lost", reason: "host failure" }) });
  const writes = Object.fromEntries([...FORGE_TOKEN_VARS, "CHANT_GIT_TOKEN"].map((name) => [name, "write-token"]));
  const runtime = createMachinePerRunRuntime({ name: "fly", config: {} as never, env: { ...writes, CHANT_GIT_READ_TOKEN: "read-token" }, git: async (a) => git[a.join(" ")], ledger: memoryRunLedger(), stderr: () => {}, outputDrainMs: 50, resolve: () => ({ host, env: { ...writes }, secretEnv: { ...writes } }) });
  const run = await runtime.start({ name: "pr-apply-production", overview: "", phases: [] } as never, { command: { unit: "apply", line: "npx --no-install plywood components pr-apply", change: { commit }, record: () => {} } } as never);
  await run.result();
  const machine = JSON.stringify(host.started[0]!.spec);
  expect(machine).toContain("read-token");
  expect(machine).not.toContain("write-token");
});

describe("apply.runtime with an update before the merge", () => {
  const problems = (text: string) => checkConfig(parseConfig(text)).filter((p) => p.severity === "error").map((p) => [p.key, p.message]);
  const early = (runtime: string, more = "") => yml("github", `runtime: { ${runtime} }`, more);

  it("takes one profile, since one machine updates every stack", () => {
    expect(problems(early("on: fly, profile: prod"))).toEqual([]);
    expect(problems(early('on: fly, profile: { shop/dev: dev, "*": prod }'))).toEqual([["apply.runtime.profile", "maps stack globs to profiles, and an update before merge runs on one machine; name one profile, or set apply.when: merge"]]);
    const two = early("on: fly, profile: prod").replace(`  up: { aws: "${ROLE}/up" }`, `  up: { aws: "${ROLE}/up" }\n  stacks: { shop/dev: { preview: { aws: "${ROLE}/dev-preview" }, up: { aws: "${ROLE}/dev-up" } } }`);
    expect(problems(two)).toEqual([["apply.runtime.profile", expect.stringMatching(/with one identity.*an update before merge runs on one machine, so give its stacks one up identity$/)]]);
  });

  it("refuses a token that writes among the secrets that start the machine, and takes one that reads", () => {
    expect(problems(early("on: fly, secrets: [FLY_API_TOKEN, CHANT_GIT_READ_TOKEN]"))).toEqual([]);
    expect(problems(early("on: fly, secrets: [FLY_API_TOKEN, CHANT_GIT_TOKEN]"))).toEqual([["apply.runtime.secrets", expect.stringContaining("names CHANT_GIT_TOKEN")]]);
  });

  it("refuses a start secret or the merge token under pass, which reaches the jobs that run the change", () => {
    expect(problems(early("on: fly", "pass: [FLY_API_TOKEN]"))).toEqual([["apply.runtime.secrets", expect.stringContaining("FLY_API_TOKEN is under pass too")]]);
    expect(problems(yml("github", "", "pass: { TOKEN: MERGE_TOKEN }"))).toEqual([["pass", expect.stringContaining("gives MERGE_TOKEN, apply.merge_token_env's token, to the jobs that run a pull request's program")]]);
  });

  it("drops the secrets first in an image of the repository's own", async () => {
    const { jobs } = await render("gitlab", yml("gitlab", RUNTIMES["a Fly machine"], "image: registry.example.com/ci/plywood:1"));
    const script = jobs.get("apply-plan-run")!.script!;
    const checkout = script.findIndex((l) => l.startsWith("git checkout"));
    expect(checkout).toBeGreaterThan(0);
    expect(script.slice(checkout + 1, checkout + 4)).toEqual([
      "unset CHANT_GIT_TOKEN",
      '[ "$CI_JOB_NAME" = "shop-apply" ] || unset FLY_API_TOKEN',
      '[ "$CI_JOB_NAME" = "shop-apply-record" ] || unset MERGE_TOKEN',
    ]);
  }, 60_000);
});

describe("the preview's identity, which moved", () => {
  const NOTICE =
    "plywood: the plan of an apply before merge is made with the preview identity; it was made with the up identity, which a job now takes only once that commit and its plan are approved. Write the CI files again; where the plan reads with a permission the up role alone had, grant it to the role identity.preview names, or name another role there";
  const notices = (text: string) => configCheck(project(text)).lines.filter((l) => l.includes("the plan of an apply before merge"));

  it("is named by config check for a repository that updates before the merge with an identity", () => {
    expect(notices(yml("github", ""))).toEqual([NOTICE]);
    expect(notices("forge: github\napply: { when: pull-request }\n")).toEqual([]);
    expect(notices(yml("github", "").replace(/apply: \{.*\}/, "apply: { when: merge }"))).toEqual([]);
  });
});

describe("the trust config identities prints for an update before the merge", () => {
  interface Printed { runtime?: { updates: Array<{ job: string; machine?: string; placeholders: string[]; token?: { subject: string } }> }; trust: { aws: Array<{ role: string; jobs: string[]; policy: string }> } }
  async function printed(forge: ForgeKind, runtime: Runtime, config?: string): Promise<Printed> {
    const { dir } = await render(forge, yml(forge, RUNTIMES[runtime]), config);
    const out: string[] = [];
    const { io } = stageIo(dir);
    expect(await configIdentities(["--repo", "acme/infra"], true, EXIT, { ...io, env: { FLY_ORG: "acme" }, out: (s) => out.push(s) })).toBe(0);
    return JSON.parse(out[0]!) as Printed;
  }
  const role = (p: Printed, name: string) => p.trust.aws.find((a) => a.role === `${ROLE}/${name}`);

  it("admits the default branch's preview to the preview role, and the one update job to the up role", async () => {
    const p = await printed("github", RUNNER);
    expect(role(p, "preview")!.jobs).toContain("production preview before the update");
    expect(role(p, "preview")!.policy).toContain("repo:acme/infra:ref:refs/heads/main");
    expect(role(p, "up")!.policy).toContain("repo:acme/infra:environment:plywood-apply");
    expect(role(p, "up")!.policy).not.toContain("repo:acme/infra:ref:refs/heads/main");
    expect(p.runtime).toBeUndefined();
  }, 60_000);

  it.each(["github", "gitlab"] as const)("on %s admits the machine in place of the branch, by the name of the job that starts it", async (forge) => {
    const config = `export default { lexicons: ["pulumi"], fly: { profiles: { prod: { app: "acme-ops", identity: { aws: { roleArn: "${ROLE}/machine" } } } } } };\n`;
    const p = await printed(forge, "a Fly machine", config);
    expect(p.runtime!.updates.map((u) => u.job)).toEqual([forge === "gitlab" ? "shop-apply" : "apply"]);
    // chant names the machine as it starts it.
    expect(p.runtime!.updates[0]).toMatchObject({ placeholders: ["machine"], token: { subject: "acme:acme-ops:<machine>" } });
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/machine`]);
  }, 60_000);

  it("on AWS admits the branch to the role that starts the build alone", async () => {
    const p = await printed("github", "a CodeBuild build");
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/start`]);
  }, 60_000);
});

it("passes the parts' command lines to chant as the jobs write them", async () => {
  const seen: string[][] = [];
  setChantProductForTests(fakeOf({ ...CHANT_DEFAULTS, runChantInProcess: async (argv: string[]) => (seen.push(argv), 0) } as never));
  const lines = [
    ["components", "pr-apply", "--before-merge", "--phase", "apply", "--base", "b", "--pr", "7", "--env", "production", "--gate", "up", "--forge", "github", "--on", "fly", "--profile", "prod"],
    ["ci", "run", "apply", "--chant", "npx --no-install plywood", "--in-place", "--base", "b", "--pr", "7", "--head", "h", "--apply-before-merge", "--phase", "record", "--env", "production", "--gate", "up", "--forge", "github"],
  ];
  const { io } = stageIo(project(yml("github", "")));
  for (const argv of lines) expect(await main(argv, io)).toBe(0);
  expect(seen).toEqual(lines);
});
