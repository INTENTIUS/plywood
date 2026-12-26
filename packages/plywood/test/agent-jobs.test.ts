import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { CHANT_DEFAULTS } from "./chant-defaults";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_OP, AGENT_OP_FILE, AGENT_SPEC_FILE, agentGuarded, agentOpFile, agentWords, chantAgentOptions, driftOpFields, stageRunner, writeAgentJobs } from "../src/agent-jobs";
import { chantProduct, setChantProductForTests } from "../src/chant-product";
import { agentOf } from "../src/config/agents";
import type { ChantProduct, ProductPipelineOptions } from "../src/chant-product";
import { checkConfig, parseConfig } from "../src/config/index";
import { driftOpSpec } from "../src/drift";
import { EXIT } from "../src/exit-codes";
import { parseYAML } from "@intentius/chant/yaml";
import { renderWorkflow } from "../src/init/workflow";
import { passthrough, workflowPlan, type StageIo } from "../src/stages";
import { AGENT_WORDS, NOTE_WORDS, PRODUCT_WORDS } from "../src/words";
import { fakeOf } from "./fake-of";

/** A fake chant with the agent job (chant#4616). */
function fakeChant() {
  const calls: Array<{ argv: string[] }> = [];
  const options: ProductPipelineOptions[] = [];
  const api: ChantProduct = fakeOf<ChantProduct>({
    assertProductWords: (w) => w as never,
    productPipelineJobs: (_forge, _env, o) => {
      options.push(o);
      const settings = typeof o.agent === "object" ? o.agent : {};
      const { name, ...rest } = settings as { name?: string };
      return {
        words: { product: "plywood", stages: {}, commands: {}, prGate: "up" },
        plan: { jobName: "plan", command: "" },
        post: { command: "" },
        comments: { agent: "/plywood agent" },
        agent: { comment: "/plywood agent", name: name ?? "plywood-agent", spec: { name: name ?? "plywood-agent", trigger: { kind: "pull_request" }, agent: { on: "comment", comment: "/plywood agent", ...rest } } },
      };
    },
    approveLine: () => "",
    ...CHANT_DEFAULTS,
    runChantInProcess: async (argv) => (calls.push({ argv }), 0),
  });
  return { api, calls, options };
}

function io(cwd: string): StageIo & { stderr: string[] } {
  const stderr: string[] = [];
  return { stderr, cwd, env: {}, out: () => {}, err: (s) => stderr.push(s) };
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "plywood-agent-jobs-"));
  mkdirSync(join(dir, ".git"));
  return dir;
}

const YML = "stacks: { shop/dev: { dir: infra } }\nagent: { comment: true, drift: true, key_env: FAKE_KEY, timeout: 20, max_runs: 3 }\nrespond: { drift: pull-request }\ndrift: { schedule: '0 6 * * *' }\nrunners: { default: self-hosted, drift: [self-hosted, drift] }\n";

