/**
 * `plywood control`: the control repo (plywood#18), on chant's
 * `@intentius/chant/ci-control` (chant#4568). plywood holds the words, the
 * keys a control repo may set for a repository, their check, and the
 * generator reconcile runs; chant holds the dispatch, the entries on the
 * ledger and reconcile itself.
 *
 *   control init [--forge <kind>] [--dry-run]
 *       in the control repo: its own workflow, which runs a repository's
 *       dependents once that repository tells it a stack applied (the forge
 *       lexicon's generateControlPipeline, at the chant release plywood pins)
 *   control put <host/owner/name>|defaults [--settings <yml>] [--approver <glob>=<role>[:<quorum>]]...
 *       [--pin pulumi=<v>|plunge=<v>|image=<ref>]... [--estate <name>]... [--by <who>] [--dry-run]
 *       in the control repo: one entry's settings, laid over its current
 *       ones, as a new version on the ledger (putControlEntry)
 *   control import <yml> [--by <who>] [--dry-run]
 *       in the control repo: a reviewed file of `defaults` and `projects`
 *       as entries (importControlConfig), for a pipeline on the control
 *       repo's default branch, so each change is a merged pull request
 *   control list | control retire <host/owner/name>
 *   control reconcile [--apply] [--project <host/owner/name>]
 *       each repository's plywood.yml and files from its entry, through
 *       plywood init; --apply opens a pull request on each one that changes
 *   control dispatch [--sha <sha>]
 *       in a repository: tell plywood.yml's control repo that this commit
 *       applied (dispatchControl), for a job of the repository's own
 *
 * `plywood ci` puts plywood.yml's `control` into the waves spec (chant#4617,
 * {@link wavesControl}), and chant's op-wave
 * generator adds the job that tells the control repo how the waves ended,
 * so the repository needs no dispatch job of its own.
 *
 * An entry's settings are plywood.yml keys, any of them but `control`: the
 * repository names its own control repo. Entries are records on the control repo's ledger; nothing
 * here writes git, and nothing pushes: the commands say what to push.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OpWavesSpec } from "@intentius/chant/op";
import { emitYAMLEntry, parseYAML } from "@intentius/chant/yaml";
import { checkConfig, CONFIG_NAMES, findConfig, loadConfig, parseConfig, type RawConfig } from "./config/index";
import { applyWhenOf } from "./config/apply";
import { controlOf } from "./config/control";
import { readVocabulary } from "./config/vocabulary";
import { isObject } from "./config/types";
import type { ExitTable } from "./exit-codes";
import { pickForge } from "./forge";
import { repoName, repoRoot } from "./init/detect";
import type { ForgeKind, ProductPipelineJobs } from "./chant-product";
import { sayBeforeWriting } from "./moved-defaults";
import { positionals, takeFlag, usage, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS, type ProductWordsInput } from "./words";
import { jsonLine } from "./envelope";
import type { CiControlModule, ControlFileChange, ControlSettingsValidator, ControlTarget, ControlWriteOptions, ReconcileTarget } from "@intentius/chant/product/api";

export type { CiControlModule as ChantControl } from "@intentius/chant/product/api";

/** The plywood.yml key a repository keeps to itself: which control repo it answers to. */
export const OWN_KEY = "control";

/** The top-level keys with two spellings: an entry's one takes the place of the repository's other. */
const SPELLED_TWICE: readonly (readonly [string, string])[] = [["ephemeral", "review_stacks"], ["runner", "runners"]];

type Settings = Record<string, unknown>;

/**
 * plywood.yml's `control` as the waves spec's `control` (chant#4617): its
 * settings with `member` resolved, since a spec has no repository name to
 * default it to. `none` when plywood.yml has no control key.
 */
export async function wavesControl(cwd: string): Promise<{ control: NonNullable<OpWavesSpec["control"]>; repo: string } | { none: true } | { error: string }> {
  const file = findConfig(cwd);
  const settings = file ? controlOf(loadConfig(file).doc) : undefined;
  if (settings === undefined) return { none: true };
  const chant = await chantControl();
  const target = await controlTarget(chant, cwd);
  if ("error" in target) return target;
  // The order the spec file has always had, so a rewrite leaves a committed one as it is.
  const { repo, op, forge, tokenSecret, readTokenSecret, ref, apiBase, release } = settings;
  const control = {
    repo,
    op,
    ...(forge !== undefined ? { forge } : {}),
    member: target.member,
    ...(tokenSecret !== undefined ? { tokenSecret } : {}),
    ...(readTokenSecret !== undefined ? { readTokenSecret } : {}),
    ...(ref !== undefined ? { ref } : {}),
    ...(apiBase !== undefined ? { apiBase } : {}),
    ...(release !== undefined ? { release } : {}),
  };
  return { control, repo: target.repo };
}

