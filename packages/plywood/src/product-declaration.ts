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
import { planIdentityJobName } from "@intentius/chant/ci-identity-handover";
import { jobBlocks } from "@intentius/chant/ci-own-jobs";
import { productStatusContext, resolveProductWords, type CiProductStage } from "@intentius/chant/ci-product";
import { supported, type JobIdentity, type ProductCliResult, type ProductDeclaration, type ProductScenario, type RenderedProduct, type Support } from "@intentius/chant/product/contract";
import { configSupport } from "@intentius/chant/product/conformance";
import type { ForgeKind } from "./chant-product";
import { applyWhenOf, MERGE_APPROVALS, mergeApprovalOf } from "./config/apply";
import { defaultReviewTtl, REVIEW_IDENTITIES } from "./config/review-stacks";
import { DEFAULT_APPROVAL, DEFAULT_GATE, quorumOf, RULES_DEFAULT_APPROVAL } from "./config/approval";
import { DEFAULT_KEY_ENV } from "./config/agents";
import { DEFAULT_DRIFT_RESPONSE } from "./config/drift";
import { plywoodSchema } from "./config/index";
import { defaultLocksWhen } from "./config/locks";
import { templatesOf } from "./config/packages";
import { NEW_REPLAN_JOB } from "./config/replan-job";
import { main } from "./cli";
import { jsonObject } from "./envelope";
import { EXIT } from "./exit-codes";
import { GUARD } from "./guard";
import { DEFAULT_PROMOTE_APPROVAL, PROMOTE_APPROVALS } from "./config/stage";
import { CHANT_RESPOND_DEFAULTS } from "./stages";
import { COMMENT_WORDS, COMMIT_COMMAND } from "./words";

const SRC = dirname(fileURLToPath(import.meta.url));
const ISSUE = (n: number): string => `INTENTIUS/plywood#${n}`;
const gap = (n: number, ...ids: string[]): Record<string, Support> => Object.fromEntries(ids.map((id) => [id, { gap: ISSUE(n) }]));

/** chant puts a workspace member's name in front of its jobs in GitLab's one file. */
const MEMBER_JOBS = `${ISSUE(197)}: the job's name starts with the member's, such as shop-plan`;

/** plywood's words with every comment command a plywood pipeline answers. */
const WORDS = { ...COMMENT_WORDS, commands: { ...COMMENT_WORDS.commands, agent: "agent" as const, ...COMMIT_COMMAND } };