describe("the comment agent on chant's agent job", () => {
  it("passes plywood's agent keys to productPipelineJobs and generates the spec it returns", async () => {
    const chant = fakeChant();
    const dir = repo();
    const code = await writeAgentJobs(chant.api, "github", "production", parseConfig(YML).doc, PRODUCT_WORDS, EXIT, io(dir));
    expect(code).toBe(EXIT.done);
    expect(chant.options[0]!.agent).toEqual({ name: AGENT_OP, keyEnv: "FAKE_KEY", timeout: 20, maxRuns: 3, guarded: ["plywood.yml", "plywood.yaml"] });
    const spec = JSON.parse(readFileSync(join(dir, AGENT_SPEC_FILE), "utf8"));
    expect(spec.ops[0]).toMatchObject({ name: AGENT_OP, agent: { on: "comment", comment: "/plywood agent", maxRuns: 3 }, runner: "self-hosted" });
    expect(chant.calls[0]!.argv).toEqual(["run", "--generate", "github", "--spec", AGENT_SPEC_FILE, "--output", ".github/workflows"]);
  });

  it("hands chant only the words the agent's pipeline answers, and writes the Op file before the generator runs", async () => {
    const chant = fakeChant();
    const dir = repo();
    const err = io(dir);
    expect(await writeAgentJobs(chant.api, "github", "production", parseConfig(YML).doc, PRODUCT_WORDS, EXIT, err)).toBe(EXIT.done);
    expect(chant.options[0]!.words.commands).toEqual({ preview: "plan", agent: "agent" });
    expect(agentWords(PRODUCT_WORDS).commands).toEqual({ preview: "plan", agent: "agent" });
    expect(readFileSync(join(dir, AGENT_OP_FILE), "utf8")).toBe(agentOpFile());
    expect(agentOpFile()).toContain(`  name: "${AGENT_OP}",`);
    expect(err.stderr).toContain(`plywood ci: wrote ${AGENT_OP_FILE}; commit it with the workflow`);
  });

  it("keeps the policy directory out of the agent's reach", () => {
    expect(agentGuarded(parseConfig("policy: { rego: policy/rego }\n").doc)).toEqual(expect.arrayContaining(["plywood.yml"]));
  });

  it("no longer warns that no job answers the agent", () => {
    const warnings = checkConfig(parseConfig("agent: { comment: true, max_runs: 2 }\n")).filter((p) => p.key === "agent");
    expect(warnings).toEqual([]);
  });
});

describe("the comment agent against the installed chant (plywood#43)", () => {
  it("writes the agent's workflow with no refused words and no unknown Op", async () => {
    setChantProductForTests("reset");
    const real = await chantProduct();
    const dir = mkdtempSync(join(tmpdir(), "plywood-agent-real-"));
    execFileSync("git", ["init", "-q", dir]);
    const doc = parseConfig("stacks: { shop/dev: { dir: infra } }\nagent: { comment: true, max_runs: 3 }\n").doc;
    const was = process.cwd();
    process.chdir(dir);
    const out = io(dir);
    try {
      const code = await writeAgentJobs(real, "github", "production", doc, PRODUCT_WORDS, EXIT, out);
      const said = out.stderr.join("\n");
      expect(said).not.toContain("refused");
      expect(said).not.toContain("Unknown Op");
      expect(code).toBe(EXIT.done);
      expect(said).toContain("agent jobs at .github/workflows/");
    } finally {
      process.chdir(was);
    }
  }, 60_000);
});

describe("the words `plywood agent` runs under", () => {
  it.each(["prepare", "land"])("map /plywood agent for agent %s, which reads the comment again", async (sub) => {
    const { parseProductComment, resolveProductWords } = await import("@intentius/chant/ci-product-words");
    let words: unknown;
    setChantProductForTests(fakeOf<ChantProduct>({ runChantInProcess: async (_argv, w) => ((words = w), 0) }));
    try {
      expect(await passthrough(["agent", sub, "--forge", "gitlab"], EXIT, io(repo()))).toBe(0);
    } finally {
      setChantProductForTests("reset");
    }
    expect(parseProductComment(resolveProductWords(words as never), "/plywood agent rename the queue")).toEqual({ kind: "agent", ask: "rename the queue" });
  });

  it("write the agent's jobs on GitLab with no comment_allow list, which the note poll holds", async () => {
    const chant = fakeChant();
    const doc = parseConfig(`${YML}comment_allow: { agent: [alice] }\n`).doc;
    expect(await writeAgentJobs(chant.api, "gitlab", "production", doc, PRODUCT_WORDS, EXIT, io(repo()))).toBe(EXIT.done);
    expect(chant.options[0]).not.toHaveProperty("commentAllow");
  });

  it("say that the note poll starts the agent on GitLab, for the note's author, and which token reads the note", async () => {
    const chant = fakeChant();
    const err = io(repo());
    await writeAgentJobs(chant.api, "gitlab", "production", parseConfig(YML).doc, PRODUCT_WORDS, EXIT, err);
    const said = err.stderr.join("\n");
    expect(said).toContain("the note-commands job reads /plywood agent <ask> on a merge request and starts the agent, with the note's author as the requester");
    expect(said).toContain("CHANT_FORGE_TOKEN, which needs the api scope");
  });
});

