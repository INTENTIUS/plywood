/**
 * The check and preview stages, and the workflow that runs them, on chant's
 * product pipeline (chant#4550). Every stage is chant's, run in process with
 * plywood's words (`runChantInProcess`, ruling C), so the statuses read
 * `plywood/preview/<stack>`, the note reads in stacks and previews, and an
 * exit code is chant's (chant#4553), passed through unchanged.
 *
 *   plywood check     plywood.yml, then chant's check stage: the
 *                     `ci.hooks.check` hooks at the base commit (chant#4556)
 *   plywood preview   chant's `components pr-plan` over the stacks the change
 *                     reaches, through the pulumi-up capability (chant#4541);
 *                     with --forge it posts the note and the statuses
 *   plywood ci        the workflow: productPipelineJobs checks the words
 *                     against the jobs, and chant's generator writes the file
 *                     with plywood's bin in every line; under promotion,
 *                     .chant/pipeline.ts and the pipeline's workflows
 *                     (src/pipeline-jobs.ts), and with --check, whether the
 *                     committed .chant/pipeline.ts is current
 *   plywood components|ci <sub>|run|lock|unlock ...
 *                     chant's own verbs, for the lines the generated jobs run
 *
 * Nothing here runs pulumi, plunge or git: chant does.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readDeclarationText, withDeclarationHooks } from "@intentius/chant/components/product-hooks";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { CiResponses, ControlTarget } from "@intentius/chant/product/api";
import { chantProduct, type ChantProduct, type ForgeKind, type ProductPipelineJobs, type ProductPipelineOptions } from "./chant-product";
import { toChantSettings, type ChantWaveSummary } from "./chant-config";
import { approvalOf, wavesApprovalOf } from "./config/approval";
import { configCheck } from "./config-check";
import { deliveryChange } from "./delivery";
import { replanJobChange, replanJobOf } from "./config/replan-job";
import { APPLY_REQUIRES, applyRequiresOf, applyRuntimeOf, applyWhenOf, mergeApprovalOf, unmatchedStacksProblem, withMergeApproval } from "./config/apply";
import { checkConfig, findConfig, loadConfig, type RawConfig } from "./config/index";
import { planEnvironment, promotionOf } from "./config/promotion";
import { locksOf, previewLocksRefused } from "./config/locks";
import { reviewExposure, reviewIdentityOf } from "./config/review-stacks";
import { hasActions } from "./config/stacks";
import type { ExitTable } from "./exit-codes";
import { otherForgeRefused, pickForge } from "./forge";
import { mergeRequestTokenLine, secretScopesLine } from "./merge-request-jobs";
import { sayBeforeWriting } from "./moved-defaults";
import { sealedGateProblem } from "./sealed-gate";
import { checkoutReads } from "./sharing";
import { rememberFiles } from "./written-files";
import { workflowHeader } from "./generated-files";
import { requiredStatus, rootMember, ruleChange } from "./required-check";
import { chantPipelineOptions, type ChantEngineOptions } from "./images";
import { componentName } from "./init/render";
import { committedWorkflow, repositoryPipeline, withWrittenWaves, WORKFLOW_FILE, writeWorkflow, type RepositoryPipeline, type WorkflowOptions } from "./init/workflow";
import { unwrapWavesSpec, wavesEngine, writeWaveJobs } from "./waves-workflow";
import { writeDriftJobs } from "./drift";
import { requireRefuses } from "./package-trust";
import { waveMovedLine } from "./refusals";
import { writeReviewJobs } from "./agents";
import { AGENT_OP, chantAgentOptions, writeAgentJobs } from "./agent-jobs";
import { agentOf, modelKeysOptions } from "./config/agents";
import { plywoodCommits, writeCommitJobs } from "./commit-jobs";
import { commentAllowFor } from "./config/comment-allow";
import { commitOf } from "./config/drift";
import { applyFailedFacts, writeTriggerAgentJobs } from "./agent-triggers";
import { beforeMergeRuntime, dropOtherJobsSecrets, prLoopJobOptions, recordPlansLogin, wavesRuntimeOf, withJobSettings, type PrLoopJobOptions } from "./jobs";
import { AGENT_WORDS, BIN, COMMENT_WORDS, COMMIT_NOTE_WORDS, COMMIT_WORDS, NOTE_SCHEDULE, NOTE_WORDS, OP_NAME, PR_GATE, PRODUCT, PRODUCT_WORDS, wordsForJobs, type ChantCommand, type ProductWordsInput } from "./words";
import { jsonLine } from "./envelope";

export interface StageIo {
  out: (s: string) => void;
  err: (s: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/**
 * chant's verbs the generated jobs run through plywood's bin, `query` and
 * `ledger` for reading the ledger (plywood#20), and `audit-log` for chant's
 * audit-log reads (chant#4632: `audit-log unrecorded` lists the cloud writes
 * no recorded update made). `ci` is chant's only with a subcommand, such as
 * `ci check-job`, the apply-job guard (chant#4624). `pipeline`, `release`
 * and `stage` are the pipeline's (plywood#156): the wave jobs read their
 * stage's spec with `pipeline spec --stage`, the first stage cuts the release
 * with `release cut`, and `reject` turns down a release at a stage's gate.
 * `agent` is chant's agent job (`agent prepare`, `agent run`), which the
 * alert, failure and schedule agents' workflows run (plywood#169), and
 * `commit` its commit job (`commit prepare`, `run` and `land`), with
 * respond.commit.
 */
export const CHANT_PASSTHROUGH = ["components", "run", "lock", "unlock", "query", "ledger", "audit-log", "pipeline", "release", "stage", "reject", "agent", "commit"] as const;

/** Flags whose next argument is a value, for splitting a command line. */
const VALUED = new Set(["--base", "--pr", "--forge", "--env", "--output", "-o", "--stack", "--file", "--head", "--gate", "--branch", "--report-url", "--target", "--member", "--parallelism"]);

/** One flag's value, and the arguments without the flag. */
export function takeFlag(args: string[], flag: string): { value?: string; rest: string[]; missing: boolean } {
  const at = args.indexOf(flag);
  if (at < 0) return { rest: args, missing: false };
  const value = args[at + 1];
  if (value === undefined || value.startsWith("--")) return { rest: args, missing: true };
  return { value, rest: [...args.slice(0, at), ...args.slice(at + 2)], missing: false };
}

