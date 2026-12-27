/**
 * Stack operations behind a gate (plywood#16): `plywood state export`,
 * `state unlock`, `move` and `rollback`. plywood holds the verbs and the
 * text; chant's pulumi lexicon runs each one (chant#4578, #4542, #4562).
 * `export` and `cancel` are the first two's older names, which src/cli.ts
 * still reads.
 *
 *   plywood state export <stack> --out <file> [--version <n>]
 *       gatedStackExport: a gated request `stack-export` on the workspace
 *       ledger. Once a second person approves it, `stack export` runs and
 *       the file lands mode 600 at --out on the requester's machine. chant
 *       refuses it in CI, inside a git working tree, and over a file that
 *       exists, before anything is asked.
 *   plywood state unlock <stack> --lock <id>
 *       gatedStackCancel: `stack-cancel` of that lock id. After the approval
 *       chant checks the stack still holds that lock, then runs `pulumi
 *       cancel --yes`. A plunge stack is refused: plunge keeps no stack lock.
 *   plywood move <urn>... --from <stack> --to <stack>
 *       gatedStackMove: `stack-move`. Both stacks preview first, and the
 *       move runs only when the previews change nothing but the moved
 *       resources; then `pulumi state move`, or `plunge stack move` by
 *       markers on plunge (plunge#56), and both stacks preview again.
 *   plywood move <stack> --onto plunge
 *       chant's PulumiAdoptOp (chant#4562) as `plywood init --engine plunge`
 *       writes it (plywood.adopt.op.ts): `chant run plywood-adopt`, which
 *       stops at each stack's gate.
 *   plywood rollback <stack> [--digest <sha256:...>]
 *   plywood rollback <env> --release <name>   (--env <env> is its alias)
 *       chant components rollback (chant#4542): the release's recorded
 *       program previews against the stack, the release gate binds that
 *       preview, and the update runs once it is approved.
 *   plywood promote --to <env> [--release <name>]
 *       chant components promote: the release the environment before runs,
 *       or the one named, previews against --to's stacks, the release gate
 *       binds that preview, and the update runs once it is approved.
 *   plywood action <stack> <name>
 *       gatedStackAction (chant#4654), in src/actions.ts: the replacement of
 *       a command resource plywood.yml names under the stack's actions.
 *
 * Each request is approved with `plywood approve <gate> --op
 * pulumi-stack-ops --plan <digest>`, the line a waiting request prints
 * (chant fills it from {@link APPROVE_COMMAND}, chant#4911), and
 * the requester runs the same command again to carry it out. The requester's
 * own approval never counts.

 */
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { actorFromEnv } from "@intentius/chant/actor";
import type { ForgeTargetOptions } from "@intentius/chant/pr-forge";
import type * as PulumiLexicon from "@intentius/chant-lexicon-pulumi";
import type { PulumiStackExportResult, PulumiStackMoveResult, PulumiStackOpOutcome } from "@intentius/chant-lexicon-pulumi";
import { toChantSettings, type ChantMemberSettings } from "./chant-config";
import { applyWhenOf } from "./config/apply";
import { approvalSet, DEFAULT_APPROVAL } from "./config/approval";
import { pulumiCloudOf } from "./config/identity";
import { checkConfig, findConfig, loadConfig, type PlywoodConfig } from "./config/index";
import { listedPromotionStacks, promotionOf, promotionTargets, stageTargetsOf } from "./config/promotion";
import { stacksOf } from "./config/stacks";
import type { ExitTable } from "./exit-codes";
import { ADOPT_OP, ADOPT_OP_FILE } from "./init/adopt";
import { detectForge, environmentOf, slug } from "./init/detect";
import { explainRefusal } from "./refusals";
import { positionals, takeFlag, usage, withChant, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS, PROMOTE_WORDS, STACK_OP_WORDS, type StackOpVerb } from "./words";
import { jsonLine } from "./envelope";