/**
 * The waves of `jobs` with plywood.yml's control on their spec, as `plywood
 * ci` and `plywood init` hand them to chant's generators. A plan whose waves
 * no job runs keeps them as they are: an update before merge has none, and
 * under `apply.when: release` the first environment's promote runs them, and
 * chant adds the dispatch after it (chant#5677).
 */
export async function wavesWithControl(cwd: string, doc: RawConfig, jobs: Pick<ProductPipelineJobs, "waves" | "record">): Promise<{ waves?: ProductPipelineJobs["waves"]; control?: OpWavesSpec["control"]; repo?: string } | { error: string }> {
  const { waves } = jobs;
  if (!waves || (jobs.record && applyWhenOf(doc) !== "release")) return waves ? { waves } : {};
  const found = await wavesControl(cwd);
  if ("error" in found) return found;
  if ("none" in found) return { waves };
  return { waves: { ...waves, spec: { ...waves.spec, control: found.control } }, control: found.control, repo: found.repo };
}

/**
 * The control repo the note job reads (plywood#28, chant#4619): plywood.yml's
 * `control` resolved to chant's target, or undefined when plywood.yml has
 * none or the settings do not check. `plywood ci` and `plywood init` pass it to productPipelineJobs,
 * which hands back the note job's read step as `post.control`.
 */
export async function noteControlTarget(doc: RawConfig, root: string): Promise<ControlTarget | undefined> {
  const settings = controlOf(doc);
  if (!settings) return undefined;
  const chant = await chantControl();
  if (chant.controlSettingsProblems(settings).length > 0) return undefined;
  try {
    return chant.resolveControlTarget(settings, repoName(root));
  } catch {
    return undefined;
  }
}

let cached: Promise<CiControlModule> | undefined;

/** chant's control repo (`@intentius/chant/ci-control`, chant#4568). */
export function chantControl(): Promise<CiControlModule> {
  cached ??= import("@intentius/chant/ci-control");
  return cached;
}

/** Tests stand in a fake chant. `reset` goes back to the real import. */
export function setChantControlForTests(fake: CiControlModule | "reset"): void {
  cached = fake === "reset" ? undefined : Promise.resolve(fake);
}

/** The problems with an entry's settings, as plywood.yml's checks see those keys. */
export const validateControlSettings: ControlSettingsValidator = (_entry, _project, settings) => {
  const out: string[] = [];
  if (OWN_KEY in settings) out.push(`${OWN_KEY} is not a key a control repo sets; each repository names its own control repo`);
  const { [OWN_KEY]: _own, ...rest } = settings;
  for (const p of checkConfig({ doc: readVocabulary(rest), written: rest })) if (p.severity === "error") out.push(`${p.key} ${p.message}`);
  return out;
};

/** The settings for a repository: the defaults, with its own entry laid over. */
export function projectSettings(defaults: Settings | undefined, own: Settings): Settings {
  return { ...(defaults ?? {}), ...own };
}

/** `--approver <glob>=<role>[:<quorum>]` and `--pin <tool>=<version>` laid over `base`. */
export function settingsFromFlags(base: Settings, approvers: readonly string[], pins: readonly string[]): { settings: Settings } | { error: string } {
  const out: Settings = structuredClone(base);
  for (const a of approvers) {
    const m = /^([^=]+)=([^:=]+)(?::(\d+))?$/.exec(a);
    if (!m) return { error: `--approver takes <stack glob>=<role>[:<quorum>], such as 'shop/prod-*=sre:2', not '${a}'` };
    const rules = isObject(out.approval_rules) ? { ...(out.approval_rules as Settings) } : {};
    rules[m[1]!] = { role: m[2]!, ...(m[3] ? { quorum: Number(m[3]) } : {}) };
    out.approval_rules = rules;
  }
  for (const p of pins) {
    const m = /^(pulumi|plunge|image)=(.+)$/.exec(p);
    if (!m) return { error: `--pin takes pulumi=<version>, plunge=<version> or image=<ref>, not '${p}'` };
    out[m[1]!] = m[2]!;
  }
  return { settings: out };
}

/** Every value of a repeated flag, and the arguments without them. */
function takeAll(args: string[], flag: string): { values: string[]; rest: string[]; missing: boolean } {
  const values: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== flag) {
      rest.push(args[i]!);
      continue;
    }
    const v = args[i + 1];
    if (v === undefined || v.startsWith("--")) return { values, rest: args, missing: true };
    values.push(v);
    i++;
  }
  return { values, rest, missing: false };
}

