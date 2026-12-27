/**
 * `plywood query <table> [--where <field><op><value>]... [--since <time>]
 * [--at <rev>]` and `plywood query --sql "<statement>"`, chant's
 * `product/query`. A ledger table is `chant ledger <table>`, a statement is
 * `chant query`, both in process with plywood's words. `audit` is the table
 * plywood keeps outside the ledger: the audit record in the reports bucket
 * (`reports.bucket`, or `--bucket <url>`), which `plywood audit record`
 * writes. `query "<statement>"` is the older spelling of `--sql`, read by
 * chant's alias table (src/cli.ts).
 *
 * `--config <path>` names the plywood.yml: its bucket for `audit`, and its
 * repository for the ledger.
 */
import { auditRecordTable, chantQueryArgv, parseProductQuery, readProductTable, type ProductQuery } from "@intentius/chant/product/query";
import { dirname, resolve } from "node:path";
import { chantReportStore } from "./audit-record";
import { readAuditRecord, reportsOf } from "./audit";
import { jsonLine } from "./envelope";
import type { ExitTable } from "./exit-codes";
import { usage, withChant, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS } from "./words";

/** The table of the audit record. */
export const AUDIT_TABLE = "audit";

/** The columns the text prints; `--json` has every field. */
const PRINTED = ["at", "kind", "project", "what", "who", "result", "digest"] as const;

type TableQuery = Extract<ProductQuery, { form: "table" }>;

/** The value of each of plywood's own flags in what chant's reader left over, or the flag that is not one. */
function ownFlags(rest: readonly string[]): { config?: string; bucket?: string; members: string[] } | { unknown: string } {
  const out: { config?: string; bucket?: string; members: string[] } = { members: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const cut = a.indexOf("=");
    const flag = cut < 0 ? a : a.slice(0, cut);
    if (!["--config", "--bucket", "--member"].includes(flag)) return { unknown: flag };
    const v = cut < 0 ? rest[++i]! : a.slice(cut + 1);
    if (flag === "--member") out.members.push(v);
    else out[flag === "--config" ? "config" : "bucket"] = v;
  }
  return out;
}

/** `plywood query`. */
export async function query(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const q = parseProductQuery(args, { valueFlags: ["--config", "--bucket", "--member"] });
  if ("error" in q) return usage(q.error, table, io);
  const own = ownFlags(q.rest);
  if ("unknown" in own) return usage(`query does not take ${own.unknown}`, table, io);
  if (q.form === "table" && q.table === AUDIT_TABLE) {
    if (own.members.length) return usage("query audit filters by project with --where project=<name>", table, io);
    return queryAudit(q, own, json, table, io);
  }
  if (own.bucket !== undefined) return usage("--bucket is for query audit, the table in the reports bucket", table, io);
  const at = own.config !== undefined ? [dirname(resolve(io.cwd, own.config))] : [];
  return withChant(`${PRODUCT} query`, table, io, (chant) => chant.runChantInProcess([...chantQueryArgv(q, { members: own.members, json }), ...at], PRODUCT_WORDS));
}

/** `plywood query audit`: the stored audit record, one row a line, whichever product wrote it. */
async function queryAudit(q: TableQuery, own: { config?: string; bucket?: string }, json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const where = reportsOf(own, io.cwd);
  if ("error" in where) return usage(where.error, table, io);
  const { url, named } = where;
  if (!url) return usage("query audit reads the reports bucket: set reports.bucket in plywood.yml or pass --bucket <url>", table, io);
  const fail = (message: string): number => {
    if (json) io.out(jsonLine("query", table.failed, { error: message }));
    else io.err(`${PRODUCT} query: ${message}`);
    return table.failed;
  };
  let unreadable: number[] = [];
  let read;
  try {
    read = await readProductTable(q, {
      ledgers: () => [],
      tables: {
        [AUDIT_TABLE]: auditRecordTable(async () => {
          const record = await readAuditRecord(url, named);
          if (record === undefined) throw new Error(`${url} holds no ${(await chantReportStore()).AUDIT_RECORD_FILE}; '${PRODUCT} audit record' writes it`);
          if ("error" in record) throw new Error(record.error);
          unreadable = record.unreadable;
          return record.lines;
        }),
      },
    });
  } catch (e) {
    return fail((e as Error).message);
  }
  if ("error" in read) return fail(read.error.message);
  if (json) {
    io.out(jsonLine("query", table.done, { ...read, malformed: unreadable.length }));
    return table.done;
  }
  const cell = (column: string, v: unknown): string => (v === null || v === undefined ? "" : column === "digest" ? String(v).slice(0, 19) : String(v));
  const rows = [[...PRINTED], ...read.rows.map((r) => PRINTED.map((c) => cell(c, r[c])))];
  const widths = PRINTED.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  const line = (r: readonly string[]): string => r.map((v, i) => v.padEnd(widths[i]!)).join("  ").trimEnd();
  io.out([line(rows[0]!), line(widths.map((w) => "-".repeat(w))), ...rows.slice(1).map(line)].join("\n"));
  io.out(`(${read.rows.length} of ${read.total} ${read.total === 1 ? "row" : "rows"})`);
  if (unreadable.length) io.err(`${PRODUCT} query: ${unreadable.length} line${unreadable.length === 1 ? "" : "s"} of the audit record could not be read (line ${unreadable.join(", ")})`);
  return table.done;
}
