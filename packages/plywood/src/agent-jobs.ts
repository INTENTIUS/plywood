/**
 * plywood.yml's `agent` on chant's agent job (chant#4616). The job is
 * chant's: plywood maps its keys onto chant's agent settings and writes the
 * Op specs chant's generator reads.
 *
 *   agent.comment   true answers `/plywood agent <ask>`: productPipelineJobs
 *                   returns the agent's Op spec, written to
 *                   .chant/ops/plywood-agent.spec.json beside the Op file
 *                   ops/plywood-agent.op.ts and generated with
 *                   `run --generate`, as the review and drift jobs are.
 *                   chant gets only the words the agent's pipeline answers
 *                   (the preview and the agent commands)
 *   agent.drift     true, with respond.drift: pull-request, puts chant's
 *                   drift agent on each scheduled drift Op (src/drift.ts):
 *                   after a drift run, the agent opens or updates a pull
 *                   request from plywood/agent/<op>
 *   agent.command, agent.key_env, agent.timeout, agent.max_runs, agent.max_cost_usd, agent.max_turns, agent.token_env
 *                   chant's command, keyEnv, timeout, maxRuns, maxCostUsd, maxTurns and tokenEnv
 *
 * The agent may not change plywood.yml or the policy directory, beside
 * chant's own guarded paths.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gitlabForgeEnvironment, gitlabModelEnvironment } from "@intentius/chant/ci-gitlab-secrets";
import type { ScheduledOpSpec } from "@intentius/chant/product/api";
import { isOneRunner, toChantSettings, type ChantRunner, type ChantRunnerSpec } from "./chant-config";
import type { ChantProduct, ForgeKind } from "./chant-product";
import { agentOf, modelKeysOptions, type AgentCaps, type AgentSettings } from "./config/agents";
import { commentAllowFor } from "./config/comment-allow";
import { CONFIG_NAMES, type RawConfig } from "./config/index";
import type { ExitTable } from "./exit-codes";
import { chantPipelineOptions } from "./images";
import { dropBeforeMergeSecrets } from "./jobs";
import type { StageIo } from "./stages";
import { headedFor, readerLines } from "./generated-files";
import { PRODUCT, PRODUCT_WORDS, type ProductWordsInput } from "./words";

/** The agent's Op name: its workflow, its jobs and its runs on the ledger. */
export const AGENT_OP = "plywood-agent";
/** GitLab: the environments of every agent's push job, this one's and those of src/agent-triggers.ts and drift. Each is `<member>-<op>-push`. */
export const AGENT_PUSH_ENVIRONMENT = "*-agent-push";
export const AGENT_SPEC_FILE = ".chant/ops/plywood-agent.spec.json";
/** The Op file chant's generator discovers the agent's Op from. */
export const AGENT_OP_FILE = "ops/plywood-agent.op.ts";

/**
 * The words the agent's pipeline takes. chant refuses a comment command
 * the pipeline has no job for, and the agent's pipeline has the plan job
 * and the agent job only, so `/plywood up` and `/plywood lock` stay with
 * the pull request workflow.
 */
export function agentWords(words: ProductWordsInput): ProductWordsInput {
  const commands = Object.fromEntries(Object.entries(words.commands ?? {}).filter(([, c]) => c === "plan" || c === "agent"));
  return { ...words, commands: { ...commands, agent: "agent" } };
}

/**
 * The agent's Op file. The agent's workflow runs chant's agent jobs under
 * this Op's name, and chant's generator needs the Op to exist.
 */
export function agentOpFile(): string {
  return [
    ...readerLines("//", "Ops"),
    `// The agent's workflow answers /${PRODUCT} agent <ask> under this Op's name and records its runs under ${AGENT_OP}.`,
    `// chant's generator needs the Op to exist. The agent's jobs are chant's and do not run this phase.`,
    `import { Op, phase, shell } from "@intentius/chant/op";`,
    "",
    "export default Op({",
    `  name: ${JSON.stringify(AGENT_OP)},`,
    `  overview: "A model answers /${PRODUCT} agent <ask> on a pull request with one commit",`,
    "  phases: [",
    `    phase("Agent", [shell(${JSON.stringify(`echo "${AGENT_OP} runs from its workflow, on /${PRODUCT} agent <ask>"`)})]),`,
    "  ],",
    "});",
    "",
  ].join("\n");
}