/** Positional arguments: those that are neither a flag nor a flag's value. */
export function positionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("-")) {
      if (VALUED.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** Runs `run` with chant's product pipeline; `what`, `table` and `io` name the caller. */
export async function withChant(_what: string, _table: ExitTable, _io: StageIo, run: (chant: ChantProduct) => Promise<number>): Promise<number> {
  return run(await chantProduct());
}

/** A chant verb a generated job runs through the bin: passed to chant unchanged, with plywood's words. */
export function passthrough(argv: string[], table: ExitTable, io: StageIo): Promise<number> {
  if (argv[0] === "run" && argv[1] === "wave") return runWave(argv, table, io);
  // chant#5354: the comment jobs record `/plywood reject` under words that map it, and the agent's jobs read `/plywood agent` again.
  const forComments = argv[0] !== "components" ? undefined : argv[1] === "pr-comment" ? COMMENT_WORDS : argv[1] === "pr-notes" ? (argv.includes("--commit-job") ? COMMIT_NOTE_WORDS : NOTE_WORDS) : undefined;
  const words = argv[0] === "agent" ? AGENT_WORDS : argv[0] === "commit" ? COMMIT_WORDS : (forComments ?? PRODUCT_WORDS);
  return withChant(`${PRODUCT} ${argv[0]}`, table, io, (chant) => chant.runChantInProcess(argv, argv[0] === "components" ? deliveryWords(io.cwd, words) : words));
}

/**
 * `words` as the preview note says them: with `apply.when: release` at `cwd`
 * a merge updates nothing, and chant's `release` apply mode says so in place
 * of the waves a merge runs. On merge it says which waves an approval covers
 * (`apply.approval`). A repository with no readable plywood.yml keeps the
 * words as they are.
 */
function deliveryWords(cwd: string, words: ProductWordsInput): ProductWordsInput {
  const path = findConfig(cwd);
  if (!path) return words;
  try {
    const { doc } = loadConfig(path);
    return applyWhenOf(doc) === "release" ? { ...words, applyMode: "release" } : withMergeApproval(words, doc);
  } catch {
    return words;
  }
}

/**
 * `plywood run wave`: chant's op-wave job, passed through unchanged. Exit 4
 * is the one code plywood explains. With the waves spec's
 * `approvals.preview` it means the merged wave would apply plans its pull
 * request did not preview (or no preview was recorded), so nothing was
 * applied. chant has printed why, and the `approve` line that would let the
 * plans through; plywood reads that line from what chant wrote to stderr and
 * repeats it under its own message.
 */
async function runWave(argv: string[], table: ExitTable, io: StageIo): Promise<number> {
  const seen: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    seen.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
    return (write as (...a: unknown[]) => boolean).call(process.stderr, chunk, ...rest);
  }) as typeof process.stderr.write;
  let code: number;
  try {
    code = await withChant(`${PRODUCT} run wave`, table, io, (chant) => chant.runChantInProcess(argv, PRODUCT_WORDS));
  } finally {
    process.stderr.write = write;
  }
  if (code === table.moved) io.err(`${PRODUCT}: ${waveMovedLine(seen.join(""))}`);
  return code;
}


/**
 * `plywood check [--base <rev>] [<target>...] [--file <plywood.yml>] [--json]`.
 * plywood.yml first, then chant's check stage (`chant ci check`), which runs
 * the `ci.hooks.check` hooks the declaration at base names: the user's own
 * tools, such as a linter or pre-commit. A hook that fails exits with
 * chant's code. --base defaults to $BASE_SHA, as in a generated job.
 */
export async function check(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const file = takeFlag(args, "--file");
  if (file.missing) return usage("--file takes a path", table, io);
  const base = takeFlag(file.rest, "--base");
  if (base.missing) return usage("--base takes a commit", table, io);
  const r = configCheck(io.cwd, file.value, await checkoutReads(io.cwd, file.value));
  if (!r.ok) {
    for (const line of r.lines) io.err(line);
    return table.failed;
  }
  if (!json) for (const line of r.lines) io.err(line);
  // plywood#156: chant's findings on the waves' approval rules (chant#5349), in chant's words: a refusal fails the check.
  const quorum = await quorumFindings(io.cwd);
  for (const line of quorum.warnings) io.err(`${PRODUCT} check: warning: ${line}`);
  if (quorum.refusals.length) {
    for (const line of quorum.refusals) io.err(`${PRODUCT} check: ${line}`);
    return table.failed;
  }
  const at = base.value ?? io.env.BASE_SHA;
  if (!at) return usage("check needs --base <rev>, the commit the change is measured from (or BASE_SHA); the hooks are read there, so a change cannot remove its own check", table, io);
  if (await requireRefuses({ cwd: io.cwd, ...(file.value ? { file: resolve(io.cwd, file.value) } : {}), base: at, env: io.env }, "check", io.err)) return table.failed;
  const targets = positionals(base.rest);
  const output = takeFlag(base.rest, "--output");
  const argv = ["ci", "check", "--base", at, ...targets, ...(output.value ? ["--output", output.value] : []), ...(json ? ["--json"] : [])];
  return withChant(`${PRODUCT} check's hooks`, table, io, (chant) => chant.runChantInProcess(argv, PRODUCT_WORDS));
}

/**
 * chant's findings on the waves spec's approval rules (chant#5349): a rule
 * no approver can meet, and a count plain approval lines can meet. chant
 * refuses the first when it builds the waves once its release turns the
 * refusal on, and warns until then; plywood prints what chant says.
 */
export async function quorumFindings(cwd: string): Promise<{ warnings: string[]; refusals: string[] }> {
  let spec: OpWavesSpec | undefined;
  try {
    spec = readWavesSpec(cwd);
  } catch {
    return { warnings: [], refusals: [] };
  }
  if (!Array.isArray(spec?.waves)) return { warnings: [], refusals: [] };
  const op = await import("@intentius/chant/op");
  return op.opWavesQuorumFindings(spec, await op.opWavesProofSourcesAt(cwd));
}

