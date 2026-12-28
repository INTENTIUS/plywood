/**
 * Where each CI/CD variable of plywood's GitLab jobs is scoped
 * (src/merge-request-jobs.ts), the variables `plywood forge check` compares,
 * and `plywood ci merge-request-job`, which is chant's handler.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { parseConfig } from "../src/config/index";
import type { RawConfig } from "../src/config/types";
import { gitlabSecretScopes, playedJobs, protectedSecrets, secretScopesLine } from "../src/merge-request-jobs";

const doc = (...yml: string[]): RawConfig => parseConfig(["stacks: { shop/dev: {}, shop/prod: {} }", ...yml, ""].join("\n")).doc;
const scopes = (d: RawConfig): Record<string, string[]> => Object.fromEntries(gitlabSecretScopes(d).map((s) => [s.name, s.environments]));

describe("the scopes of the CI/CD variables", () => {
  it("gives the forge token to the default branch's jobs alone, with nothing else set", () => {
    expect(scopes(doc())).toEqual({ CHANT_FORGE_TOKEN: ["plywood-forge"] });
    expect(secretScopesLine(doc())).not.toContain("once for each");
  });

  it("adds an update's own environments to the secrets its job reads", () => {
    const d = doc("apply: { when: merge, runtime: { on: fly, profile: prod } }", "forge_environments: { shop/prod: live }");
    expect(scopes(d)).toEqual({ CHANT_FORGE_TOKEN: ["plywood-forge", "live"], FLY_API_TOKEN: ["plywood-forge", "live"], CHANT_GIT_TOKEN: ["plywood-forge", "live"] });
    expect(secretScopesLine(d)).toContain("Add a variable once for each of its environments");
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