/** A stage's runner from plywood's `runners`: one for all, or the stage's over the default. */
export function stageRunner(runner: ChantRunner | undefined, stage: "preview" | "up" | "drift"): ChantRunnerSpec | undefined {
  if (runner === undefined) return undefined;
  return isOneRunner(runner) ? runner : (runner[stage] ?? runner.default);
}

/** Paths the agent may not change beside chant's: plywood.yml and the Rego directory. */
export function agentGuarded(doc: RawConfig): string[] {
  const policy = (toChantSettings({ doc }).ci.policy as { path?: unknown } | undefined)?.path;
  return [...CONFIG_NAMES, ...(typeof policy === "string" && policy.trim() !== "" ? [`${policy.replace(/^\.\//, "").replace(/\/+$/, "")}/`] : [])];
}

/** An agent's limits: its own over the ones `agent` sets for every agent. */
export function agentCaps(...caps: readonly AgentCaps[]): AgentCaps {
  const pick = <K extends keyof AgentCaps>(key: K) => caps.map((c) => c[key]).find((v) => v !== undefined);
  return Object.fromEntries((["maxRuns", "maxCostUsd", "maxTurns"] as const).map((k) => [k, pick(k)] as const).filter(([, v]) => v !== undefined));
}

/** chant's agent settings from plywood.yml's `agent` (chant `OpAgentSpec` without the trigger). */
export function chantAgentOptions(a: AgentSettings, doc: RawConfig): Record<string, unknown> {
  return {
    ...(a.command ? { command: a.command } : {}),
    keyEnv: a.keyEnv,
    ...(a.timeout !== undefined ? { timeout: a.timeout } : {}),
    ...agentCaps(a),
    // chant#4616's push token; without it the push job uses the job token, whose GitHub push starts no workflow.
    ...(a.tokenEnv !== undefined ? { tokenEnv: a.tokenEnv } : {}),
    guarded: agentGuarded(doc),
  };
}

/**
 * The `agent` and `runner` fields of each scheduled drift Op (chant#4616).
 * The runner is
 * `runners.drift`, else `runners.default`, else the one runner; the agent
 * rides on respond.drift: pull-request with agent.drift true.
 */
export function driftOpFields(chant: ChantProduct, doc: RawConfig, op: string, respond: string): Record<string, unknown> {
  const runner = stageRunner(toChantSettings({ doc }).pipeline.runner, "drift");
  const a = agentOf(doc);
  const wantsAgent = respond === "pull-request" && a?.drift === true;
  const agent = wantsAgent ? chant.productDriftAgent(PRODUCT_WORDS, op, chantAgentOptions(a!, doc)) : undefined;
  return { ...(runner !== undefined ? { runner } : {}), ...(agent ? { agent } : {}) };
}

/**
 * On GitLab, the file of one Op's jobs. chant names every Op file
 * `ops.gitlab-ci.yml` there unless told otherwise, and each run of its
 * generator writes one, so the drift jobs keep that name and each agent's
 * jobs take their own.
 */
export function ownOpsFile(forge: ForgeKind, op: string): { opsFileName?: string } {
  return forge === "gitlab" ? { opsFileName: `${op}.gitlab-ci.yml` } : {};
}

/** The agent's spec file: productPipelineJobs' Op spec, with plywood's image and lines. */
export function agentOpSpec(spec: ScheduledOpSpec, doc: RawConfig, forge: ForgeKind = "github"): { ops: unknown[]; options: Record<string, unknown> } {
  const p = toChantSettings({ doc }).pipeline;
  const engine = chantPipelineOptions({ ...(p.image ? { image: p.image } : {}), ...(p.engineSetup ? { engineSetup: p.engineSetup } : {}) });
  const runner = stageRunner(p.runner, "preview");
  const beforeScript = [...dropBeforeMergeSecrets(forge, doc, spec), ...(engine.beforeScript ?? [])];
  return {
    ops: [{ ...spec, ...(runner !== undefined && spec.runner === undefined ? { runner } : {}) }],
    options: {
      ...ownOpsFile(forge, spec.name),
      ...(beforeScript.length ? { beforeScript } : {}),
      ...(engine.image ? { image: engine.image } : {}),
      ...modelKeysOptions(doc, forge),
    },
  };
}