describe("/plywood agent in a GitLab note, from plywood's rendered poll", () => {
  const NOW = new Date("2026-12-01T12:00:00Z");
  const HEAD = "c".repeat(40);
  const at = "2026-12-01T11:55:00Z";
  const written = (by: string, over: object = {}) => ({ id: 44, body: "/plywood agent rename the queue", author: by, created: at, updated: at, ...over });
  const edited = { updated: "2026-12-01T11:58:00Z" };

  /** The poll job's line, as plywood renders it for `more`. */
  async function pollLine(more = ""): Promise<string> {
    setChantProductForTests("reset");
    const doc = parseConfig(`stacks: { shop/dev: { dir: infra } }\nagent: { comment: true, max_runs: 3 }\n${more}`).doc;
    const plan = workflowPlan((await chantProduct())!, doc, "gitlab", "production", undefined);
    const jobs = parseYAML(await renderWorkflow("gitlab", "production", plan.options)) as Record<string, { script?: string[] }>;
    return jobs["note-commands"]!.script!.find((l) => l.includes("pr-notes"))!;
  }

  /** Runs chant's poll over one note, with the jobs and the list the line gives it. */
  async function poll(line: string, note: ReturnType<typeof written>) {
    const { chantNoteRuns, memoryNoteLog, pollNoteCommands } = await import("@intentius/chant/ci-note-commands");
    const { resolveProductWords } = await import("@intentius/chant/ci-product-words");
    const allow = /CHANT_COMMENT_ALLOW='([^']*)'/.exec(line)?.[1];
    const started: Array<Record<string, string>> = [];
    const replies: string[] = [];
    const got = await pollNoteCommands({
      reads: {
        kind: "gitlab",
        tokenUser: async () => ({ login: "poll-bot", id: 900 }),
        pullRequestsUpdated: async () => [{ number: 3, title: "", body: "", state: "open", head: "feat", headSha: HEAD, base: "main", sameRepo: true }],
        pullRequestNotes: async () => [note],
        permission: async () => "developer",
      } as never,
      forge: { upsertComment: async (_pr: number, _marker: string, text: string) => void replies.push(text) } as never,
      pipelines: { start: async (_ref: string, variables: Record<string, string>) => (started.push(variables), {}), startPipeline: async (_ref: string, variables: Record<string, string>) => (started.push(variables), {}) } as never,
      words: resolveProductWords(NOTE_WORDS),
      base: "main",
      runs: chantNoteRuns(line.includes(" --agent-job") ? { agent: true } : {}),
      log: memoryNoteLog(),
      now: NOW,
      ...(allow ? { allow: JSON.parse(allow) } : {}),
    });
    return { outcome: got.outcomes[0]!, started, replies: replies.join("\n") };
  }

  /** The agent job's decision in the pipeline the poll started, whose token is the poll's. */
  async function prepared(sent: Record<string, string>, note: ReturnType<typeof written>) {
    const { prepareAgentRun, resolveAgentSpec } = await import("@intentius/chant/ci-agent");
    const { resolveProductWords } = await import("@intentius/chant/ci-product-words");
    return prepareAgentRun({
      settings: resolveAgentSpec(AGENT_OP, { on: "comment", comment: "/plywood agent", maxRuns: 3 } as never, "plywood"),
      words: resolveProductWords(AGENT_WORDS),
      dir: mkdtempSync(join(tmpdir(), "plywood-agent-prepare-")),
      env: { GITLAB_CI: "true", CI_PIPELINE_SOURCE: "api", GITLAB_USER_LOGIN: "poll-bot", ...sent },
      notes: () => ({ pullRequestNotes: async () => [note] }) as never,
      // The run stops here, after it settled who asked.
      readRuns: async () => {
        throw new Error("no ledger in this test");
      },
      git: {} as never,
      now: NOW,
    });
  }

  it("starts the agent, whose requester is the note's author and never the poll token's owner", async () => {
    const got = await poll(await pollLine(), written("alice"));
    expect(got.outcome).toMatchObject({ ran: true, author: "alice" });
    expect(got.started).toEqual([{ CHANT_AGENT_PR: "3", CHANT_AGENT_NOTE: "44", CHANT_AGENT_ASK: "rename the queue" }]);
    expect(await prepared(got.started[0]!, written("alice"))).toMatchObject({ pr: 3, user: "alice" });
  });

  it("holds comment_allow.agent against the note's author", async () => {
    const line = await pollLine("comment_allow: { preview: [bo], agent: [alice, poll-bot] }\n");
    expect(line).toContain(`CHANT_COMMENT_ALLOW='{"plan":["bo"],"agent":["alice","poll-bot"]}'`);
    expect(line).not.toContain("PLYWOOD_TEAM_TOKEN");
    const refused = await poll(line, written("bo"));
    expect(refused.outcome).toMatchObject({ ran: false, replied: true, author: "bo" });
    expect(refused.replies).toContain("bo may not run `agent` here");
    expect(refused.started).toEqual([]);
    expect((await poll(line, written("alice"))).outcome).toMatchObject({ ran: true });
    expect(await pollLine('comment_allow: { agent: ["team:acme/platform"] }\n')).toContain('CHANT_COMMENT_ALLOW_TOKEN="$PLYWOOD_TEAM_TOKEN"');
  });

  it("refuses an edited note, in the poll and again in the agent's job", async () => {
    for (const more of ["", "comment_allow: { agent: [alice] }\n"]) {
      const got = await poll(await pollLine(more), written("alice", edited));
      expect(got.outcome).toMatchObject({ ran: false, replied: true });
      expect(got.replies).toContain("was edited after it was written");
      expect(got.started).toEqual([]);
    }
    expect(await prepared({ CHANT_AGENT_PR: "3", CHANT_AGENT_NOTE: "44" }, written("alice", edited))).toMatchObject({ go: false, reason: expect.stringContaining("was edited") });
  });

  it("starts none without agent.comment, and says the command is off", async () => {
    const plan = workflowPlan((await chantProduct())!, parseConfig("stacks: { shop/dev: { dir: infra } }\n").doc, "gitlab", "production", undefined);
    const line = plan.jobs.noteCommands!.command;
    expect(line).not.toContain("--agent-job");
    const got = await poll(line, written("alice"));
    expect(got.started).toEqual([]);
    expect(got.replies).toContain("the agent command is off in this project");
  });
});

