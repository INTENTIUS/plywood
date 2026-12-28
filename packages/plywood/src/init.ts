/**
 * `plywood init`: sets plywood up from what the repository already has.
 *
 *   plywood init [--preset release|merge|before-merge|approve-all]
 *                [--gate always|on-destructive|never] [--engine pulumi|plunge]
 *                [--forge github|gitlab|forgejo] [--env <env>]
 *                [--no-bucket-check] [--dry-run] [--yes] [--json]
 *   plywood init --print-prompt
 *
 * It reads each Pulumi.yaml and its Pulumi.<stack>.yaml files, each
 * stack's backend (plywood.yml, PULUMI_BACKEND_URL, Pulumi.yaml's
 * backend.url), the forge from the origin remote and the default branch
 * (src/init/detect.ts). Then it writes, each only when its content changes:
 *
 *   plywood.yml           only what detection could not settle, and the
 *                         preset's keys; by default `apply.when: release` with
 *                         the `promotion` the stacks' names show (plywood#192);
 *                         a plywood.yml already there is kept
 *   chant.workspace.json  a member of chant's pulumi kind per project (the
 *                         picture `chant workspace graph` and behold read),
 *                         the pulumi lexicon's pin, and plywood.yml's ci keys
 *   chant.config.ts       the chant project, with the pulumi lexicon
 *   plywood.component.ts  one component per stack, through pulumi-up; with
 *                         plywood.yml's promotion, one per project whose step
 *                         names its stack in each environment
 *   .chant/op-waves/pulumi-up.spec.json
 *                         the waves a merge updates in (chant#4550)
 *   the workflow          chant's generator output with plywood's words,
 *                         keeping the team's own jobs (src/init/workflow.ts)
 *   plywood.adopt.op.ts   with a plunge+ backend, chant's PulumiAdoptOp over
 *                         the stacks not adopted yet (src/init/adopt.ts)
 *   .chant/trust.json     with plywood.yml's evidence, the runner identity and the
 *                         local checks (src/init/trust.ts), and chant's ref gate
 *                         rule and pre-push hook (refGateInitPlan, chant#4913)
 *
 * A `.pre-commit-config.yaml` becomes a check hook (chant#4556). An S3, GCS
 * or Azure backend gets chant's bucket check (chant#4558), and each missing
 * setting's fix is printed. `--engine plunge` gives each stack
 * `plunge+<same url>` in plywood.yml (src/init/engine.ts), and each stack on
 * a plunge+ backend gets its `plunge stack adopt` preview printed, which
 * writes nothing (chant#4562). A workflow that runs pulumi/actions is named,
 * and left alone. Approval is always the pull request's preview (plywood's
 * `pull-request` preset of chant#4550 ruling B); a preset picks when updates
 * run and when a wave waits.
 *
 * The steps are separate functions so `--engine plunge` (src/init/engine.ts)
 * and `plywood import <source>` add a step rather than change one.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { planFile, writePlannedFiles } from "@intentius/chant/planned-files";
import { remoteRepoPath } from "@intentius/chant/forge-remote";
import { emitYAMLEntry } from "@intentius/chant/yaml";
import { readDeclarationText, withDeclarationHooks } from "@intentius/chant/components/product-hooks";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { PulumiCostHold } from "@intentius/chant-lexicon-pulumi/cost-hold";
import { join, posix, relative, sep } from "node:path";
import { dependencies as PLYWOOD_DEPENDENCIES } from "../package.json";
import { chantProduct, type ChantProduct, type ForgeKind } from "./chant-product";
import { toChantSettings, type ChantSettings } from "./chant-config";
import { identityClouds, pulumiCloudOf } from "./config/identity";
import { cleanPath, packsForStack, policyPacksOf, policyProvidersOf, stepPolicyPacksOf } from "./config/policy";
import { providersPackConfig, providersPackFiles, providersRego, PROVIDERS_PACK_CONFIG, PROVIDERS_PACK_DIR, PROVIDERS_REGO_FILE } from "./policy-presets";
import { applyRuntimeOf, wavesApplyOf, withMergeApproval } from "./config/apply";
import { gateOf, involvedOf, previewOf, wavesApprovalOf } from "./config/approval";
import { engineOf } from "./config/engine";
import { evidenceOf } from "./config/evidence";
import { LOCK_GRAIN_OF, lockGrainFor, previewLocksRefused } from "./config/locks";
import { checkConfig, CONFIG_NAMES, loadConfig, parseConfig, type PlywoodConfig } from "./config/index";
import { FORGES } from "./config/routing";
import { planEnvironment, promotionOf, promotionTargets, stageGates, stageTargetsOf } from "./config/promotion";
import { stacksOf as configuredStacks } from "./config/stacks";
import { replanDependentsOf } from "./config/stage";
import { isObject, type RawConfig } from "./config/types";
import type { ExitTable } from "./exit-codes";
import { forgeOfFiles, otherForgeRefused } from "./forge";
import { sealedGateOf, sealedGateProblem } from "./sealed-gate";
import { mergeRequestTokenLine, secretScopesLine } from "./merge-request-jobs";
import { sayBeforeWriting, type MovedDefault } from "./moved-defaults";
import { chantPipelineOptions } from "./images";
import { GITLAB_READ_TOKEN, wavesReadAuthor, withWavePreview, withWaveToken } from "./chant-next";
import { recordPlansLogin, wavesRuntimeOf, withJobSettings } from "./jobs";
import { runtimeStacksProblem } from "./runtime-stacks";
import { backendOf, bucketLines, bucketTarget, chantBucketCheck, isPulumiCloud, type BucketReport } from "./init/backend";
import { ADOPT_OP_FILE, adoptLines, adoptOpFile, adoptPreviews, adoptTodo, chantAdopt, stacksToAdopt, type AdoptPreview } from "./init/adopt";
import { detect, originUrl, repoName, slug, type Detected } from "./init/detect";
import { detectedPromotion } from "./init/promotion";
import { deliveryChange } from "./delivery";
import { requiredStatus, rootMember, ruleChange } from "./required-check";
import { NEW_REPLAN_JOB, replanJobChange } from "./config/replan-job";
import { engineStep, INIT_ENGINES, type InitEngine } from "./init/engine";
import { DEFAULT_PRESET, gateFlag, PRESETS, PRESET_NAMES, preCommitHook, presetByName, type Preset, type PresetName } from "./init/presets";
import {
  chantConfigTs,
  chantConfigWrittenByPlywood,
  componentsFile,
  promotionComponentsFile,
  jsonText,
  memberOfDir,
  plywoodYml,
  PULUMI_LEXICON,
  waveRunner,
  wavesOf,
  wavesSpec,
  workspaceDeclaration,
  type InitStack,
} from "./init/render";
import { committedWorkflow, repositoryPipeline, withWrittenWaves, writeWorkflow } from "./init/workflow";
import { reviewSuffixOf } from "./review-stacks";
import { UP_OP_FILE, upOpFile, WAVES_OUTPUT_DIR, wavesEngine, wavesSpecText, writeWaveJobs } from "./waves-workflow";
import { takeFlag, repositoryUses, STACK_NAMES, recordJobOf, mergeJobsOf, noteScheduleOf, WORKFLOW_FILE, workflowPlan, type StageIo } from "./stages";
import { orderLines, orderWaves, stackOrder } from "./stack-order";
import { IMPORT_SOURCES, importLines, mergeKeys, parseFrom, runImport, type FromFlag, type ImportResult } from "./import/index";
import { template } from "./templates";
import { OP_NAME, PRODUCT, PRODUCT_WORDS, type ProductWordsInput } from "./words";
import { jsonLine } from "./envelope";

/** init's io: the stage io, and a question asked of the person running it (absent when nobody can answer). */
export interface InitIo extends StageIo {
  ask?: (question: string, choices: readonly string[], fallback: string) => Promise<string>;
}