/**
 * `plywood preview [<stack>] [--stack <stack>] [--base <rev>] [--pr <n>]
 * [--forge github|gitlab|forgejo] [--env <env>] [--no-status] [--json]`.
 * chant's `components pr-plan` with plywood's words: it previews the stacks
 * the change reaches and the ones that depend on them, writes the report
 * and the grouped note, and with --forge posts the note and one status per
 * stack (`plywood/preview/<stack>`). A stack narrows it to that workspace
 * member. --base and --pr default to $BASE_SHA and $PR_NUMBER.
 */
export async function preview(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  // --target <urn> goes to pr-plan as it is (chant#4620), repeatable.
  const targeted = args.includes("--target");
  // --refresh and --target-dependents go to pr-plan as they are (chant#4627).
  if (args.includes("--target-dependents") && !targeted) return usage("--target-dependents widens a --target preview to the resources that depend on the targets; give a --target", table, io);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--target" && (args[i + 1] === undefined || args[i + 1]!.startsWith("-"))) return usage("--target takes a resource's URN", table, io);
  }
  const stackFlag = takeFlag(args, "--stack");
  if (stackFlag.missing) return usage("--stack takes a stack name", table, io);
  const base = takeFlag(stackFlag.rest, "--base");
  const pr = takeFlag(base.rest, "--pr");
  if (base.missing || pr.missing) return usage(`${base.missing ? "--base" : "--pr"} takes a value`, table, io);
  const named = positionals(pr.rest);
  if (named.length > 1 || (named.length === 1 && stackFlag.value)) return usage("preview takes one stack", table, io);
  const stack = stackFlag.value ?? named[0];
  const at = base.value ?? io.env.BASE_SHA;
  const number = pr.value ?? io.env.PR_NUMBER;
  if (!at) return usage("preview needs --base <rev>, the target branch's commit (or BASE_SHA)", table, io);
  if (!number) return usage("preview needs --pr <n>, the pull request its approval is recorded under (or PR_NUMBER)", table, io);
  if (await requireRefuses({ cwd: io.cwd, base: at, env: io.env }, "preview", io.err)) return table.failed;
  // A --target value is an address, never the stack: keep it out of the positionals.
  const targetValues = new Set(pr.rest.filter((_, i) => pr.rest[i - 1] === "--target"));
  const rest = pr.rest.filter((a) => a !== stack || targetValues.has(a));
  const gate = rest.includes("--gate") ? [] : ["--gate", PR_GATE];
  // Under plywood.yml's promotion the preview plans the first environment's stacks, as the merge updates them.
  const env = rest.includes("--env") ? [] : planEnvArgv(io.cwd);
  const argv = ["components", "pr-plan", "--base", at, "--pr", number, ...gate, ...env, ...(stack ? ["--member", stack] : []), ...rest, ...(json ? ["--json"] : [])];
  return withChant(`${PRODUCT} preview`, table, io, async (chant) => {
    return chant.runChantInProcess(argv, deliveryWords(io.cwd, PRODUCT_WORDS));
  });
}

/** `--env <first of promotion>` when the plywood.yml at `cwd` sets promotion; none otherwise, so chant's default stands. */
function planEnvArgv(cwd: string): string[] {
  const path = findConfig(cwd);
  if (!path) return [];
  try {
    const first = promotionOf(loadConfig(path).doc)?.[0];
    return first ? ["--env", first] : [];
  } catch {
    return [];
  }
}

export { WORKFLOW_FILE };

/** The waves spec the merge applies, `.chant/op-waves/pulumi-up.spec.json`, or a stage's (`plywood-<stage>`), when the repository has one. */
export function readWavesSpec(cwd: string, name: string = OP_NAME): OpWavesSpec | undefined {
  const file = join(cwd, ".chant/op-waves", `${name}.spec.json`);
  return existsSync(file) ? (unwrapWavesSpec(JSON.parse(readFileSync(file, "utf8"))) as OpWavesSpec) : undefined;
}

/** What the pipeline has jobs for, from plywood.yml and the forge. */
export function pipelineShape(doc: RawConfig, forge: ForgeKind, waves: unknown): { jobs: ChantCommand[]; applyBeforeMerge: boolean; fromRelease?: true; waves: boolean; locks?: "plan" } {
  const when = applyWhenOf(doc);
  const applyBeforeMerge = when === "pull-request";
  // GitLab has no jobs that take locks at the preview, and `plywood ci` refuses the key there (previewLocksRefused).
  const locks = forge !== "gitlab" && locksOf(doc).when === "preview" ? ("plan" as const) : undefined;
  // An update before merge applies the pull request's preview in its own jobs, so nothing applies on merge.
  // From a release (plywood#192) a merge records its preview, and plywood promote runs the waves.
  const onMerge = when === "merge" && waves !== undefined;
  const jobs: ChantCommand[] = ["plan"];
  if (applyBeforeMerge || onMerge) jobs.push("apply");
  if (locks) jobs.push("lock", "unlock");
  return { jobs, applyBeforeMerge, ...(when === "release" ? { fromRelease: true as const } : {}), waves: onMerge, ...(locks ? { locks } : {}) };
}

/**
 * `plywood ci [--forge github|gitlab|forgejo] [--env <env>] [--output <file>]
 * [--dry-run] [--json]`: the pull request workflow. productPipelineJobs
 * (chant#4550) checks plywood's words against the jobs the pipeline has
 * and names them; chant's product plan generator writes the file
 * (chant#5709), with `plywood preview` as the plan job's command, so
 * every line runs `npx --no-install plywood` and answers `/plywood`
 * comments. --dry-run prints the jobs and writes nothing.
 */
