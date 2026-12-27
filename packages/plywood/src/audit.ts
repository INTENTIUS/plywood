/**
 * `plywood audit [<table>] [--stack <project/stack>] [--since <time>]
 * [--where <field><op><value>]... [--at <rev>] [--json]`: one table of the
 * chant workspace ledger on `chant/lifecycle`, read by `chant ledger` in
 * process with plywood's words (chant#4551, #4363). plywood keeps no copy
 * of any row: approvals, updates, runs and review stacks are chant's
 * records, so `plywood audit --json` prints exactly what `chant ledger
 * <table> --json` prints.
 *
 * The tables, in plywood's words:
 *
 *   approvals      gates: each pending gate and each approval, with the
 *                  actor, the time and the plan digest (the default)
 *   updates        applies: each update under an approval, and how it ended
 *   runs           runs: each wave's run record
 *   review-stacks  pr_envs: each review stack made and removed
 *
 * `plywood audit record` writes: it builds the audit record from the ledger
 * and stores it in the reports bucket, `audit.jsonl` with one
 * `chant.audit/v1` line per approval, override and update. `plywood query
 * audit` reads it (src/query.ts), and an older `audit record` line with
 * `--since`, `--file` or `--json` is read as that by chant's alias table.
 *
 * Any other chant table name (`deploys`, `snapshots`, `resources`) passes as
 * written. `--stack shop/prod-east` reads the stack's project member, the
 * workspace member `plywood init` names after the project, since the ledger
 * keeps rows per member.
 */
import { dirname, resolve } from "node:path";
import { chantReportStore, readAuditText, storeAuditRecord, type AuditLine } from "./audit-record";
import { toChantSettings } from "./chant-config";
import { checkConfig, ConfigError, findConfig, loadConfig } from "./config/index";
import { jsonLine } from "./envelope";
import { chantEstate } from "./estate";
import type { ExitTable } from "./exit-codes";
import { slug } from "./init/detect";
import { takeFlag, usage, withChant, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS } from "./words";

/** plywood's table words to chant's ledger tables. */
export const AUDIT_TABLES = { approvals: "gates", updates: "applies", runs: "runs", "review-stacks": "pr_envs" } as const;
export const DEFAULT_AUDIT_TABLE = "approvals";

/** chant's ledger table for what a person typed. */
export function auditTable(word: string | undefined): string {
  const w = word ?? DEFAULT_AUDIT_TABLE;
  return (AUDIT_TABLES as Record<string, string>)[w] ?? w;
}

/** The workspace member a stack's rows are under: the slug of its project. */
export function auditMember(stack: string): string | undefined {
  const [project, name] = stack.split("/");
  // As plywood init names the member (src/init/render.ts memberName).
  return project && name ? slug(project).slice(0, 36).replace(/-+$/, "") : undefined;
}

/** chant's `ledger` argv for `plywood audit`'s arguments, or the usage error. */
export function auditArgv(args: string[], json: boolean): string[] | { error: string } {
  const stack = takeFlag(args, "--stack");
  const since = takeFlag(stack.rest, "--since");
  const at = takeFlag(since.rest, "--at");
  for (const [flag, f] of [["--stack", stack], ["--since", since], ["--at", at]] as const) if (f.missing) return { error: `${flag} takes a value` };
  const wheres: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < at.rest.length; i++) {
    const a = at.rest[i]!;
    if (a === "--where") {
      const v = at.rest[i + 1];
      if (v === undefined || v.startsWith("--")) return { error: "--where takes <field><op><value>, such as gate=wave-2" };
      wheres.push("--where", v);
      i++;
    } else rest.push(a);
  }
  const flags = rest.filter((a) => a.startsWith("-"));
  if (flags.length) return { error: `audit does not take ${flags.join(" ")}` };
  if (rest.length > 1) return { error: `audit reads one table: ${Object.keys(AUDIT_TABLES).join(", ")}, or a chant ledger table` };
  let member: string | undefined;
  if (stack.value !== undefined) {
    member = auditMember(stack.value);
    if (!member) return { error: `--stack takes project/stack, not '${stack.value}'` };
  }
  return [
    "ledger", auditTable(rest[0]),
    ...(member ? ["--member", member] : []),
    ...(since.value ? ["--since", since.value] : []),
    ...wheres,
    ...(at.value ? ["--at", at.value] : []),
    ...(json ? ["--json"] : []),
  ];
}

/** The word that writes the record in the reports bucket. */
export const AUDIT_RECORD_WORD = "record";

