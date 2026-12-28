/**
 * `plywood ci` under plywood.yml's `promotion` (plywood#156): writes
 * `.chant/pipeline.ts` from plywood.yml (src/pipeline.ts) and has chant's
 * pipeline generator write the first stage's waves workflow and the promote
 * workflow from the folded spec, in place of the waves workflow of
 * `.chant/op-waves/pulumi-up.spec.json`. The wave jobs read their stage's
 * spec with `plywood pipeline spec --stage <stage>`, which folds the file
 * at base, so the gates a merge reads are the committed file's.
 *
 * Every job of the pipeline, the first stage's waves and each promote,
 * recheck and agent job, runs in plywood's image with plywood.yml's engine
 * install lines (`image` and `beforeScript`, chant#5425), as the waves
 * workflow outside a pipeline does.
 *
 * Under `apply.when: release` a merge updates nothing, so chant writes the
 * promote workflow, with a job for the first stage as well, and the workflow
 * that cuts the release on a push (`plywood-release`; `release.cut: false`
 * writes none). Changing `apply.when` removes the workflow files the other
 * mode wrote.
 *
 * `plywood ci --check` runs chant's `checkPipelineFile` and changes nothing.
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { cloudIdentityGroups, IDENTITY_CLOUDS, ruleFor, type CloudIdentityDeclaration, type CloudIdentityRule } from "@intentius/chant/ci-identity";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { PipelineGenerateOptions } from "@intentius/chant/pipeline/generate";
import type { ChantProduct, ForgeKind } from "./chant-product";
import type { ChantSettings } from "./chant-config";
import { agentOf, modelKeysOptions } from "./config/agents";
import { applyWhenOf, mixedWaveProblem, runtimeCovers, sharedProfileProblem } from "./config/apply";
import { ciRiskOf } from "./config/stage";
import { isObject, type RawConfig } from "./config/types";
import type { ExitTable } from "./exit-codes";
import { chantPipelineOptions } from "./images";
import { detect } from "./init/detect";
import { stepInput, type InitStack } from "./init/render";
import { jobRuntimeOf, recordPlansLogin, withJobSettings } from "./jobs";
import { chantPipeline, PIPELINE_FILE, PIPELINE_NAME, PIPELINE_SOURCE, pipelineFile, stagesByEnv, stageWaves, withCanaryWave, type SpecWave } from "./pipeline";
import type { StageIo } from "./stages";
import { verifyFailedFacts } from "./agent-triggers";
import { rejectCommentWorkflow, REJECT_WORKFLOW } from "./reject-comment";
import { generatedFor, workflowHeader } from "./generated-files";
import { WAVES_OUTPUT_DIR } from "./waves-workflow";
import { BIN, NOTE_SCHEDULE, OP_NAME, PRODUCT, type ProductWordsInput } from "./words";

export interface PipelineJobsInput {
  doc: RawConfig;
  settings: ChantSettings;
  forge: ForgeKind;
  /** The waves spec, with the hooks and the job settings on it, as `plywood ci` hands the waves generator. */
  spec: OpWavesSpec;
  words: ProductWordsInput;
  /** The stale marking job of the pull request jobs, which the first stage's workflow runs on the merge's push (src/stages.ts `mergeJobsOf`). */
  staleNotes?: PipelineGenerateOptions["staleNotes"];
  /** The status each wave of the first stage's workflow posts on the merged commit, from the same place. */
  applyStatus?: PipelineGenerateOptions["applyStatus"];
  /** The pull request workflow's job that records a merge, whose check the release cut of `apply.when: release` reads on GitLab. */
  recordJob?: string;
  /** The waves spec's `control`, from src/control.ts `wavesControl`. */
  control?: OpWavesSpec["control"];
  /** `--check`: compare the committed file and write nothing. */
  check: boolean;
  /** The pull request workflow's environment (`--env`), which the reject comment job takes. Default the first stage. */
  env?: string;
  /** The stacks `plywood init` settles (src/init.ts `initStacks`), given by the caller. */
  stacks: readonly InitStack[];
}