export interface InitOptions {
  preset?: PresetName;
  gate?: "always" | "on-destructive" | "never";
  engine?: InitEngine;
  forge?: ForgeKind;
  /** The environment the pull request jobs plan in: `--env`, else plywood.yml's first of promotion, else production. */
  env?: string;
  bucketCheck: boolean;
  dryRun: boolean;
  yes: boolean;
  /** `plywood import`: the pipeline to read settings from (plywood#21). */
  from?: FromFlag;
}

/** One file init looked at. */
export interface InitFile {
  file: string;
  status: "written" | "unchanged" | "kept" | "skipped" | "failed";
  note?: string;
}

export interface InitResult {
  ok: boolean;
  exitCode: number;
  files: InitFile[];
  stacks: string[];
  waves: Array<{ name: string; stacks: string[] }>;
  forge: { kind: ForgeKind; because: string };
  /** What the person still has to do: secrets, settings, installs. */
  todo: string[];
  notes: string[];
  buckets: BucketReport[];
  /** Each `plunge+` stack's adopt preview (src/init/adopt.ts). */
  adopt: AdoptPreview[];
  /** chant's defaults that moved for a setting the kept plywood.yml leaves out. */
  moved?: MovedDefault[];
  /** What init said on stderr before it wrote a file. */
  notices?: string[];
  /** What `plywood import` read, and each setting it could not carry. */
  imported?: ImportResult;
}

/** The workspace declaration file, the chant project and the component file init writes. */
export const DECLARATION_FILE = "chant.workspace.json";
export const CHANT_CONFIG_FILE = "chant.config.ts";
export const COMPONENTS_FILE = "plywood.component.ts";
export const WAVES_SPEC_FILE = `.chant/op-waves/${OP_NAME}.spec.json`;

/** The chant pin plywood ships with. */
export const CHANT_PIN: string = dependencyPin("@intentius/chant");

/**
 * The pulumi lexicon's pin plywood ships with, which init writes into a project's `pins`. Lexicons are released on
 * their own versions, so this is the lexicon's own entry in plywood's dependencies, not CHANT_PIN.
 */
export const PULUMI_LEXICON_PIN: string = dependencyPin(PULUMI_LEXICON);

function dependencyPin(name: string): string {
  const pin = (PLYWOOD_DEPENDENCIES as Record<string, string | undefined>)[name];
  if (!pin) throw new Error(`packages/plywood/package.json has no ${name} dependency`);
  return pin;
}

/** Parses init's flags. A bad flag is a message. */
export function parseInitArgs(args: string[]): InitOptions | { error: string } | { printPrompt: true } {
  if (args.includes("--print-prompt")) return { printPrompt: true };
  let rest = args;
  const take = (flag: string): { value?: string; error?: string } => {
    const t = takeFlag(rest, flag);
    if (t.missing) return { error: `${flag} takes a value` };
    rest = t.rest;
    return t.value !== undefined ? { value: t.value } : {};
  };
  const preset = take("--preset");
  const gate = take("--gate");
  const engine = take("--engine");
  const forge = take("--forge");
  const env = take("--env");
  const fromFlag = take("--from");
  const bad = [preset, gate, engine, forge, env, fromFlag].find((t) => t.error);
  if (bad) return { error: bad.error! };
  const flags = new Set(["--no-bucket-check", "--dry-run", "--yes", "-y"]);
  const extra = rest.filter((a) => !flags.has(a));
  if (extra.length) return { error: `init does not take ${extra.join(" ")}` };
  if (preset.value !== undefined && !presetByName(preset.value)) return { error: `--preset ${preset.value} is not one of ${PRESET_NAMES.join(", ")}` };
  const g = gate.value !== undefined ? gateFlag(gate.value) : undefined;
  if (gate.value !== undefined && !g) return { error: `--gate ${gate.value} is not one of always, on-destructive (or destroy), never` };
  if (engine.value !== undefined && !(INIT_ENGINES as readonly string[]).includes(engine.value)) return { error: `--engine ${engine.value} is not one of ${INIT_ENGINES.join(", ")}` };
  if (forge.value !== undefined && !(FORGES as readonly string[]).includes(forge.value)) return { error: `--forge ${forge.value} is not one of ${FORGES.join(", ")}` };
  const from = fromFlag.value !== undefined ? parseFrom(fromFlag.value) : undefined;
  if (from && "error" in from) return { error: from.error };
  return {
    ...(from ? { from } : {}),
    ...(preset.value ? { preset: preset.value as PresetName } : {}),
    ...(g ? { gate: g } : {}),
    ...(engine.value ? { engine: engine.value as InitEngine } : {}),
    ...(forge.value ? { forge: forge.value as ForgeKind } : {}),
    ...(env.value !== undefined ? { env: env.value } : {}),
    bucketCheck: !rest.includes("--no-bucket-check"),
    dryRun: rest.includes("--dry-run"),
    yes: rest.includes("--yes") || rest.includes("-y"),
  };
}

/** init's flags whose next argument is a value. */
const INIT_VALUED: readonly string[] = ["--preset", "--gate", "--engine", "--forge", "--env"];

/** Parses `import`'s arguments: a source and its files, or one file whose path names its source, and init's flags. */
export function parseImportArgs(args: string[]): ReturnType<typeof parseInitArgs> {
  const named: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith("-")) named.push(a);
    else if (INIT_VALUED.includes(a) && args[i + 1] !== undefined) flags.push(a, args[++i]!);
    else flags.push(a);
  }
  const [source, ...files] = named;
  if (source === undefined) return { error: `import takes a source and its files: ${PRODUCT} import <${IMPORT_SOURCES.join("|")}> [<file>...]` };
  if (files.length > 0 && !(IMPORT_SOURCES as readonly string[]).includes(source)) return { error: `import takes one of ${IMPORT_SOURCES.join(", ")} before its files, not '${source}'` };
  return parseInitArgs([...flags, "--from", files.length > 0 ? `${source}=${files.join(",")}` : source]);
}

/** `text` at `root/rel`, planned with chant's `planFile` and written with `writePlannedFiles` unless dry run (chant#4966). */
function put(root: string, rel: string, text: string, dryRun: boolean, note?: string): InitFile {
  const plan = planFile(join(root, rel), text);
  if (!dryRun) writePlannedFiles([plan]);
  return { file: rel, status: plan.status === "unchanged" ? "unchanged" : "written", ...(note ? { note } : {}) };
}

/** The plywood.yml there already, if any. */
function existingConfig(root: string): string | undefined {
  return CONFIG_NAMES.find((n) => existsSync(join(root, n)));
}

/**
 * How a new plywood.yml delivers: the preset's `apply`, with the `promotion`
 * a release moves through. An import keeps its own say: a pipeline that
 * updated before merge, or from more than one branch, goes on that way.
 * Where the stacks' names give no order, neither key is written, so the
 * merge updates them, and a note says why; `--preset release` given by name is refused instead.
 */