const SUPPORT: Readonly<Record<string, Support>> = {
  ...supported(
    "stage.check", "stage.plan", "stage.apply", "stage.drift", "stage.apply on-merge", "stage.apply before-merge", "stage.apply release", "stage.apply on a runtime", "stage.apply before-merge on a runtime", "stage.promote on a runtime", "stage.release plans", "stage.release targets",
    "stage.approval coverage", "stage.merge approval coverage", "stage.approval source with rules", "stage.drift issue per", "stage.wave order",
  ),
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
    "command.import", "command.state export", "command.state export --out", "command.state unlock", "command.guard", "command.guard install",
    "command.query", "command.query --where", "command.query --since", "command.query --at", "command.query --sql", "command.query --config",
    "command.audit", "command.audit --since", "command.audit --where", "command.audit record", "command.audit record --check", "command.audit record --bucket",
  ),
  ...supported("command.config check --config", "command.config identities --config", "command.forge check --default-branch", "command.approve ephemeral"),

  ...supported("command.forge check --config", "command.config identities --default-branch"),
  ...supported("command.publish", "command.publish --dry-run", "command.packages", "command.packages --registry",
    "command.packages deprecate", "command.packages deprecate --reason", "command.packages deprecate --use",
    "command.packages yank", "command.packages yank --reason", "command.packages yank --use", "command.packages restore",
    "command.packages consumers", "command.packages consumers --check", "config.packages publish"),
  ...supported("config.packages attest", "config.packages require"),
  ...supported("command.templates", "command.templates --registry", "command.templates apps", "command.templates apps --template",
    "command.request", "command.request --name", "command.request --app", "command.request --version", "command.request --input", "command.request --dry-run"),
  ...supported("command.rollout", "command.rollout --from", "command.rollout write"),
  // Terraform's own: Pulumi has no counterpart for these to configure.
  "command.rollout --provider": { refused: "a Pulumi provider is a package the program's own lock file pins, so a package rollout moves it; Terraform locks providers in a file apart from its modules" },
  "command.registry edge": { refused: "Pulumi installs components from npm, PyPI, a Go proxy or git, whose servers check the token; the module registry protocol is Terraform's" },
  "command.image recipe": { refused: "a Pulumi image carries provider plugins with `pulumi plugin install`; a provider mirror is Terraform's" },
  "config.registry protocol": { refused: "Pulumi installs components from npm, PyPI, a Go proxy or git; the module registry protocol is Terraform's" },
  "config.provider mirror": { refused: "Pulumi reads provider plugins from its own plugin directory; a provider mirror is Terraform's" },
  "config.unit versions": { refused: "`pulumi` pins the CLI by stack; a unit that names its own binary's release is Terragrunt's" },

  ...configSupport("plywood"),
  ...supported("config.identity roles", "config.review instructions", "config.lookup"),
  // A canary stage belongs to release-based delivery.
  ...gap(192, "config.environments.<name>.canary"),
  "config.forges": { refused: "one repository has one forge, which `forge` names or the origin remote settles" },

  ...supported(
    "verb.noun", "verb.approve line", "verb.override line", "verb.reject line",
    "verb.comment plan", "verb.comment apply", "verb.comment lock", "verb.comment unlock", "verb.comment agent", "verb.comment commit", "verb.comment action", "verb.comment reject", "verb.wave label",
  ),

  ...supported("forge.github", "forge.gitlab", "forge.forgejo"),
  ...supported("artifact.github workflow", "artifact.forgejo workflow", "artifact.gitlab pipeline", "artifact.stage graph", "artifact.agent guard"),
  ...supported("exit.table", "exit.help", "exit.usage", "exit.no arguments", "exit.drift", "exit.guard"),

  ...supported("json.command", "json.schema", "json.status", "json.results", "json.error", "json.exit code", "json.ok", "json.status of 0"),

  "job.plan": { supported: true, except: { gitlab: MEMBER_JOBS } },
  "job.plan note": { supported: true, except: { gitlab: MEMBER_JOBS } },
  ...supported("job.replan", "job.replan note"),
  ...supported("status.plan", "status.apply", "status.approval", "status.lock"),
  ...supported("credential.plan", "credential.plan note", "credential.apply", "credential.plan before merge", "credential.drift", "credential.ephemeral"),
};

/**
 * What one approval of a promotion covers (`promote.approval`), of a merged
 * pull request (`apply.approval`), and when a review stack's job takes the up
 * identity (`ephemeral.identity`). plywood runs every value of each.
 */
const APPROVAL_COVERAGE = "stage.approval coverage";
const MERGE_COVERAGE = "stage.merge approval coverage";
const EPHEMERAL = "credential.ephemeral";

/** The roles the rendered pipelines name, by the stage that takes them. */
const PLAN_ROLE = "arn:aws:iam::111111111111:role/conformance-preview";
const APPLY_ROLE = "arn:aws:iam::111111111111:role/conformance-up";

/** The review stacks' roles, their own, each named after its stage's. */
const REVIEW_ROLE = (role: string): string => `${role}-review`;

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