/** chant's op the requests are recorded under (`PULUMI_STACK_OPS_OP`). */
export const STACK_OPS_OP = "pulumi-stack-ops";

/** What every request takes: the part of `PulumiStackOpCommon` plywood sets; it leaves the runners to chant. */
export type StackOpCommon = Pick<PulumiLexicon.PulumiStackOpCommon, "by" | "rules" | "op" | "ledgerCwd" | "env" | "approveCommand">;

/**
 * The part of chant's pulumi lexicon these verbs call (lexicons/pulumi/src/stack-ops.ts):
 * the gated operations, the lock a cancel releases and a move's destination name (chant#4911).
 */
export type ChantStackOps = Pick<typeof PulumiLexicon, "gatedStackExport" | "gatedStackCancel" | "gatedStackMove" | "PulumiStackOpRefused" | "pulumiStackLockToCancel" | "pulumiMoveDestStack">;

/** The line a waiting request prints, in plywood's words: chant fills the op, the gate, the digest and `--sign` (chant#4911). */
export const APPROVE_COMMAND = `${PRODUCT} approve {gate} --op {op} --plan {digest} {sign}`;

/** Who asks (--by, else chant's `actorFromEnv`) and what every request takes. */
export function requestCommon(by: string | undefined, rules: StackOpCommon["rules"], io: StageIo): StackOpCommon {
  return { by: by ?? actorFromEnv(io.env), rules, op: STACK_OPS_OP, ledgerCwd: io.cwd, env: io.env, approveCommand: APPROVE_COMMAND };
}

/** chant's refusal of a cancel with no `--lock` (`pulumiStackLockToCancel`), in plywood's words. */
function lockRefusal(r: Extract<PulumiLexicon.PulumiLockToCancel, { refusal: string }>, stack: string): string {
  switch (r.refusal) {
    case "read-failed":
      return `${STACK_OP_WORDS.needsLock}. ${r.message}`;
    case "not-listed":
      return STACK_OP_WORDS.lockNotListed(r.backend);
    case "no-lock":
      return STACK_OP_WORDS.noLock(stack);
    case "many-locks":
      return STACK_OP_WORDS.manyLocks(stack, r.ids ?? []);
  }
}

let cachedOps: Promise<ChantStackOps> | undefined;

/** chant's gated stack operations (chant#4578). */
export function chantStackOps(): Promise<ChantStackOps> {
  cachedOps ??= import("@intentius/chant-lexicon-pulumi");
  return cachedOps;
}

/** Tests stand in a fake lexicon. `reset` goes back to the real import. */
export function setChantStackOpsForTests(fake: ChantStackOps | "reset"): void {
  cachedOps = fake === "reset" ? undefined : Promise.resolve(fake);
}

/** A stack as a request names it: plywood.yml's key, its directory, and the `--stack` the engine takes. */
export interface ResolvedStack {
  key: string;
  project: string;
  stack: string;
  dir: string;
  engine?: "pulumi" | "plunge";
  backend?: string;
}

/** The config around `cwd`, checked; an error names the first problem. */
export function readConfig(cwd: string): { config: PlywoodConfig; path: string } | { error: string } {
  const path = findConfig(cwd);
  if (!path) return { error: `no plywood.yml in ${cwd} or above it; run '${PRODUCT} init' first` };
  const config = loadConfig(path);
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) return { error: errors.map((p) => `${path}: ${p.key} ${p.message}`).join("\n") };
  return { config, path };
}