function deliveryKeys(detected: Detected, opts: InitOptions, preset: Preset, from: RawConfig): { keys: RawConfig; note?: string } | { error: string } {
  if (from.apply !== undefined) return { keys: {} };
  const { apply } = preset.keys;
  if (!isObject(apply) || apply.when !== "release") return { keys: { apply } };
  const branches = isObject(from.branches) ? Object.keys(from.branches) : [];
  const found = branches.some((b) => b !== detected.defaultBranch) ? { why: `the imported settings have stacks that update from ${branches.join(", ")}, and a release is cut from ${detected.defaultBranch}` } : detectedPromotion(detected.stacks);
  if ("why" in found) {
    const ask = "list the environments in order under promotion in plywood.yml";
    if (opts.preset === "release") return { error: `--preset release: ${found.why}; ${ask} and run '${PRODUCT} init', or pass --preset merge` };
    return { keys: {}, note: `a merge updates the stacks: ${found.why}. To update from a release, ${ask} and run '${PRODUCT} init' again` };
  }
  const { promotion } = found;
  const [first] = promotion;
  if (opts.env !== undefined && opts.env !== first) return { error: `--env ${opts.env}: updates come from a release, and the pull request jobs plan in ${first}, the first environment of promotion; leave --env out, or pass --preset merge` };
  return {
    keys: { apply, promotion },
    note: `promotion is ${promotion.join(", ")}, the order init read from the stacks' names; a merge cuts a release, and '${PRODUCT} promote --to ${first}' updates ${first} from it. Change the order in plywood.yml, or set apply: { when: merge } to update ${first} on merge`,
  };
}

/**
 * The keys of a new plywood.yml: the preset's, the gate and engine flags,
 * the forge when the remote does not settle it (or names a self-hosted one),
 * and a backend the jobs cannot read from the repository.
 */
export async function newConfigKeys(detected: Detected, opts: InitOptions, io: InitIo, from: RawConfig = {}): Promise<{ keys: RawConfig; notes: string[]; forge: { kind: ForgeKind; because: string }; error?: string }> {
  const notes: string[] = [];
  let presetName = opts.preset;
  if (!presetName && io.ask && !opts.yes) {
    for (const p of PRESETS) io.err(`  ${p.name.padEnd(13)} ${p.summary}`);
    presetName = (await io.ask("Preset", PRESET_NAMES, DEFAULT_PRESET)) as PresetName;
  }
  const preset = presetByName(presetName ?? DEFAULT_PRESET)!;
  const { apply: _apply, ...rest } = structuredClone(preset.keys);
  const delivery = deliveryKeys(detected, opts, preset, from);
  const keys: RawConfig = { ...("keys" in delivery ? structuredClone(delivery.keys) : {}), ...rest };
  const refused = "error" in delivery ? delivery.error : undefined;
  if ("note" in delivery && delivery.note) notes.push(delivery.note);
  if (opts.gate) keys.gate = opts.gate;
  const engine = engineStep({ engine: opts.engine, detected, env: io.env });
  Object.assign(keys, engine.keys);
  notes.push(...engine.notes);
  const engineBackends = engine.keys.backend !== undefined || engine.keys.stacks !== undefined;

  let forge: { kind: ForgeKind; because: string };
  const written = forgeOfFiles(detected.root);
  if (opts.forge) {
    forge = { kind: opts.forge, because: "--forge" };
    if (detected.forge?.kind !== opts.forge) keys.forge = opts.forge;
    else if (detected.forge.url) Object.assign(keys, { forge: opts.forge, forge_url: detected.forge.url });
  } else if (written && written.kind !== detected.forge?.kind) {
    forge = written;
    keys.forge = written.kind;
  } else if (detected.forge) {
    forge = { kind: detected.forge.kind, because: detected.forge.because };
    if (detected.forge.url) Object.assign(keys, { forge: detected.forge.kind, forge_url: detected.forge.url });
  } else {
    const kind = (io.ask && !opts.yes ? await io.ask("Forge", FORGES, "github") : "github") as ForgeKind;
    forge = { kind, because: io.ask && !opts.yes ? "you chose it" : "origin names no forge init knows, so github; change forge in plywood.yml" };
    keys.forge = kind;
  }

  // A backend only init's environment names: the jobs do not see that environment.
  const fromEnv = io.env.PULUMI_BACKEND_URL?.trim();
  if (fromEnv && !engineBackends && detected.projects.some((p) => !p.backendUrl)) {
    keys.backend = fromEnv;
    notes.push(`backend ${fromEnv} came from PULUMI_BACKEND_URL; it is in plywood.yml so the jobs use it too`);
  }
  return { keys, notes, forge, ...(refused !== undefined ? { error: refused } : {}) };
}

/**
 * The stacks init settles: each one found, with plywood.yml's settings for it
 * laid over, then any plywood.yml lists that init did not find. A member of
 * chant's settings pinned to a release off PATH gives its stack
 * `engineVersion` and `engineRoot` (src/config/images.ts), so the step runs
 * the release its install line put there.
 */
export function initStacks(detected: Detected, doc: RawConfig, members: readonly ChantSettings["members"][number][] = []): InitStack[] {
  const listed = configuredStacks(doc);
  const pinned = new Map(members.filter((m) => m.engineBin && m.engineVersion).map((m) => [m.name, m]));
  const out: InitStack[] = [];
  const seen = new Set<string>();
  const add = (key: string, project: string, stack: string, dir: string): void => {
    const own = listed[key] ?? {};
    const backend = own.backend ?? (typeof doc.backend === "string" ? doc.backend : undefined);
    const engine = engineOf(doc, backend)?.engine;
    const grain = lockGrainFor(doc, engine);
    const stackDir = own.dir ?? dir;
    const packs = packsForStack(stepPolicyPacksOf(doc), stackDir);
    const pin = pinned.get(key);
    out.push({
      key,
      project,
      stack,
      dir: stackDir,
      ...(engine ? { engine } : {}),
      // plywood#22: the step's backend, so a preview and an update read this stack's store, not the job's PULUMI_BACKEND_URL.
      ...(backend ? { backend } : {}),
      ...(pin ? { engineVersion: pin.engineVersion!, ...(pin.engineRoot ? { engineRoot: pin.engineRoot } : {}) } : {}),
      ...(own.gate ? { gate: own.gate } : {}),
      ...(packs.length ? { policyPacks: packs } : {}),
      // chant's ledger lock (ruling for ci-products 2026-10-28): each stack's grain on its step, so a plunge stack on the
      // resource grain leases its resource rows and never waits, and a stock stack (or locks.grain: stack) waits for its stack row.
      ...(grain !== "per-engine" ? { lockGrain: LOCK_GRAIN_OF[grain] as "resource" | "target" } : {}),
    });
    seen.add(key);
  };
  for (const s of detected.stacks) add(s.key, s.project, s.stack, s.dir);
  for (const [key, own] of Object.entries(listed)) {
    if (seen.has(key)) continue;
    const [project, stack] = key.split("/") as [string, string];
    add(key, project, stack, own?.dir ?? ".");
  }
  return out;
}

/** The forge for a kept plywood.yml, in the order `plywood ci` picks it (src/forge.ts), then github. */
function forgeFor(doc: RawConfig, detected: Detected, opts: InitOptions): { kind: ForgeKind; because: string } {
  if (opts.forge) return { kind: opts.forge, because: "--forge" };
  const kind = isObject(doc.forge) ? (doc.forge.kind as ForgeKind | undefined) : undefined;
  if (kind) return { kind, because: "plywood.yml says forge" };
  const files = forgeOfFiles(detected.root);
  if (files) return files;
  if (detected.forge) return { kind: detected.forge.kind, because: detected.forge.because };
  return { kind: "github", because: "origin names no forge init knows, so github" };
}