export async function ci(args: string[], json: boolean, table: ExitTable, given: StageIo): Promise<number> {
  /** The last line on stderr: why a run failed, for its JSON object. */
  let reason = "";
  const io: StageIo = {
    ...given,
    err: (s) => {
      reason = s.trim() || reason;
      given.err(s);
    },
  };
  const forgeFlag = takeFlag(args, "--forge");
  const envFlag = takeFlag(forgeFlag.rest, "--env");
  const outFlag = takeFlag(envFlag.rest, "--output");
  if (forgeFlag.missing || envFlag.missing || outFlag.missing) return usage("--forge, --env and --output each take a value", table, io);
  const extra = outFlag.rest.filter((a) => a !== "--dry-run" && a !== "--check");
  if (extra.length) return usage(`ci does not take ${extra.join(" ")}`, table, io);
  const dryRun = outFlag.rest.includes("--dry-run");
  // plywood#156: --check compares .chant/pipeline.ts with what plywood.yml writes, and writes nothing.
  const checkOnly = outFlag.rest.includes("--check");

  const path = findConfig(io.cwd);
  if (!path) return usage(`no plywood.yml in ${io.cwd} or above it; run '${PRODUCT} init' first`, table, io);
  const config = loadConfig(path);
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) {
    for (const p of errors) io.err(`${path}: ${p.key} ${p.message}`);
    return table.failed;
  }
  const picked = pickForge(io.cwd, config.doc, forgeFlag.value);
  if ("error" in picked) return usage(picked.error, table, io);
  const forge = picked.kind;
  io.err(`${PRODUCT} ci: forge ${forge} (${picked.because})`);
  const beside = otherForgeRefused(io.cwd, forge);
  if (beside) return usage(beside, table, io);
  const refused = previewLocksRefused(config.doc, forge) ?? sealedGateProblem(io.cwd, config.doc);
  if (refused) {
    io.err(`${path}: ${refused.key} ${refused.message}`);
    if (refused.severity === "error") return table.failed;
  }
  // The stacks init finds count too: a glob that matches none would leave its stacks on the forge's runner unsaid.
  const runtime = applyRuntimeOf(config.doc);
  if (runtime?.stacks) {
    const { repositoryStacks } = await import("./pipeline-jobs");
    const none = unmatchedStacksProblem(runtime, (await repositoryStacks(io.cwd, config.doc, toChantSettings(config))).map((s) => s.key));
    if (none) {
      io.err(`${path}: apply.runtime.stacks ${none}`);
      return table.failed;
    }
  }
  const env = envFlag.value ?? planEnvironment(config.doc);
  const first = promotionOf(config.doc)?.[0];
  if (first !== undefined && env !== first) return usage(`--env ${env}: the pull request jobs plan in ${first}, the first environment of promotion, and a promote carries the release on; leave --env out`, table, io);
  const output = outFlag.value ?? WORKFLOW_FILE[forge];
  // chant's defaults that moved for what plywood.yml leaves out, and the trust the up jobs' tokens need, said before any file changes with them.
  const { moved, notices } = checkOnly ? { moved: [], notices: [] } : await sayBeforeWriting(config, { root: io.cwd, forge, env: io.env }, io.err);

  return withChant(`${PRODUCT} ci`, table, io, async (chant) => {
    let waves: OpWavesSpec | undefined;
    try {
      waves = readWavesSpec(io.cwd);
    } catch (e) {
      return usage(`.chant/op-waves/${OP_NAME}.spec.json: ${(e as Error).message}`, table, io);
    }
    // A spec an earlier plywood wrote names the pull request's approval on each wave, which chant keeps.
    if (waves !== undefined && mergeApprovalOf(config.doc) === "per-wave" && waves.waves.some((w) => w.approval === "pull-request")) {
      waves = perWaveApproval(waves, wavesApprovalOf(config.doc));
      if (applyWhenOf(config.doc) === "merge" && !moved.some((m) => m.key === "apply.approval")) io.err(`${PRODUCT} ci: each wave waits for an approval of its own plan now, and the committed waves took the pull request's; set apply.approval: pull-request to keep that`);
    }
    // plywood#36: the waves run the ci.hooks the pull request jobs run, before and after the preview and the update.
    try {
      waves = withDeclarationHooks(waves, readDeclarationText(io.cwd), io.cwd, STACK_NAMES);
    } catch (e) {
      io.err(`${PRODUCT}: ci.hooks: ${(e as Error).message}`);
      return table.failed;
    }
    // plywood#29: env, pass, parallelism and environments on the waves, and on the pull request jobs with chant#4625.
    // plywood#14: and the up identity each update job logs in with; under promotion src/pipeline-jobs.ts gives each stage its own.
    const { pipeline, ci } = toChantSettings(config);
    const waveIdentity = ci.identity && first === undefined ? { cloud: ci.identity.cloud, env } : undefined;
    if (waves !== undefined) {
      try {
        waves = withJobSettings(waves, pipeline.jobs, forge, waveIdentity, wavesRuntimeOf(config.doc, ci.identity?.cloud));
      } catch (e) {
        io.err(`${PRODUCT}: ${(e as Error).message}`);
        return table.failed;
      }
    }
    // plywood#28: with a control repo, the note job reads its records for the cross-stack edges (chant#4619).
    const { noteControlTarget } = await import("./control");
    const noteControl = await noteControlTarget(config.doc, io.cwd);
    let plan: WorkflowPlan;
    try {
      // plywood#48: the image and engine install lines plywood.yml gives, as plywood init passes them.
      plan = workflowPlan(chant, config.doc, forge, env, waves, {
        engine: chantPipelineOptions(pipeline),
        repository: await repositoryPipeline(io.cwd, forge, env, repositoryUses(config.doc, pipeline.image)),
        ...(noteControl ? { control: noteControl } : {}),
      });
    } catch (e) {
      io.err(`${PRODUCT}: ${(e as Error).message}`);
      return table.failed;
    }
    const { jobs } = plan;
    for (const note of plan.notes) io.err(`${PRODUCT}: ${note}`);
    if (forge === "gitlab") for (const line of [mergeRequestTokenLine(config.doc), secretScopesLine(config.doc)]) io.err(`${PRODUCT} ci: ${line}`);
    // The control repo (plywood#18): the waves spec takes plywood.yml's control, and chant's generator adds the job
    // that tells the control repo how the waves ended (chant#4617).
    const { wavesWithControl } = await import("./control");
    const controlled = await wavesWithControl(io.cwd, config.doc, jobs);
    if ("error" in controlled) {
      io.err(`${PRODUCT}: control: ${controlled.error}`);
      return table.failed;
    }
    const waveJobs = controlled.waves;
    // plywood#156: under promotion, .chant/pipeline.ts from plywood.yml, and chant's pipeline workflows in place of the waves workflow.
    const promoted = promotionOf(config.doc) !== undefined;
    let pipelineJobs: ((check: boolean) => Promise<number>) | undefined;
    if (promoted) {
      if (!waveJobs) {
        io.err(`${PRODUCT} ci: promotion is set and there is no .chant/op-waves/${OP_NAME}.spec.json to build the stages' waves from; run '${PRODUCT} init' first`);
        return table.failed;
      }
      const { pipelineSource, repositoryStacks, writePipelineJobs } = await import("./pipeline-jobs");
      const settings = toChantSettings(config);
      const input = {
        doc: config.doc,
        settings,
        forge,
        spec: waveJobs.spec,
        words: plan.words,
        ...mergeJobsOf(plan),
        ...recordJobOf(plan, forge),
        env,
        ...(controlled.control ? { control: controlled.control } : {}),
        check: true,
        stacks: await repositoryStacks(io.cwd, config.doc, settings),
      };
      // Read before any file is written: the committed waves may be from before plywood.yml had this promotion.
      const source = await pipelineSource(input);
      if ("problems" in source) {
        for (const p of source.problems) io.err(`${PRODUCT} ci: ${p}`);
        io.err(`${PRODUCT} ci: nothing was written; the stages are built from .chant/op-waves/${OP_NAME}.spec.json, so where plywood.yml changed since, run '${PRODUCT} init' to write them again`);
        return table.failed;
      }
      pipelineJobs = (check) => writePipelineJobs(chant, { ...input, check }, table, io);
    }
    // plywood#192: the files written here may deliver otherwise than the committed ones, which is read before any is written.
    const change = deliveryChange(io.cwd, config.doc);
    const committed = committedWorkflow(io.cwd, forge, output);
    const renamed = replanJobChange(committed, config.doc, forge);
    const member = rootMember(io.cwd);
    const rule = ruleChange(committed, config.doc, member);
    for (const line of [...(change?.lines ?? []), ...(renamed?.lines ?? []), ...(rule ? [rule] : [])]) io.err(`${PRODUCT} ci: ${line}`);
    if (checkOnly) {
      if (!pipelineJobs) {
        io.err(`${PRODUCT} ci --check: plywood.yml sets no promotion, so there is no .chant/pipeline.ts to check`);
        if (json) io.out(jsonLine("ci", table.done, { check: true, promotion: false }));
        return table.done;
      }
      const code = await pipelineJobs(true);
      if (json) io.out(jsonLine("ci", code, { check: true, promotion: true, ...(code === table.done ? {} : { error: reason }) }));
      return code;
    }
    const summary = {
      forge,
      env,
      output,
      plan: jobs.productPlan![0]!.command,
      post: jobs.productPlan![0]!.post.command,
      ...(jobs.record ? { record: jobs.record.run.command } : {}),
      // One job for each part: the check, the preview, the gate, the update and its record.
      ...(jobs.applyBeforeMerge ? { applyBeforeMerge: Object.fromEntries((jobs.applyBeforeMerge.phases ?? []).map((p) => [p.jobName, p.command])) } : {}),
      comments: jobs.comments,
      ...(jobs.waves && !jobs.record ? { waves: { specFile: jobs.waves.specFile, jobs: jobs.waves.jobs.map((j) => j.command.join(" ")) } } : {}),
      ...(controlled.repo !== undefined ? { control: controlled.repo } : {}),
      ...(change ? { delivery: { from: change.from, to: change.to } } : {}),
      notices,
      ...(moved.length ? { moved } : {}),
      ...(rule ? { requiredStatus: requiredStatus(config.doc, member) } : {}),
      ...(renamed ? { jobNames: { from: renamed.from, to: renamed.to } } : {}),
      ...(jobs.action ? { action: { command: jobs.action.command, comment: jobs.action.comment, inputs: jobs.action.inputs } } : {}),
    };
    if (json && dryRun) io.out(jsonLine("ci", table.done, { dryRun, ...summary }));
    else if (!json) {
      io.err(`${PRODUCT} ci: ${forge} workflow at ${output}, env ${env}`);
      io.err(`  preview   ${summary.plan}`);
      io.err(`  note      ${summary.post}`);
      if (summary.record) io.err(`  record    ${summary.record}`);
      for (const [job, command] of Object.entries(summary.applyBeforeMerge ?? {})) io.err(`  up        ${command} (${job})`);
      if (jobs.productPlan![0]!.noteControl) io.err(`  note      reads the control repo's records first, for the cross-stack edges`);
      for (const [command, line] of Object.entries(jobs.comments)) io.err(`  comment   ${line} (${command})`);
      for (const job of summary.waves?.jobs ?? []) io.err(`  wave      ${job}`);
      const stale = jobs.stale ?? jobs.waves?.pipeline.staleNotes;
      if (stale) io.err(`  stale     ${stale.command} (on each push to the target branch)`);
      if (jobs.action) io.err(`  action    ${jobs.action.command} (${jobs.action.comment} <stack> <name>, or a dispatch with inputs ${jobs.action.inputs.member} and ${jobs.action.inputs.action})`);
    }
    if (!json && controlled.repo !== undefined) io.err(`  control   after ${applyWhenOf(config.doc) === "release" ? "the first environment's promote" : "the last wave"}, tells ${controlled.repo} how the waves ended`);
    if (dryRun) return table.done;
    /** The workflow files beside the pull request's. */
    const others = async (): Promise<number> => {
      const wavesCode = pipelineJobs
        ? await pipelineJobs(false)
        : waveJobs
          ? await writeWaveJobs(chant, forge, waveJobs, plan.words, table, io, { ...wavesEngine(pipeline), ...mergeJobsOf(plan), ...noteScheduleOf(plan), ...recordPlansLogin(waveIdentity, waveJobs.spec) })
          : table.done;
      if (wavesCode !== table.done) return wavesCode;
      // The scheduled drift jobs, when plywood.yml sets drift.schedule (plywood#8).
      const driftCode = await writeDriftJobs(chant, forge, config.doc, plan.words, table, io, env);
      if (driftCode !== table.done) return driftCode;
      // The review agent's jobs, when plywood.yml sets review (plywood#19).
      const reviewCode = await writeReviewJobs(chant, forge, config.doc, plan.words, table, io);
      if (reviewCode !== table.done) return reviewCode;
      // The agent's jobs, when plywood.yml sets agent.comment (plywood#19, chant#4616).
      const agentCode = await writeAgentJobs(chant, forge, env, config.doc, plan.words, table, io);
      if (agentCode !== table.done) return agentCode;
      // The commit jobs, when plywood.yml sets respond.commit (plywood#194).
      const commitCode = await writeCommitJobs(chant, forge, env, config.doc, plan.words, table, io);
      if (commitCode !== table.done) return commitCode;
      // The agents a production alert, a failed update and a schedule start, when plywood.yml sets them (plywood#157, chant#5329, chant#5357).
      const triggerCode = await writeTriggerAgentJobs(chant, forge, config.doc, plan.words, table, io);
      if (triggerCode !== table.done) return triggerCode;
      // The request job when plywood.yml sets templates, and the rollout job when it sets rollouts.schedule (plywood#40, plywood#34).
      await (await import("./delivery-jobs")).writeDeliveryJobs(forge, config.doc, io);
      return table.done;
    };
    let fields: object = {};
    const pullRequest = async (): Promise<number> => {
      const written = await writeWorkflow({ root: io.cwd, forge, env, output, options: withWrittenWaves(plan.options, waveJobs?.spec) });
      const code = written.status === "failed" ? table.failed : table.done;
      if (!json && written.kept.length) io.err(`  kept your own: ${written.kept.join(", ")}`);
      if (written.root?.notice) io.err(written.root.notice);
      fields = { status: written.status, kept: written.kept, ...(written.root ? { root: written.root } : {}) };
      if (code !== table.done) io.err(`${PRODUCT} ci: chant's generator wrote no ${output}, and any file there before is as it was: ${written.error}`);
      return code;
    };
    // GitLab's root file admits the pipelines of the files it includes, so it is written after them.
    const steps = forge === "gitlab" ? [others, pullRequest] : [pullRequest, others];
    const restore = rememberFiles(io.cwd, [output]);
    const undo = (): void => {
      if (restore()) io.err(`${PRODUCT} ci: the run failed, so every file is as it was before it`);
    };
    try {
      for (const step of steps) {
        const code = await step();
        if (code !== table.done) {
          const error = reason || `a generator exited ${code}`;
          undo();
          if (json) io.out(jsonLine("ci", code, { error, notices }));
          return code;
        }
      }
    } catch (e) {
      undo();
      throw e;
    }
    // Printed once every file is written, so the object speaks for all of them.
    if (json) io.out(jsonLine("ci", table.done, { dryRun, ...summary, ...fields }));
    return table.done;
  });
}