/** Every stage's waves, with plywood.yml's job settings worked out for the stage's stacks. */
export async function pipelineWaves(i: Pick<PipelineJobsInput, "doc" | "settings" | "forge" | "spec" | "stacks">): Promise<{ waves: Record<string, SpecWave[]>; problems: string[] }> {
  const byKey = new Map(i.stacks.map((s) => [s.key, s]));
  const staged = stagesByEnv(i.doc, i.stacks, (key) => stepInput(byKey.get(key)!));
  if (staged.problems.length) return { waves: {}, problems: staged.problems };
  const first = withCanaryWave(i.spec.waves ?? [], i.doc);
  const { waves, problems } = await stageWaves(first, [...staged.byEnv.keys()], staged);
  const jobs = i.settings.pipeline.jobs;
  const cloud = i.settings.ci.identity?.cloud;
  const merges = applyWhenOf(i.doc) === "merge" ? staged.byEnv.keys().next().value : undefined;
  const runtime = jobRuntimeOf(i.doc, cloud);
  const shared = runtime && sharedProfileProblem(cloud, Object.fromEntries(Object.entries(waves).map(([env, w]) => [env, targetsOf(w)])), runtime);
  if (shared) return { waves, problems: [...problems, `apply.runtime.profile ${shared}`] };
  const mixed = runtime && Object.entries(waves).flatMap(([env, w]) => w.flatMap((x) => mixedWaveProblem(runtime, `${x.name} of ${env}`, targetsOf([x])) ?? []))[0];
  if (mixed) return { waves, problems: [...problems, `apply.runtime.stacks ${mixed}`] };
  for (const [env, w] of Object.entries(waves)) {
    const covered = runtime ? targetsOf(w).filter((stack) => runtimeCovers(runtime, stack)) : [];
    // plywood#14: a merge's waves log in one identity to a job, and so do a promote's on a runtime, so where the stage's stacks take several, or some update on the forge's runner beside a machine, each wave names its own.
    const each = covered.length > 0 && covered.length < targetsOf(w).length;
    const identity = cloud && (env === merges || covered.length > 0) && (each || !oneIdentity(cloud, env, targetsOf(w))) ? { cloud, env } : undefined;
    if (jobs || identity || runtime) waves[env] = withJobSettings({ ...i.spec, waves: w }, jobs, i.forge, identity, runtime).waves;
  }
  return { waves, problems };
}

const targetsOf = (waves: readonly SpecWave[]): string[] => waves.flatMap((w) => (w.runs ?? []).map((r) => r.target));

/** Whether `targets` all take the same identities in `env`, in every cloud. */
function oneIdentity(cloud: CloudIdentityDeclaration, env: string, targets: readonly string[]): boolean {
  return cloudIdentityGroups(cloud, env, undefined, targets).length <= 1;
}

/**
 * plywood.yml's identities as chant's pipeline generator resolves them, once
 * per stage and not per stack: each stage gets rules of its own. A stage
 * whose stacks all take one identity, a stack glob's included, gets that
 * one. A first stage updated on merge whose stacks take several gets none
 * here, since its waves name theirs ({@link pipelineWaves}). A promote on the
 * forge's runner runs a stage in one job, so a stage with several keeps every
 * rule that covers it and is named in `several`. A promote with a wave on
 * `apply.runtime` has a job for each wave, which names its own up identity,
 * so the stage's rules give the preview identities alone.
 */