/** Runs init. Writes nothing when the config has an error; with dryRun, writes nothing at all. */
export async function runInit(opts: InitOptions, table: ExitTable, io: InitIo): Promise<InitResult> {
  const detected = detect(io.cwd);
  const { root } = detected;
  const files: InitFile[] = [];
  const notes: string[] = [];
  const todo: string[] = [];
  const buckets: BucketReport[] = [];
  const adopt: AdoptPreview[] = [];
  // plywood import: the other pipeline's settings, read from the repository's files (plywood#21).
  const imported = opts.from ? runImport(root, detected, opts.from) : undefined;
  if (imported && imported.files.length === 0) notes.push(`import ${imported.source} found no file to read${imported.notes.length ? `: ${imported.notes.join("; ")}` : ""}`);
  const fail = (message: string, forge = { kind: "github" as ForgeKind, because: "" }): InitResult => ({
    ok: false, exitCode: table.failed, files, stacks: [], waves: [], forge, todo, notes: [...notes, message], buckets, adopt, ...(imported ? { imported } : {}),
  });

  if (detected.projects.length === 0) return fail(`no Pulumi.yaml under ${root}; plywood init sets up a repository that has a Pulumi program`);
  if (detected.stacks.length === 0) notes.push("no Pulumi.<stack>.yaml beside any Pulumi.yaml, so no stack is set up; run pulumi stack init, then plywood init again");

  // plywood.yml: kept when there, else written with only what detection could not settle.
  let config: PlywoodConfig;
  let forge: { kind: ForgeKind; because: string };
  const kept = existingConfig(root);
  if (kept) {
    try {
      config = loadConfig(join(root, kept));
    } catch (e) {
      return fail((e as Error).message);
    }
    files.push({ file: kept, status: "kept" });
    const onPlunge = opts.engine === "plunge" && engineOf(config.doc)?.engine === "plunge";
    const ignored = [opts.preset && "--preset", opts.gate && "--gate", opts.engine && !onPlunge && "--engine", imported && "the imported settings"].filter(Boolean);
    if (ignored.length) notes.push(`${kept} is kept as it is, so ${ignored.join(", ")} changed nothing; set the keys there`);
    if (opts.engine === "plunge" && !onPlunge) notes.push(...keptPlungeLines(kept, detected, io.env));
    forge = forgeFor(config.doc, detected, opts);
    const beside = otherForgeRefused(root, forge.kind);
    if (beside) return fail(beside, forge);
  } else {
    const made = await newConfigKeys(detected, opts, io, imported?.keys);
    notes.push(...made.notes);
    forge = made.forge;
    if (made.error !== undefined) return fail(made.error, forge);
    const beside = otherForgeRefused(root, forge.kind);
    if (beside) return fail(beside, forge);
    // A workflow already here may have required checks by the earlier job names, so it keeps them (src/config/replan-job.ts).
    if (forge.kind !== "gitlab" && !replanJobChange(committedWorkflow(root, forge.kind), { replan_job: NEW_REPLAN_JOB }, forge.kind)) made.keys.replan_job = NEW_REPLAN_JOB;
    const text = plywoodYml(imported ? mergeKeys(made.keys, imported.keys) : made.keys);
    config = parseConfig(text, "plywood.yml");
    const problems = checkConfig(config).filter((p) => p.severity === "error");
    if (problems.length) return fail(problems.map((p) => `plywood.yml: ${p.key} ${p.message}`).join("\n"), forge);
    files.push(put(root, "plywood.yml", text, opts.dryRun));
  }
  const problems = checkConfig(config).filter((p) => p.severity === "error");
  if (problems.length) return fail(problems.map((p) => `${kept}: ${p.key} ${p.message}`).join("\n"), forge);
  const doc = config.doc;
  notes.push(...(deliveryChange(root, doc)?.lines ?? []), ...(replanJobChange(committedWorkflow(root, forge.kind), doc, forge.kind)?.lines ?? []));
  const rule = ruleChange(committedWorkflow(root, forge.kind), doc, rootMember(root));
  if (rule) notes.push(rule);
  const refusedLocks = previewLocksRefused(doc, forge.kind);
  if (refusedLocks) return fail(`${kept ?? "plywood.yml"}: ${refusedLocks.key} ${refusedLocks.message}`, forge);
  // init writes the gate's entry into chant.workspace.json, and leaves a chant.workspace.jsonc to the person.
  const unsealed = sealedGateProblem(root, doc);
  if (unsealed?.severity === "error" && existsSync(join(root, "chant.workspace.jsonc"))) return fail(`${kept ?? "plywood.yml"}: ${unsealed.key} ${unsealed.message}`, forge);
  if (unsealed?.severity === "warning") notes.push(`${unsealed.key} ${unsealed.message}`);
  const settings: ChantSettings = toChantSettings(config);
  // Review stacks (plywood#15, chant#4609): ci.prEnvironment's project/stack template and the step's reviewSuffix only on a lexicon that runs them end to end.
  const reviewSuffix = config.doc.review_stacks !== undefined ? reviewSuffixOf(settings.pipeline.reviewStackName) : undefined;
  const stacks = initStacks(detected, doc, settings.members);
  // plywood.yml's promotion: each project's stack per environment (src/config/promotion.ts).
  const promotion = promotionOf(doc);
  const promoted = promotion ? promotionTargets(promotion, stacks, stageTargetsOf(doc)) : undefined;
  if (promoted?.problems.length) return fail(promoted.problems.map((p) => `${kept ?? "plywood.yml"}: promotion: ${p}`).join("\n"), forge);
  if (opts.env !== undefined && promotion && opts.env !== promotion[0]) {
    return fail(`--env ${opts.env}: the pull request jobs plan in ${promotion[0]}, the first environment of promotion, and a promote carries the release on; leave --env out`, forge);
  }
  // Under promotion the merge updates the first environment's stacks; plywood promote carries a release to the rest.
  const firstStacks = promoted ? new Set(promoted.components.map((p) => p.byEnvironment[promotion![0]!]).filter((k): k is string => k !== undefined)) : undefined;
  const merged = firstStacks ? stacks.filter((s) => firstStacks.has(s.key)) : stacks;
  // The merge's waves: the canary first, each wave cut by StackReferences and waves.after (plywood#18).
  const order = await stackOrder(root, merged, settings.pipeline.after);
  const ordered = orderWaves(wavesOf(merged, settings.pipeline.waves), order.edges, settings.pipeline.canary);
  const waves = ordered.waves;
  if (order.edges.length || order.outside.length || ordered.unmet.length) notes.push(...orderLines(order, ordered.unmet));
  const uncovered = runtimeStacksProblem(doc, stacks, waves);
  if (uncovered) return fail(`${kept ?? "plywood.yml"}: apply.runtime.stacks ${uncovered}`, forge);

  // chant's defaults that moved for what a kept plywood.yml leaves out, and the trust the up jobs' tokens need, said before any file changes with them.
  const { moved, notices } = await sayBeforeWriting(config, { root, forge: forge.kind, env: io.env, kept: kept !== undefined }, io.err);

  // The member picture and the chant project.
  const declaration = declarationStep(root, detected, settings, sealedGateOf(doc), opts.dryRun);
  files.push(declaration.file);
  const configText = existsSync(join(root, CHANT_CONFIG_FILE)) ? readFileSync(join(root, CHANT_CONFIG_FILE), "utf8") : undefined;
  if (configText === undefined || chantConfigWrittenByPlywood(configText)) {
    files.push(put(root, CHANT_CONFIG_FILE, chantConfigTs(promotion), opts.dryRun));
  } else {
    const missing = [
      ...(!/["']pulumi["']/.test(configText) ? ['add "pulumi" to its lexicons so chant previews and updates the stacks'] : []),
      ...(promotion ? [`list environments: [${promotion.map((e) => JSON.stringify(e)).join(", ")}] in it, so chant promotes in promotion's order`, 'set release: { green: "forge-checks" } in it, so the release cut waits for the merge commit\'s checks'] : []),
    ];
    files.push({ file: CHANT_CONFIG_FILE, status: "kept", ...(missing.length ? { note: missing.join("; ") } : {}) });
  }
  const runtime = applyRuntimeOf(doc);
  if (runtime && !new RegExp(`["']${runtime.on}["']`).test(configText ?? "")) {
    notes.push(`apply.runtime runs the updates${runtime.stacks ? ` of ${runtime.stacks.join(", ")}` : ""} on ${runtime.on}: install @intentius/chant-lexicon-${runtime.on} in the project, and in ${CHANT_CONFIG_FILE} add "${runtime.on}" to lexicons and a profile under ${runtime.on}.profiles`);
  }
  const byKey = new Map(stacks.map((s) => [s.key, s]));
  const componentsText = promoted
    ? promotionComponentsFile(
        promoted.components.map((p) => ({
          project: p.component,
          byEnv: Object.fromEntries(Object.entries(p.byEnvironment).map(([env, key]) => [env, byKey.get(key)!])),
          gates: stageGates(doc, p),
        })),
        promotion!,
        settings.pipeline.after,
        reviewSuffix ? { reviewSuffix } : {},
      )
    : componentsFile(stacks, settings.pipeline.after, reviewSuffix ? { reviewSuffix } : {});
  files.push(put(root, COMPONENTS_FILE, componentsText, opts.dryRun));

  // plywood#31: the provider allowlist, as a Rego rule in policy.rego and as a CrossGuard pack.
  files.push(...providersPresetStep(root, doc, opts.dryRun, notes));

  // What the repository already runs.
  if (detected.preCommit) files.push(await preCommitStep(root, detected.preCommit, opts.dryRun));
  for (const wf of detected.pulumiActions) {
    notes.push(`${wf} runs pulumi/actions. init leaves it as it is; once plywood's previews and updates replace it, remove it, or keep it for the stacks plywood does not run`);
  }

  // The waves spec and the workflow come from chant's product pipeline.
  const chant = await chantProduct();
  let readsAuthor = false;
  {
    let spec: OpWavesSpec | undefined = await wavesSpecStep(chant, stacks, doc, settings, detected.defaultBranch, waves, forge.kind);
    readsAuthor = wavesReadAuthor(spec);
    // plywood#36: the waves run the ci.hooks the pull request jobs run, before and after the preview and the update.
    try {
      const declared = declaration.doc ? { text: JSON.stringify(declaration.doc), file: DECLARATION_FILE } : readDeclarationText(root);
      spec = withDeclarationHooks(spec, declared, root, STACK_NAMES);
    } catch (e) {
      files.push({ file: WAVES_SPEC_FILE, status: "failed", note: `ci.hooks in ${DECLARATION_FILE}: ${(e as Error).message}` });
      spec = undefined;
    }
    // plywood#29: env, pass, parallelism and environments on each wave (src/jobs.ts).
    // plywood#14: and the up identity each update job logs in with; under promotion src/pipeline-jobs.ts gives each stage its own.
    if (spec) {
      try {
        const identity = settings.ci.identity;
        spec = withJobSettings(spec, settings.pipeline.jobs, forge.kind, identity && !promotion ? { cloud: identity.cloud, env: opts.env ?? planEnvironment(doc) } : undefined, wavesRuntimeOf(doc, identity?.cloud));
      } catch (e) {
        files.push({ file: WAVES_SPEC_FILE, status: "failed", note: (e as Error).message });
        spec = undefined;
      }
    }
    if (spec) files.push(...(await workflowStep(chant, root, doc, settings, forge.kind, opts, stacks.length > 0 ? spec : undefined, table, io)));
  }

  // The bucket each self-managed stack keeps its state in.
  if (opts.bucketCheck) notes.push(...(await bucketStep(detected, doc, io.env, buckets)));

  // The adopt preview for each stack on a plunge+ backend, and the Op that adopts them.
  adopt.push(...(await adoptStep(root, detected, doc, io.env, declaration.doc, opts.dryRun, files, notes, todo)));

  // chant#4867 to #4870, #4913: with plywood.yml's evidence, the runner identity, the local checks, and chant's ref gate pieces.
  if (evidenceOf(doc)) files.push(...await trustStep(root, detected, doc, forge.kind, declaration.doc, opts.dryRun, todo));

  // chant#4964: with evidence, the ref gate's status decides the whole update, so it is the one to require.
  const required = requiredStatus(doc, memberOfDir(declaration.doc, "."));
  todo.push(...todoLines(detected, doc, forge.kind, io.env, required));
  if (forge.kind === "gitlab") {
    // A comment starts the merge request's pipeline, and with `preview: true` a wave reads the merged request.
    const without = previewOf(doc) ? "without it the wave refuses" : "without it the merge request's approval does not count and each wave asks at its own gate";
    const wave = stacks.length > 0 && (previewOf(doc) || readsAuthor) ? `. A wave reads the merge request it applies with it; ${without}. It posts the ${PRODUCT}/up status too` : "";
    todo.push(`Add ${GITLAB_READ_TOKEN}: ${mergeRequestTokenLine(doc)}${wave}`, `Scope the CI/CD variables: ${secretScopesLine(doc)}`);
  }
  const failed = files.find((f) => f.status === "failed");
  return {
    ok: !failed,
    exitCode: failed ? table.failed : table.done,
    files,
    stacks: stacks.map((s) => s.key),
    waves: waves.map((w) => ({ name: w.name, stacks: w.stacks.map((s) => s.key) })),
    forge,
    todo,
    notes,
    buckets,
    adopt,
    notices,
    ...(moved.length ? { moved } : {}),
    ...(imported ? { imported } : {}),
  };
}

/** chant.workspace.json: written when absent, merged when there, left alone as .jsonc (it is the person's). */
function declarationStep(root: string, detected: Detected, settings: ChantSettings, sealedGate: string | undefined, dryRun: boolean): { file: InitFile; doc?: Record<string, unknown> } {
  if (existsSync(join(root, "chant.workspace.jsonc"))) {
    return { file: { file: "chant.workspace.jsonc", status: "kept", note: `add a member of kind pulumi for each of ${detected.projects.map((p) => p.dir).join(", ")}, and pin ${PULUMI_LEXICON}@${PULUMI_LEXICON_PIN}` } };
  }
  let existing: Record<string, unknown> | undefined;
  const file = join(root, DECLARATION_FILE);
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (!isObject(parsed)) throw new Error("not an object");
      existing = parsed;
    } catch (e) {
      return { file: { file: DECLARATION_FILE, status: "failed", note: `is not JSON init can merge into (${(e as Error).message})` } };
    }
  }
  const doc = workspaceDeclaration(existing, { name: repoName(root), projects: detected.projects, ci: settings.ci, ...(sealedGate !== undefined ? { sealedGate } : {}), lexiconVersion: PULUMI_LEXICON_PIN });
  if (existing && JSON.stringify(existing) === JSON.stringify(doc)) return { file: { file: DECLARATION_FILE, status: "unchanged" }, doc };
  return { file: put(root, DECLARATION_FILE, jsonText(doc), dryRun), doc };
}