/** `spec` with each wave that took the pull request's approval on `approval`, or on chant's default, the ledger. */
function perWaveApproval(spec: OpWavesSpec, approval: ReturnType<typeof wavesApprovalOf>): OpWavesSpec {
  const { approvals, ...rest } = spec;
  const { pullRequest: _gate, ...kept } = approvals ?? {};
  return {
    ...rest,
    ...(Object.keys(kept).length ? { approvals: kept } : {}),
    waves: spec.waves.map((w) => {
      if (w.approval !== "pull-request") return w;
      const { approval: _pullRequest, ...wave } = w;
      return approval ? { ...wave, approval } : wave;
    }),
  };
}

/** How chant matches a hook's `targets` against a wave's stacks: by the component's name, `shop-dev` for `shop/dev`. */
export const STACK_NAMES = Object.freeze({ nameOf: (stack: string): string => componentName({ key: stack }) });

/** What a workflow is generated from: the jobs chant names for the words, and the options its generator takes. */
export interface WorkflowPlan {
  jobs: ProductPipelineJobs;
  /** The words for every job, the waves' included. */
  words: ProductWordsInput;
  /** chant's product plan generator's options for the pull request workflow. */
  options: WorkflowOptions;
  /** What plywood ci says about the jobs plywood.yml asks for, one line each. */
  notes: string[];
}