/** The stack `key` names (`project/stack`), from plywood.yml's stacks, or `dir` when given. */
export function resolveStack(config: PlywoodConfig, path: string, key: string, dir?: string): ResolvedStack | { error: string } {
  const [project, stack, extra] = key.split("/");
  if (!project || !stack || extra !== undefined) return { error: `a stack is project/stack, as plywood.yml lists it, not '${key}'` };
  const settings = toChantSettings(config);
  const listed = stacksOf(config.doc);
  const root = dirname(path);
  const member: Partial<ChantMemberSettings> = settings.members.find((m) => m.name === key) ?? settings.memberDefaults;
  if (dir === undefined && Object.keys(listed).length > 0 && !(key in listed)) {
    return { error: `${key} is not under stacks in ${path}; the stacks are ${Object.keys(listed).join(", ")} (or name its directory with --dir)` };
  }
  const at = dir ?? listed[key]?.dir ?? ".";
  return {
    key,
    project,
    stack,
    dir: isAbsolute(at) ? at : resolve(root, at),
    ...(member.engine ? { engine: member.engine } : {}),
    ...(member.backend ? { backend: member.backend } : {}),
  };
}

/**
 * Which approvals count for a request: plywood.yml's `approval` and
 * `approval_rules`, as chant reads them. A request has no pull request to
 * review, so the `pr-review` the waves take by default under rules
 * (src/config/approval.ts `approvalOf`) does not apply here: the mode is
 * plywood.yml's own `approval`, else `ledger`.
 */
export function requestRules(config: PlywoodConfig): StackOpCommon["rules"] {
  const p = toChantSettings(config).pipeline;
  const mode = approvalSet(config.doc.approval) ? config.doc.approval : DEFAULT_APPROVAL;
  // chant's gated request types its rules as plain rules; a group in approval_rules reaches chant as written.
  return { mode, ...(p.quorum?.length ? { quorum: p.quorum } : {}) } as StackOpCommon["rules"];
}

/** The backend a stack names, for the engine's run, when the environment names none. */
export function useBackend(stacks: ResolvedStack[], env: NodeJS.ProcessEnv): string | undefined {
  const named = [...new Set(stacks.map((s) => s.backend).filter((b): b is string => b !== undefined))];
  if (named.length > 1) return `the stacks are on different backends (${named.join(", ")}); a move needs both on one backend`;
  if (named[0] && !env.PULUMI_BACKEND_URL) env.PULUMI_BACKEND_URL = named[0];
  return undefined;
}

/** Print what a request's outcome means, and return chant's code for it. A waiting request's approve line is chant's, from {@link APPROVE_COMMAND}. */
export function reportOutcome<T>(
  verb: StackOpVerb,
  outcome: PulumiStackOpOutcome<T>,
  gate: string,
  done: (result: T) => string,
  json: boolean,
  table: ExitTable,
  io: StageIo,
): number {
  const approveLine = outcome.status === "waiting" || outcome.status === "refused" ? outcome.command : undefined;
  let code: number;
  let text: string;
  switch (outcome.status) {
    case "waiting":
      code = table.waiting;
      text = STACK_OP_WORDS.waiting(verb, approveLine!);
      break;
    case "refused":
      code = table.waiting;
      text = `${outcome.reason}. ${STACK_OP_WORDS.waiting(verb, approveLine!)}`;
      break;
    case "spent":
      code = table.failed;
      text = STACK_OP_WORDS.spent(verb);
      break;
    case "done":
      code = table.done;
      text = done(outcome.result);
      break;
    case "failed":
      // chant#4808: a state that changed between the approval and the write is chant's moved, and nothing ran.
      code = outcome.check === "moved" ? table.moved : table.failed;
      text = `${PRODUCT} ${verb}: ${outcome.error}`;
      break;
  }
  if (json) {
    io.out(jsonLine(verb, code, {
      status: outcome.status, op: STACK_OPS_OP, gate, digest: outcome.digest,
      ...(approveLine ? { approve: approveLine } : {}),
      ...(outcome.status === "done" ? { result: outcome.result } : {}),
      ...(outcome.status === "failed" ? { error: outcome.error, ...(outcome.check ? { check: outcome.check } : {}) } : {}),
      ...(outcome.status === "refused" ? { refusedBy: outcome.by, reason: outcome.reason } : {}),
    }));
  } else (code === table.done ? io.out : io.err)(text);
  return code;
}