describe("the drift agent and the drift runner", () => {
  it("puts chant's drift agent and the drift runner on each drift Op, and keeps the issue", () => {
    const doc = parseConfig(YML).doc;
    const spec = driftOpSpec(doc, "github", ["shop/dev"], "0 6 * * *", fakeChant().api);
    expect(spec.ops[0]).toMatchObject({ findingMode: "issue", runner: ["self-hosted", "drift"], agent: { on: "drift", maxRuns: 3, keyEnv: "FAKE_KEY" } });
  });

  it("the runner is the stage's, else the default, else the one runner", () => {
    expect(stageRunner("ci", "drift")).toBe("ci");
    expect(stageRunner({ default: "a", drift: "b" }, "drift")).toBe("b");
    expect(stageRunner({ default: "a" }, "drift")).toBe("a");
    expect(stageRunner(undefined, "drift")).toBeUndefined();
  });
});

describe("agent.token_env (chant#4616's push token)", () => {
  it("maps onto chant's tokenEnv, and is left out when unset", () => {
    const doc = parseConfig("agent:\n  comment: true\n  max_runs: 5\n  token_env: PLYWOOD_AGENT_TOKEN\n").doc;
    expect(chantAgentOptions(agentOf(doc)!, doc)).toMatchObject({ tokenEnv: "PLYWOOD_AGENT_TOKEN" });
    const plain = parseConfig("agent:\n  comment: true\n  max_runs: 5\n").doc;
    expect(chantAgentOptions(agentOf(plain)!, plain)).not.toHaveProperty("tokenEnv");
  });

  it("names a variable, never the token", () => {
    const problems = checkConfig(parseConfig("agent:\n  comment: true\n  max_runs: 5\n  token_env: ghp_abc-123\n")).filter((p) => p.severity === "error");
    expect(problems.map((p) => p.key)).toContain("agent.token_env");
  });
});