/** The settings of plywood.yml that decide what the repository's declaration is read for. */
export function repositoryUses(doc: RawConfig, image: string | undefined): NonNullable<Parameters<typeof repositoryPipeline>[3]> {
  return { applyBeforeMerge: applyWhenOf(doc) === "pull-request", reviewStacks: doc.review_stacks !== undefined, ...(image ? { image } : {}) };
}

/**
 * The jobs beside the waves of a plan that runs them on merge: the stale marking, and the job after each wave that posts `plywood/up` on the merged commit (chant#4987).
 * With them, on GitLab, the model keys the wave jobs unset.
 */
export function mergeJobsOf(plan: Pick<WorkflowPlan, "jobs">): Pick<NonNullable<ProductPipelineJobs["waves"]>["pipeline"], "staleNotes" | "applyStatus" | "modelKeys"> {
  const { staleNotes, applyStatus, modelKeys } = plan.jobs.waves?.pipeline ?? {};
  return { ...(staleNotes ? { staleNotes } : {}), ...(applyStatus ? { applyStatus } : {}), ...(modelKeys ? { modelKeys } : {}) };
}

/** On GitLab, the note poll's schedule, which the waves' resume job leaves to the poll. */
export function noteScheduleOf(plan: Pick<WorkflowPlan, "jobs">): Pick<NonNullable<ProductPipelineJobs["waves"]>["pipeline"], "noteSchedule"> {
  const noteSchedule = plan.jobs.waves?.pipeline.noteSchedule;
  return noteSchedule ? { noteSchedule } : {};
}

/** The job that records a merge which updates nothing, as the pull request workflow on `forge` names it. */
export function recordJobOf(plan: Pick<WorkflowPlan, "jobs" | "options">, forge: ForgeKind): { recordJob?: string } {
  const name = plan.options.productPlan.recordOnMerge ? plan.jobs.record?.jobName : undefined;
  const { member } = plan.options;
  return name === undefined ? {} : { recordJob: forge === "gitlab" && member !== undefined ? `${member}-${name}` : name };
}

