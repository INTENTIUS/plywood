/**
 * plywood against chant's product contract (`@intentius/chant/product/contract`,
 * chant#5708): how plywood stands on each capability, and the adapter the
 * conformance suite runs plywood through (test/conformance.test.ts). The CLI
 * does not import this module.
 *
 * A capability is supported, refused with the reason, or a gap naming the
 * issue that tracks it. A gap whose check starts to pass fails the suite, so
 * the entry goes with the change that closes it. For a choice that waits on a
 * ruling the suite holds plywood to today's value.
 *
 * `render` runs `plywood init` and `plywood ci` in a repository with one
 * project and two stacks. Job names and files are read from what they write.
 * The statuses follow from the commands the jobs run, and a job's credential
 * from the role its block names.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { jobBlocks } from "@intentius/chant/ci-own-jobs";
import { productStatusContext, resolveProductWords, type CiProductStage } from "@intentius/chant/ci-product";
import { supported, type JobIdentity, type ProductCliResult, type ProductDeclaration, type ProductScenario, type RenderedProduct, type Support } from "@intentius/chant/product/contract";
import { configSupport } from "@intentius/chant/product/conformance";
import type { ForgeKind } from "./chant-product";
import { DEFAULT_APPLY_WHEN } from "./config/apply";
import { DEFAULT_APPROVAL, DEFAULT_GATE, quorumOf, RULES_DEFAULT_APPROVAL } from "./config/approval";
import { DEFAULT_KEY_ENV } from "./config/agents";
import { DEFAULT_DRIFT_RESPONSE } from "./config/drift";
import { plywoodSchema } from "./config/index";
import { DEFAULT_LOCKS_WHEN } from "./config/locks";
import { main } from "./cli";
import { EXIT } from "./exit-codes";
import { GUARD } from "./guard";
import { PROMOTE_APPROVALS } from "./config/stage";
import { CHANT_RESPOND_DEFAULTS } from "./stages";
import { COMMENT_WORDS } from "./words";

const SRC = dirname(fileURLToPath(import.meta.url));
const ISSUE = (n: number): string => `INTENTIUS/plywood#${n}`;
const gap = (n: number, ...ids: string[]): Record<string, Support> => Object.fromEntries(ids.map((id) => [id, { gap: ISSUE(n) }]));

const NO_WAVE_STATUS = `${ISSUE(195)}: the merge's wave jobs post no plywood/up status`;
/** chant puts a workspace member's name in front of its jobs in GitLab's one file. */
const MEMBER_JOBS = `${ISSUE(197)}: the job's name starts with the member's, such as shop-plan`;

/** plywood's words with every comment command a plywood pipeline answers. */
const WORDS = { ...COMMENT_WORDS, commands: { ...COMMENT_WORDS.commands, agent: "agent" as const } };

