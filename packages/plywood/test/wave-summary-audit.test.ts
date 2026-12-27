/**
 * The refused-wave summary and the audit record, both chant's: plywood maps
 * `respond.wave_refused: summary` and `agent.wave-refused.*` onto chant's
 * `waveSummary` (chant#5335), and writes `audit.jsonl` and the neutral
 * estate files in chant's formats (chant#5336).
 */
import type { GateLedgerPort } from "../src/audit-record";
import type { GateResolutionRecord, PendingGateRecord } from "@intentius/chant/lifecycle/gate-ledger";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { waveSummaryJobEnv } from "@intentius/chant/ci-respond-summary";
import { parseYAML } from "@intentius/chant/yaml";
import * as gateAudit from "@intentius/chant/lifecycle/gate-audit";
import * as reportStore from "@intentius/chant/report-store";
import { audit } from "../src/audit";
import { setChantAuditRecordForTests } from "../src/audit-record";
import { toChantSettings } from "../src/chant-config";
import { setChantProductForTests, type ProductPipelineOptions } from "../src/chant-product";
import { main } from "../src/cli";
import { query } from "../src/query";
import { checkConfig, parseConfig } from "../src/config/index";
import { estate, setChantEstateForTests } from "../src/estate";
import { EXIT } from "../src/exit-codes";
import { ci, respondOptions, type StageIo } from "../src/stages";
import { CHANT_DEFAULTS, productPipelineJobs } from "./chant-defaults";
import { fakeOf } from "./fake-of";
import type { ChantProduct } from "../src/chant-product";

const problems = (yml: string) => checkConfig(parseConfig(yml)).map((p) => `${p.severity} ${p.key}`);
// The vocabulary's spelling of the key; plywood.yml reads wave_refused too.
const SUMMARY = "respond:\n  wave-refused: summary\n";

function dir(files: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), "plywood-summary-"));
  mkdirSync(join(d, ".git"));
  for (const [n, b] of Object.entries(files)) writeFileSync(join(d, n), b);
  return d;
}

function io(cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const stageIo: StageIo = { out: (s) => out.push(s), err: (s) => err.push(s), cwd, env: {} };
  return { stageIo, out, err };
}

afterEach(() => {
  setChantProductForTests("reset");
  setChantEstateForTests("reset");
  setChantAuditRecordForTests("reset");
});

