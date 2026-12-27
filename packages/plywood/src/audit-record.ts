/**
 * The audit record in the reports bucket: `audit.jsonl`, one `chant.audit/v1`
 * line per approval request, approval, override, revocation and update
 * (chant#5336). chant builds the lines from the gate ledger and appends the
 * ones the record lacks (`auditLinesFromLedger`, `writeAuditRecord` in
 * `@intentius/chant/report-store`); plywood names the project and the
 * product and passes the bucket. `plywood audit record` writes the record,
 * `plywood estate` writes it beside the estate page, both through
 * `storeAuditRecord`, and `plywood query audit` reads it.
 *
 * The modules load on first use, as plywood's other chant imports do.
 */
import { basename, resolve } from "node:path";
import type { WriteAuditOptions } from "@intentius/chant/report-store";
import type { AuditLine, AuditRecordModule, GateAuditModule } from "@intentius/chant/product/api";
import type { GateAuditApply } from "@intentius/chant/product/api";
import { PRODUCT } from "./words";

export type { AppliedGateRecord, AuditLine, AuditRecordModule, GateAuditModule, GateLedgerPort } from "@intentius/chant/product/api";

let store: Promise<AuditRecordModule> | undefined;
let gate: Promise<GateAuditModule> | undefined;

/** chant's report store (chant#5336). */
export function chantReportStore(): Promise<AuditRecordModule> {
  store ??= import("@intentius/chant/report-store");
  return store;
}

/** chant's gate audit and git ledger port. */
export function chantGateAudit(): Promise<GateAuditModule> {
  gate ??= (async () => {
    const a = await import("@intentius/chant/lifecycle/gate-audit");
    const o = await import("@intentius/chant/op");
    return { deriveGateAudit: a.deriveGateAudit, readGateAuditLedgers: a.readGateAuditLedgers, gitGateLedgerPort: o.gitGateLedgerPort };
  })();
  return gate;
}

/** Tests stand in chant's report store and gate audit. `reset` goes back to the real imports. */
export function setChantAuditRecordForTests(fake: { store: AuditRecordModule; gate: GateAuditModule } | "reset"): void {
  store = fake === "reset" ? undefined : Promise.resolve(fake.store);
  gate = fake === "reset" ? undefined : Promise.resolve(fake.gate);
}

/** The ops the gate ledger holds rows for, from the `gates` table of the estate read. */
export function gateOpsOf(load: unknown): string[] {
  const data = (load as { data?: { gates?: Array<{ op?: unknown }> } } | undefined)?.data;
  const ops = new Set<string>();
  for (const r of data?.gates ?? []) if (typeof r.op === "string" && r.op !== "") ops.add(r.op);
  return [...ops].sort();
}

/**
 * The audit lines of the gate ledger at `cwd`: each op's pending facts and
 * resolutions, with the applies `applied.jsonl` records. `project` is the
 * repository or workspace the lines belong to.
 */
export async function auditLinesOf(cwd: string, ops: readonly string[], project: string): Promise<AuditLine[]> {
  const s = await chantReportStore();
  const g = await chantGateAudit();
  const port = g.gitGateLedgerPort({ cwd });
  const ledgers = await g.readGateAuditLedgers(port, ops);
  const applies: GateAuditApply[] = [];
  if (port.readApplied) {
    for (const op of ops) {
      const rows = await port.readApplied(op);
      rows.forEach((a, i) =>
        applies.push({
          ref: `_gates/${op}/applied.jsonl:${i + 1}`,
          at: a.timestamp,
          gate: a.gate,
          op: a.op,
          digest: a.planDigest,
          by: a.approvedBy,
          detail: { ...(a.runId ? { runId: a.runId } : {}), ...(a.commit ? { commit: a.commit } : {}), ...(a.wave ? { wave: a.wave } : {}) },
        }),
      );
    }
  }
  const { entries } = g.deriveGateAudit({ ledgers, applies });
  return s.auditLinesFromLedger(entries, { product: PRODUCT, project });
}

/** The reports bucket as chant's report store reads and writes it. */
export interface RecordPorts {
  get: WriteAuditOptions["get"];
  put: WriteAuditOptions["put"];
}

/**
 * Builds the audit record of the repository at `root` from its ledger
 * (`load`, the estate read) and appends the lines the bucket's `audit.jsonl`
 * lacks. `plywood audit record` and `plywood estate` both write it here, so
 * the two store one record. `check` counts the lines the record lacks and
 * stores nothing.
 */
export async function storeAuditRecord(root: string, load: unknown, ports: RecordPorts, options: { check?: boolean } = {}): Promise<{ key: string; added: number }> {
  const at = resolve(root);
  const lines = await auditLinesOf(at, gateOpsOf(load), basename(at));
  return (await chantReportStore()).writeAuditRecord(lines, { get: ports.get, put: options.check ? async () => undefined as never : ports.put });
}

/** `audit.jsonl`'s text as chant reads it, every line as `chant.audit/v1` whichever format wrote it. */
export async function readAuditText(text: string): Promise<{ lines: AuditLine[]; unreadable: number[] }> {
  return (await chantReportStore()).readAuditRecord(text);
}