function readYamlFile(cwd: string, file: string): Settings {
  const doc = parseYAML(readFileSync(join(cwd, file), "utf8"));
  if (!isObject(doc)) throw new Error(`${file} must be a mapping`);
  return doc;
}

/** `plywood control <sub> ...`. */
export async function control(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const [sub, ...rest] = args;
  const subs = ["init", "put", "import", "list", "retire", "reconcile", "dispatch"];
  if (!sub || !subs.includes(sub)) return usage(`control takes one of ${subs.join(", ")}`, table, io);
  const chant = await chantControl();
  const emit: Emit = (code, fields, lines) => {
    if (json) io.out(jsonLine(`control ${sub}`, code, fields));
    else for (const l of lines) io.out(l);
  };
  try {
    switch (sub) {
      case "init":
        return await controlInit(chant, rest, emit, table, io);
      case "dispatch":
        return await controlDispatch(chant, rest, emit, table, io);
      case "reconcile":
        return await controlReconcile(chant, rest, emit, table, io);
      default:
        return await controlEntries(chant, sub, rest, emit, table, io);
    }
  } catch (e) {
    io.err(`${PRODUCT} control ${sub}: ${(e as Error).message}`);
    return table.failed;
  }
}

type Emit = (code: number, fields: object, lines: string[]) => void;

/** The forge lexicon's generateControlPipeline, at the chant release plywood pins. */
async function forgeControlPipeline(forge: ForgeKind): Promise<(options: { words: ProductWordsInput }) => { path: string; content: string; notes: readonly string[] }> {
  switch (forge) {
    case "github":
      return (await import("@intentius/chant-lexicon-github/components/control-pipeline")).generateControlPipeline;
    case "gitlab":
      return (await import("@intentius/chant-lexicon-gitlab/components/control-pipeline")).generateControlPipeline;
    case "forgejo":
      return (await import("@intentius/chant-lexicon-forgejo/components/control-pipeline")).generateControlPipeline;
  }
}