/**
 * Run one request. A refusal chant throws before it acts is chant's
 * `failed`, except a run that may hold the lock (`live-run`, or `held` after
 * the approval, which stays unspent): that is chant's `held`, and the same
 * command run again once the run ends carries it out.
 */
async function runRequest(verb: StackOpVerb, json: boolean, table: ExitTable, io: StageIo, call: (ops: ChantStackOps) => Promise<number>): Promise<number> {
  const ops = await chantStackOps();
  try {
    return await call(ops);
  } catch (e) {
    const message = (e as Error).message;
    const refusal = e instanceof ops.PulumiStackOpRefused ? e.code : undefined;
    const code = refusal === "live-run" || refusal === "held" ? table.held : table.failed;
    if (json) io.out(jsonLine(verb, code, { error: message, ...(refusal ? { refusal } : {}) }));
    else io.err(`${PRODUCT} ${verb}: ${message}`);
    return code;
  }
}

/** --by, --dir: the flags every request takes. */
export function commonFlags(args: string[]): { by?: string; dir?: string; rest: string[]; missing?: string } {
  const by = takeFlag(args, "--by");
  const dir = takeFlag(by.rest, "--dir");
  if (by.missing) return { rest: args, missing: "--by" };
  if (dir.missing) return { rest: args, missing: "--dir" };
  return { by: by.value, dir: dir.value, rest: dir.rest };
}

/** `plywood state export|unlock ...`. */
export async function stackState(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "export") return exportStack(rest, json, table, io);
  if (sub === "unlock") return unlockStack(rest, json, table, io);
  return usage(`state takes export or unlock: ${STACK_OP_WORDS.usage["state export"]}, or ${STACK_OP_WORDS.usage["state unlock"]}`, table, io);
}

/**
 * `plywood state export <stack> --out <file> [--version <n>] [--by <name>] [--dir
 * <path>] [--json]`. `--version` is an update number on a backend that
 * numbers its updates (Pulumi Cloud), else the `sha256:` digest of the
 * export; chant's default is the version the stack holds now.
 */
export async function exportStack(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const common = commonFlags(args);
  if (common.missing) return usage(`${common.missing} takes a value`, table, io);
  const out = takeFlag(common.rest, "--out");
  if (out.missing) return usage("--out takes a file path outside the repository", table, io);
  const version = takeFlag(out.rest, "--version");
  if (version.missing) return usage("--version takes the update number, or the sha256: digest of an export, that the stack holds now", table, io);
  const extra = version.rest.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`state export does not take ${extra.join(" ")}`, table, io);
  const named = positionals(version.rest);
  if (named.length !== 1) return usage(`state export takes one stack: ${STACK_OP_WORDS.usage["state export"]}`, table, io);
  if (!out.value) return usage(`state export needs --out <file>, a path on your machine outside every git working tree: ${STACK_OP_WORDS.usage["state export"]}`, table, io);
  const read = readConfig(io.cwd);
  if ("error" in read) return usage(read.error, table, io);
  const stack = resolveStack(read.config, read.path, named[0]!, common.dir);
  if ("error" in stack) return usage(stack.error, table, io);
  useBackend([stack], io.env);
  const rules = requestRules(read.config);
  const outFile = resolve(io.cwd, out.value);
  return runRequest("state export", json, table, io, async (ops) => {
    const outcome = await ops.gatedStackExport({
      ...requestCommon(common.by, rules, io),
      dir: stack.dir, stack: stack.stack, out: outFile, ...(version.value ? { version: version.value } : {}), ...(stack.engine ? { engine: stack.engine } : {}),
    });
    return reportOutcome("state export", outcome, stack.stack, (r: PulumiStackExportResult) => STACK_OP_WORDS.exported(stack.key, r), json, table, io);
  });
}

