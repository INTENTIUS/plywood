import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TRIGGER_OPS, factTriggersOn, triggerOpFile, triggerOpFileText, triggerSpec, triggerSpecFile, writeTriggerAgentJobs } from "../src/agent-triggers";
import { chantProduct, setChantProductForTests } from "../src/chant-product";
import { agentOf } from "../src/config/agents";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import type { StageIo } from "../src/stages";
import { workflowPlan } from "../src/stages";
import { wavesEngine, wavesSpecText } from "../src/waves-workflow";
import { PRODUCT_WORDS } from "../src/words";
import { CHANT_DEFAULTS, STUB_CHANT, productPipelineJobs } from "./chant-defaults";
import type { ChantProduct } from "../src/chant-product";
import { fakeOf } from "./fake-of";

const YML = [
  "stacks: { shop/dev: { dir: infra } }",
  "agent:",
  "  alert: { window: 20, relay_key_secret: PLYWOOD_RELAY_KEY }",
  "  apply-failed: true",
  "  schedule: { cron: '0 7 * * 1', task: Raise each provider pin to the newest release. }",
  "  key_env: FAKE_KEY",
  "  max_runs: 2",
  "",
].join("\n");

function io(cwd: string): StageIo & { stderr: string[] } {
  const stderr: string[] = [];
  return { stderr, cwd, env: {}, out: () => {}, err: (...s: string[]) => void stderr.push(...s) } as never;
}

function fake(calls: string[][]): ChantProduct {
  return fakeOf<ChantProduct>({ ...CHANT_DEFAULTS, assertProductWords: (w) => w as never, productPipelineJobs: () => ({}) as never, approveLine: () => "", runChantInProcess: async (argv) => (calls.push(argv), 0) });
}

describe("agent.alert, agent.apply-failed and agent.schedule", () => {
  it("are off when absent, and off when false", () => {
    expect(factTriggersOn(agentOf(parseConfig("agent: { comment: true }\n").doc))).toEqual([]);
    expect(factTriggersOn(agentOf(parseConfig("agent: { alert: false, apply-failed: false }\n").doc))).toEqual([]);
  });

  it("read true or a map, and the schedule's cron and task", () => {
    const a = agentOf(parseConfig(YML).doc)!;
    expect(a.alert).toEqual({ window: 20, relayKeyEnv: "PLYWOOD_RELAY_KEY" });
    expect(a.applyFailed).toEqual({});
    expect(a.schedule).toEqual({ cron: "0 7 * * 1", task: "Raise each provider pin to the newest release." });
    expect(factTriggersOn(a)).toEqual(["alert", "apply-failed", "schedule"]);
  });

  it("check their keys", () => {
    const keys = (y: string) => checkConfig(parseConfig(y)).filter((p) => p.severity === "error").map((p) => p.key);
    expect(keys("agent: { alert: { window: 0 }, schedule: { cron: '* *', task: '' } }\n")).toEqual(expect.arrayContaining(["agent.alert.window", "agent.schedule.cron", "agent.schedule.task"]));
    expect(keys("agent: { alert: { relay_key_secret: 'sk-1-2' }, apply-failed: { extra: 1 } }\n")).toEqual(expect.arrayContaining(["agent.alert.relay_key_secret", "agent.apply-failed.extra"]));
    expect(keys("agent: { alert: 3 }\n")).toContain("agent.alert");
    expect(keys(YML)).toEqual([]);
  });

  it("take the limits of agent, and an agent's own over them", () => {
    const doc = parseConfig("agent:\n  max_runs: 2\n  max_cost_usd: 10\n  max_turns: 40\n  alert: { max_runs: 6, max_cost_usd: 2.5 }\n  schedule: { cron: '0 7 * * 1', task: Raise the pins., max_turns: 80 }\n").doc;
    const a = agentOf(doc)!;
    const spec = (t: "alert" | "schedule") => triggerSpec(STUB_CHANT, t, a, doc, PRODUCT_WORDS).agent;
    expect(spec("alert")).toMatchObject({ maxRuns: 6, maxCostUsd: 2.5, maxTurns: 40 });
    expect(spec("schedule")).toMatchObject({ maxRuns: 2, maxCostUsd: 10, maxTurns: 80 });
    expect(checkConfig(parseConfig("agent: { alert: { max_cost_usd: 0, max_turns: 1.5 }, max_cost_usd: -1 }\n")).filter((p) => p.severity === "error").map((p) => p.key)).toEqual(["agent.max_cost_usd", "agent.alert.max_cost_usd", "agent.alert.max_turns"]);
  });

  it("warn that max_runs is unset, and leave apply.when: pull-request alone", () => {
    const w = checkConfig(parseConfig("agent: { alert: true, apply-failed: true }\napply: { when: pull-request }\n")).filter((p) => p.severity === "warning").map((p) => p.key);
    expect(w).toContain("agent.max_runs");
    expect(w).not.toContain("agent.apply-failed");
  });
});