describe("respond.wave_refused: summary and agent.wave-refused", () => {
  it("accepts summary, and the vocabulary's spelling of the key", () => {
    expect(problems(SUMMARY)).toEqual([]);
    expect(problems("respond:\n  wave-refused: summary\n")).toEqual([]);
    // Both spellings set is an error, named at either spelling (chant's vocabulary check names the earlier one).
    expect(problems("respond:\n  wave_refused: summary\n  wave-refused: diff\n").some((p) => /^error respond\.wave[-_]refused$/.test(p))).toBe(true);
    expect(problems("respond:\n  wave_refused: loud\n")).toContain("error respond.wave-refused");
    expect(toChantSettings(parseConfig("respond:\n  wave-refused: summary\n")).pipeline.respond).toEqual({ "wave-refused": "summary" });
  });

  it("maps each agent.wave-refused key onto chant's waveSummary field", () => {
    const yml = `${SUMMARY}agent:\n  wave-refused:\n    command: my-model --print\n    key_secret: SUMMARY_KEY\n    timeout: 5\n    max_runs: 20\n    max_cost_usd: 1.5\n`;
    expect(problems(yml)).toEqual([]);
    expect(toChantSettings(parseConfig(yml)).pipeline.waveSummary).toEqual({ command: "my-model --print", keyEnv: "SUMMARY_KEY", timeout: 5, maxRuns: 20, maxCostUsd: 1.5 });
  });

  it("turns on with the summary alone, and by default turns nothing on", () => {
    expect(toChantSettings(parseConfig(SUMMARY)).pipeline.waveSummary).toEqual({});
    for (const yml of ["stacks:\n  shop/dev: {}\n", "respond:\n  wave_refused: diff\n", "respond:\n  wave_refused: off\n"]) {
      const p = toChantSettings(parseConfig(yml)).pipeline;
      expect(p.waveSummary).toBeUndefined();
      expect(respondOptions(p, []).waveSummary).toBeUndefined();
    }
  });

  it("checks the keys, and reads them only with the summary on", () => {
    expect(problems("agent:\n  wave-refused: { command: x }\n")).toContain("error agent.wave-refused");
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { model: x }\n`)).toContain("error agent.wave-refused.model");
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { key_secret: not-a-name }\n`)).toContain("error agent.wave-refused.key_secret");
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { timeout: 0 }\n`)).toContain("error agent.wave-refused.timeout");
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { max_runs: 1.5 }\n`)).toContain("error agent.wave-refused.max_runs");
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { max_cost_usd: 0 }\n`)).toContain("error agent.wave-refused.max_cost_usd");
    // The summary starts no agent job.
    expect(problems(`${SUMMARY}agent:\n  wave-refused: { max_runs: 3 }\n`)).toEqual([]);
  });

  it("hands chant waveSummary and wave-refused: summary, and chant's jobs carry the model's variables", async () => {
    const seen: ProductPipelineOptions[] = [];
    setChantProductForTests(fakeOf<ChantProduct>({
      assertProductWords: (w) => w as never,
      productPipelineJobs: (forge, env, options) => {
        seen.push(options);
        return productPipelineJobs(forge, env, options);
      },
      approveLine: () => "",
      ...CHANT_DEFAULTS,
      runChantInProcess: async () => 0,
    }));
    const yml = `stacks:\n  shop/dev: {}\n${SUMMARY}agent:\n  wave-refused: { key_secret: SUMMARY_KEY, max_runs: 4 }\n`;
    const t = io(dir({ "plywood.yml": yml }));
    expect(await ci(["--forge", "github"], false, EXIT, t.stageIo)).toBe(0);
    expect(seen[0]!.respond).toEqual({ "wave-refused": "summary" });
    expect(seen[0]!.waveSummary).toEqual({ keyEnv: "SUMMARY_KEY", maxRuns: 4 });
    // chant's job variables for those settings.
    expect(waveSummaryJobEnv("github", "summary", seen[0]!.waveSummary)).toMatchObject({ SUMMARY_KEY: "${{ secrets.SUMMARY_KEY }}", CHANT_WAVE_SUMMARY_MAX_RUNS: "4" });
    expect(waveSummaryJobEnv("github", "diff", seen[0]!.waveSummary)).toEqual({});
  });

  it("keeps the key out of the update job before a merge, and gives it to apply-model", async () => {
    const yml = `stacks:\n  shop/dev: {}\n${SUMMARY}agent:\n  wave-refused: { key_secret: SUMMARY_KEY }\napply: { when: pull-request }\n`;
    const at = dir({ "plywood.yml": yml, "Pulumi.yaml": "name: shop\nruntime: yaml\n", "Pulumi.dev.yaml": "config: {}\n" });
    const was = process.cwd();
    process.chdir(at);
    try {
      expect(await ci(["--forge", "github"], false, EXIT, io(at).stageIo)).toBe(0);
    } finally {
      process.chdir(was);
    }
    const workflow = parseYAML(readFileSync(join(at, ".github/workflows/plywood.yml"), "utf8")) as { jobs: Record<string, unknown> };
    expect(JSON.stringify(workflow.jobs.apply)).not.toContain("SUMMARY_KEY");
    expect(JSON.stringify(workflow.jobs["apply-model"])).toContain("secrets.SUMMARY_KEY");
    expect(JSON.stringify(workflow.jobs["apply-summary"])).toContain("components pr-post --refused");
  }, 120_000);

  it("asks for no summary at the defaults, and for chant's own settings when only the mode is set", () => {
    expect(respondOptions(toChantSettings(parseConfig("respond:\n  wave_refused: diff\n")).pipeline, [])).not.toHaveProperty("waveSummary");
    expect(respondOptions(toChantSettings(parseConfig(SUMMARY)).pipeline, [])).toEqual({ respond: { "wave-refused": "summary" }, waveSummary: {} });
  });
});

describe("reports.bucket", () => {
  it("is chant's ci.reportUrl, and reports.url is read as the same bucket", () => {
    expect(toChantSettings(parseConfig("reports: { bucket: s3://acme/plywood }")).ci.reportUrl).toBe("s3://acme/plywood");
    expect(toChantSettings(parseConfig("reports: { url: s3://acme/plywood }")).ci.reportUrl).toBe("s3://acme/plywood");
    expect(problems("reports: { bucket: gs://acme/p }")).toEqual([]);
    expect(problems("reports: { bucket: https://x }")).toContain("error reports.bucket");
    expect(problems("reports: { bucket: s3://a/b, url: s3://a/b }")).toContain("error reports.url");
    expect(problems("reports: {}")).toContain("error reports.bucket");
  });
});

const D = "sha256:" + "a".repeat(64);
const pending: PendingGateRecord = { version: 1, kind: "pending", op: "pulumi-up", gate: "wave-1", timestamp: "2026-11-01T09:00:00.000Z", expiresAt: "2026-11-08T09:00:00.000Z", planDigest: D, runId: "7" };
const approval: GateResolutionRecord = { version: 1, op: "pulumi-up", gate: "wave-1", resolvedBy: "alex", timestamp: "2026-11-01T10:00:00.000Z", planDigest: D };

function stubGateAudit() {
  setChantAuditRecordForTests({
    store: reportStore as never,
    gate: {
      deriveGateAudit: gateAudit.deriveGateAudit as never,
      readGateAuditLedgers: gateAudit.readGateAuditLedgers as never,
      gitGateLedgerPort: () => fakeOf<GateLedgerPort>({ read: async () => ({ pending: [pending], resolutions: [approval] }) }),
    },
  });
}

describe("the neutral files and audit.jsonl in the reports bucket", () => {
  function fakeEstate(calls: { built?: Record<string, unknown> }) {
    setChantEstateForTests({
      readEstateLedger: async () => ({ data: { gates: [{ op: "pulumi-up" }, { op: "pulumi-up" }] } }),
      buildLedgerEstate: (input: unknown) => {
        calls.built = input as unknown as Record<string, unknown>;
        return { estate: { totals: {} }, dora: {}, overdue: [] };
      },
      writeEstate: async () => ({ keys: ["estate/estate.json", "estate/dora.json"] }),
      parseReportUrl: async () => undefined,
      reportPut: () => async () => undefined,
      reportGet: () => async () => null,
    } as never);
  }

  it("asks chant for the neutral estate ids", async () => {
    const calls: { built?: Record<string, unknown> } = {};
    fakeEstate(calls);
    stubGateAudit();
    const root = dir({ "plywood.yml": "stacks:\n  shop/dev: {}\n" });
    await estate([], false, EXIT, io(root).stageIo);
    expect(calls.built).toMatchObject({ schemas: "neutral" });
  });

  /** A repository whose bucket is a directory, over the real report store; the estate tables and the gate ledger are stood in. */
  async function withBucket() {
    stubGateAudit();
    const bucket = mkdtempSync(join(tmpdir(), "plywood-bucket-"));
    const root = dir({ "plywood.yml": `stacks:\n  shop/dev: {}\nreports:\n  bucket: file://${bucket}\n` });
    const urls = await import("@intentius/chant/pr-report-url");
    setChantEstateForTests({
      readEstateLedger: async () => ({ data: { gates: [{ op: "pulumi-up" }] } }),
      buildLedgerEstate: () => ({ estate: { totals: {} }, dora: {}, overdue: [] }),
      writeEstate: async () => ({ keys: [] }),
      parseReportUrl: urls.parseReportUrl,
      reportPut: urls.reportPut,
      reportGet: urls.reportGet,
    } as never);
    /** One command line through the CLI, from the repository or `cwd`. */
    const run = async (argv: string[], cwd = root) => {
      const out: string[] = [];
      const err: string[] = [];
      const was = process.cwd();
      process.chdir(cwd);
      try {
        return { code: await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s) }), out, err };
      } finally {
        process.chdir(was);
      }
    };
    const file = join(bucket, "audit.jsonl");
    return { bucket, root, run, stored: () => (existsSync(file) ? readFileSync(file, "utf8") : undefined) };
  }

  it("writes the record with audit record, says so and where the read is, and estate stores the same one", async () => {
    const { bucket, run, stored } = await withBucket();
    const lacking = await run(["audit", "record", "--check"]);
    expect([lacking.code, lacking.err]).toEqual([EXIT.failed, [`plywood audit record: audit.jsonl under file://${bucket} lacks 2 lines of the ledger; 'plywood audit record' adds them`]]);
    expect(JSON.parse((await run(["audit", "record", "--check", "--json"])).out[0]!)).toMatchObject({ command: "audit record", ok: false, results: { key: "audit.jsonl", missing: 2 } });
    expect(stored()).toBeUndefined();
    const wrote = await run(["audit", "record"]);
    expect(wrote).toEqual({ code: 0, err: [], out: [`plywood audit record: wrote 2 new lines to audit.jsonl under file://${bucket}; read the stored record with 'plywood query audit'`] });
    const record = stored()!;
    // One writer: the estate finds nothing to add, and a record the estate wrote is the same bytes.
    expect(JSON.parse((await run(["estate", "--json"])).out[0]!).audit).toEqual({ key: "audit.jsonl", added: 0 });
    const other = mkdtempSync(join(tmpdir(), "plywood-bucket-"));
    expect((await run(["estate", "--bucket", `file://${other}`])).code).toBe(0);
    expect(readFileSync(join(other, "audit.jsonl"), "utf8")).toBe(record);
    expect((await run(["audit", "record", "--check"])).code).toBe(0);
    expect((await run(["audit", "record"])).out[0]).toContain("wrote 0 new lines");
    expect(stored()).toBe(record);
    // --bucket alone writes too.
    const named = mkdtempSync(join(tmpdir(), "plywood-bucket-"));
    expect((await run(["audit", "record", "--bucket", `file://${named}`])).code).toBe(0);
    expect(readFileSync(join(named, "audit.jsonl"), "utf8")).toBe(record);
  });

  it("reads the stored record on each older audit record line, with one notice, and writes nothing", async () => {
    const { bucket, root, run, stored } = await withBucket();
    const config = join(root, "plywood.yml");
    const NOTICE = "plywood: 'audit record' is now 'query audit': audit record builds and stores the record";
    const LINES: Array<[string[], string[]?]> = [
      [["--json"]],
      [["--since", "2026-10-01"]],
      [["--since=2026-10-01", "--json"]],
      [["--file", config], ["plywood: --file is now --config"]],
      [["--bucket", `file://${bucket}`, "--json"]],
    ];
    for (const [flags] of LINES) {
      const none = await run(["audit", "record", ...flags]);
      expect(none.code, flags.join(" ")).toBe(EXIT.failed);
      expect([...none.err, ...none.out].join("\n")).toContain("'plywood audit record' writes it");
      expect(stored(), flags.join(" ")).toBeUndefined();
    }
    await run(["audit", "record"]);
    const record = stored();
    for (const [flags, more = []] of LINES) {
      const r = await run(["audit", "record", ...flags]);
      expect([r.code, r.err], flags.join(" ")).toEqual([0, [NOTICE, ...more]]);
      if (flags.includes("--json")) expect(JSON.parse(r.out[0]!).rows.map((l: { kind: string }) => l.kind)).toEqual(["approval-requested", "approved"]);
      else expect(r.out.join("\n")).toMatch(/approval-requested[^]*approved[^]*\(2 of 2 rows\)/);
    }
    // --json ahead of the command is the same line.
    expect((await run(["--json", "audit", "record"])).err).toEqual([NOTICE]);
    expect(stored()).toBe(record);
  });

  it("filters the record as query audit, and refuses --at and a bad filter", async () => {
    const { run } = await withBucket();
    await run(["audit", "record"]);
    const kinds = async (...flags: string[]) => {
      const r = await run(["query", "audit", ...flags, "--json"]);
      expect([r.code, r.err], flags.join(" ")).toEqual([0, []]);
      return JSON.parse(r.out[0]!).results.rows.map((l: { kind: string }) => l.kind);
    };
    expect(await kinds()).toEqual(["approval-requested", "approved"]);
    expect(await kinds("--since", "2026-11-01T09:30:00Z")).toEqual(["approved"]);
    expect(await kinds("--where", "who=alex", "--where", "what=wave-1")).toEqual(["approved"]);
    for (const [flags, says] of [[["--at", "HEAD"], "--at reads a commit of chant/lifecycle"], [["--where", "colour=red"], "colour"], [["--since", "soon"], "--since"], [["--dir", "x"], "query reads one table"], [["--loud"], "query does not take --loud"], [["--member", "shop"], "--where project="]] as const) {
      const r = await run(["query", "audit", ...flags]);
      expect(r.code, flags.join(" ")).toBe(EXIT.failed);
      expect(r.err.join("\n")).toContain(says);
    }
  });

  it("writes chant.audit/v1 lines to <bucket>/audit.jsonl from the estate, and adds only new ones", async () => {
    const { bucket, root } = await withBucket();
    const t = io(root);
    const code = await estate([], true, EXIT, t.stageIo);
    expect(t.err.join("\n")).toBe("");
    expect(code).toBe(0);
    const written = JSON.parse(t.out[0]!) as { audit: { key: string; added: number } };
    expect(written.audit).toEqual({ key: "audit.jsonl", added: 2 });
    const lines = readFileSync(join(bucket, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.schema, l.product, l.kind, l.what, l.who, l.digest])).toEqual([
      ["chant.audit/v1", "plywood", "approval-requested", "wave-1", null, D],
      ["chant.audit/v1", "plywood", "approved", "wave-1", "alex", D],
    ]);
    expect(lines[0].evidence.source).toBe("ledger");
    // A second run adds nothing.
    const again = io(root);
    await estate([], true, EXIT, again.stageIo);
    expect(JSON.parse(again.out[0]!).audit.added).toBe(0);
  });

  it("reads a record whose lines another product wrote", async () => {
    const bucket = mkdtempSync(join(tmpdir(), "plywood-bucket-"));
    const own = reportStore.auditLinesFromLedger(gateAudit.deriveGateAudit({ ledgers: [{ op: "pulumi-up", lines: [{ record: pending as never }] }] }).entries, { product: "terragucci", project: "acme/infra" });
    writeFileSync(join(bucket, "audit.jsonl"), own.map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n");
    const r = io(dir());
    expect(await query(["audit", "--bucket", `file://${bucket}`], true, EXIT, r.stageIo)).toBe(0);
    expect(JSON.parse(r.out[0]!)).toMatchObject({ command: "query", table: "audit", total: 1, malformed: 1, rows: [{ kind: "approval-requested", project: "acme/infra" }] });
    const text = io(dir());
    await query(["audit", "--bucket", `file://${bucket}`], false, EXIT, text.stageIo);
    expect(text.err).toEqual(["plywood query: 1 line of the audit record could not be read (line 2)"]);
  });

  it("says so when the bucket has no record or none is named", async () => {
    const bucket = mkdtempSync(join(tmpdir(), "plywood-bucket-"));
    expect(await query(["audit", "--bucket", `file://${bucket}`], false, EXIT, io(dir()).stageIo)).toBe(EXIT.failed);
    for (const run of [(i: StageIo) => audit(["record"], false, EXIT, i), (i: StageIo) => query(["audit"], false, EXIT, i)]) {
      const none = io(dir({ "plywood.yml": "stacks:\n  shop/dev: {}\n" }));
      expect(await run(none.stageIo)).toBe(EXIT.failed);
      expect(none.err.join("\n")).toContain("reports.bucket");
    }
  });
});