const SUPPORT: Readonly<Record<string, Support>> = {
  ...supported(
    "stage.plan", "stage.drift", "stage.apply on-merge", "stage.apply before-merge", "stage.apply release", "stage.release plans", "stage.release targets",
    "stage.approval coverage", "stage.approval source with rules", "stage.drift issue per", "stage.wave order",
  ),
  // A merge applies in the wave jobs, which post no status under the stage's word; an update before merge posts plywood/up.
  "stage.apply": { supported: true, except: { github: NO_WAVE_STATUS, forgejo: NO_WAVE_STATUS } },
  ...gap(195, "status.apply"),
  // The pull request workflow has a check job only with `evidence`.
  ...gap(194, "stage.check"),
  ...supported(
    "command.init", "command.init --forge", "command.init --gate", "command.init --dry-run", "command.init --no-bucket-check",
    "command.config check", "command.config identities", "command.config identities narrow",
    "command.forge check", "command.forge check --forge", "command.forge check --repo", "command.forge check --require-clouds",
    "command.approve", "command.approve --plan",
    "command.override", "command.override --rule", "command.override --reason",
    "command.reject", "command.reject --plan", "command.reject --reason",
    "command.pause", "command.pause --reason", "command.resume", "command.resume --reason",
    "command.promote", "command.promote --to", "command.promote --release", "command.promote --from", "command.promote --allow-skip", "command.promote --urgent", "command.promote --reason",
    "command.rollback", "command.rollback --release", "command.action",
    "command.estate", "command.estate bucket",
    "command.view", "command.view --export", "command.view --port", "command.view --no-open",
    "command.mcp", "command.mcp --propose", "command.notify relay",
    "command.control init", "command.control init --forge", "command.control put", "command.control put settings",
    "command.control import", "command.control retire", "command.control list", "command.control reconcile", "command.control reconcile write",
    "command.plan", "command.apply", "command.apply --wave", "command.drift", "command.check", "command.check --base", "command.write ci",
    "command.import", "command.state export", "command.state export --out", "command.state unlock", "command.query", "command.audit", "command.guard",
  ),
  ...gap(197, "command.config check --config", "command.config identities --config", "command.forge check --default-branch", "command.approve ephemeral"),

  ...configSupport("plywood"),
  // plywood delivers by release under `promotion`, and the contract records `merge` as every product's default.
  ...gap(192, "config.apply.when"),
  ...supported("config.control token", "config.identity roles", "config.audit log", "config.review agent", "config.review instructions", "config.lookup"),
  ...gap(197, "config.image base"),
  // Hooks per environment, and an approver who is or is not counted by the change's authorship.
  ...gap(194, "config.environments.<name>.hooks.<when>", "config.approval_rules.<rule>.not_author"),
  ...gap(195, "config.telemetry.trace_url", "config.notify.relay_name"),
  ...supported("config.release.first"),
  // A canary stage belongs to release-based delivery.
  ...gap(192, "config.environments.<name>.canary"),
  "config.forges": { refused: "one repository has one forge, which `forge` names or the origin remote settles" },

  ...supported(
    "verb.noun", "verb.approve line", "verb.override line", "verb.reject line",
    "verb.comment plan", "verb.comment apply", "verb.comment lock", "verb.comment unlock", "verb.comment agent", "verb.comment action", "verb.comment reject", "verb.wave label",
  ),
  ...gap(194, "verb.comment commit"),

  ...supported("forge.github", "forge.gitlab", "forge.forgejo"),
  ...supported("artifact.github workflow", "artifact.forgejo workflow", "artifact.gitlab pipeline", "artifact.stage graph", "artifact.agent guard"),
  ...supported("exit.table", "exit.help", "exit.usage", "exit.no arguments", "exit.drift", "exit.guard"),

  // The suite records no value for plywood's `json.status of 0` until the ruling, so it has nothing to find missing.
  ...supported("json.command", "json.error", "json.exit code", "json.ok", "json.status of 0"),
  ...gap(197, "json.schema", "json.status", "json.results"),

  "job.plan": { supported: true, except: { gitlab: MEMBER_JOBS } },
  "job.plan note": { supported: true, except: { gitlab: MEMBER_JOBS } },
  ...gap(197, "job.replan", "job.replan note"),
  ...supported("status.plan", "status.approval", "status.lock"),
  ...supported("credential.plan", "credential.plan note", "credential.drift"),
  // The preview, drift and update-before-merge jobs log in with the identity plywood.yml names. The wave and review stack jobs render no login.
  ...gap(14, "credential.apply", "credential.ephemeral"),
};

/** The choice of what one approval of a release covers (`promote.approval`), which waits on ruling 1a: plywood runs every value, and writes none until plywood.yml sets one. */
const APPROVAL_COVERAGE = "stage.approval coverage";

/** The roles the rendered pipelines name, by the stage that takes them. */
const PLAN_ROLE = "arn:aws:iam::111111111111:role/conformance-preview";
const APPLY_ROLE = "arn:aws:iam::111111111111:role/conformance-up";

/** One command line, run in process from `cwd`. */
async function run(argv: string[], cwd: string): Promise<ProductCliResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const was = process.cwd();
  process.chdir(cwd);
  try {
    const code = await main(argv, { out: (s) => stdout.push(s), err: (s) => stderr.push(s) });
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  } finally {
    process.chdir(was);
  }
}

/** A scenario's config in plywood.yml's spelling: the stage words, release-based delivery and what its approval covers, and the template stack a review stack is made from. */
function plywoodConfig(scenario: ProductScenario): Record<string, unknown> {
  const { locks, ephemeral, apply, ...rest } = structuredClone(scenario.config) as Record<string, Record<string, unknown> | undefined>;
  const word: Readonly<Record<string, string>> = WORDS.stages;
  const fromRelease = scenario.applyMode === "release";
  // Named in every scenario, since `promotion` alone delivers by release.
  const when = fromRelease ? "release" : "merge";
  const covers = fromRelease ? scenario.rulings[APPROVAL_COVERAGE] : undefined;
  return {
    forge: scenario.forge,
    stacks: { "shop/dev": {}, "shop/prod": {} },
    identity: { [word.plan!]: { aws: PLAN_ROLE }, [word.apply!]: { aws: APPLY_ROLE } },
    ...rest,
    apply: { when, ...apply },
    ...(covers !== undefined ? { promote: { approval: covers } } : {}),
    ...(locks ? { locks: { ...locks, ...(typeof locks.when === "string" ? { when: word[locks.when] ?? locks.when } : {}) } } : {}),
    ...(ephemeral ? { ephemeral: { template: "shop/dev", ...ephemeral } } : {}),
  };
}