/** The audit record under a reports URL, or undefined when the bucket holds none. `named` names the setting the URL came from. */
export async function readAuditRecord(url: string, named: string): Promise<{ lines: AuditLine[]; unreadable: number[] } | { error: string } | undefined> {
  const chant = await chantEstate();
  const target = chant.parseReportUrl(url, named);
  if (target && typeof target === "object" && "error" in target) return { error: String((target as { error: unknown }).error) };
  const text = await (chant.reportGet(target) as (key: string) => Promise<string | null>)((await chantReportStore()).AUDIT_RECORD_FILE);
  return text === null ? undefined : readAuditText(text);
}

/**
 * The reports bucket a line names (`--bucket`, else plywood.yml's
 * `reports.bucket`), the setting it came from, and the directory of the
 * plywood.yml, whose repository the record is about. A line with `--bucket`
 * reads no setting of plywood.yml.
 */
export function reportsOf(flags: { config?: string | undefined; bucket?: string | undefined }, cwd: string): { url?: string; named: string; root: string } | { error: string } {
  const path = flags.config !== undefined ? resolve(cwd, flags.config) : findConfig(cwd);
  const root = path ? dirname(path) : cwd;
  if (flags.bucket !== undefined) return { url: flags.bucket, named: "--bucket", root };
  const named = "reports.bucket";
  if (!path) return { named, root };
  try {
    const config = loadConfig(path);
    if (checkConfig(config).some((p) => p.severity === "error")) return { error: `${path} has errors; run '${PRODUCT} config check'` };
    const url = toChantSettings(config).ci.reportUrl;
    return { ...(url !== undefined ? { url } : {}), named, root };
  } catch (e) {
    return { error: e instanceof ConfigError ? e.message : `${path}: ${(e as Error).message}` };
  }
}

/**
 * `plywood audit record [--check] [--bucket <url>] [--config <path>]`: builds
 * the audit record from the ledger and appends the lines the stored one
 * lacks. `--check` stores nothing, and exits with chant's `failed` when the
 * stored record lacks a line.
 */
export async function auditRecord(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const command = `audit ${AUDIT_RECORD_WORD}`;
  const check = args.includes("--check");
  const bucket = takeFlag(args.filter((a) => a !== "--check"), "--bucket");
  const file = takeFlag(bucket.rest, "--config");
  for (const [flag, f] of [["--bucket", bucket], ["--config", file]] as const) if (f.missing) return usage(`${flag} takes a value`, table, io);
  if (file.rest.length) return usage(`${command} does not take ${file.rest.join(" ")}; read the stored record with '${PRODUCT} query audit'`, table, io);
  const where = reportsOf({ config: file.value, bucket: bucket.value }, io.cwd);
  if ("error" in where) return usage(where.error, table, io);
  const { url, named, root } = where;
  if (!url) return usage(`${command} stores the record in the reports bucket: set reports.bucket in plywood.yml or pass --bucket <url>`, table, io);
  const chant = await chantEstate();
  const target = chant.parseReportUrl(url, named);
  if (target && typeof target === "object" && "error" in target) return usage(String((target as { error: unknown }).error), table, io);
  const { key, added } = await storeAuditRecord(root, await chant.readEstateLedger(root), { put: chant.reportPut(target), get: chant.reportGet(target) }, { check });
  const lines = `${added} line${added === 1 ? "" : "s"}`;
  const code = check && added > 0 ? table.failed : table.done;
  if (json) io.out(jsonLine(command, code, check ? { url, key, missing: added } : { url, key, added }));
  else if (check) (added > 0 ? io.err : io.out)(added > 0 ? `${PRODUCT} ${command}: ${key} under ${url} lacks ${lines} of the ledger; '${PRODUCT} ${command}' adds ${added === 1 ? "it" : "them"}` : `${PRODUCT} ${command}: ${key} under ${url} holds every line of the ledger`);
  // It printed the stored record before it wrote one, so each run says it wrote and where the read is.
  else io.out(`${PRODUCT} ${command}: wrote ${added === 1 ? "1 new line" : `${added} new lines`} to ${key} under ${url}; read the stored record with '${PRODUCT} query audit'`);
  return code;
}

export async function audit(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  if (args[0] === AUDIT_RECORD_WORD) return auditRecord(args.slice(1), json, table, io);
  const argv = auditArgv(args, json);
  if ("error" in argv) return usage(argv.error, table, io);
  return withChant(`${PRODUCT} audit`, table, io, (chant) => chant.runChantInProcess(argv, PRODUCT_WORDS));
}
