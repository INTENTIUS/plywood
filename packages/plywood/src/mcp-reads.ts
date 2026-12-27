/**
 * The records an agent reads over `plywood mcp` (plywood#195): `estate`,
 * `dora`, `audit` and `waiting`. Each returns what the command of the same
 * read prints, and chant's own `report` tool serves the run reports beside
 * them. `estate`, `dora` and `audit` read the reports bucket
 * (`--report-url`, else `reports.bucket`); with no bucket the first two are
 * built from this repository's ledger. None writes, and none approves.
 */
import { dirname } from "node:path";
import type { PlywoodMcpTool } from "./agents";
import { readAuditRecord } from "./audit";
import { toChantSettings } from "./chant-config";
import { findConfig, loadConfig } from "./config/index";
import { chantEstate, ESTATE_PREFIX, ledgerEstate } from "./estate";
import { waitingApprovals } from "./up";
import { PRODUCT } from "./words";

const NO_ARGUMENTS = { type: "object" as const, properties: {} };
/** The audit lines a call returns when it names no limit. */
export const AUDIT_LINES = 100;

interface Where {
  cwd: string;
  reportUrl?: string;
}

function repository(w: Where) {
  const file = findConfig(w.cwd);
  const config = file ? loadConfig(file) : undefined;
  const url = w.reportUrl ?? (config ? toChantSettings(config).ci.reportUrl : undefined);
  return { root: file ? dirname(file) : w.cwd, config, url, named: w.reportUrl ? "--report-url" : "reports.bucket" };
}

/** One of the estate's files as `plywood estate` last wrote it, else the same data from the ledger. */
async function estateFile(w: Where, file: "estate" | "dora"): Promise<unknown> {
  const { root, config, url, named } = repository(w);
  if (!url) return (await ledgerEstate(root, config)).built[file];
  const chant = await chantEstate();
  const target = chant.parseReportUrl(url, named);
  if (target && typeof target === "object" && "error" in target) throw new Error(String((target as { error: unknown }).error));
  const key = `${ESTATE_PREFIX}/${file}.json`;
  const text = await (chant.reportGet(target) as (key: string) => Promise<string | null>)(key);
  if (text === null) throw new Error(`${url} holds no ${key}; '${PRODUCT} estate' writes it`);
  return JSON.parse(text) as unknown;
}

/** The read tools over plywood's records. */
export function recordTools(w: Where): PlywoodMcpTool[] {
  return [
    {
      name: "estate",
      description: `The estate (chant.estate/v1), as '${PRODUCT} estate' last wrote it to the reports bucket: each stack's updates, waiting waves and drift checks. Read from this repository's ledger when no bucket is set.`,
      inputSchema: NO_ARGUMENTS,
      readOnly: true,
      handler: () => estateFile(w, "estate"),
    },
    {
      name: "dora",
      description: "The delivery metrics (chant.dora/v1): deployment frequency, lead time, change failure rate and time to restore. From the reports bucket, else this repository's ledger.",
      inputSchema: NO_ARGUMENTS,
      readOnly: true,
      handler: () => estateFile(w, "dora"),
    },
    {
      name: "audit",
      description: "The audit record (chant.audit/v1) in the reports bucket: approvals, overrides and updates, each with who, when, the result and the digest. Newest first.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "Only this project's lines." },
          kind: { type: "string", description: "Only lines of this kind, such as approved, approval-requested, override-recorded or applied." },
          limit: { type: "integer", minimum: 1, maximum: 1000, description: `At most this many lines. Default ${AUDIT_LINES}.` },
        },
      },
      readOnly: true,
      handler: async (a) => {
        const { url, named } = repository(w);
        if (!url) throw new Error("the audit record is in the reports bucket: set reports.bucket in plywood.yml, or start the server with --report-url <url>");
        const read = await readAuditRecord(url, named);
        if (read === undefined) throw new Error(`${url} holds no audit record; '${PRODUCT} audit record' writes it`);
        if ("error" in read) throw new Error(read.error);
        const limit = typeof a.limit === "number" ? Math.min(Math.max(Math.trunc(a.limit), 1), 1000) : AUDIT_LINES;
        const lines = read.lines
          .filter((l) => (typeof a.project !== "string" || l.project === a.project) && (typeof a.kind !== "string" || l.kind === a.kind))
          .sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
          .slice(0, limit);
        return { entries: lines, ...(read.unreadable.length ? { unreadable: read.unreadable } : {}) };
      },
    },
    {
      name: "waiting",
      description: "The gates waiting for an approval on chant/lifecycle, each with its digest and the command a person runs at a shell to approve it. This server never runs it.",
      inputSchema: NO_ARGUMENTS,
      readOnly: true,
      handler: async () => ({
        waiting: (await waitingApprovals(w.cwd)).map((p) => ({ gate: p.gate, environment: p.environment, since: p.timestamp, ...(p.description ? { description: p.description } : {}), ...(p.digest ? { digest: p.digest, approve: `${PRODUCT} approve ${p.gate} --plan ${p.digest}` } : {}) })),
      }),
    },
  ];
}