/**
 * The provider allowlist preset (src/policy-presets.ts), when plywood.yml
 * sets policy.providers: the Rego rule into policy.rego (or not, with a note,
 * when no Rego directory is set or the rules come from policy.source), and
 * the CrossGuard pack with its config, which runs once policy.packs lists it.
 */
function providersPresetStep(root: string, doc: RawConfig, dryRun: boolean, notes: string[]): InitFile[] {
  const allowed = policyProvidersOf(doc);
  if (!allowed) return [];
  const p = isObject(doc.policy) ? doc.policy : {};
  const out: InitFile[] = [];
  if (typeof p.rego === "string" && p.source === undefined) {
    const namespace = typeof p.namespace === "string" ? p.namespace : "main";
    out.push(put(root, posix.join(cleanPath(p.rego), PROVIDERS_REGO_FILE), providersRego(allowed, namespace), dryRun, "deny_provider_package, read at base"));
  } else notes.push(`policy.providers: no Rego rule was written; set policy.path to a directory and run '${PRODUCT} init' again for one, or use the CrossGuard pack`);
  for (const [file, text] of Object.entries(providersPackFiles())) out.push(put(root, posix.join(PROVIDERS_PACK_DIR, file), text, dryRun));
  out.push(put(root, PROVIDERS_PACK_CONFIG, providersPackConfig(allowed), dryRun));
  const listed = policyPacksOf(doc).some((pack) => pack.dir === PROVIDERS_PACK_DIR);
  if (!listed) notes.push(`policy.providers: add { dir: ${PROVIDERS_PACK_DIR}, config: ${PROVIDERS_PACK_CONFIG} } to policy.packs to run the CrossGuard pack in each preview and update; it needs @pulumi/policy installed in ${PROVIDERS_PACK_DIR}`);
  return out;
}

