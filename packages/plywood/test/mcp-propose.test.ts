import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ForgeFetch } from "@intentius/chant/pr-forge";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/index";
import { proposeTools, PROPOSED_FOOTER, refusedBranch } from "../src/mcp-propose";

/** A checkout whose origin is github.com/acme/shop, and a fake GitHub holding the branches main, release and bigger-queue. */
function setup(open: unknown[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "plywood-propose-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git("remote", "add", "origin", "https://github.com/acme/shop.git");
  writeFileSync(join(dir, "plywood.yml"), "branches: { release: ['shop/*'] }\n");
  const sent: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
  const fetch: ForgeFetch = async (url, init) => {
    const { pathname } = new URL(url);
    const method = init.method ?? "GET";
    if (method !== "GET") sent.push({ method, path: pathname, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const pr = { number: 7, html_url: "https://github.com/acme/shop/pull/7", title: "t", body: "b", state: "open", head: { ref: "bigger-queue", sha: "a".repeat(40), repo: { full_name: "acme/shop" } }, base: { ref: "main", repo: { full_name: "acme/shop" } } };
    if (pathname.endsWith("/gone")) return { ok: false, status: 404, headers: { get: () => null }, text: async () => "{}", json: async () => ({}) } as never;
    const branch = { name: "bigger-queue", commit: { sha: "a".repeat(40) }, object: { sha: "a".repeat(40) } };
    const answer = /\/(branches|heads)\//.test(pathname) ? branch : pathname.endsWith("/comments") ? { id: 1, html_url: "https://github.com/c/1" } : method === "POST" ? pr : /\/pulls\/\d+$/.test(pathname) ? pr : pathname.endsWith("/pulls") ? open : { default_branch: "main" };
    const text = JSON.stringify(answer);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text, json: async () => answer } as never;
  };
  const call = (name: string, args: Record<string, unknown>, env: NodeJS.ProcessEnv = { CHANT_GITHUB_TOKEN: "t" }) => proposeTools({ cwd: dir, env, fetch }).find((t) => t.name === name)!.handler(args) as Promise<Record<string, unknown>>;
  return { call, sent };
}

describe("plywood mcp --propose", () => {
  it("opens the pull request of the agent's branch and says what did not happen", async () => {
    const s = setup();
    expect(await s.call("propose", { branch: "bigger-queue", title: "Raise the queue", body: "Why." })).toMatchObject({ pull_request: 7, existing: false, base: "main", commit: "a".repeat(40) });
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ path: "/repos/acme/shop/pulls", body: { head: "bigger-queue", base: "main", title: "Raise the queue", body: `Why.\n\n${PROPOSED_FOOTER}` } });
  });

  it("opens nothing for a branch that updates stacks, the default branch, a missing one, or with no token", async () => {
    const s = setup();
    for (const [branch, why] of [["main", "the default branch"], ["chant/lifecycle", "the approval records"], ["release", "updates stacks"], ["gone", "origin has no branch"], ["--force", "not a branch name"]] as const) {
      await expect(s.call("propose", { branch, title: "t" }), branch).rejects.toThrow(why);
    }
    await expect(s.call("propose", { branch: "bigger-queue", title: "t" }, {})).rejects.toThrow(/TOKEN/);
    expect(s.sent).toEqual([]);
    expect(refusedBranch("bigger-queue", "main", parseConfig("{}").doc)).toBeUndefined();
  });

  it("asks for another preview with the comment a person writes", async () => {
    const s = setup();
    expect(await s.call("request_plan", { pull_request: 7 })).toMatchObject({ comment: "/plywood preview", head: "a".repeat(40) });
    expect(s.sent).toEqual([{ method: "POST", path: "/repos/acme/shop/issues/7/comments", body: { body: "/plywood preview" } }]);
  });
});