/**
 * The forge whose live runs chant reads before a cancel (chant#4808): its
 * kind from plywood.yml's forge, else the one the origin remote names, and
 * plywood.yml's forge.url. The repository and the token come from the
 * environment, a job's own or one set by hand on a laptop; without them
 * chant refuses the cancel.
 */
export function cancelForge(config: PlywoodConfig, root: string): ForgeTargetOptions & { url?: string } {
  const f = toChantSettings(config).pipeline.forge;
  const detected = f?.kind ? undefined : detectForge(root);
  const kind = (f?.kind ?? detected?.kind) as ForgeTargetOptions["kind"];
  const url = f?.url ?? detected?.url;
  return { ...(kind ? { kind } : {}), ...(url ? { url } : {}) };
}

/** `plywood state unlock <stack> --lock <id> [--by <name>] [--dir <path>] [--json]`. */
export async function unlockStack(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const common = commonFlags(args);
  if (common.missing) return usage(`${common.missing} takes a value`, table, io);
  const lock = takeFlag(common.rest, "--lock");
  if (lock.missing) return usage("--lock takes the lock id", table, io);
  const extra = lock.rest.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`state unlock does not take ${extra.join(" ")}`, table, io);
  const named = positionals(lock.rest);
  if (named.length !== 1) return usage(`state unlock takes one stack: ${STACK_OP_WORDS.usage["state unlock"]}`, table, io);
  const read = readConfig(io.cwd);
  if ("error" in read) return usage(read.error, table, io);
  const stack = resolveStack(read.config, read.path, named[0]!, common.dir);
  if ("error" in stack) return usage(stack.error, table, io);
  useBackend([stack], io.env);
  // chant#4615, #4911: with no --lock, the one lock a file:// backend holds for the stack.
  const ops = await chantStackOps();
  const lockId = await ops.pulumiStackLockToCancel(lock.value, { dir: stack.dir, stack: stack.stack, project: stack.project, ...(stack.engine ? { engine: stack.engine } : {}), env: io.env });
  if ("refusal" in lockId) return usage(lockRefusal(lockId, stack.stack), table, io);
  if (lockId.read && !json) io.err(`${PRODUCT} state unlock: ${stack.key} holds lock ${lockId.lockId}`);
  const rules = requestRules(read.config);
  return runRequest("state unlock", json, table, io, async (ops) => {
    const outcome = await ops.gatedStackCancel({
      ...requestCommon(common.by, rules, io),
      dir: stack.dir, stack: stack.stack, lockId: lockId.lockId, project: stack.project, ...(stack.engine ? { engine: stack.engine } : {}),
      forge: cancelForge(read.config, dirname(read.path)),
    });
    return reportOutcome("state unlock", outcome, stack.stack, (r) => STACK_OP_WORDS.cancelled(stack.key, lockId.lockId, r.lockChecked), json, table, io);
  });
}

/**
 * `plywood move <urn>... --from <stack> --to <stack> [--by <name>] [--json]`,
 * or `plywood move <stack> --onto plunge`.
 */