/**
 * The jobs and chant's generator options for plywood.yml on `forge`, shared
 * by `plywood ci` and `plywood init`. productPipelineJobs checks the words
 * against the jobs and throws when they disagree. `repository` is what
 * chant.workspace.json says (src/init/workflow.ts `repositoryPipeline`), and
 * `engine` the image and install lines (src/images.ts).
 */
export function workflowPlan(
  chant: ChantProduct,
  doc: RawConfig,
  forge: ForgeKind,
  env: string,
  waves: OpWavesSpec | undefined,
  opts: { control?: ControlTarget; engine?: ChantEngineOptions; repository?: RepositoryPipeline } = {},
): WorkflowPlan {
  const shape = pipelineShape(doc, forge, waves);
  const notes: string[] = [];
  const { pipeline, ci: declared } = toChantSettings({ doc });
  const runtime = beforeMergeRuntime(forge, doc, declared.identity?.cloud);
  const { member, reportUrl, options: repository } = opts.repository ?? { options: {} };
  // plywood#39: with actions declared, chant's action job answers /plywood action, and a dispatch or a GitLab pipeline with the stack and the action.
  const actionJob = hasActions(doc);
  // On GitLab the note poll starts the agent's jobs too, which src/agent-jobs.ts writes to a file of their own.
  const polled = forge === "gitlab" ? agentOf(doc) : undefined;
  const pollsAgent = polled?.comment === true;
  // And the commit job, which src/commit-jobs.ts writes.
  const pollsCommit = forge === "gitlab" && commitOf(doc);
  const jobsWanted: ChantCommand[] = [...shape.jobs, ...(actionJob ? ["action" as const] : []), ...(pollsAgent ? ["agent" as const] : []), ...(pollsCommit ? ["commit" as const] : [])];
  const words = withMergeApproval(wordsForJobs(jobsWanted), doc);
  const requires = shape.applyBeforeMerge ? requiredChecks(chant, doc) : undefined;
  const facts = shape.applyBeforeMerge ? applyFailedFacts(pipeline.agent) : undefined;
  const reviewStacks = doc.review_stacks !== undefined;
  const allow = commentAllowFor(doc, "preview", ...(pollsAgent ? ["agent" as const] : []), ...(pollsCommit ? ["commit" as const] : []));
  const options: WorkflowOptions = {
    words,
    ...repository,
    ...(member !== undefined ? { member } : {}),
    productPlan: {
      command: [
        BIN, "preview", "--output", "{output}", "--no-status", "--env", env,
        ...(member !== undefined ? ["--member", member] : []),
        ...(reportUrl !== undefined ? ["--report-url", JSON.stringify(reportUrl)] : []),
        "{flags}",
      ].join(" "),
      // chant#4620: `/plywood preview` previews the pull request again, with the flags the comment gives.
      replan: { flags: true },
      record: true,
      // A merge that updates nothing records its preview; with waves on merge the waves record.
      ...(!shape.applyBeforeMerge && !shape.waves ? { recordOnMerge: true } : {}),
      jobNames: previewJobNames(doc, forge, member),
      ...(member !== undefined ? { workflow: `chant-pr.${member}.${env}` } : {}),
      // plywood#51: Forgejo cancels an older run of the same workflow and branch. A group per pull request keeps that to
      // previews; an update of a review stack runs to its end.
      ...(forge === "forgejo" ? { concurrency: { cancelInProgress: !reviewStacks } } : {}),
    },
    header: workflowHeader(),
    ...(shape.waves ? { waves, applyStatus: true } : {}),
    ...(shape.locks ? { locks: shape.locks } : {}),
    // chant#4607, chant#4636, chant#5399: an update before merge asks apply.requires, merges after it under
    // apply.merge: auto, and records a failed update for agent.apply-failed, as a wave job does. It runs on apply.runtime's machine when set.
    ...(shape.applyBeforeMerge ? { applyBeforeMerge: true } : {}),
    ...(runtime ? { applyRuntime: runtime } : {}),
    ...(requires ? { applyRequires: requires } : {}),
    ...(shape.applyBeforeMerge && pipeline.applyMerge ? { applyMerge: pipeline.applyMerge } : {}),
    ...(facts ? { agentFacts: { triggers: ["apply-failed" as const], ...facts } } : {}),
    // Review stacks (plywood#15): chant's pr-env jobs, and when one of them takes the up identity.
    ...(reviewStacks ? { prEnvironment: true, prEnvironmentIdentity: reviewIdentityOf(doc) } : {}),
    // chant#4619: the note job reads the control repo's records.
    ...(opts.control !== undefined ? { control: { target: opts.control } } : {}),
    // plywood#29: runners, env, pass and parallelism on the pull request jobs, with chant#4625 (src/jobs.ts).
    ...prLoopJobOptions(pipeline.jobs, pipeline.runner),
    // chant#4628: the note names the target commit it was previewed against, and a push marks older notes stale.
    staleNotes: true,
    // chant#4629: the responses to a refused wave, a failed update and the description.
    ...respondOptions(pipeline, notes),
    ...(actionJob ? { actionJob: true } : {}),
    // comment_allow: who may preview again from a comment, checked before the job checks anything out. The note poll
    // answers /plywood agent as well, so it takes that list beside this one.
    ...(allow ? { commentAllow: allow } : {}),
    ...(pollsAgent ? { agent: { name: AGENT_OP, ...chantAgentOptions(polled, doc) } } : {}),
    ...(pollsCommit ? { commits: plywoodCommits(doc) } : {}),
    // chant#4785: GitLab starts no pipeline on a note, so a scheduled note-commands job answers the comments.
    ...(forge === "gitlab" ? { noteCommands: true, noteCommandsJob: { schedule: { ...NOTE_SCHEDULE } } } : {}),
    // chant#4870, #4869: plywood.yml evidence, the runner identity the plan and policy checks are signed with.
    // chant#4964: with evidence, the check job signs the check hooks and the ref gate job sets chant/ref-gate.
    ...(pipeline.evidence ? { evidence: pipeline.evidence, refGateStatus: true } : {}),
    // The check hooks run in a job of their own on every pull request; with evidence it signs each one that passed (chant#4964).
    checkJob: true,
    // GitLab hands a CI/CD variable to every job, so chant has each job that runs the merge request's code unset the model keys.
    ...modelKeysOptions(doc, forge),
    ...(opts.engine?.image ? { image: opts.engine.image } : {}),
    ...withDrops(repository.engineSetup, opts.engine?.beforeScript ?? [], dropOtherJobsSecrets(forge, doc, member !== undefined ? `${member}-` : "")),
  };
  const { image: _image, beforeScript: _lines, header: _header, ...asked } = options;
  // Under apply.when: release chant names the waves' spec for the pipeline, and no job of this workflow runs them.
  const jobs = chant.productPipelineJobs(forge, env, { ...asked, ...(shape.fromRelease && waves ? { waves, applyMode: "release" as const } : {}) });
  const exposed = reviewExposure(doc, forge);
  if (exposed) notes.push(exposed);
  return { jobs, words, options: promotionOf(doc) && shape.waves ? withoutWaves(options, jobsWanted) : options, notes };
}