/** A scenario's config in plywood.yml's spelling: the stage words, what a promotion's approval covers, and the template stack a review stack is made from. `promotion` alone delivers by release, as it does in plywood.yml. */
function plywoodConfig(scenario: ProductScenario): Record<string, unknown> {
  const { locks, ephemeral, ...rest } = structuredClone(scenario.config) as Record<string, Record<string, unknown> | undefined>;
  const word: Readonly<Record<string, string>> = WORDS.stages;
  const covers = scenario.applyMode === "release" ? scenario.rulings[APPROVAL_COVERAGE] : undefined;
  const merge = scenario.rulings[MERGE_COVERAGE];
  const identity = scenario.rulings[EPHEMERAL];
  const roles = { [word.plan!]: { aws: PLAN_ROLE }, [word.apply!]: { aws: APPLY_ROLE } };
  return {
    forge: scenario.forge,
    stacks: { "shop/dev": {}, "shop/prod": {} },
    // As plywood init writes it for a new repository.
    replan_job: NEW_REPLAN_JOB,
    // A review stack's jobs log in only where a rule names `pr-*` in its environments.
    identity: { ...roles, ...(ephemeral ? { stacks: { "shop/*": { [word.plan!]: { aws: REVIEW_ROLE(PLAN_ROLE) }, [word.apply!]: { aws: REVIEW_ROLE(APPLY_ROLE) }, environments: ["pr-*"] } } } : {}) },
    ...rest,
    ...(merge !== undefined ? { apply: { ...rest.apply, when: "merge", approval: merge } } : {}),
    ...(scenario.host !== undefined ? { apply: { ...rest.apply, runtime: { on: scenario.host } } } : {}),
    ...(covers !== undefined ? { promote: { approval: covers } } : {}),
    ...(locks ? { locks: { ...locks, ...(typeof locks.when === "string" ? { when: word[locks.when] ?? locks.when } : {}) } } : {}),
    ...(ephemeral ? { ephemeral: { template: "shop/dev", ...ephemeral, ...(identity !== undefined ? { identity } : {}) } } : {}),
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
  [/ --apply-status plywood\/up\b| components pr-apply /, "apply"],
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
  const jobs = new Map(Object.entries(files).filter(([f]) => /^\.(github|forgejo)\/workflows\/|gitlab-ci\.yml$|^\.gitlab\/plywood\.yml$/.test(f)).flatMap(([, text]) => [...jobBlocks(text, forge)]));
  const words = resolveProductWords(WORDS);
  const all = [...jobs.values()].join("\n");
  const held = (name: RegExp): JobIdentity | undefined => {
    const found = [...jobs].find(([job]) => name.test(job));
    // On Forgejo a job before the one that runs the change trades for its identity.
    return found && identityOf(jobs.get(planIdentityJobName(found[0])) ?? found[1]);
  };
  // On a runtime the wave's first job decides it, with the preview identity, and the job after it starts the machine that updates.
  // Before a merge one job updates, or starts the machine, after the job that previews with the preview identity.
  const applies = scenario.applyMode === "before-merge" ? /(^|-)apply$/ : scenario.host === undefined ? /^wave-1/ : /^(promote-[^-]+-)?wave-1-.*-share-1$/;
  // One job makes the review stack, or one plans it with the preview identity and the next updates it with the up identity.
  const planned = held(/(^|-)env-plan$/);
  const made = held(/(^|-)env-up$/);
  const ephemeral = planned === undefined ? made : planned === "plan" && made === "apply" ? "plan-then-apply" : made;
  // On GitLab the preview before the update runs the merge request's code in that request's own pipeline, in a job of its own.
  const credentials = { plan: held(/(?<!env-)\bplan$/), "plan-note": held(/(^|-)plan-note$/), apply: held(applies), "before-merge-plan": held(/(^|-)apply-plan-run$/) ?? held(/(^|-)apply-plan$/), drift: held(/drift/), ephemeral };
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
  defaults: (config) => ({
    gate: DEFAULT_GATE,
    approval: DEFAULT_APPROVAL,
    ...ruleDefaults(),
    "apply.when": applyWhenOf(config),
    "apply.merge": "manual",
    "promote.approval": DEFAULT_PROMOTE_APPROVAL,
    "locks.when": defaultLocksWhen(),
    "policy.engine": "conftest",
    ...Object.fromEntries(Object.entries(CHANT_RESPOND_DEFAULTS).map(([k, v]) => [`respond.${k}`, v])),
    "respond.drift": DEFAULT_DRIFT_RESPONSE,
    "respond.commit": false,
    "ephemeral.ttl": defaultReviewTtl(),
    "review.key_secret": DEFAULT_KEY_ENV,
    "review.timeout": 10,
    "agent.key_secret": DEFAULT_KEY_ENV,
    "templates.apps": templatesOf(config).apps,
    "templates.require": templatesOf(config).require,
    // Choices no key of the vocabulary sets.
    [MERGE_COVERAGE]: mergeApprovalOf(config),
    "json.status of 0": jsonObject("check", EXIT.done).status,
    "stage.approval source with rules": RULES_DEFAULT_APPROVAL,
    "stage.drift issue per": "target",
    "stage.wave order": "environment",
    "command.query": "table",
    "command.audit": "reads",
    "command.audit record": "writes",
    "config.review instructions": ".chant/review.md",
    "config.lookup": "repository",
    "artifact.agent guard": ".claude/settings.json",
    "exit.drift": EXIT.drift,
    "exit.guard": GUARD.rules.wrapperExit,
  }),
  choices: { [APPROVAL_COVERAGE]: PROMOTE_APPROVALS, [MERGE_COVERAGE]: MERGE_APPROVALS, [EPHEMERAL]: REVIEW_IDENTITIES },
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