export async function moveStack(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const onto = takeFlag(args, "--onto");
  if (onto.missing) return usage("--onto takes plunge", table, io);
  if (onto.value !== undefined) return moveOntoPlunge(onto.value, onto.rest, json, table, io);

  const common = commonFlags(onto.rest);
  if (common.missing) return usage(`${common.missing} takes a value`, table, io);
  const from = takeFlag(common.rest, "--from");
  const to = takeFlag(from.rest, "--to");
  if (from.missing || to.missing) return usage(`${from.missing ? "--from" : "--to"} takes a stack, as project/stack`, table, io);
  const extra = to.rest.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`move does not take ${extra.join(" ")}`, table, io);
  if (common.dir !== undefined) return usage("move reads each stack's directory from plywood.yml's stacks, so it does not take --dir", table, io);
  const urns = positionals(to.rest);
  if (!from.value || !to.value) return usage(`move needs --from and --to: ${STACK_OP_WORDS.usage.move}`, table, io);
  if (urns.length === 0) return usage(`move names each resource it moves by URN: ${STACK_OP_WORDS.usage.move}`, table, io);
  const bad = urns.filter((u) => !u.startsWith("urn:pulumi:"));
  if (bad.length) return usage(`move takes URNs (urn:pulumi:...), not ${bad.join(", ")}; 'pulumi stack --show-urns' lists them`, table, io);
  if (from.value === to.value) return usage(`--from and --to are both ${from.value}; a move is between two stacks`, table, io);

  const read = readConfig(io.cwd);
  if ("error" in read) return usage(read.error, table, io);
  const source = resolveStack(read.config, read.path, from.value, undefined);
  if ("error" in source) return usage(source.error, table, io);
  const dest = resolveStack(read.config, read.path, to.value, undefined);
  if ("error" in dest) return usage(dest.error, table, io);
  const backend = useBackend([source, dest], io.env);
  if (backend) return usage(backend, table, io);
  const rules = requestRules(read.config);
  const engine = source.engine ?? dest.engine;
  // chant names the destination as --dest takes it (chant#4911); plywood.yml's pulumi_cloud.org qualifies one in another project on Pulumi Cloud.
  const org = pulumiCloudOf(read.config.doc).org;
  return runRequest("move", json, table, io, async (ops) => {
    const outcome = await ops.gatedStackMove({
      ...requestCommon(common.by, rules, io),
      source: { member: source.key, dir: source.dir, stack: source.stack, project: source.project },
      dest: { member: dest.key, dir: dest.dir, stack: dest.stack, project: dest.project },
      urns,
      ...(engine ? { engine } : {}),
      ...(org ? { org } : {}),
    });
    const destName = ops.pulumiMoveDestStack(source, dest, org ? { org } : {});
    return reportOutcome("move", outcome, `move:${source.stack}:${destName}`, (r: PulumiStackMoveResult) => STACK_OP_WORDS.moved(source.key, dest.key, r), json, table, io);
  });
}

/** `plywood move <stack> --onto plunge`: chant's adopt Op, as plywood init wrote it (chant#4562). */
async function moveOntoPlunge(engine: string, args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  if (engine !== "plunge") return usage(`--onto takes plunge, not '${engine}'; a move between backends is an export and an import (see '${PRODUCT} state export')`, table, io);
  const extra = args.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`move --onto does not take ${extra.join(" ")}`, table, io);
  const named = positionals(args);
  if (named.length > 1) return usage(`move --onto plunge takes at most one stack`, table, io);
  const read = readConfig(io.cwd);
  if ("error" in read) return usage(read.error, table, io);
  const opFile = join(dirname(read.path), ADOPT_OP_FILE);
  if (!existsSync(opFile)) return usage(STACK_OP_WORDS.noAdoptOp(opFile), table, io);
  if (named[0]) {
    const stack = resolveStack(read.config, read.path, named[0], undefined);
    if ("error" in stack) return usage(stack.error, table, io);
    if (!json) io.err(STACK_OP_WORDS.adoptAll(stack.key));
  }
  const argv = ["run", ADOPT_OP, ...(json ? ["--json"] : [])];
  return withChant(`${PRODUCT} move --onto plunge`, table, io, async (chant) => {
    const code = await chant.runChantInProcess(argv, PRODUCT_WORDS);
    if (code === table.waiting && !json) io.err(STACK_OP_WORDS.adoptWaiting);
    return code === table.waiting ? code : explainRefusal(code, table, io.err);
  });
}

/**
 * The component that updates `stack`, and the environment it does so in.
 * plywood init names each stack's component after its key, or under
 * plywood.yml's promotion each project's after the project, whose step
 * names the stack in one environment (src/init/render.ts).
 */
