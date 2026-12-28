/**
 * `plywood drift` and the scheduled drift jobs (plywood#8). The read is
 * chant's, run in process with plywood's words; plywood holds the words of
 * the issue and the defaults.
 *
 *   plywood drift [<stack>...] [--op <name>] [--resource <urn>] [--env <env>]
 *                 [--forge github|gitlab|forgejo] [--respond issue|pull-request|up|none] [--json]
 *       For each stack, chant's `workspace drift --member <member> --stack
 *       <stack>`, the workspace member of the stack's project (`shop` for
 *       `shop/prod-us`; see {@link driftMember}) and the stack's name: the
 *       pulumi lexicon's drift read, `pulumi refresh --preview-only --json
 *       --target <urn>` per resource on stock Pulumi and `plunge drift
 *       --resource <urn> --stream` on plunge, over the export the last
 *       update stored under refs/chant/snapshots (chant#4546) or a
 *       checked-in stack-export.json. A drifted or missing resource is
 *       drift, as PulumiWatchOp counts it. With --forge, each stack keeps
 *       one issue through chant's forge client (`trackIssue`): opened on the
 *       first finding, edited when the finding changes, closed by a clean
 *       run. respond.drift up then runs the waves holding the drifted
 *       stacks through `plywood up`, each through its gate. The run exits
 *       with chant's `drift` code when any stack drifted, as pulumi/actions'
 *       expect-no-changes does, and `failed` when a read could not run.
 *
 *       With drift.audit_log and chant's audit-log reads (chant#4632), each
 *       drifted attribute is attributed to its writer (a known write, the
 *       CloudTrail entry, or unattributed), in the output and the issue.
 *
 *   plywood ci, with drift.schedule set
 *       writes ops/plywood-drift.op.ts, one chant PulumiWatchOp per stack on
 *       the schedule, and .chant/ops/plywood-drift.spec.json, then has
 *       chant's Op pipeline generator (`run --generate <forge> --spec`)
 *       write the scheduled jobs. Each job runs `plywood drift --op <name>
 *       --forge <forge>` (the spec's `runCommand`), after fetching
 *       refs/chant/snapshots, and gets the issue permission chant's
 *       `findingMode` grants. `chant run plywood-drift-<stack>` runs the
 *       same stack's PulumiWatchOp by hand. With chant#4631 each Op trades
 *       for its stack's preview identity before the checkout, and under
 *       respond.drift up the update runs in a job of its own after the
 *       read, holding the stack's up identity (the spec's `update`), so the
 *       read never holds the up identity and `plywood drift --op` leaves
 *       the update to that job.
 *
 * Nothing here runs pulumi, plunge or git: chant does.
 */
import { resolveTargetCloudIdentity } from "@intentius/chant/ci-identity";
import { ForgeFlagError, forgeTargetOptionsFromFlags, forgeTargetWith } from "@intentius/chant/forge-flags";
import { forgeClient, type PrForge } from "@intentius/chant/pr-forge";
import { driftOutcome, type DriftIssuePlan, type DriftOutcome, type DriftPolicy } from "@intentius/chant/product/drift-policy";
import type { SendNotifyOptions } from "@intentius/chant/product/api";
import { closeRemovedDriftIssues, keepDriftIssue, type DriftIssueRecord } from "@intentius/chant/drift-issue";
import { chantAudit, type ChantAudit } from "./chant-next";
import { globMatches } from "./config/images";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { toChantSettings } from "./chant-config";
import { driftOpFields } from "./agent-jobs";
import type { JobSettings } from "./config/jobs";
import { chantNotifyOf, type ChantNotifyConfig } from "./config/observe";
import { chantDriftNotify, notifiesDrift, sendDriftNotice, type DriftNotice } from "./drift-notify";
import { environmentFor, jobVariables, secretReference } from "./jobs";
import { holdsStartSecret } from "./start-environments";
import type { ChantProduct, ForgeKind } from "./chant-product";
import { driftResponseOf, driftSettingsOf, driftStacksOf, DRIFT_RESPONSES, type DriftResponse } from "./config/drift";
import { checkConfig, findConfig, loadConfig, type RawConfig } from "./config/index";
import { FORGES } from "./config/routing";
import { stacksOf } from "./config/stacks";
import { slug } from "./init/detect";
import { memberOfDir } from "./init/render";
import type { ExitTable } from "./exit-codes";
import { chantPipelineOptions } from "./images";
import { positionals, takeFlag, usage, withChant, type StageIo } from "./stages";
import { up } from "./up";
import { headedFor, readerLines } from "./generated-files";
import { BIN, DRIFT_ATTRIBUTION_HEADING, driftIssueWords, driftOpName, PRODUCT, PRODUCT_WORDS, type ProductWordsInput } from "./words";
import { jsonLine } from "./envelope";