/** `.chant/trust.json` for plywood.yml's evidence (src/init/trust.ts), with the check hooks the declaration names, and chant's ref gate pieces: the `refs` rule, the `pre-push` hook and the runner key hint. */
async function trustStep(root: string, detected: Detected, doc: RawConfig, forge: ForgeKind, declared: Record<string, unknown> | undefined, dryRun: boolean, todo: string[]): Promise<InitFile[]> {
  const { checkHookName, checkHooksOf } = await import("@intentius/chant/components/check-hooks");
  const { trustPlan } = await import("@intentius/chant/product/trust-plan");
  const { trustPlanInput, trustTodo, TRUST_FILE } = await import("./init/trust");
  let declaration = declared;
  try {
    if (existsSync(join(root, DECLARATION_FILE))) declaration = JSON.parse(readFileSync(join(root, DECLARATION_FILE), "utf8")) as Record<string, unknown>;
  } catch {
    // init wrote the file or reported it; the declared doc stands in.
  }
  let hooks: string[] = [];
  try {
    hooks = declaration ? checkHooksOf(declaration as Parameters<typeof checkHooksOf>[0], null).map(checkHookName) : [];
  } catch (e) {
    return [{ file: TRUST_FILE, status: "failed", note: `the check hooks in ${DECLARATION_FILE}: ${(e as Error).message}` }];
  }
  const origin = originUrl(root);
  const repository = remoteRepoPath(origin);
  const server = isObject(doc.forge) && typeof doc.forge.url === "string" ? doc.forge.url : detected.forge?.url;
  const member = memberOfDir(declaration, ".");
  let plan;
  try {
    plan = trustPlan(root, trustPlanInput({ forge, ...(repository ? { repository } : {}), ...(server ? { server } : {}), branch: detected.defaultBranch, evidence: evidenceOf(doc)!, hooks, ...(member ? { member } : {}) }));
  } catch (e) {
    return [{ file: TRUST_FILE, status: "failed", note: (e as Error).message }];
  }
  if (!dryRun) writePlannedFiles(plan.files);
  todo.push(...trustTodo(plan.notes));
  const gated = !plan.notes.some((n) => n.kind === "gate-failed");
  // chant plans under the checkout's real path (git's top level), so each file is named against that.
  const top = realpathSync(root);
  return plan.files.map((f): InitFile => {
    const rel = relative(top, f.path).split(sep).join("/");
    const status = f.status === "unchanged" ? "unchanged" : "written";
    if (rel === TRUST_FILE) return { file: rel, status, note: gated && status === "written" ? "the runner identity, the local checks and the ref gate's rule, read at base" : "the runner identity and the local checks, read at base" };
    return { file: f.local ? f.path : rel, status, note: f.local ? "the ref gate's pre-push hook, in this clone only" : "the ref gate" };
  });
}

/** `.pre-commit-config.yaml` as a check hook, so plywood check runs the team's hooks at the base commit. */
async function preCommitStep(root: string, config: string, dryRun: boolean): Promise<InitFile> {
  const { writeCiHook: write } = await import("@intentius/chant/components/check-hooks");
  if (dryRun || !existsSync(join(root, DECLARATION_FILE))) return { file: DECLARATION_FILE, status: "skipped", note: `${config} would run as the check hook pre-commit` };
  const before = readFileSync(join(root, DECLARATION_FILE), "utf8");
  try {
    write(root, "check", preCommitHook());
  } catch (e) {
    return { file: DECLARATION_FILE, status: "failed", note: `the pre-commit check hook: ${(e as Error).message}` };
  }
  const after = readFileSync(join(root, DECLARATION_FILE), "utf8");
  return { file: DECLARATION_FILE, status: after === before ? "unchanged" : "written", note: `${config} runs as the check hook pre-commit; the check job's image needs pre-commit` };
}

/** The wave's cost hold from the pulumi lexicon's preset, which checks the command and builds chant's `holds.cost`. */
export async function costHold(cost: NonNullable<ChantSettings["pipeline"]["cost"]>): Promise<PulumiCostHold> {
  const { pulumiCostHold } = await import("@intentius/chant-lexicon-pulumi/cost-hold");
  return pulumiCostHold({ approveAbove: cost.approveAbove!, command: cost.command, ...(cost.format ? { format: cost.format } : {}), ...(cost.currency ? { currency: cost.currency } : {}) });
}