describe("the trigger agents' jobs", () => {
  it("write an Op file, a spec and a workflow for each trigger that is on, with chant's settings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-triggers-157-"));
    const calls: string[][] = [];
    const out = io(dir);
    const code = await writeTriggerAgentJobs(fake(calls), "github", parseConfig(YML).doc, PRODUCT_WORDS, EXIT, out);
    expect(code).toBe(EXIT.done);
    expect(calls.map((c) => c[c.indexOf("--spec") + 1])).toEqual(["alert", "apply-failed", "schedule"].map((t) => triggerSpecFile(t as never)));
    const alert = JSON.parse(readFileSync(join(dir, triggerSpecFile("alert")), "utf8")).ops[0];
    expect(alert).toMatchObject({ name: "plywood-alert-agent", agent: { on: "alert", window: 20, relayKeyEnv: "PLYWOOD_RELAY_KEY", maxRuns: 2, keyEnv: "FAKE_KEY" } });
    const sched = JSON.parse(readFileSync(join(dir, triggerSpecFile("schedule")), "utf8")).ops[0];
    expect(sched).toMatchObject({ trigger: { schedule: "0 7 * * 1" }, agent: { on: "schedule", task: "Raise each provider pin to the newest release.", maxRuns: 2 } });
    expect(readFileSync(join(dir, triggerOpFile("alert")), "utf8")).toBe(triggerOpFileText("alert"));
    expect(out.stderr.join("\n")).not.toContain("set agent.max_runs");
  });

  it("write nothing when no trigger is on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-triggers-157-"));
    const calls: string[][] = [];
    expect(await writeTriggerAgentJobs(fake(calls), "github", parseConfig("agent: { comment: true, max_runs: 1 }\n").doc, PRODUCT_WORDS, EXIT, io(dir))).toBe(EXIT.done);
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, "ops"))).toBe(false);
  });
});

describe("agent.apply-failed on the wave jobs", () => {
  it("puts agentFacts in the waves spec's options, with the relay key's secret", () => {
    const pipeline = { agent: agentOf(parseConfig("agent: { apply-failed: { relay_key_secret: RK }, max_runs: 1 }\n").doc)! };
    expect(JSON.parse(wavesSpecText({ waves: [] }, wavesEngine(pipeline))).options).toEqual({ agentFacts: { relayKeyEnv: "RK" }, words: { product: "plywood" } });
    const plain = { agent: agentOf(parseConfig("agent: { apply-failed: true, max_runs: 1 }\n").doc)! };
    expect(JSON.parse(wavesSpecText({ waves: [] }, wavesEngine(plain))).options).toEqual({ agentFacts: {}, words: { product: "plywood" } });
    expect(wavesSpecText({ waves: [] }, wavesEngine({}))).not.toContain("agentFacts");
  });
});

describe("agent.apply-failed on the update before merge (chant#5399)", () => {
  const facts = (yml: string) => workflowPlan(fakeOf<ChantProduct>({ ...fake([]), productPipelineJobs }), parseConfig(`stacks:\n  shop/dev: {}\n${yml}`).doc, "github", "production", undefined).options.agentFacts;
  const BEFORE = "apply: { when: pull-request }\n";
  it("asks chant for the failed update's facts, with the relay key's secret when one is named", () => {
    expect(facts(`agent: { apply-failed: true, max_runs: 1 }\n${BEFORE}`)).toEqual({ triggers: ["apply-failed"] });
    expect(facts(`agent: { apply-failed: { relay_key_secret: RK }, max_runs: 1 }\n${BEFORE}`)).toEqual({ triggers: ["apply-failed"], relayKeyEnv: "RK" });
  });
  it("asks for nothing with agent.apply-failed off, or with the update on merge", () => {
    expect(facts(`agent: { alert: true, max_runs: 1 }\n${BEFORE}`)).toBeUndefined();
    expect(facts("agent: { apply-failed: true, max_runs: 1 }\napply: { when: merge }\n")).toBeUndefined();
  });
});

describe("the trigger agents against the installed chant", () => {
  it("generate a workflow for each trigger", async () => {
    setChantProductForTests("reset");
    const real = await chantProduct();
    const dir = mkdtempSync(join(tmpdir(), "plywood-triggers-real-"));
    execFileSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, ".github"), { recursive: true });
    const was = process.cwd();
    process.chdir(dir);
    const out = io(dir);
    try {
      // Every trigger on, verify-failed too (plywood#156).
      const all = parseConfig(YML.replace("  apply-failed: true\n", "  apply-failed: true\n  verify-failed: true\n")).doc;
      expect(Object.keys(all.agent as object)).toContain("verify-failed");
      const code = await writeTriggerAgentJobs(real, "github", all, PRODUCT_WORDS, EXIT, out);
      const said = out.stderr.join("\n");
      expect(said).not.toContain("refused");
      expect(code).toBe(EXIT.done);
      for (const t of Object.keys(TRIGGER_OPS)) expect(said).toContain(`agent.${t} workflow at .github/workflows/${TRIGGER_OPS[t as keyof typeof TRIGGER_OPS].op}.yml`);
    } finally {
      process.chdir(was);
    }
  }, 120_000);
});