export function stageIdentities(cloud: CloudIdentityDeclaration, waves: Record<string, SpecWave[]>, merged?: string): { cloud: CloudIdentityDeclaration; several: string[] } {
  const hosted = (env: string): boolean => waves[env]!.some((w) => w.runtime !== undefined);
  const several = Object.keys(waves).filter((env) => env !== merged && !hosted(env) && !oneIdentity(cloud, env, targetsOf(waves[env]!)));
  const out: Record<string, unknown> = {};
  for (const c of IDENTITY_CLOUDS) {
    const own = cloud[c];
    if (!own) continue;
    const rules = Object.entries(waves).flatMap(([env, w]): CloudIdentityRule[] => {
      const targets = targetsOf(w);
      const up = (r: CloudIdentityRule): CloudIdentityRule["apply"] => (env !== merged && hosted(env) ? r.plan : r.apply);
      if (!oneIdentity(cloud, env, targets)) return env === merged ? [] : own.rules.filter((r) => ruleFor([{ ...r, targets: undefined }], env) !== undefined).map((r) => ({ ...r, environments: [env], apply: up(r) }));
      const rule = targets.length ? ruleFor(own.rules, env, undefined, targets[0]!) : undefined;
      return rule ? [{ environments: [env], plan: rule.plan, apply: up(rule) }] : [];
    });
    if (rules.length) out[c] = { ...own, rules };
  }
  return { cloud: out as CloudIdentityDeclaration, several };
}

/** The stacks for `plywood ci`: the ones `plywood init` finds in the repository with plywood.yml's settings. */
export async function repositoryStacks(cwd: string, doc: RawConfig, settings: ChantSettings): Promise<InitStack[]> {
  const { initStacks } = await import("./init");
  return initStacks(detect(cwd), doc, settings.members);
}

/** The stages' waves and `.chant/pipeline.ts` for plywood.yml and the committed waves spec, or why there are none. Writes nothing. */
export async function pipelineSource(i: PipelineJobsInput): Promise<{ waves: Record<string, SpecWave[]>; file: Awaited<ReturnType<typeof pipelineFile>> } | { problems: string[] }> {
  const { waves, problems } = await pipelineWaves(i);
  if (problems.length) return { problems: problems.map((p) => `promotion: ${p}`) };
  try {
    return { waves, file: await pipelineFile({ doc: i.doc, waves, spec: i.spec, ...(i.control ? { control: i.control } : {}) }) };
  } catch (e) {
    return { problems: [`${PIPELINE_SOURCE.config}: ${(e as Error).message}`] };
  }
}

/**
 * Write (or with `check`, compare) `.chant/pipeline.ts` and the pipeline's
 * workflows. Returns chant's exit code.
 */
export async function writePipelineJobs(chant: ChantProduct, i: PipelineJobsInput, table: ExitTable, io: StageIo): Promise<number> {
  const source = await pipelineSource(i);
  if ("problems" in source) {
    for (const p of source.problems) io.err(`${PRODUCT} ci: ${p}`);
    return table.failed;
  }
  const { waves, file } = source;
  const helpers = await chantPipeline();
  if (i.check) {
    const r = helpers.checkPipelineFile(io.cwd, file.text, { command: PIPELINE_SOURCE.command });
    if (r.status === "current") {
      io.err(`${PRODUCT} ci --check: ${r.file} is what plywood.yml writes`);
      return table.done;
    }
    io.err(`${PRODUCT} ci --check: ${r.message}`);
    if (r.status === "stale") for (const line of r.diff) io.err(`  ${line}`);
    return table.failed;
  }
  if (helpers.writePipelineFile(io.cwd, file.text)) io.err(`${PRODUCT} ci: wrote ${PIPELINE_FILE} from plywood.yml's promotion and stage keys; commit it with the workflow`);
  return generatePipelineJobs(chant, file.declaration, waves, i, table, io);
}

/**
 * chant's pipeline generator's options from plywood.yml, apart from the
 * cloud identities and the config sets read from the repository: plywood's
 * bin and words, the runner identity, plywood's image (its plunge image
 * under plunge) and the engine install lines for the wave jobs and every
 * promote job (chant#5425), the failed-verify facts for
 * agent.verify-failed, and on GitHub, where the merge's waves cut the
 * release, `commandToken`. The cut reads the commit's checks, and chant
 * gives the wave jobs the read scopes that takes (actions, checks and
 * statuses) unless a wave names a forge token of its own, as plywood's do for
 * `approvals.preview` (src/chant-next.ts). An empty `commandToken` asks for
 * those scopes and adds no other. Forgejo has no scopes to ask for.
 */