export const OP_OUTPUT_DIR: Readonly<Record<ForgeKind, string>> = { github: ".github/workflows", forgejo: ".forgejo/workflows", gitlab: "." };

export function writeIfChanged(cwd: string, file: string, text: string): boolean {
  const path = join(cwd, file);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/**
 * The comment agent's jobs, for `plywood ci`, when plywood.yml sets
 * agent.comment. productPipelineJobs names the comment and builds the spec;
 * chant's generator writes the agent job and the push job.
 */
export async function writeAgentJobs(chant: ChantProduct, forge: ForgeKind, env: string, doc: RawConfig, words: ProductWordsInput, table: ExitTable, io: StageIo): Promise<number> {
  const a = agentOf(doc);
  if (!a?.comment) return table.done;
  const forAgent = agentWords(words);
  // On GitLab the note poll starts these jobs and holds the list (src/stages.ts workflowPlan).
  const allow = forge === "gitlab" ? undefined : commentAllowFor(doc, "agent");
  let spec: ScheduledOpSpec | undefined;
  try {
    spec = chant.productPipelineJobs(forge, env, { words: forAgent, agent: { name: AGENT_OP, ...chantAgentOptions(a, doc) }, ...(allow ? { commentAllow: allow } : {}) }).agent?.spec;
  } catch (e) {
    io.err(`${PRODUCT} ci: agent: ${(e as Error).message}`);
    return table.failed;
  }
  if (!spec) {
    io.err(`${PRODUCT} ci: chant returned no agent spec for /${PRODUCT} agent, so no agent job was written`);
    return table.done;
  }
  if (writeIfChanged(io.cwd, AGENT_OP_FILE, agentOpFile())) io.err(`${PRODUCT} ci: wrote ${AGENT_OP_FILE}; commit it with the workflow`);
  if (writeIfChanged(io.cwd, AGENT_SPEC_FILE, JSON.stringify(agentOpSpec(spec, doc, forge), null, 2) + "\n")) io.err(`${PRODUCT} ci: wrote ${AGENT_SPEC_FILE}`);
  const outDir = OP_OUTPUT_DIR[forge];
  const code = await chant.runChantInProcess(["run", "--generate", forge, "--spec", AGENT_SPEC_FILE, "--output", outDir], forAgent);
  if (code !== table.done) return code;
  const files = headedFor(join(io.cwd, outDir), AGENT_SPEC_FILE).map((f) => basename(f));
  for (const f of files) io.err(`${PRODUCT} ci: agent jobs at ${join(outDir, f).replace(/^\.\//, "")}, answering /${PRODUCT} agent <ask>`);
  io.err(`${PRODUCT} ci: the agent job reads the model's key from ${a.keyEnv}; set it from a secret${a.maxRuns === undefined && a.maxCostUsd === undefined ? ", and set agent.max_runs to limit how often it runs" : ""}`);
  if (forge === "github" && a.tokenEnv === undefined) io.err(`${PRODUCT} ci: the push job pushes with the job token, which starts no workflow on GitHub, so the agent's commit gets no preview; set agent.token_env to a secret holding a user's or app's token`);
  else if (a.tokenEnv !== undefined) io.err(`${PRODUCT} ci: the push job pushes with ${a.tokenEnv}; set it from a secret`);
  if (forge === "gitlab") {
    io.err(`${PRODUCT} ci: on GitLab the note-commands job reads /${PRODUCT} agent <ask> on a merge request and starts the agent, with the note's author as the requester`);
    // Three jobs, and no two of them hold the same secret: the first reads who asked, the second runs the model, the third pushes.
    io.err(`${PRODUCT} ci: the ${AGENT_OP}-prepare job reads that note with CHANT_GITLAB_TOKEN (read_api), scoped to environment ${gitlabForgeEnvironment(PRODUCT)}; the ${AGENT_OP} job runs the model with ${a.keyEnv}, scoped to ${gitlabModelEnvironment(PRODUCT)}; the push job pushes with ${a.tokenEnv ?? "CHANT_FORGE_TOKEN"}, which needs the api scope, scoped to its own environment, ${AGENT_PUSH_ENVIRONMENT}`);
  }
  return table.done;
}