export function stackComponent(config: PlywoodConfig, stack: Pick<ResolvedStack, "key" | "project" | "stack">): { component: string; env: string } {
  const promotion = promotionOf(config.doc);
  if (!promotion) return { component: slug(stack.key), env: environmentOf(stack.stack) };
  const listed = listedPromotionStacks(config.doc);
  const stacks = listed.some((s) => s.key === stack.key) ? listed : [...listed, { key: stack.key, project: stack.project, stack: stack.stack }];
  const project = promotionTargets(promotion, stacks, stageTargetsOf(config.doc)).components.find((p) => p.component === stack.project);
  const env = Object.entries(project?.byEnvironment ?? {}).find(([, key]) => key === stack.key)?.[0];
  return { component: slug(stack.project), env: env ?? environmentOf(stack.stack) };
}

/**
 * `plywood rollback <stack> [--digest <sha256:...>] [--env <env>]` or
 * `plywood rollback <env> --release <name>` (or `--release <name> --env
 * <env>`, its alias), each with `[--dry-run]
 * [--actor <name>] [--events-json] [--json]`: chant components rollback
 * (chant#4542) with plywood's words.
 */
export async function rollbackStack(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const release = takeFlag(args, "--release");
  const env = takeFlag(release.rest, "--env");
  const digest = takeFlag(env.rest, "--digest");
  const actor = takeFlag(digest.rest, "--actor");
  for (const [flag, f] of [["--release", release], ["--env", env], ["--digest", digest], ["--actor", actor]] as const) {
    if (f.missing) return usage(`${flag} takes a value`, table, io);
  }
  const switches: string[] = actor.rest.filter((a) => a === "--dry-run" || a === "--events-json");
  const rest = actor.rest.filter((a) => !switches.includes(a));
  const extra = rest.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`rollback does not take ${extra.join(" ")}`, table, io);
  const named = positionals(rest);
  if (named.length > 1) return usage(`rollback takes one stack: ${STACK_OP_WORDS.usage.rollback}`, table, io);

  let argv: string[];
  if (release.value !== undefined) {
    // With --release the positional is the environment (chant's `components rollback <env>`); --env is its alias.
    const positional = named[0];
    if (positional !== undefined && positional.includes("/")) return usage(STACK_OP_WORDS.releaseIsEnvWide(positional, environmentOf(positional)), table, io);
    if (digest.value !== undefined) return usage("--release takes no --digest: the release names what each stack goes back to", table, io);
    if (positional !== undefined && env.value !== undefined && positional !== env.value) return usage(STACK_OP_WORDS.twoEnvironments(positional, env.value), table, io);
    const target = positional ?? env.value;
    if (!target) return usage(`rollback --release needs the environment whose stacks go back: ${STACK_OP_WORDS.usage.rollback}`, table, io);
    argv = ["components", "rollback", target, "--release", release.value];
  } else {
    if (named.length !== 1) return usage(`rollback takes a stack, or an environment with --release <name>: ${STACK_OP_WORDS.usage.rollback}`, table, io);
    if (!named[0]!.includes("/")) return usage(STACK_OP_WORDS.envNeedsRelease(named[0]!), table, io);
    const read = readConfig(io.cwd);
    if ("error" in read) return usage(read.error, table, io);
    const stack = resolveStack(read.config, read.path, named[0]!, undefined);
    if ("error" in stack) return usage(stack.error, table, io);
    const at = stackComponent(read.config, stack);
    argv = ["components", "rollback", env.value ?? at.env, "--component", at.component, ...(digest.value ? ["--digest", digest.value] : [])];
  }
  argv.push(...(actor.value ? ["--actor", actor.value] : []), ...switches, ...(json ? ["--json"] : []));

  return withChant(`${PRODUCT} rollback`, table, io, async (chant) => {
    const code = await chant.runChantInProcess(argv, PRODUCT_WORDS);
    if (code === table.waiting && !json) io.err(STACK_OP_WORDS.rollbackWaiting);
    return code === table.waiting ? code : explainRefusal(code, table, io.err);
  });
}