export function pipelineGenerateOptions(i: Pick<PipelineJobsInput, "doc" | "settings" | "words"> & { forge?: ForgeKind }): PipelineGenerateOptions {
  const facts = verifyFailedFacts(agentOf(i.doc));
  const evidence = i.settings.pipeline.evidence;
  const engine = chantPipelineOptions(i.settings.pipeline);
  const cutsOnMerge = applyWhenOf(i.doc) === "merge" && !(isObject(i.doc.release) && i.doc.release.cut === false);
  return {
    bin: BIN,
    words: i.words,
    ...(i.forge === "github" && cutsOnMerge ? { commandToken: {} } : {}),
    ...(evidence ? { evidence } : {}),
    ...(engine.image ? { image: engine.image } : {}),
    ...(engine.beforeScript?.length ? { beforeScript: engine.beforeScript } : {}),
    ...(facts ? { agentFacts: { triggers: ["verify-failed"], ...facts } } : {}),
    // The review answers risk.questions, so a promote and a recheck held on risk read it from the pull request, with the job's own token (CHANT_FORGE_TOKEN on GitLab).
    ...(ciRiskOf(i.doc)?.questions ? { promoteReviewRead: {} } : {}),
    // The note poll's schedule starts no recheck and no control dispatch.
    ...(i.forge === "gitlab" ? { noteSchedule: { ...NOTE_SCHEDULE } } : {}),
    ...modelKeysOptions(i.doc, i.forge),
  };
}

