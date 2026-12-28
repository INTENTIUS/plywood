/**
 * Where each CI/CD variable of plywood's GitLab jobs is scoped
 * (src/merge-request-jobs.ts), the variables `plywood forge check` compares,
 * and `plywood ci merge-request-job`, which is chant's handler.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseYAML } from "@intentius/chant/yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { parseConfig } from "../src/config/index";
import type { RawConfig } from "../src/config/types";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { gitlabSecretScopes, playedJobs, protectedSecrets, secretScopesLine } from "../src/merge-request-jobs";
import { ci } from "../src/stages";

const doc = (...yml: string[]): RawConfig => parseConfig(["stacks: { shop/dev: {}, shop/prod: {} }", ...yml, ""].join("\n")).doc;
const scopes = (d: RawConfig): Record<string, string[]> => Object.fromEntries(gitlabSecretScopes(d).map((s) => [s.name, s.environments]));

describe("the scopes of the CI/CD variables", () => {
  it("gives the forge token to the default branch's jobs alone, with nothing else set", () => {
    expect(scopes(doc())).toEqual({ CHANT_FORGE_TOKEN: ["plywood-forge"] });
    expect(secretScopesLine(doc())).not.toContain("once for each");
  });

  it("adds an update's own environments to the secrets its job reads", () => {
    const d = doc("apply: { when: merge, runtime: { on: fly, profile: prod } }", "forge_environments: { shop/prod: live }");
    expect(scopes(d)).toEqual({ CHANT_FORGE_TOKEN: ["plywood-forge", "live", "plywood-apply"], FLY_API_TOKEN: ["plywood-apply", "live"], CHANT_GIT_TOKEN: ["plywood-apply", "live"] });
    expect(secretScopesLine(d)).toContain("Add a variable once for each of its environments");
  });

  it("keeps what starts a machine to the environments of the jobs that start one", () => {
    const fly = (...yml: string[]): string[] | undefined => scopes(doc(...yml)).FLY_API_TOKEN;
    const live = "forge_environments: { shop/prod: live }";
    expect(fly("apply: { when: pull-request, runtime: { on: fly } }", live)).toEqual(["plywood-apply"]);
    expect(fly("apply: { runtime: { on: fly, stacks: [shop/prod] } }", live)).toEqual(["live"]);
    // A promote decides in the stage's environment, and starts the machine in one beside it.
    expect(fly("promotion: [dev, prod]", "apply: { runtime: { on: fly } }", live)).toEqual(["plywood-apply", "live-apply"]);
    expect(fly("promotion: [dev, prod]", "environments: { dev: { forge_environment: development } }", "apply: { when: merge, runtime: { on: fly } }", live)).toEqual(["development", "live-apply"]);
  });

  it("keeps the update before a merge from the merge token and the model keys", () => {
    const d = doc(
      "apply: { when: pull-request, merge: auto, merge_token_env: MERGE_TOKEN }",
      "agent: { comment: true, key_env: AGENT_KEY, token_env: PUSH_TOKEN, wave-refused: { key_secret: SUMMARY_KEY } }",
      "respond: { wave-refused: summary, commit: true }",
    );
    expect(playedJobs(d)).toEqual(["apply-plan-run", "plywood-fmt-run"]);
    expect(scopes(d)).toEqual({
      CHANT_FORGE_TOKEN: ["plywood-forge"],
      CHANT_GITLAB_TOKEN: ["plywood-forge"],
      PUSH_TOKEN: ["*-agent-push"],
      PLYWOOD_COMMIT_TOKEN: ["*plywood-fmt-push"],
      MERGE_TOKEN: ["plywood-forge"],
      AGENT_KEY: ["plywood-model"],
      SUMMARY_KEY: ["plywood-model"],
    });
  });

  it("asks forge check for every one but the review's key, which a merge request's pipeline reads", () => {
    const d = doc("review: { key_env: REVIEW_KEY }", "agent: { comment: true, key_env: AGENT_KEY }", "control: github.com/acme/control");
    expect(protectedSecrets(d)).toEqual(["CHANT_FORGE_TOKEN", "CHANT_GITLAB_TOKEN", "CHANT_CONTROL_TOKEN", "CHANT_CONTROL_READ_TOKEN", "AGENT_KEY"]);
    expect(secretScopesLine(d)).toContain("REVIEW_KEY to plywood-model and left unprotected");
  });
});

interface Job { script?: string[]; environment?: { name?: string } }

/** The jobs of every file plywood writes for GitLab. */
async function jobsOf(yml: string[]): Promise<Array<[string, Job]>> {
  setChantProductForTests("reset");
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-scopes-")), "shop");
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), ["forge: gitlab", "stacks: { shop/dev: {}, shop/prod: {} }", ...yml, ""].join("\n"));
  const said: string[] = [];
  const io = { cwd: dir, env: {}, out: () => {}, err: (s: string) => void said.push(s) };
  const was = process.cwd();
  process.chdir(dir);
  try {
    expect((await runInit({ bucketCheck: false, dryRun: false, yes: true, forge: "gitlab" }, EXIT, io)).ok, said.join("\n")).toBe(true);
    expect(await ci([], false, EXIT, io), said.join("\n")).toBe(EXIT.done);
  } finally {
    process.chdir(was);
  }
  const files = [".gitlab/plywood.yml", ...readdirSync(dir).filter((f) => f.endsWith(".gitlab-ci.yml") && f !== ".gitlab-ci.yml")];
  return files.flatMap((f) => Object.entries(parseYAML(readFileSync(join(dir, f), "utf8")) as Record<string, Job>).filter(([, j]) => Array.isArray(j?.script)));
}