/** The setup lines with `drops` in front of the first that runs: chant's image runs the engine's before the others, and an image of plywood.yml's own runs those alone. */
function withDrops(engineSetup: readonly string[] | undefined, beforeScript: readonly string[], drops: readonly string[]): Pick<WorkflowOptions, "engineSetup" | "beforeScript"> {
  if (engineSetup?.length) return { engineSetup: [...drops, ...engineSetup], ...(beforeScript.length ? { beforeScript: [...beforeScript] } : {}) };
  const lines = [...drops, ...beforeScript];
  return lines.length ? { beforeScript: lines } : {};
}

/**
 * The pull request workflow's options under promotion, where chant's pipeline
 * generator writes the merge's jobs from .chant/pipeline.ts, the stale marking
 * among them (`mergeWorkflow`, {@link mergeJobsOf}). With no waves of its own
 * the pull request workflow answers no `/plywood up`.
 */
function withoutWaves(options: WorkflowOptions, jobs: readonly ChantCommand[]): WorkflowOptions {
  const { waves: _waves, applyStatus: _status, ...rest } = options;
  return { ...rest, productPlan: { ...rest.productPlan, mergeWorkflow: true }, words: wordsForJobs(jobs.filter((j) => j !== "apply")) };
}

/**
 * The preview jobs' names, which a repository's branch protection may ask
 * for: `replan_job`'s and its note job's, and on GitLab, for a project at
 * the repository's root, each name after the member's.
 */
function previewJobNames(doc: RawConfig, forge: ForgeKind, member: string | undefined): NonNullable<NonNullable<ProductPipelineOptions["productPlan"]>["jobNames"]> {
  const name = replanJobOf(doc);
  const again = { replan: name, replanNote: `${name}-note` };
  if (forge !== "gitlab" || member === undefined) return again;
  return Object.fromEntries(Object.entries({ plan: "plan", note: "plan-note", ...again }).map(([job, name]) => [job, `${member}-${name}`]));
}

/** chant's responses at their defaults (`CI_RESPOND_DEFAULTS`), in chant's event order; `--respond` lists only the others. */
export const CHANT_RESPOND_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({ "wave-refused": "diff", "apply-failed": "triage", description: "off" });

/** What plywood ci says when the decide service is set and respond.description is not check. */
export const DECIDE_LEFT_OFF = "decide is set and respond.description is not check, so plywood leaves the decide service off the pull request jobs";

/**
 * chant's `respond`, `decide` and `waveSummary` for plywood.yml's respond
 * keys (chant#4629). chant refuses the decide service without the description
 * check, so plywood leaves it off then and says so, as its config check
 * warns.
 */
export function respondOptions(
  pipeline: { respond?: CiResponses; decide?: { backend: string; model: string }; waveSummary?: ChantWaveSummary },
  notes: string[],
): { respond?: CiResponses; decide?: { backend: string; model: string }; waveSummary?: ChantWaveSummary } {
  const r = pipeline.respond;
  if (pipeline.decide && r?.description !== "check") notes.push(DECIDE_LEFT_OFF);
  if (!r || Object.keys(r).length === 0) return {};
  const responses: CiResponses = { ...r };
  const decide = responses.description === "check" ? pipeline.decide : undefined;
  if (responses.description === "check" && !decide) {
    // chant refuses description=check without its service; plywood's config check makes this an error first.
    delete responses.description;
    notes.push("respond.description is check and decide names no backend and model, so the description check is left off");
  }
  return {
    respond: responses,
    ...(decide ? { decide: { ...decide } } : {}),
    // chant#5335: with `summary` a wave job after the merge carries the model's settings and key, and before a merge
    // `apply-model` does, apart from the job that runs the pull request's code. chant fills what is left out.
    ...(responses["wave-refused"] === "summary" ? { waveSummary: { ...(pipeline.waveSummary ?? {}) } } : {}),
  };
}

/** The checks an update before merge asks (chant#4607), when plywood.yml's apply.requires names fewer than chant's four, its default. */
function requiredChecks(chant: ChantProduct, doc: RawConfig): NonNullable<ProductPipelineOptions["applyRequires"]> | undefined {
  const listed = applyRequiresOf(doc);
  if (listed.length === APPLY_REQUIRES.length) return undefined;
  const parsed = chant.parseRequiresList(listed);
  return "checks" in parsed ? parsed.checks : undefined;
}

/** `--requires <list>` for `pr-apply --before-merge`, or nothing when all four checks are asked. */
export function requiresArgv(chant: ChantProduct, doc: RawConfig): string[] {
  const checks = requiredChecks(chant, doc);
  return checks ? ["--requires", checks.join(",")] : [];
}

/** `pr-apply --merge auto` and its token variable and method (chant#4636). */
export function applyMergeArgv(m: { tokenEnv: string; method?: string }): string[] {
  return ["--merge", "auto", "--merge-token-env", m.tokenEnv, ...(m.method ? ["--merge-method", m.method] : [])];
}

export function usage(message: string, table: ExitTable, io: StageIo): number {
  // A usage error is chant's `failed`, 1 (chant#4553 ruling C).
  io.err(`${PRODUCT}: ${message}`);
  return table.failed;
}