/**
 * `plywood promote --to <env> [--release <name>] [--from <env>]
 * [--allow-skip] [--checkout-release] [--dry-run] [--actor <name>]
 * [--events-json] [--json]`: chant components promote with plywood's words.
 * The waves run on the release's commit, and on any other checkout chant
 * exits 1 unless `--checkout-release` lets it check that commit out for them. chant reads the order from
 * chant.config.ts's environments, which plywood init writes from
 * plywood.yml's promotion, so `--from` defaults to the environment before
 * `--to` and a promote that skips one is refused unless it says
 * `--allow-skip`. Each project's step updates the stack it names for `--to`,
 * and an environment whose gate asks waits at the release gate, bound to the
 * release, the environment and the preview's digest.
 */
export async function promoteRelease(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const to = takeFlag(args, "--to");
  const from = takeFlag(to.rest, "--from");
  const release = takeFlag(from.rest, "--release");
  const actor = takeFlag(release.rest, "--actor");
  // plywood#156: chant's urgent rule (chant#5355) takes --urgent with a one-line --reason.
  const reason = takeFlag(actor.rest, "--reason");
  for (const [flag, f] of [["--to", to], ["--from", from], ["--release", release], ["--actor", actor], ["--reason", reason]] as const) {
    if (f.missing) return usage(`${flag} takes a value`, table, io);
  }
  const switches: string[] = reason.rest.filter((a) => a === "--dry-run" || a === "--events-json" || a === "--allow-skip" || a === "--urgent" || a === "--pending" || a === "--checkout-release");
  const rest = reason.rest.filter((a) => !switches.includes(a));
  if (switches.includes("--urgent") && (!release.value || !reason.value)) return usage(`promote --urgent names the release and why: ${PROMOTE_WORDS.urgentUsage}`, table, io);
  const extra = rest.filter((a) => a.startsWith("-"));
  if (extra.length) return usage(`promote does not take ${extra.join(" ")}`, table, io);
  const named = positionals(rest);
  if (named.length) return usage(`promote names its environment with --to: ${PROMOTE_WORDS.usage}`, table, io);
  if (!to.value) return usage(`promote needs the environment it deploys to: ${PROMOTE_WORDS.usage}`, table, io);

  const read = readConfig(io.cwd);
  if ("error" in read) return usage(read.error, table, io);
  const promotion = promotionOf(read.config.doc);
  if (!promotion) return usage(PROMOTE_WORDS.noPromotion(read.path), table, io);
  for (const [flag, env] of [["--to", to.value], ["--from", from.value]] as const) {
    if (env !== undefined && !promotion.includes(env)) return usage(PROMOTE_WORDS.notAnEnvironment(flag, env, promotion), table, io);
  }
  const fromRelease = applyWhenOf(read.config.doc) === "release";
  if (to.value === promotion[0] && !fromRelease) return usage(PROMOTE_WORDS.firstEnvironment(to.value), table, io);

  const argv = [
    "components", "promote", "--to", to.value,
    ...(from.value ? ["--from", from.value] : []),
    ...(release.value ? ["--release", release.value] : []),
    ...(actor.value ? ["--actor", actor.value] : []),
    ...(reason.value ? ["--reason", reason.value] : []),
    ...switches,
    ...(json ? ["--json"] : []),
  ];
  return withChant(`${PRODUCT} promote`, table, io, async (chant) => {
    const code = await chant.runChantInProcess(argv, PRODUCT_WORDS);
    if (code === table.waiting && !json) io.err(fromRelease ? PROMOTE_WORDS.waitingAtWave : PROMOTE_WORDS.waiting);
    if (code === table.moved) io.err(`${PRODUCT}: ${PROMOTE_WORDS.moved}`);
    return code === table.waiting || code === table.moved ? code : explainRefusal(code, table, io.err);
  });
}