/** The Op file `plywood ci` writes; chant discovers `*.op.ts` beside chant.config.ts. */
export const DRIFT_OP_FILE = "ops/plywood-drift.op.ts";
/** The scheduled Op spec chant's generator reads. */
export const DRIFT_SPEC_FILE = ".chant/ops/plywood-drift.spec.json";
/** The ref chant's pulumi apply stores each stack's export under (chant#4546, #4519). */
export const SNAPSHOTS_REF = "refs/chant/snapshots";
/** The line a drift job runs before the read, so chant finds the stored export; a repository with none yet reads the checked-in file. */
export const SNAPSHOTS_FETCH = `git fetch --no-tags origin '+${SNAPSHOTS_REF}:${SNAPSHOTS_REF}' || true`;

/** The statuses that count as drift, as PulumiWatchOp's `drifted` counts them. */
export const DRIFT_STATUSES = ["drifted", "missing"] as const;

/** Each `respond.drift` as chant's drift policy takes it: whether the finding is kept as an issue, and what the run asks for next. */
const POLICY_RESPONSE: Readonly<Record<DriftResponse, DriftPolicy["response"]>> = {
  none: { issue: false, then: "nothing" },
  issue: { issue: true, then: "nothing" },
  "pull-request": { issue: true, then: "pull-request" },
  up: { issue: true, then: "apply" },
};

/** A record of chant's drift document, as plywood reads it; the stack's member fills in a missing `member`. */
export type DriftDocRecord = Omit<DriftIssueRecord, "member"> & { member?: string };

/** The parts of chant's drift document plywood reads (`@intentius/chant/drift-record`). */
export interface DriftDoc {
  records?: DriftDocRecord[];
  counts?: Record<string, number>;
  error?: { code: string; message: string };
}

/** One drifted or missing resource, as `plywood drift` prints it. */
export interface DriftRow {
  urn: string;
  status: string;
  attributes: string[];
}

/** The drifted and missing resources in a drift document, sorted by URN. */
export function driftRows(doc: DriftDoc): DriftRow[] {
  return (doc.records ?? [])
    .filter((r) => (DRIFT_STATUSES as readonly string[]).includes(r.status))
    .map((r) => ({ urn: r.address, status: r.status, attributes: (r.attributes ?? []).map((a) => a.path).sort() }))
    .sort((a, b) => (a.urn < b.urn ? -1 : a.urn > b.urn ? 1 : 0));
}

/** The latest observation time in the document, else now. */
function observedAt(doc: DriftDoc): string {
  const times = (doc.records ?? []).map((r) => r.observedAt).filter((t): t is string => typeof t === "string").sort();
  return times[times.length - 1] ?? new Date().toISOString();
}

/** The part of chant's forge client `plywood drift` calls. */
export type DriftForge = Pick<PrForge, "findIssues" | "trackIssue" | "runUrl">;

let forgeOverride: ((kind: ForgeKind, env: NodeJS.ProcessEnv) => Promise<DriftForge>) | undefined;

/** Tests stand in a fake forge client; `reset` goes back to chant's. */
export function setDriftForgeForTests(fake: ((kind: ForgeKind, env: NodeJS.ProcessEnv) => Promise<DriftForge>) | "reset"): void {
  forgeOverride = fake === "reset" ? undefined : fake;
}

/** chant's forge client for the job's forge, from the job's own variables. */
async function forgeFor(kind: ForgeKind, env: NodeJS.ProcessEnv): Promise<DriftForge> {
  if (forgeOverride) return forgeOverride(kind, env);
  return forgeClient(forgeTargetWith(env, { kind }));
}

/** What chant's keepDriftIssue did with a stack's issue. */
export interface DriftIssueKept {
  action: string;
  number?: number;
  url?: string;
}