/** The files under `root`, by their path from it. */
function filesUnder(root: string, dir = root): Record<string, string> {
  return Object.assign({}, ...readdirSync(dir).filter((f) => f !== ".git").map((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? filesUnder(root, path) : { [relative(root, path)]: readFileSync(path, "utf8") };
  })) as Record<string, string>;
}

/** The stage whose status each of chant's commands posts, as the generated jobs run them. */
const POSTS: ReadonlyArray<readonly [RegExp, CiProductStage]> = [
  [/ components pr-post /, "plan"],
  [/ ci run apply | components pr-apply /, "apply"],
  [/ --approval-status /, "approval"],
  [/ lock --from-report /, "lock"],
];

/** The cloud identity a job's block names. */
const identityOf = (block: string): JobIdentity => (block.includes(APPLY_ROLE) ? "apply" : block.includes(PLAN_ROLE) ? "plan" : "none");

async function render(forge: ForgeKind, scenario: ProductScenario): Promise<RenderedProduct> {
  const root = mkdtempSync(join(tmpdir(), "plywood-conformance-"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(root, `Pulumi.${stack}.yaml`), "config: {}\n");
  // JSON is YAML too.
  writeFileSync(join(root, "plywood.yml"), JSON.stringify(plywoodConfig(scenario)));
  for (const argv of [["init", "--yes", "--no-bucket-check"], ["ci"]]) {
    const r = await run(argv, root);
    if (r.code !== EXIT.done) throw new Error(`plywood ${argv.join(" ")} exits ${r.code}: ${r.stderr}`);
  }
  const files = filesUnder(root);
  const jobs = new Map(Object.entries(files).filter(([f]) => /^\.(github|forgejo)\/workflows\/|gitlab-ci\.yml$/.test(f)).flatMap(([, text]) => [...jobBlocks(text, forge)]));
  const words = resolveProductWords(WORDS);
  const all = [...jobs.values()].join("\n");
  const held = (name: RegExp): JobIdentity | undefined => {
    const block = [...jobs].find(([job]) => name.test(job))?.[1];
    return block === undefined ? undefined : identityOf(block);
  };
  const credentials = { plan: held(/(^|-)plan$/), "plan-note": held(/(^|-)plan-note$/), apply: held(/^wave-1/), drift: held(/drift/), ephemeral: held(/(^|-)env-up$/) };
  return {
    jobs: [...jobs.keys()],
    statuses: POSTS.filter(([line]) => line.test(all)).map(([, stage]) => productStatusContext(words, stage)),
    files,
    credentials: Object.fromEntries(Object.entries(credentials).filter(([, v]) => v !== undefined)),
  };
}

export const declaration: ProductDeclaration = {
  product: "plywood",
  words: WORDS,
  support: SUPPORT,
  configSchema: plywoodSchema(),
  defaults: () => ({
    gate: DEFAULT_GATE,
    approval: DEFAULT_APPROVAL,
    ...ruleDefaults(),
    "apply.when": DEFAULT_APPLY_WHEN,
    "apply.merge": "manual",
    "locks.when": DEFAULT_LOCKS_WHEN,
    "policy.engine": "conftest",
    ...Object.fromEntries(Object.entries(CHANT_RESPOND_DEFAULTS).map(([k, v]) => [`respond.${k}`, v])),
    "respond.drift": DEFAULT_DRIFT_RESPONSE,
    "ephemeral.ttl": "72h",
    "review.key_secret": DEFAULT_KEY_ENV,
    "review.timeout": 10,
    "agent.key_secret": DEFAULT_KEY_ENV,
    // Choices no key sets.
    "stage.approval source with rules": RULES_DEFAULT_APPROVAL,
    "stage.drift issue per": "target",
    "stage.wave order": "environment",
    "command.query": "sql",
    "command.audit": "reads",
    "config.review instructions": ".chant/review.md",
    "config.lookup": "repository",
    "artifact.agent guard": ".claude/settings.json",
    "exit.drift": EXIT.drift,
    "exit.guard": GUARD.rules.wrapperExit,
  }),
  choices: { [APPROVAL_COVERAGE]: PROMOTE_APPROVALS },
  cli: (argv, { cwd }) => run(argv, cwd),
  render: (forge, scenario) => render(forge as ForgeKind, scenario),
  manifests: [join(SRC, "../../../package.json"), join(SRC, "../package.json")],
  sourceDir: SRC,
};

/** What an approval rule asks for when plywood.yml gives it nothing else. */
function ruleDefaults(): Record<string, unknown> {
  const [rule] = quorumOf({ "*": {} });
  const { count, notAuthor } = rule as { count?: number; notAuthor?: boolean };
  return { "approval_rules.<rule>.count": count, "approval_rules.<rule>.not_author": notAuthor };
}