/** chant's pipeline generator, in process with plywood's words and bin, and the workflows it returns written under the forge's directory. */
async function generatePipelineJobs(chant: ChantProduct, declaration: unknown, waves: Record<string, SpecWave[]>, i:PipelineJobsInput, table: ExitTable, io: StageIo): Promise<number> {
  const { asPipelineSpec, pipelineStageSpecFile, stageWavesSpec } = await chantPipeline();
  const { generatePipeline } = await import("@intentius/chant/pipeline/generate");
  const { withProductWords } = await import("@intentius/chant/ci-product-words");
  const { GENERATED_MARKER } = await import("@intentius/chant/discovery/files");
  const { declaredCloudIdentityDeclaration, declaredEnvironmentSets } = await import("@intentius/chant/workspace/ci-cloud-identity");
  const [declared, environmentSets] = await Promise.all([declaredCloudIdentityDeclaration(io.cwd), declaredEnvironmentSets(io.cwd)]);
  const spec = asPipelineSpec(structuredClone(declaration));
  const fromRelease = spec.promote?.first === true;
  const { cloud: identity, several } = declared ? stageIdentities(declared, waves, fromRelease ? undefined : spec.stages[0]!.name) : { cloud: undefined, several: [] };
  for (const env of several) io.err(`${PRODUCT} ci: the stacks of ${env} take several up identities, and its promote is one job that holds them all; give ${env} one pair with identity.stacks and environments`);
  const options: PipelineGenerateOptions = {
    ...pipelineGenerateOptions(i),
    // GitLab's cut is in the merge's own pipeline, so it names the job there that it counts; chant refuses this elsewhere.
    ...(fromRelease && i.forge === "gitlab" && i.recordJob ? { releaseCut: { ownRunJobs: [i.recordJob] } } : {}),
    ...(i.staleNotes ? { staleNotes: i.staleNotes } : {}),
    ...(i.applyStatus ? { applyStatus: i.applyStatus } : {}),
    ...(identity ? { identity } : {}),
    // The first stage's pull request job that records the plans. From a release there is none.
    ...(declared && !fromRelease ? recordPlansLogin({ cloud: declared, env: spec.stages[0]!.name }, { waves: waves[spec.stages[0]!.name] ?? [] }) : {}),
    ...(environmentSets ? { environmentSets } : {}),
  };
  // chant names each promote's forge environment after the words in force, `plywood-apply`.
  const result = await withProductWords(i.words, () => generatePipeline(asPipelineSpec(structuredClone(declaration)), i.forge, options));
  if (!result.success) {
    io.err(`${PRODUCT} ci: chant's pipeline generator: ${result.error ?? "it wrote nothing"}`);
    return table.failed;
  }
  const outDir = WAVES_OUTPUT_DIR[i.forge];
  const written = new Set<string>();
  const write = (name: string, yaml: string, said: string): void => {
    written.add(name);
    const path = join(outDir, name);
    if (writeText(join(io.cwd, path), [...workflowHeader(), yaml].join("\n"))) io.err(`${PRODUCT} ci: ${said} at ${path.replace(/^\.\//, "")}`);
  };
  const remove = (files: readonly string[], why: string): void => {
    for (const at of files) {
      unlinkSync(at);
      io.err(`${PRODUCT} ci: removed ${relative(io.cwd, at)}, ${why}`);
    }
  };
  /** The files of `names` under the forge's directory that an earlier run generated and this one did not. */
  const generated = (...names: string[]): string[] => names.filter((n) => !written.has(n)).map((n) => join(io.cwd, outDir, n)).filter((at) => existsSync(at) && readFileSync(at, "utf8").includes(GENERATED_MARKER));
  for (const f of result.files ?? []) write(f.name, f.yaml, "pipeline workflow");

  const first = spec.stages[0]!.name;
  const extension = i.forge === "gitlab" ? ".gitlab-ci.yml" : ".yml";
  // chant writes the release cut's workflow only under promote.first and release.cut, so one an earlier run wrote goes.
  remove(generated(`${PIPELINE_NAME}-release${extension}`), fromRelease ? "since release.cut is false" : `since the ${first} stage's last wave cuts the release`);

  if (!fromRelease && spec.defaults?.resume === undefined) remove(generated(`${PRODUCT}-${first}-resume${extension}`), "since plywood.yml sets no apply.resume");

  const stageSpec = stageSpecFile(spec, first, { pipelineStageSpecFile, stageWavesSpec });
  if (fromRelease) {
    remove(generated(...["", "-plans", "-resume"].map((part) => `${PRODUCT}-${first}${part}${extension}`)), `since ${PRODUCT} promote updates ${first} from a release`);
    remove([join(io.cwd, stageSpec.path)].filter((at) => existsSync(at) && !ignored(io.cwd, STAGE_SPEC_FILES)), `which ${PRODUCT} promote writes for itself`);
  } else if (writeText(join(io.cwd, stageSpec.path), stageSpec.text)) {
    io.err(`${PRODUCT} ci: wrote ${stageSpec.path}, the ${first} stage's waves its pull request plans job reads; commit it with the workflow`);
  }
  if (ignoreWaveWorkDirs(io.cwd)) io.err(`${PRODUCT} ci: added ${WAVE_WORK_DIRS} to .gitignore, so ${fromRelease ? "a release cut after a promote" : `the release cut after the ${first} stage's last wave`} reads a clean tree; commit it with the workflow`);
  if (ignoreLine(io.cwd, STAGE_SPEC_FILES, fromRelease)) io.err(`${PRODUCT} ci: ${fromRelease ? "added" : "removed"} ${STAGE_SPEC_FILES} ${fromRelease ? "to" : "from"} .gitignore, ${fromRelease ? "the stage specs a promote writes for its waves" : `since the ${first} stage's pull request plans job reads its spec`}; commit it with the workflow`);
  // The waves workflow `plywood ci` wrote before promotion: the first stage's workflow runs the merge in its place.
  remove(generatedFor(join(io.cwd, outDir), WAVES_SPEC), fromRelease ? `the waves workflow, since ${PRODUCT} promote runs the waves` : `the waves workflow the ${first} stage's workflow replaces`);
  const engine = chantPipelineOptions(i.settings.pipeline);
  const jobSetup = { ...(engine.image ? { image: engine.image } : {}), ...(engine.beforeScript?.length ? { beforeScript: engine.beforeScript } : {}) };
  // chant#5354: `/plywood reject` on a pull request, answered by chant's comment job (src/reject-comment.ts); on GitLab the note poll answers it.
  let reject: string | undefined;
  try {
    reject = rejectCommentWorkflow(chant, { forge: i.forge, env: i.env ?? first, words: i.words, ...jobSetup });
  } catch (e) {
    io.err(`${PRODUCT} ci: /${PRODUCT} reject: ${(e as Error).message}`);
    return table.failed;
  }
  if (reject !== undefined) write(REJECT_WORKFLOW, reject, `/${PRODUCT} reject workflow`);
  if (i.forge === "gitlab") io.err(`${PRODUCT} ci: GitLab reads one root file; include the pipeline's files from .gitlab-ci.yml (include: local: <file>)`);
  const after = `'${PRODUCT} promote --to <env>' carries it`;
  if (!fromRelease) io.err(`${PRODUCT} ci: the merge updates ${first} and cuts a release; ${after} on through each stage's gate`);
  else io.err(`${PRODUCT} ci: ${spec.release?.cut === false ? `a merge updates nothing; '${PRODUCT} release cut' cuts a release` : "a merge cuts a release and updates nothing"}, and ${after} into ${first} and on through each stage's gate`);
  return table.done;
}

/** Write `text` at `at` unless the file holds it already. True when the file changed. */
function writeText(at: string, text: string): boolean {
  if (existsSync(at) && readFileSync(at, "utf8") === text) return false;
  mkdirSync(dirname(at), { recursive: true });
  writeFileSync(at, text);
  return true;
}

/** The waves spec `plywood init` writes, whose workflow the pipeline's first stage replaces. */
const WAVES_SPEC = `.chant/op-waves/${OP_NAME}.spec.json`;

/**
 * The first stage's op-waves spec at the path its workflows name, as
 * `plywood pipeline spec --stage <first>` prints it. The merge's wave jobs
 * render it there with `--render-spec`; the pull request's plans job reads
 * the file as it is (chant `opWavesRecordPlansCommand`), so plywood writes it
 * with `.chant/pipeline.ts`.
 */
export function stageSpecFile<S>(
  spec: S,
  first: string,
  chant: { pipelineStageSpecFile: (spec: S, stage: string) => string; stageWavesSpec: (spec: S, stage: string) => unknown },
): { path: string; text: string } {
  return { path: chant.pipelineStageSpecFile(spec, first), text: `${JSON.stringify(chant.stageWavesSpec(spec, first), null, 2)}\n` };
}

/** The directories a wave job writes its plans and outcomes under, beside each spec file. */
export const WAVE_WORK_DIRS = ".chant/op-waves/*/";

/** The stage specs a promote writes for its waves, under `apply.when: release` alone; on merge the first stage's is committed. */
export const STAGE_SPEC_FILES = `.chant/op-waves/${PRODUCT}-*.spec.json`;

/**
 * Add {@link WAVE_WORK_DIRS} to the repository's .gitignore. The first
 * stage's last wave cuts the release in the same job, after the apply, and
 * chant's cut refuses a tree with an untracked file (release-worktree-dirty),
 * which the wave's own plans would be. True when the file changed.
 */
export function ignoreWaveWorkDirs(cwd: string): boolean {
  return ignoreLine(cwd, WAVE_WORK_DIRS, true);
}

const gitignoreAt = (cwd: string): string => {
  const path = join(cwd, ".gitignore");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** Whether the repository's .gitignore holds `line`. */
const ignored = (cwd: string, line: string): boolean => gitignoreAt(cwd).split(/\r?\n/).some((l) => l.trim() === line);

/** Put `line` in the repository's .gitignore, or with `wanted` false take it out. True when the file changed. */
function ignoreLine(cwd: string, line: string, wanted: boolean): boolean {
  if (ignored(cwd, line) === wanted) return false;
  const before = gitignoreAt(cwd);
  const text = wanted ? `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}${line}\n` : before.split("\n").filter((l) => l.trim() !== line).join("\n");
  writeFileSync(join(cwd, ".gitignore"), text);
  return true;
}