export interface StackDrift {
  stack: string;
  ok: boolean;
  drifted: number;
  rows: DriftRow[];
  /** chant's drift records for the stack, which the issue is kept from. Left out of the JSON output. */
  records: DriftIssueRecord[];
  /** When chant read the stack, from the records. */
  observedAt?: string;
  error?: string;
  issue?: DriftIssueKept;
  /** Who changed each drifted attribute (chant#4632), one line each, with drift.audit_log. */
  attribution?: string[];
}

/** The waves (1-based) that hold any of `stacks`; every wave when plywood.yml lists none. */
export function wavesHolding(doc: RawConfig, stacks: readonly string[]): number[] | "all" {
  if (!Array.isArray(doc.waves)) return "all";
  return (doc.waves as string[][]).flatMap((w, i) => (w.some((s) => stacks.includes(s)) ? [i + 1] : []));
}

/** `plywood drift`; see the module comment. */
export async function drift(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const opFlag = takeFlag(args, "--op");
  const resource = takeFlag(opFlag.rest, "--resource");
  const envFlag = takeFlag(resource.rest, "--env");
  const forgeFlag = takeFlag(envFlag.rest, "--forge");
  const respondFlag = takeFlag(forgeFlag.rest, "--respond");
  const stackFlag = takeFlag(respondFlag.rest, "--stack");
  for (const [flag, f] of [["--op", opFlag], ["--resource", resource], ["--env", envFlag], ["--forge", forgeFlag], ["--respond", respondFlag], ["--stack", stackFlag]] as const) {
    if (f.missing) return usage(`${flag} takes a value`, table, io);
  }
  const unknown = stackFlag.rest.filter((a) => a.startsWith("-"));
  if (unknown.length) return usage(`drift does not take ${unknown.join(" ")}`, table, io);
  let forge: ForgeKind | undefined;
  try {
    // chant also takes azure-devops, which plywood writes no jobs for.
    const kind = forgeTargetOptionsFromFlags({ forge: forgeFlag.value }).kind;
    if (kind === "azure-devops") return usage(`--forge ${kind} is not one of ${FORGES.join(", ")}`, table, io);
    forge = kind;
  } catch (e) {
    if (e instanceof ForgeFlagError) return usage(e.message, table, io);
    throw e;
  }
  if (respondFlag.value !== undefined && !(DRIFT_RESPONSES as readonly string[]).includes(respondFlag.value)) return usage(`--respond takes one of ${DRIFT_RESPONSES.join(", ")}`, table, io);

  const path = findConfig(io.cwd);
  if (!path) return usage(`no plywood.yml in ${io.cwd} or above it; run '${PRODUCT} init' first`, table, io);
  const config = loadConfig(path);
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) {
    for (const p of errors) io.err(`${path}: ${p.key} ${p.message}`);
    return table.failed;
  }
  const doc = config.doc;
  const listed = Object.keys(stacksOf(doc));
  const named = [...positionals(stackFlag.rest), ...(stackFlag.value ? [stackFlag.value] : [])];
  let stacks: string[];
  if (opFlag.value !== undefined) {
    const hit = listed.find((s) => driftOpName(s) === opFlag.value);
    if (!hit) return usage(`--op ${opFlag.value} names no stack in ${path}; run '${PRODUCT} ci' to write the drift jobs again`, table, io);
    stacks = [hit];
  } else stacks = named.length ? named : driftStacksOf(doc);
  if (stacks.length === 0) return usage(`${path} lists no stacks to read; name one, or list them under stacks`, table, io);
  const strangers = listed.length ? stacks.filter((s) => !listed.includes(s)) : [];
  if (strangers.length) return usage(`${strangers.join(", ")} ${strangers.length === 1 ? "is" : "are"} not under stacks in ${path}`, table, io);
  if (resource.value !== undefined && stacks.length !== 1) return usage("--resource reads one resource of one stack; name the stack", table, io);
  const respond: DriftResponse = (respondFlag.value as DriftResponse | undefined) ?? driftResponseOf(doc);

  return withChant(`${PRODUCT} drift`, table, io, async (chant) => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-drift-"));
    const results: StackDrift[] = [];
    try {
      const attribute = await attributionFor(doc, io);
      const root = dirname(path);
      for (const stack of stacks) {
        // The stack's own backend, as its pulumi-up step has: chant's read takes it from the environment.
        const backend = stacksOf(doc)[stack]?.backend ?? (typeof doc.backend === "string" ? doc.backend : undefined);
        results.push(await withBackend(backend, () => readStack(chant, stack, driftMember(root, doc, stack), dir, { resource: resource.value, env: envFlag.value, ...(attribute ? { attribute } : {}) })));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // chant decides the status, the issues and the notice: one issue per stack, its notes who changed each attribute.
    const outcome = driftOutcome(
      results.map((r) => ({ target: r.stack, records: r.records, ...(r.error !== undefined ? { failed: r.error } : {}) })),
      { response: POLICY_RESPONSE[respond], grain: "target", statuses: DRIFT_STATUSES, attribute: ([stack]) => driftIssueNotes(results.find((r) => r.stack === stack)?.attribution) },
    );
    for (const { target, why } of outcome.failed) results[results.findIndex((r) => r.stack === target)] = failedRead(target, why);

    const kept: DriftIssueKept[] = [];
    let upkeepFailed = false;
    // A removed stack has no job of its own to close its issue, so a run of the whole list or of one job's Op does.
    const closeRemoved = respond !== "none" && named.length === 0 && listed.length > 0;
    if (forge && (outcome.issues.length > 0 || closeRemoved)) {
      let client: DriftForge | undefined;
      try {
        client = await forgeFor(forge, io.env);
      } catch (e) {
        io.err(`${PRODUCT} drift: no ${forge} client for the drift issues: ${(e as Error).message}`);
        upkeepFailed = true;
      }
      for (const plan of client ? outcome.issues.filter((i) => i.action !== "leave") : []) {
        const stack = plan.target!;
        try {
          const issue = await keepIssue(client!, stack, plan.input, respond);
          if (plan.action === "keep") kept.push(issue);
          results.find((r) => r.stack === stack)!.issue = issue;
        } catch (e) {
          io.err(`${PRODUCT} drift: ${stack}'s issue: ${(e as Error).message}`);
          upkeepFailed = true;
        }
      }
      if (client && closeRemoved) {
        try {
          for (const c of await closeRemovedDriftIssues(client, { product: PRODUCT, environments: listed })) io.err(`${PRODUCT} drift: ${c.environment} is not under stacks, so closed its issue #${c.number}`);
        } catch (e) {
          io.err(`${PRODUCT} drift: the issues of removed stacks: ${(e as Error).message}`);
          upkeepFailed = true;
        }
      }
    }
    if (outcome.then === "pull-request") {
      // chant#4616: the drift agent is a job of its own after this one, which runs on the drift exit code.
      io.err(`${PRODUCT} drift: respond.drift is pull-request; in CI the agent job after this one opens or updates the pull request (agent.drift)`);
    }

    // plywood#30: one signed drift event per run through chant's notify, unless the finding is the last run's.
    const notice = await notifyDrift(chant, doc, outcome, kept, envFlag.value, io);

    const { drifted } = outcome;
    let upCode: number | undefined;
    const updateJob = outcome.then === "apply" && opFlag.value !== undefined && specHasUpdate(io.cwd, opFlag.value);
    if (updateJob) io.err(`${PRODUCT} drift: respond.drift is up; the update job after this one updates ${drifted.join(", ")} with the up identity, through each wave's gate`);
    else if (outcome.then === "apply") {
      const waves = wavesHolding(doc, drifted);
      io.err(`${PRODUCT} drift: respond.drift is up; updating ${waves === "all" ? "every wave" : `wave ${waves.join(", ")}`} for ${drifted.join(", ")}, each through its gate`);
      if (waves === "all") upCode = await up([], false, table, io);
      else
        for (const k of waves) {
          upCode = await up(["--wave", String(k)], false, table, io);
          if (upCode !== table.done) break;
        }
    }

    // An update that did not finish replaces the drift code, and an issue plywood could not keep fails the run.
    const code = upkeepFailed || outcome.status === "failed" ? table.failed : upCode !== undefined && upCode !== table.done ? upCode : table[outcome.status];
    if (json) {
      io.out(jsonLine("drift", code, { respond, stacks: results.map(({ records: _, ...r }) => r), ...(notice ? { notify: notice } : {}) }));
    } else {
      if (notice) io.err(`${PRODUCT} drift: ${notice.sent ? `sent the drift event, fingerprint ${notice.fingerprint}` : notice.reason}`);
      for (const r of results) {
        if (!r.ok) io.out(`${r.stack}: the drift read failed: ${r.error}`);
        else if (r.drifted === 0) io.out(`${r.stack}: matches its state${r.issue && r.issue.action === "closed" ? `; closed issue #${r.issue.number}` : ""}`);
        else {
          io.out(`${r.stack}: ${r.drifted} resource${r.drifted === 1 ? "" : "s"} drifted${r.issue ? ` (issue #${r.issue.number ?? "?"} ${r.issue.action})` : ""}`);
          for (const row of r.rows) io.out(`  ${row.status.padEnd(8)} ${row.urn}${row.attributes.length ? `  ${row.attributes.join(", ")}` : ""}`);
          for (const line of r.attribution ?? []) io.out(`  ${line}`);
        }
      }
    }
    return code;
  });
}

/** The run's drift event (src/drift-notify.ts): sent through chant's notify with plywood's words, or why not. */
async function notifyDrift(chant: ChantProduct, doc: RawConfig, outcome: DriftOutcome, kept: readonly DriftIssueKept[], environment: string | undefined, io: StageIo): Promise<DriftNotice | undefined> {
  const notify = chantNotifyOf(doc);
  if (!notifiesDrift(notify)) return undefined;
  return sendDriftNotice({
    notify,
    outcome,
    kept,
    chant: { ...(await chantDriftNotify()), words: chant.assertProductWords(PRODUCT_WORDS) },
    env: io.env,
    ...(environment ? { environment } : {}),
    log: io.err,
    ...(notifyFetch ? { fetch: notifyFetch } : {}),
  });
}

let notifyFetch: SendNotifyOptions["fetch"];

/** Tests send the drift event to a loopback webhook through this fetch; `reset` goes back to the global one. */
export function setDriftNotifyFetchForTests(fetch: NonNullable<SendNotifyOptions["fetch"]> | "reset"): void {
  notifyFetch = fetch === "reset" ? undefined : fetch;
}

/**
 * The workspace member chant's `workspace drift --member` takes for a stack
 * (plywood#50). chant's members are projects, not stacks: `plywood init`
 * declares one member per Pulumi project in chant.workspace.json, and the
 * stack key is `<project>/<stack>`. The member is the one the declaration
 * gives the stack's directory; else the one named for the key's project; else
 * the only one the declaration has; else the key's project.
 */
export function driftMember(root: string, doc: RawConfig, stack: string): string {
  const project = stack.includes("/") ? stack.slice(0, stack.indexOf("/")) : stack;
  let declaration: Record<string, unknown> | undefined;
  try {
    declaration = JSON.parse(readFileSync(join(root, "chant.workspace.json"), "utf8")) as Record<string, unknown>;
  } catch {
    return project;
  }
  const dir = stacksOf(doc)[stack]?.dir;
  const byDir = dir !== undefined ? memberOfDir(declaration, dir) : undefined;
  if (byDir) return byDir;
  const names = (Array.isArray(declaration.members) ? (declaration.members as Array<{ name?: unknown }>) : []).flatMap((m) => (typeof m.name === "string" ? [m.name] : []));
  if (names.includes(project)) return project;
  const slugged = names.find((n) => n === slug(project));
  if (slugged) return slugged;
  return names.length === 1 ? names[0]! : project;
}

/**
 * One stack's read: chant's `workspace drift` for the stack's member and the
 * stack's name (`--stack`, chant 0.124.59), written to a file plywood reads
 * back. chant reads that stack's stored export for the member and never
 * another stack's; a store with no export for the stack answers
 * `no-drift-read` naming it, which is a failed read here.
 */
async function readStack(chant: ChantProduct, stack: string, member: string, dir: string, opts: { resource?: string; env?: string; attribute?: Attribute }): Promise<StackDrift> {
  const file = join(dir, `${driftOpName(stack)}.json`);
  const pulumiStack = stack.slice(stack.indexOf("/") + 1);
  const argv = ["workspace", "drift", "--member", member, "--stack", pulumiStack, ...(opts.resource ? ["--resource", opts.resource] : []), ...(opts.env ? ["--env", opts.env] : []), "-o", file];
  const code = await chant.runChantInProcess(argv, PRODUCT_WORDS);
  let doc: DriftDoc | undefined;
  try {
    if (existsSync(file)) doc = JSON.parse(readFileSync(file, "utf8")) as DriftDoc;
  } catch (e) {
    return failedRead(stack, `chant wrote a drift document plywood cannot read: ${(e as Error).message}`);
  }
  if (code !== 0 || !doc || doc.error) {
    return failedRead(stack, doc?.error ? `${doc.error.code}: ${doc.error.message}` : `chant workspace drift exited ${code}`);
  }
  const rows = driftRows(doc);
  const records = (doc.records ?? []).map((r) => ({ ...r, member: r.member ?? member }));
  const attribution = rows.length && opts.attribute ? await attributeStack(opts.attribute, stack, doc) : undefined;
  return { stack, ok: true, drifted: rows.length, rows, records, observedAt: observedAt(doc), ...(attribution ? { attribution } : {}) };
}

/** A stack whose read says nothing about its drift, and why. */
function failedRead(stack: string, error: string): StackDrift {
  return { stack, ok: false, drifted: 0, rows: [], records: [], error };
}

/** Run `read` with PULUMI_BACKEND_URL set to `backend`, when there is one, and put it back after. */
async function withBackend<T>(backend: string | undefined, read: () => Promise<T>): Promise<T> {
  if (backend === undefined) return read();
  const before = process.env.PULUMI_BACKEND_URL;
  process.env.PULUMI_BACKEND_URL = backend;
  try {
    return await read();
  } finally {
    if (before === undefined) delete process.env.PULUMI_BACKEND_URL;
    else process.env.PULUMI_BACKEND_URL = before;
  }
}

/** chant's audit-log reads and drift.audit_log, for the attribution. */
export interface Attribute {
  audit: ChantAudit;
  logs: Record<string, string>;
}

/** The attribution's reads, when plywood.yml sets drift.audit_log. */
async function attributionFor(doc: RawConfig, io: StageIo): Promise<Attribute | undefined> {
  const logs = driftSettingsOf(doc).auditLogs;
  if (!logs) return undefined;
  return { audit: await chantAudit(), logs };
}

/** The audit log drift.audit_log gives `stack`: the first glob that matches it. */
export function auditLogFor(logs: Record<string, string>, stack: string): string | undefined {
  return Object.entries(logs).find(([glob]) => glob === "*" || glob === "**" || globMatches(glob, stack))?.[1];
}

/** One line per drifted attribute of `stack`: who changed it, as chant routes it, then chant's notes. */
export async function attributeStack(a: Attribute, stack: string, doc: DriftDoc): Promise<string[] | undefined> {
  const text = auditLogFor(a.logs, stack);
  if (!text) return undefined;
  const setting = a.audit.parseAuditLogSetting(text);
  if ("error" in setting) return [`no attribution: ${setting.error}`];
  try {
    // chant wrote the document and its records are whole; DriftDocRecord is the part plywood reads.
    const attributed = await a.audit.attributeDrift({ records: (doc.records ?? []) as Parameters<typeof a.audit.attributeDrift>[0]["records"] }, { auditLogs: { "*": setting } });
    return [...a.audit.routeAttributions(attributed.attributions).lines, ...attributed.notes];
  } catch (e) {
    return [`no attribution: ${(e as Error).message}`];
  }
}

/** Whether the drift spec gives Op `op` an update job (chant#4631), so the read leaves the update to it. */
export function specHasUpdate(cwd: string, op: string): boolean {
  try {
    const spec = JSON.parse(readFileSync(join(cwd, DRIFT_SPEC_FILE), "utf8")) as { ops?: Array<{ name?: string; update?: unknown }> };
    return (spec.ops ?? []).some((o) => o.name === op && o.update !== undefined);
  } catch {
    return false;
  }
}

/** The issue's lines below the table: who changed each attribute, when drift.audit_log gives it. */
export function driftIssueNotes(attribution: readonly string[] | undefined): string[] {
  return attribution?.length ? [DRIFT_ATTRIBUTION_HEADING, "", ...attribution] : [];
}

/** Keep the stack's one issue in line with its read, through chant's keepDriftIssue. */
async function keepIssue(client: DriftForge, stack: string, input: DriftIssuePlan["input"], respond: DriftResponse): Promise<DriftIssueKept> {
  const kept = await keepDriftIssue(client, { words: driftIssueWords(stack, respond), environment: stack, ...input, ...(client.runUrl ? { runUrl: client.runUrl } : {}) });
  return { action: kept.action, ...(kept.number !== undefined ? { number: kept.number } : {}), ...(kept.url ? { url: kept.url } : {}) };
}

/** The PulumiWatchOp file for the stacks, one Op per stack on `schedule`. */
export function driftOpFile(doc: RawConfig, stacks: readonly string[], schedule: string): string {
  const listed = stacksOf(doc);
  const lines = [
    ...readerLines("//", "Ops"),
    `// One chant PulumiWatchOp per stack; the scheduled jobs run '${PRODUCT} drift --op <name>', and 'chant run <name>' runs one by hand.`,
    `import { PulumiWatchOp } from "@intentius/chant-lexicon-pulumi";`,
    "",
  ];
  for (const stack of stacks) {
    const name = driftOpName(stack);
    const pulumiStack = stack.slice(stack.indexOf("/") + 1);
    const dir = listed[stack]?.dir ?? ".";
    const config = { name, member: stack, dir, stack: pulumiStack, schedule };
    const fields = Object.entries(config).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
    lines.push(`export const ${name.replace(/-/g, "_")} = PulumiWatchOp({ ${fields} }).op;`);
  }
  return lines.join("\n") + "\n";
}

/** chant's scheduled Op spec (`ScheduledOpSpec[]` and `ComponentPipelineOptions`) for the drift jobs. */
export function driftOpSpec(
  doc: RawConfig,
  forge: ForgeKind,
  stacks: readonly string[],
  schedule: string,
  chant: ChantProduct,
  opts: { cloud?: boolean; env?: string } = {},
): { ops: unknown[]; options: Record<string, unknown> } {
  const respond = driftResponseOf(doc);
  // The drift run keeps the issue, and with respond.drift: pull-request chant's agent job (chant#4616) opens the pull request.
  const findingMode = respond === "none" ? "report" : "issue";
  const pipeline = toChantSettings({ doc }).pipeline;
  const engine = chantPipelineOptions({ ...(pipeline.image ? { image: pipeline.image } : {}), ...(pipeline.engineSetup ? { engineSetup: pipeline.engineSetup } : {}) });
  return {
    ops: stacks.map((s) => ({ name: driftOpName(s), trigger: { kind: "cron", schedule }, findingMode, ...driftOpFields(chant, doc, driftOpName(s), respond), ...withNotifyVariables(driftJobFields(doc, forge, pipeline.jobs, s), driftNotifyVariables(forge, chantNotifyOf(doc))), ...(opts.cloud ? driftCloudFields(doc, forge, s, respond, opts.env ?? "production") : {}) })),
    options: {
      runCommand: [...BIN.split(/\s+/), "drift", "--op", "{name}", "--forge", forge],
      beforeScript: [SNAPSHOTS_FETCH, ...(engine.beforeScript ?? [])],
      ...(engine.image ? { image: engine.image } : {}),
    },
  };
}

/**
 * chant#4631 on one stack's drift Op: `cloud`, the stack's preview identity,
 * which the read trades for before the checkout; and under respond.drift up,
 * `update`, a job after the read that runs `plywood up` for the waves
 * holding the stack with the stack's up identity, its forge environment and
 * plywood.yml's env and pass. The read itself never holds the up identity.
 * On GitHub and Forgejo the update job gets `contents: write` (the chant#4631
 * ruling), so its records reach chant/lifecycle with the job token.
 */
export function driftCloudFields(doc: RawConfig, forge: ForgeKind, stack: string, respond: DriftResponse, env: string): Record<string, unknown> {
  const settings = toChantSettings({ doc });
  const decl = settings.ci.identity?.cloud;
  const ids = decl ? resolveTargetCloudIdentity(decl, env, stack, stack) : undefined;
  const out: Record<string, unknown> = ids?.plan ? { cloud: ids.plan } : {};
  if (respond !== "up") return out;
  const waves = wavesHolding(doc, [stack]);
  const command = waves === "all" ? `${BIN} up` : waves.map((k) => `${BIN} up --wave ${k}`).join(" && ");
  const fields = driftJobFields(doc, forge, settings.pipeline.jobs, stack);
  // chant#4631 ruling: the update job may raise contents to write, so `plywood up` there records on chant/lifecycle.
  // GitLab has no per-job token scopes and refuses update.permissions; whether its job token may push is a project setting.
  const permissions = forge !== "gitlab" ? { permissions: { contents: "write" } } : {};
  out.update = { command, ...(ids?.apply ? { cloud: ids.apply } : {}), ...fields, ...permissions };
  return out;
}

/** plywood.yml's env, pass and environments on one stack's drift Op (plywood#29): its variables and forge environment. On GitLab it is in none that holds what starts a machine. */
export function driftJobFields(doc: RawConfig, forge: ForgeKind, jobs: JobSettings | undefined, stack: string): Record<string, unknown> {
  if (!jobs) return {};
  const variables = jobVariables(forge, jobs);
  const named = forge === "forgejo" ? undefined : environmentFor(stack, jobs);
  const environment = holdsStartSecret(doc, forge, named?.name) ? undefined : named;
  return { ...(Object.keys(variables).length ? { variables } : {}), ...(environment ? { environment: { ...environment } } : {}) };
}

/**
 * The variables the drift job reads its notify webhooks and keys from
 * (plywood#30), each mapped from the forge secret of the same name, as the
 * waves workflow maps them. GitLab jobs have every CI/CD variable already.
 * None unless plywood.yml's notify takes the drift event.
 */
export function driftNotifyVariables(forge: ForgeKind, notify: ChantNotifyConfig | undefined): Record<string, string> {
  if (!notifiesDrift(notify) || forge === "gitlab") return {};
  const names = [notify!.webhook, notify!.key, notify!.slack, notify!.teams].filter((n): n is string => typeof n === "string");
  return Object.fromEntries(names.map((n) => [n, secretReference(forge, n)]));
}

/** `fields` with `notify` added to its variables; a variable plywood.yml's env or pass already sets stays. */
function withNotifyVariables(fields: Record<string, unknown>, notify: Record<string, string>): Record<string, unknown> {
  if (Object.keys(notify).length === 0) return fields;
  return { ...fields, variables: { ...notify, ...((fields.variables as Record<string, string> | undefined) ?? {}) } };
}

/** Where chant's Op generator writes for each forge (chant run-generate.ts `DEFAULT_OP_PIPELINE_DIRS`). */
const OP_OUTPUT_DIR: Readonly<Record<ForgeKind, string>> = { github: ".github/workflows", forgejo: ".forgejo/workflows", gitlab: "." };

/** Write `text` at `file` under `cwd` when it differs; true when it was written. */
function writeIfChanged(cwd: string, file: string, text: string): boolean {
  const path = join(cwd, file);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/**
 * The scheduled drift jobs, for `plywood ci`: the Op file, the spec, and
 * chant's generator over them. Nothing when plywood.yml has no
 * drift.schedule.
 */
export async function writeDriftJobs(chant: ChantProduct, forge: ForgeKind, doc: RawConfig, words: ProductWordsInput, table: ExitTable, io: StageIo, env = "production"): Promise<number> {
  const settings = driftSettingsOf(doc);
  if (!settings.schedule) return table.done;
  if (settings.stacks.length === 0) {
    io.err(`${PRODUCT} ci: drift.schedule is set and plywood.yml lists no stacks, so no drift job was written`);
    return table.done;
  }
  if (writeIfChanged(io.cwd, DRIFT_OP_FILE, driftOpFile(doc, settings.stacks, settings.schedule))) io.err(`${PRODUCT} ci: wrote ${DRIFT_OP_FILE}; commit it with the workflow`);
  if (writeIfChanged(io.cwd, DRIFT_SPEC_FILE, JSON.stringify(driftOpSpec(doc, forge, settings.stacks, settings.schedule, chant, { cloud: true, env }), null, 2) + "\n")) io.err(`${PRODUCT} ci: wrote ${DRIFT_SPEC_FILE}`);
  const outDir = OP_OUTPUT_DIR[forge];
  const code = await chant.runChantInProcess(["run", "--generate", forge, "--spec", DRIFT_SPEC_FILE, "--output", outDir], words);
  if (code !== table.done) return code;
  const files = headedFor(join(io.cwd, outDir), DRIFT_SPEC_FILE).map((f) => basename(f));
  for (const f of files) io.err(`${PRODUCT} ci: drift job at ${join(outDir, f).replace(/^\.\//, "")} on ${settings.schedule}`);
  if (files.length && forge === "gitlab") io.err(`${PRODUCT} ci: GitLab runs the drift job from a pipeline schedule; include the file from .gitlab-ci.yml and add a schedule`);
  return table.done;
}
