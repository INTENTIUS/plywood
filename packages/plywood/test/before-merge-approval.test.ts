/**
 * Whose approval lets an update before a merge start: the `apply-check` job's
 * command line, run through plywood in a git repository, against a forge
 * faked on `fetch`. The pull request is alice's, and mallory pushed its one
 * commit, which names nobody the forge knows. Neither one's own approval
 * counts, nor one from a person who may not write.
 */
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChantProductForTests, type ForgeKind } from "../src/chant-product";
import { INIT, repository, ROOT_PROJECT, type Repository } from "./repository";

const FORGES = ["github", "forgejo", "gitlab"] as const;
const ENV: Record<ForgeKind, Record<string, string>> = {
  github: { GITHUB_REPOSITORY: "acme/infra", GITHUB_TOKEN: "t0k", GITHUB_API_URL: "https://api.github.test", GITHUB_SERVER_URL: "https://github.com", GITHUB_REF_NAME: "main" },
  forgejo: { GITHUB_REPOSITORY: "acme/infra", GITHUB_TOKEN: "t0k", GITHUB_API_URL: "https://code.example.test/api/v1", GITHUB_SERVER_URL: "https://code.example.test", GITHUB_REF_NAME: "main" },
  gitlab: { CI_API_V4_URL: "https://gitlab.example.test/api/v4", CI_PROJECT_ID: "42", CHANT_FORGE_TOKEN: "t0k", CI_SERVER_HOST: "gitlab.example.test", CI_COMMIT_BRANCH: "main" },
};
const WRITERS = ["alice", "mallory", "bob"];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setChantProductForTests("reset");
});

/** Pull request 7 on `forge`, approved by `approver`. `pusher` null: the forge does not say who pushed. */
function serve(forge: ForgeKind, at: { base: string; head: string }, approver: string, pusher: string | null): void {
  const reply = (path: string): unknown => {
    if (forge === "gitlab") {
      const mr = "/projects/42/merge_requests/7";
      if (path === "/user") return { username: "ci-bot" };
      if (path === mr) return { iid: 7, sha: at.head, source_branch: "topic", target_branch: "main", author: { username: "alice" } };
      if (path === `${mr}/commits`) return [{ id: at.head, author_email: "someone@example.test", committer_email: "someone@example.test" }];
      if (path === `${mr}/versions`) return [{ created_at: "2026-01-01T00:00:00Z", head_commit_sha: at.head }];
      if (path === `${mr}/notes`) return [{ system: true, body: "approved this merge request", created_at: "2026-01-02T00:00:00Z", author: { id: WRITERS.includes(approver) ? 1 : 2, username: approver } }];
      if (path === "/projects/42/members/all/1") return { access_level: 30 };
      if (path === "/projects/42/members/all/2") return { access_level: 20 };
      if (path === "/projects/42/events") return pusher ? [{ author_username: pusher, push_data: { ref: "topic", commit_from: at.base, commit_to: at.head } }] : [];
      return [];
    }
    const repo = "/repos/acme/infra";
    if (path === `${repo}/pulls/7`) return { number: 7, user: { login: "alice" }, base: { ref: "main" }, head: { ref: "topic", sha: at.head } };
    if (path === `${repo}/pulls/7/commits`) return [{ sha: at.head, author: null, committer: null }];
    if (path === `${repo}/pulls/7/reviews`) return [{ user: { login: approver }, state: "APPROVED", commit_id: at.head, official: WRITERS.includes(approver) }];
    if (path === `${repo}/collaborators/${approver}/permission`) return { permission: WRITERS.includes(approver) ? "write" : "read" };
    if (pusher && path === `${repo}/activity`) return [{ actor: { login: pusher }, before: at.base, after: at.head }];
    if (pusher && path === `${repo}/activities/feeds`) return [{ op_type: "commit_repo", act_user: { login: pusher }, ref_name: "refs/heads/topic", content: JSON.stringify({ HeadCommit: { Sha1: at.head }, CompareURL: `acme/infra/compare/${at.base}...${at.head}` }) }];
    return [];
  };
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: { method?: string }) => {
    const path = new URL(typeof url === "object" && "url" in url ? url.url : url).pathname.replace(/^\/api\/v\d/, "");
    return new Response(JSON.stringify((init?.method ?? "GET") === "GET" ? reply(path) : { id: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  });
}

/** A repository that updates before a merge, with a change on `topic` checked out. */
async function changed(forge: ForgeKind): Promise<{ r: Repository; base: string; head: string }> {
  const r = repository({ ...ROOT_PROJECT, "plywood.yml": `forge: ${forge}\nstacks: { shop/dev: {}, shop/prod: {} }\napply: { when: pull-request, requires: [approved] }\n` });
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: r.dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  const made = await r.run([...INIT, "--forge", forge]);
  expect(made.code, made.err).toBe(0);
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  git("checkout", "-qb", "topic");
  r.write("Pulumi.dev.yaml", "config: { shop:size: 2 }\n");
  git("commit", "-qam", "change");
  return { r, base, head: git("rev-parse", "HEAD") };
}

describe.each(FORGES)("an approval of an update before a merge on %s", (forge) => {
  it("counts from someone else who may write, and from neither the author nor whoever pushed the change", async () => {
    const { r, base, head } = await changed(forge);
    for (const [k, v] of Object.entries(ENV[forge])) vi.stubEnv(k, v);
    const approvedBy = async (approver: string, pusher: string | null = "mallory"): Promise<string> => {
      serve(forge, { base, head }, approver, pusher);
      // chant prints its own lines on the process's stderr.
      const said: string[] = [];
      const spy = vi.spyOn(console, "error").mockImplementation((s) => void said.push(String(s)));
      const ran = await r.run(["components", "pr-apply", "--before-merge", "--phase", "check", "--base", base, "--pr", "7", "--env", "production", "--gate", "up", "--member", "shop", "--forge", forge, "--requires", "approved", "--output", ".chant/pr", "--head", head]).finally(() => spy.mockRestore());
      const err = [ran.err, ...said].join("\n");
      const line = /approved: (?:passed|unmet|pending), [^\n]*/.exec(err)?.[0];
      expect(line, err).toBeDefined();
      expect(ran.code === 0, err).toBe(line!.startsWith("approved: passed"));
      return line!;
    };
    expect(await approvedBy("bob")).toMatch(/^approved: passed/);
    expect(await approvedBy("alice")).toMatch(/^approved: unmet/);
    expect(await approvedBy("mallory")).toMatch(/^approved: unmet/);
    expect(await approvedBy("carol")).toMatch(/^approved: unmet/);
    // While nobody can say who pushed the commit, no approval counts.
    expect(await approvedBy("bob", null)).toMatch(/^approved: unmet.*did not say who pushed it/);
  }, 120_000);

  it("is asked for with no way out in any file plywood writes", async () => {
    const { r } = await changed(forge);
    const written = Object.values(r.files()).join("\n");
    expect(written).toContain("--phase check");
    expect(written).not.toMatch(/count-author-approvals|forgeRule/);
  }, 60_000);
});