async function controlInit(chant: CiControlModule, args: string[], emit: Emit, table: ExitTable, io: StageIo): Promise<number> {
  const forgeFlag = takeFlag(args, "--forge");
  if (forgeFlag.missing) return usage("--forge takes github, gitlab or forgejo", table, io);
  const extra = forgeFlag.rest.filter((a) => a !== "--dry-run");
  if (extra.length) return usage(`control init does not take ${extra.join(" ")}`, table, io);
  const dryRun = forgeFlag.rest.includes("--dry-run");
  // A control repo needs no plywood.yml, so the remote is what names its forge.
  const root = repoRoot(io.cwd);
  const picked = pickForge(root, {}, forgeFlag.value);
  if ("error" in picked) return usage(picked.error, table, io);
  const forge = picked.kind;
  io.err(`${PRODUCT} control init: forge ${forge} (${picked.because})`);
  const generate = await forgeControlPipeline(forge);
  const file = generate({ words: PRODUCT_WORDS });
  const path = join(root, file.path);
  const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
  const status = before === file.content ? "unchanged" : "written";
  if (!dryRun && status === "written") {
    const { mkdirSync } = await import("node:fs");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
  emit(table.done, { forge, file: file.path, status, dryRun, notes: file.notes }, [
    `${PRODUCT} control init: ${file.path} ${dryRun && status === "written" ? "would be written" : status}`,
    ...file.notes.map((n) => `  to do: ${n}`),
  ]);
  return table.done;
}

async function controlDispatch(chant: CiControlModule, args: string[], emit: Emit, table: ExitTable, io: StageIo): Promise<number> {
  const shaFlag = takeFlag(args, "--sha");
  if (shaFlag.missing || shaFlag.rest.length) return usage("control dispatch takes only --sha <commit>", table, io);
  const sha = shaFlag.value ?? io.env.GITHUB_SHA ?? io.env.CI_COMMIT_SHA;
  if (!sha) return usage("control dispatch needs --sha, or GITHUB_SHA or CI_COMMIT_SHA set", table, io);
  const target = await controlTarget(chant, io.cwd);
  if ("error" in target) return usage(target.error, table, io);
  const r = await chant.dispatchControl(target, { member: target.member, op: target.op, sha }, { env: io.env, words: PRODUCT_WORDS });
  emit(table.done, { repo: target.repo, member: target.member, op: target.op, sha, status: r.status }, [
    `${PRODUCT} control dispatch: told ${target.repo} that ${target.member} applied ${sha.slice(0, 8)} (HTTP ${r.status})`,
  ]);
  return table.done;
}

/** plywood.yml's control repo, resolved and checked by chant. */
export async function controlTarget(chant: CiControlModule, cwd: string): Promise<ControlTarget | { error: string }> {
  const file = findConfig(cwd);
  if (!file) return { error: `no plywood.yml in ${cwd} or above it` };
  const settings = controlOf(loadConfig(file).doc);
  if (!settings) return { error: `${file} has no control key` };
  const problems = chant.controlSettingsProblems(settings);
  if (problems.length) return { error: problems.join("; ") };
  return chant.resolveControlTarget(settings, repoName(dirname(file)));
}

async function controlEntries(chant: CiControlModule, sub: string, args: string[], emit: Emit, table: ExitTable, io: StageIo): Promise<number> {
  const port = chant.gitControlLedger({ cwd: io.cwd });
  const byFlag = takeFlag(args, "--by");
  if (byFlag.missing) return usage("--by takes a name", table, io);
  const dryRun = byFlag.rest.includes("--dry-run");
  const opts: ControlWriteOptions = { product: PRODUCT, validate: validateControlSettings, ...(byFlag.value ? { by: byFlag.value } : {}), ...(dryRun ? { dryRun } : {}) };
  const pushLine = dryRun ? [] : [`  push it: git push origin chant/lifecycle (the control repo's ledger)`];
  let rest = byFlag.rest.filter((a) => a !== "--dry-run");

  if (sub === "list") {
    if (rest.length) return usage(`control list does not take ${rest.join(" ")}`, table, io);
    const entries = await chant.readControlEntries(port, { validate: validateControlSettings });
    emit(table.done, { entries }, entries.length ? entries.map((e) => `${e.id}  ${e.project ?? "defaults"}  ${JSON.stringify(e.settings)}${e.estates.length ? `  estates ${e.estates.join(", ")}` : ""}`) : ["the control repo has no entries"]);
    return table.done;
  }
  if (sub === "retire") {
    if (rest.length !== 1) return usage("control retire takes one host/owner/name", table, io);
    const r = await chant.retireControlEntry(port, rest[0]!, opts);
    emit(table.done, { ...r, dryRun }, [`${PRODUCT} control retire: ${rest[0]} ${r.status} (${r.id})`, ...pushLine]);
    return table.done;
  }
  if (sub === "import") {
    if (rest.length !== 1) return usage("control import takes one file of defaults and projects", table, io);
    const doc = readYamlFile(io.cwd, rest[0]!);
    const projects = isObject(doc.projects) ? (doc.projects as Record<string, Settings>) : {};
    const estates = isObject(doc.estates) ? (doc.estates as Record<string, string[]>) : undefined;
    const results = await chant.importControlConfig(port, { ...(isObject(doc.defaults) ? { defaults: doc.defaults } : {}), projects, ...(estates ? { estates } : {}) }, opts);
    emit(table.done, { results, dryRun }, [...results.map((r) => `${PRODUCT} control import: ${r.entry} ${r.status} (${r.id})`), ...pushLine]);
    return table.done;
  }
  // put
  const file = takeFlag(rest, "--settings");
  const approvers = takeAll(file.rest, "--approver");
  const pins = takeAll(approvers.rest, "--pin");
  const estates = takeAll(pins.rest, "--estate");
  if (file.missing || approvers.missing || pins.missing || estates.missing) return usage("--settings, --approver, --pin and --estate each take a value", table, io);
  rest = positionals(estates.rest);
  if (rest.length !== 1 || estates.rest.length !== 1) return usage("control put takes one host/owner/name, or defaults, and its flags", table, io);
  const which = rest[0]!;
  const entry = which === "defaults" ? ("defaults" as const) : ("project" as const);
  const current = (await chant.readControlEntries(port, { lenient: true })).find((e) => (entry === "defaults" ? e.entry === "defaults" : e.project === which));
  const fromFile = file.value ? readYamlFile(io.cwd, file.value) : {};
  const made = settingsFromFlags({ ...(current?.settings ?? {}), ...fromFile }, approvers.values, pins.values);
  if ("error" in made) return usage(made.error, table, io);
  const { settings } = made;
  const r = await chant.putControlEntry(
    port,
    { entry, ...(entry === "project" ? { project: which } : {}), settings, ...(estates.values.length ? { estates: estates.values } : {}) },
    { ...opts, expect: current?.digest ?? "" },
  );
  emit(table.done, { ...r, settings, dryRun }, [`${PRODUCT} control put: ${which} ${r.status} (${r.id})`, ...(r.status === "unchanged" ? [] : pushLine)]);
  return table.done;
}

/**
 * plywood.yml in `dir` with the control repo's keys laid over, as text, or
 * undefined when it already holds them. A plywood.yml with no other key is
 * written from those keys alone, so init fills the rest.
 */
export function controlledConfigText(existing: string | undefined, settings: Settings): string | undefined {
  const parsed = existing ? parseConfig(existing) : undefined;
  const doc: RawConfig = parsed ? (parsed.written ?? parsed.doc) : {};
  const keys = Object.keys(settings).filter((k) => k !== OWN_KEY);
  const changed = keys.some((k) => JSON.stringify(doc[k]) !== JSON.stringify(settings[k]));
  if (!changed && existing !== undefined) return undefined;
  const next: RawConfig = { ...doc };
  for (const k of keys) {
    for (const pair of SPELLED_TWICE) if (pair.includes(k)) for (const other of pair) delete next[other];
    next[k] = settings[k];
  }
  return (
    Object.entries(next)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => emitYAMLEntry(k, v))
      .join("\n") + "\n"
  );
}