/** The waves spec with chant's names filled (chant `productWavesSpec`). */
async function wavesSpecStep(chant: ChantProduct, stacks: readonly InitStack[], doc: RawConfig, settings: ChantSettings, branch: string, ordered: ReadonlyArray<{ name: string; stacks: InitStack[] }>, forge: ForgeKind): Promise<OpWavesSpec> {
  const runner = waveRunner(chantPipelineOptions(settings.pipeline).runner);
  const rego = isObject(doc.policy) && (typeof doc.policy.rego === "string" || doc.policy.source !== undefined || doc.policy.command !== undefined);
  const hold = settings.pipeline.cost ? await costHold(settings.pipeline.cost) : undefined;
  const base = wavesSpec({
    ...(rego ? { policy: true } : {}),
    ...(hold ? { cost: hold } : {}),
    stacks,
    ordered,
    gate: gateOf(doc),
    branch,
    ...(runner !== undefined ? { runner } : {}),
    ...(settings.pipeline.quorum?.length ? { quorum: settings.pipeline.quorum } : {}),
    ...(settings.pipeline.notify ? { notify: { ...settings.pipeline.notify } } : {}),
    // plywood#156: waves.canary marks chant's canary wave; risk.approve_above holds a wave over the score; replan_dependents previews dependents again.
    ...(settings.pipeline.canary?.length ? { canary: true } : {}),
    ...(settings.ci.risk?.approveAbove !== undefined ? { riskApproveAbove: settings.ci.risk.approveAbove } : {}),
    ...(replanDependentsOf(doc.replan_dependents) ? { replanDependents: replanDependentsOf(doc.replan_dependents)! } : {}),
    // Rules and no `approval`: the waves take pr-review, as a stage with rules does, so the merged pull request's reviews prove the approvers.
    ...(wavesApprovalOf(doc) ? { approval: wavesApprovalOf(doc)! } : {}),
    ...wavesApplyOf(doc),
    ...(involvedOf(doc) ? { involved: involvedOf(doc)! } : {}),
  });
  const named = chant.productWavesSpec(base, withMergeApproval<ProductWordsInput>(PRODUCT_WORDS, doc));
  // On unless plywood.yml says `preview: false` (plywood#56): a merged wave applies what its pull request previewed, or exits 4 (chant's approvals.preview).
  if (previewOf(doc)) return withWavePreview(named, forge);
  // With no preview check, a wave still reads the merged pull request to leave its author out of the count.
  return wavesReadAuthor(named) ? withWaveToken(named, forge) : named;
}

/**
 * The pull request workflow, through chant's generator with plywood's words
 * and the image and install lines (src/images.ts), after the waves spec and
 * its Op, and then the waves workflow the merge updates in
 * (src/waves-workflow.ts), as `plywood ci` writes them.
 */
async function workflowStep(
  chant: ChantProduct,
  root: string,
  doc: RawConfig,
  settings: ChantSettings,
  forge: ForgeKind,
  opts: InitOptions,
  spec: OpWavesSpec | undefined,
  table: ExitTable,
  io: InitIo,
): Promise<InitFile[]> {
  const output = WORKFLOW_FILE[forge];
  const env = opts.env ?? planEnvironment(doc);
  let plan;
  let problem: string | undefined;
  try {
    // plywood#28: with a control repo, the note job reads its records for the cross-stack edges (chant#4619).
    const { noteControlTarget } = await import("./control");
    const control = await noteControlTarget(doc, root);
    plan = workflowPlan(chant, doc, forge, env, spec, {
      engine: chantPipelineOptions(settings.pipeline),
      repository: await repositoryPipeline(root, forge, env, repositoryUses(doc, settings.pipeline.image)),
      ...(control ? { control } : {}),
    });
  } catch (e) {
    problem = (e as Error).message;
  }
  const promoted = promotionOf(doc) !== undefined;
  // plywood#18: the waves tell plywood.yml's control repo how they ended, from the pipeline's file under promotion and from the waves spec otherwise.
  const { wavesWithControl } = await import("./control");
  const controlled = plan ? await wavesWithControl(root, doc, plan.jobs) : {};
  if ("error" in controlled) return [{ file: output, status: "failed", note: `control: ${controlled.error}` }];
  const waveJobs = controlled.waves;
  const identity = settings.ci.identity;
  const engine = { ...wavesEngine(settings.pipeline), ...(plan && !promoted ? { ...mergeJobsOf(plan), ...noteScheduleOf(plan), ...(waveJobs ? recordPlansLogin(identity ? { cloud: identity.cloud, env } : undefined, waveJobs.spec) : {}) } : {}) };
  const out: InitFile[] = spec
    ? [
        put(root, WAVES_SPEC_FILE, wavesSpecText((promoted ? plan?.jobs.waves : waveJobs)?.spec ?? spec, engine), opts.dryRun),
        // plywood#22: the Op the spec names, which chant's waves generator discovers from a *.op.ts file.
        put(root, UP_OP_FILE, upOpFile(spec), opts.dryRun),
      ]
    : [];
  if (!plan) return [...out, { file: output, status: "failed", ...(problem ? { note: problem } : {}) }];
  if (opts.dryRun) return [...out, { file: output, status: "skipped", note: "--dry-run: chant's generator was not run" }];
  /** The pull request workflow; false when chant's generator refused it. */
  const pullRequest = async (): Promise<boolean> => {
    const written = await writeWorkflow({ root, forge, env, output, options: withWrittenWaves(plan.options, waveJobs?.spec) });
    if (written.status === "failed") {
      out.push({ file: output, status: "failed", note: `chant's generator refused, and any file there before is as it was: ${written.error}` });
      return false;
    }
    const notes = [...(written.kept.length ? [`kept your own: ${written.kept.join(", ")}`] : []), ...plan.notes];
    out.push({ file: output, status: written.status, ...(notes.length ? { note: notes.join("; ") } : {}) });
    if (written.root) out.push({ file: written.root.file, status: written.root.status, ...(written.root.notice ? { note: written.root.notice } : {}) });
    return true;
  };
  // GitLab's root file admits the pipelines of the files it includes, so it is written after them.
  if (forge !== "gitlab" && !(await pullRequest())) return out;
  if (waveJobs && promoted) {
    // plywood#156: under promotion, .chant/pipeline.ts and chant's pipeline workflows, as plywood ci writes them.
    const { repositoryStacks, writePipelineJobs } = await import("./pipeline-jobs");
    const stageIo = { ...io, cwd: root };
    const code = await writePipelineJobs(chant, { doc, settings, forge, spec: waveJobs.spec, words: plan.words, ...mergeJobsOf(plan), ...recordJobOf(plan, forge), ...(controlled.control ? { control: controlled.control } : {}), env, check: false, stacks: await repositoryStacks(root, doc, settings) }, table, stageIo);
    if (code !== table.done) out.push({ file: ".chant/pipeline.ts", status: "failed", note: `the pipeline: exit ${code}` });
  } else if (waveJobs) {
    const code = await writeWaveJobs(chant, forge, waveJobs, plan.words, table, { ...io, cwd: root }, engine);
    if (code !== table.done) out.push({ file: WAVES_OUTPUT_DIR[forge], status: "failed", note: `the waves workflow: chant exited ${code}` });
  }
  if (forge === "gitlab") await pullRequest();
  return out;
}

/** The bucket check for each distinct self-managed backend; the lines to print. */
async function bucketStep(detected: Detected, doc: RawConfig, env: NodeJS.ProcessEnv, reports: BucketReport[]): Promise<string[]> {
  const listed = configuredStacks(doc);
  const urls = new Set<string>();
  for (const s of detected.stacks) {
    const project = detected.projects.find((p) => p.dir === s.dir && p.name === s.project) ?? { backendUrl: undefined };
    const b = backendOf(project, { ...(listed[s.key]?.backend ? { stack: listed[s.key]!.backend } : {}), ...(typeof doc.backend === "string" ? { all: doc.backend } : {}) }, env);
    if (b.url && !isPulumiCloud(b.url)) urls.add(b.url);
  }
  const targets = [...urls].map((u) => bucketTarget(u, env)).filter((t) => t !== undefined);
  if (targets.length === 0) return [];
  const check = await chantBucketCheck();
  const lines: string[] = ["State buckets:"];
  for (const t of targets) {
    if (!t.ok) {
      lines.push(`  ${t.label}: not checked; ${t.reason}`);
      continue;
    }
    try {
      const report = await check.checkBucket(t.target, { namespaces: t.namespaces });
      reports.push(report);
      lines.push(...bucketLines(report));
    } catch (e) {
      lines.push(`  ${t.label}: not checked; ${(e as Error).message}`);
    }
  }
  return lines;
}