describe("the scopes and the jobs plywood writes", () => {
  const SECRETS = [
    "agent: { comment: true, key_env: AGENT_KEY, token_env: PUSH_TOKEN, wave-refused: { key_secret: SUMMARY_KEY } }",
    "review: { key_env: REVIEW_KEY }",
    "respond: { wave-refused: summary, commit: true }",
    "evidence: { runner_key_secret: RUNNER_PEM }",
  ];
  it.each([
    ["after a merge", ["apply: { when: merge, runtime: { on: fly, profile: prod } }", "forge_environments: { shop/prod: live }"]],
    ["before a merge", ["apply: { when: pull-request, merge: auto, merge_token_env: MERGE_TOKEN }"]],
    ["before a merge on a machine", ["apply: { when: pull-request, runtime: { on: fly, profile: prod } }"]],
    ["in a promote", ["promotion: [dev, prod]", "apply: { runtime: { on: fly, profile: prod } }", "forge_environments: { shop/prod: live }"]],
  ])("reach each job that reads a variable by name, with updates %s", async (_, yml) => {
    const all = [...SECRETS, ...yml];
    const jobs = await jobsOf(all);
    const read = new Set<string>();
    for (const { name, environments } of gitlabSecretScopes(doc(...all))) {
      const reaches = (at: string): boolean => environments.some((e) => (e.startsWith("*") ? at.endsWith(e.slice(1)) : at === e));
      for (const [job, j] of jobs) {
        // A job that asks whether it was given the variable, as ${NAME:+…}, does not use it.
        if (!new RegExp(`\\$(${name}\\b|\\{${name}\\})`).test(JSON.stringify(j))) continue;
        read.add(name);
        expect(reaches(j.environment?.name ?? ""), `${job}, in ${j.environment?.name ?? "no environment"}, reads ${name}, scoped to ${environments.join(", ")}`).toBe(true);
      }
    }
    expect([...read]).toContain("RUNNER_PEM");
    expect(jobs.filter(([, j]) => j.environment?.name === "chant-evidence").length).toBeGreaterThan(0);
  }, 60_000);
});

describe("plywood ci merge-request-job", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is chant's job starter, which reads its job from the environment", async () => {
    setChantProductForTests("reset");
    const said: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => void said.push(a.join(" ")));
    vi.spyOn(process.stderr, "write").mockImplementation((s) => (said.push(String(s)), true));
    const code = await main(["ci", "merge-request-job"], { out: () => {}, err: (s) => said.push(s) });
    expect(code).toBe(1);
    expect(said.join("\n")).toContain("CHANT_MERGE_REQUEST_JOB does not say which job to start");
  });
});