/** reconcile's generator: the repository's plywood.yml from its entry, then plywood init over it. `say` takes what init says before it writes, with the project's name. */
export function controlGenerator(table: ExitTable, env: NodeJS.ProcessEnv, say: (line: string) => void = () => {}): (dir: string, target: ReconcileTarget) => Promise<ControlFileChange[]> {
  return async (dir, target) => {
    const name = CONFIG_NAMES.find((n) => existsSync(join(dir, n))) ?? "plywood.yml";
    const path = join(dir, name);
    const existing = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    const text = controlledConfigText(existing, target.settings);
    const changes: ControlFileChange[] = [];
    if (existing !== undefined) {
      const config = parseConfig(text ?? existing, path);
      const picked = pickForge(dir, config.doc);
      if (!("error" in picked)) for (const n of (await sayBeforeWriting(config, { root: dir, forge: picked.kind, env }, () => {})).notices) say(`${n} (project: ${target.key})`);
    }
    if (text !== undefined) {
      changes.push({ path: name, status: existing === undefined ? "created" : "updated" });
      if (!target.dryRun) writeFileSync(path, text);
    }
    if (target.dryRun && text !== undefined) return changes;
    // init over the new plywood.yml: the waves spec, the workflow and the rest follow it.
    const { runInit } = await import("./init");
    const r = await runInit({ env: "production", bucketCheck: false, dryRun: target.dryRun, yes: true }, table, { out: () => {}, err: () => {}, cwd: dir, env });
    for (const f of r.files) {
      if (f.status === "written" && !changes.some((c) => c.path === f.file)) changes.push({ path: f.file, status: existsSync(join(dir, f.file)) ? "updated" : "created" });
      if (f.status === "failed") throw new Error(`plywood init in ${target.key}: ${f.file} ${f.note ?? "failed"}`);
    }
    if (!r.ok) throw new Error(`plywood init in ${target.key}: ${r.notes.at(-1) ?? "failed"}`);
    return changes;
  };
}

async function controlReconcile(chant: CiControlModule, args: string[], emit: Emit, table: ExitTable, io: StageIo): Promise<number> {
  const projectFlag = takeFlag(args, "--project");
  if (projectFlag.missing) return usage("--project takes host/owner/name", table, io);
  const extra = projectFlag.rest.filter((a) => a !== "--apply");
  if (extra.length) return usage(`control reconcile does not take ${extra.join(" ")}`, table, io);
  const mode = projectFlag.rest.includes("--apply") ? ("apply" as const) : ("dry-run" as const);
  const entries = await chant.readControlEntries(chant.gitControlLedger({ cwd: io.cwd }), { validate: validateControlSettings });
  const { defaults, projects } = chant.controlConfig(entries);
  const list = Object.entries(projects).map(([key, own]) => ({ key, settings: projectSettings(defaults, own) }));
  const notices: string[] = [];
  const say = (line: string): void => {
    notices.push(line);
    io.err(line);
  };
  const outcomes = await chant.reconcileProjects(list, {
    mode,
    words: PRODUCT_WORDS,
    generate: controlGenerator(table, io.env, say),
    env: io.env,
    ...(projectFlag.value ? { project: projectFlag.value } : {}),
  });
  const failed = outcomes.some((o) => o.status === "failed");
  const code = failed ? table.failed : table.done;
  emit(code, { mode, outcomes, notices }, chant.describeReconcile(outcomes, mode).split("\n"));
  return code;
}