/**
 * The adopt previews for the stacks plywood.yml puts on a `plunge+` backend,
 * and plywood.adopt.op.ts for the ones not adopted yet (src/init/adopt.ts).
 */
async function adoptStep(
  root: string,
  detected: Detected,
  doc: RawConfig,
  env: NodeJS.ProcessEnv,
  declaration: Record<string, unknown> | undefined,
  dryRun: boolean,
  files: InitFile[],
  notes: string[],
  todo: string[],
): Promise<AdoptPreview[]> {
  const listed = configuredStacks(doc);
  const all = typeof doc.backend === "string" ? doc.backend : undefined;
  const targets: Array<{ key: string; project: string; projectDir: string; dir: string; stack: string; url: string }> = [];
  for (const s of detected.stacks) {
    const project = detected.projects.find((p) => p.dir === s.dir && p.name === s.project) ?? { backendUrl: undefined };
    const own = listed[s.key];
    const b = backendOf(project, { ...(own?.backend ? { stack: own.backend } : {}), ...(all ? { all } : {}) }, env);
    if (b.url && /^plunge\+/.test(b.url)) targets.push({ key: s.key, project: s.project, projectDir: s.dir, dir: own?.dir ?? s.dir, stack: s.stack, url: b.url });
  }
  if (targets.length === 0) return [];
  const chant = await chantAdopt();
  const previews = await adoptPreviews(targets, chant, root);
  notes.push(...adoptLines(previews));
  const left = stacksToAdopt(targets, previews);
  if (left.length === 0) {
    if (existsSync(join(root, ADOPT_OP_FILE))) files.push({ file: ADOPT_OP_FILE, status: "kept", note: "every stack is adopted; delete it" });
    return previews;
  }
  const rows = left.map((t) => ({ member: memberOfDir(declaration, t.projectDir) ?? slug(t.project), dir: t.dir, stack: t.stack, url: t.url }));
  files.push(put(root, ADOPT_OP_FILE, adoptOpFile(rows), dryRun));
  todo.push(...adoptTodo(rows));
  return previews;
}

/** With a kept plywood.yml, the keys `--engine plunge` would set, for the person to add. */
function keptPlungeLines(kept: string, detected: Detected, env: NodeJS.ProcessEnv): string[] {
  const step = engineStep({ engine: "plunge", detected, env });
  const entries = Object.entries(step.keys);
  if (entries.length === 0) return step.notes;
  const yaml = entries.map(([k, v]) => emitYAMLEntry(k, v)).join("\n").split("\n").filter((l) => l !== "");
  return [...step.notes, `To move to plunge, set these keys in ${kept}:`, ...yaml.map((l) => `    ${l}`)];
}

/** The secrets and settings left for the person. */
function todoLines(detected: Detected, doc: RawConfig, forge: ForgeKind, env: NodeJS.ProcessEnv, required: string): string[] {
  // The pulumi lexicon and the forge lexicons come with plywood: they are runtime dependencies at the chant pin (plywood#9 ruling A1, plywood#22).
  const out: string[] = [];
  const all = typeof doc.backend === "string" ? doc.backend : undefined;
  const cloud = detected.projects.some((p) => isPulumiCloud(backendOf(p, all ? { all } : {}, env).url));
  const where = forge === "gitlab" ? "CI/CD variables" : "repository secrets";
  const traded = identityClouds(doc);
  if (cloud && traded.includes("pulumi")) {
    out.push(`Add an OIDC issuer for this ${forge} repository in Pulumi Cloud organization ${pulumiCloudOf(doc).org}, with a policy for each token identity names; no Pulumi token goes in the ${where}`);
  } else if (cloud) {
    out.push(`Set pulumi_cloud.org and identity.preview.pulumi and identity.up.pulumi in plywood.yml, so each job trades its OIDC token for its own Pulumi Cloud token, or add PULUMI_ACCESS_TOKEN_PREVIEW and PULUMI_ACCESS_TOKEN_UP to the ${where}`);
  }
  if (traded.some((c) => c !== "pulumi")) out.push(`Let each role identity names trust this repository's OIDC tokens: each preview role for the preview jobs, and each up role for the up jobs' own token alone. '${PRODUCT} config identities' prints each policy; once they are set, add up_trust: separate to identity`);
  else if (!cloud) out.push("Give the preview job and the update job their cloud access, each its own role through OIDC (identity in plywood.yml); the backend bucket's read and write go with them");
  out.push(`Make ${required} a required status on ${detected.defaultBranch}`);
  return out;
}

/** The text init prints for a result. */
export function initLines(r: InitResult): string[] {
  const out: string[] = [];
  out.push(`${PRODUCT} init: ${r.stacks.length} stack${r.stacks.length === 1 ? "" : "s"} on ${r.forge.kind} (${r.forge.because})`);
  for (const w of r.waves) out.push(`  wave ${w.name}: ${w.stacks.join(", ")}`);
  if (r.waves.length > 1) out.push(`  the first wave, ${r.waves[0]!.name}, is the canary`);
  if (r.imported) out.push(...importLines(r.imported));
  out.push("Files:");
  for (const f of r.files) out.push(`  ${f.status.padEnd(9)} ${f.file}${f.note ? `: ${f.note}` : ""}`);
  if (r.notes.length) out.push(...r.notes.map((n) => (n.startsWith("  ") || n.endsWith(":") ? n : `- ${n}`)));
  if (r.todo.length) out.push("Left for you:", ...r.todo.map((t) => `  - ${t}`));
  return out;
}

/** `plywood init`, from the CLI. */
export async function init(args: string[], json: boolean, table: ExitTable, io: InitIo): Promise<number> {
  return runCommand("init", parseInitArgs(args), json, table, io);
}

/**
 * `plywood import <source> [<file>...]`: init with plywood.yml read from
 * another pipeline's settings (plywood#21), and init's flags. `init --from
 * <source>[=<file>]` is its older name.
 */
export async function importSettings(args: string[], json: boolean, table: ExitTable, io: InitIo): Promise<number> {
  return runCommand("import", parseImportArgs(args), json, table, io);
}

async function runCommand(command: "init" | "import", parsed: ReturnType<typeof parseInitArgs>, json: boolean, table: ExitTable, io: InitIo): Promise<number> {
  if ("printPrompt" in parsed) {
    const prompt = template("agent-prompt.md").trimEnd();
    io.out(json ? jsonLine("init", table.done, { prompt }) : prompt);
    return table.done;
  }
  if ("error" in parsed) {
    io.err(`${PRODUCT}: ${parsed.error}`);
    if (json) io.out(jsonLine(command, table.failed, { error: parsed.error }));
    return table.failed;
  }
  const r = await runInit(parsed, table, json ? { ...io, ask: undefined } : io);
  const { ok: _ok, exitCode, ...fields } = r;
  if (json) io.out(jsonLine(command, exitCode, fields));
  else for (const line of initLines(r)) (r.ok ? io.out : io.err)(line);
  return r.exitCode;
}
