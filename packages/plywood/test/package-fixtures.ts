/** Repositories, a publisher and a fake forge for the package, template and rollout tests. Everything is a file or a function here: no test reaches a network. */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { pushLifecycleRebasing } from "@intentius/chant/lifecycle/git";
import type { ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import { appendReleaseRecord } from "@intentius/chant/lifecycle/release-ledger";
import type { ForgeFetch } from "@intentius/chant/pr-forge";
import { loadConfig } from "../src/config/index";
import { packagesOf } from "../src/config/packages";
import { writeCatalog } from "../src/packages";

export const DIGEST = `sha256:${"a".repeat(64)}`;
export const ENV: NodeJS.ProcessEnv = { ...process.env, GIT_AUTHOR_NAME: "ana", GIT_AUTHOR_EMAIL: "ana@example.com", GIT_COMMITTER_NAME: "ana", GIT_COMMITTER_EMAIL: "ana@example.com" };
for (const k of ["GITHUB_ACTIONS", "GITLAB_CI", "FORGEJO_ACTIONS", "GITHUB_TOKEN", "GH_TOKEN", "CHANT_GITHUB_TOKEN"]) delete ENV[k];

export const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { secret: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), pub: publicKey.export({ type: "spki", format: "pem" }).toString() };
};

/** A repository with a bare origin beside it. */
export function repo(files: Record<string, string>) {
  const top = mkdtempSync(join(tmpdir(), "plywood-packages-"));
  const dir = join(top, "repo");
  const origin = join(top, "origin.git");
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe", env: ENV }).trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  git("remote", "add", "origin", origin);
  const write = (more: Record<string, string>): void => {
    for (const [f, text] of Object.entries(more)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
  };
  const commit = (message: string): string => {
    git("add", ".");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  write(files);
  commit("feat: start");
  git("push", "-q", "origin", "main");
  /** The branches origin holds, and a file on one of them. */
  const branches = () => git("ls-remote", "--heads", "origin").split("\n").map((l) => l.split("refs/heads/")[1]!);
  const at = (branch: string, file: string) => execFileSync("git", ["-C", origin, "show", `${branch}:${file}`], { encoding: "utf8" });
  const changed = (branch: string) => execFileSync("git", ["-C", origin, "diff", "--name-only", `main...${branch}`], { encoding: "utf8" }).trim().split("\n");
  return { dir, origin, git, write, commit, branches, at, changed };
}

export const TEMPLATE = `contract: 1
kind: app
description: A bucket with its access rules.
inputs:
  - { name: bucketName, kind: string, description: The bucket's name. }
  - { name: apiKey, kind: string, sensitive: true }
`;

export const KEY = "  attest: { key_secret: PACKAGE_KEY }\n";

/** A publisher whose bucket package has a release per version. `write` writes the catalog at `url`. */
export async function publisher(attest: string, env: NodeJS.ProcessEnv, versions = ["1.2.0"], fetchFn?: typeof fetch) {
  const store = join(mkdtempSync(join(tmpdir(), "plywood-catalog-")), "store");
  const url = pathToFileURL(store).href;
  const r = repo({
    "plywood.yml": `packages:\n  publish: ${url}\n  list:\n    bucket: { path: ., source: github.com/acme/bucket, names: ["@acme/bucket"], type: "bucket:index:Bucket" }\n${attest}`,
    "PulumiPlugin.yaml": "runtime: nodejs\n",
    "template.yml": TEMPLATE,
  });
  for (const [i, v] of versions.entries()) {
    if (i > 0) {
      r.write({ "index.ts": `// ${v}\n` });
      r.commit(`feat(bucket): what ${v} adds, thanks to @bo`);
    }
    const digest = `sha256:${String(i + 1).repeat(64)}`;
    await appendReleaseRecord({ component: "bucket", env: "packages", digest: i === 0 ? DIGEST : digest, gitSha: r.git("rev-parse", "HEAD"), runId: "local", runOrigin: { forge: "local" }, timestamp: `2026-12-0${i + 1}T00:00:00.000Z`, actor: "ana", releaseVersion: v }, { cwd: r.dir });
  }
  await pushLifecycleRebasing({ cwd: r.dir, requireLanded: true });
  const write = () => writeCatalog(r.dir, packagesOf(loadConfig(join(r.dir, "plywood.yml")).doc), env, fetchFn);
  const read = (): ReleaseCatalog => JSON.parse(readFileSync(join(store, "catalog/index.json"), "utf8")) as ReleaseCatalog;
  const save = (c: ReleaseCatalog): void => writeFileSync(join(store, "catalog/index.json"), JSON.stringify(c));
  return { ...r, url, store, write, read, save };
}

/** A project that uses the bucket package at `version`. */
export const PROJECT = (version: string, name = "shop") => `name: ${name}\nruntime: yaml\npackages:\n  bucket:\n    source: github.com/acme/bucket\n    version: ${version}\nresources:\n  app:\n    type: "bucket:index:Bucket"\n    properties:\n      bucketName: ${name}\n`;

/** A command's io, and what it said. */
export const io = (cwd: string, env: NodeJS.ProcessEnv = ENV) => {
  const out: string[] = [];
  const err: string[] = [];
  return { cwd, env, out: (s: string) => void out.push(s), err: (s: string) => void err.push(s), said: { out, err } };
};

export interface FakePull {
  number: number;
  html_url: string;
  title: string;
  body: string;
  state: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: { ref: string; sha: string; repo: { full_name: string } };
  base: { ref: string; repo: { full_name: string } };
}

/** The environment of a person with a token, whose repository is acme/shop on GitHub. */
export const FORGE_ENV: NodeJS.ProcessEnv = { ...ENV, GITHUB_REPOSITORY: "acme/shop", CHANT_GITHUB_TOKEN: "ghp-fake-token" };

/** GitHub, as much of it as opening and reading pull requests takes. `statuses` are what each merge commit shows. */
export function fakeGitHub() {
  const pulls: FakePull[] = [];
  const statuses: Record<string, { context: string; state: string }[]> = {};
  const writes: string[] = [];
  const issues: unknown[] = [];
  const fetch: ForgeFetch = async (url, init) => {
    const u = new URL(url);
    const repository = /^\/repos\/([^/]+\/[^/]+)/.exec(u.pathname)?.[1] ?? "";
    const path = u.pathname.slice(`/repos/${repository}`.length);
    const method = init.method ?? "GET";
    const first = (u.searchParams.get("page") ?? "1") === "1";
    let answer: unknown = [];
    if (path === "") answer = { default_branch: "main", full_name: repository };
    else if (method === "POST" && path === "/pulls") {
      const b = JSON.parse(String(init.body)) as { head: string; base: string; title: string; body: string };
      const n = pulls.length + 1;
      const pr: FakePull = { number: n, html_url: `https://github.com/${repository}/pull/${n}`, title: b.title, body: b.body, state: "open", merged_at: null, merge_commit_sha: null, head: { ref: b.head, sha: "a".repeat(40), repo: { full_name: repository } }, base: { ref: b.base, repo: { full_name: repository } } };
      pulls.push(pr);
      writes.push(b.head);
      answer = pr;
    } else if (path === "/pulls") {
      const head = u.searchParams.get("head")?.split(":").at(-1);
      const state = u.searchParams.get("state") ?? "open";
      answer = first ? pulls.filter((p) => p.base.repo.full_name === repository && (!head || p.head.ref === head) && (state === "all" || p.state === state)).reverse() : [];
    } else if (/^\/pulls\/\d+$/.test(path)) answer = pulls[Number(path.split("/")[2]) - 1];
    else if (/^\/commits\/[^/]+\/check-runs$/.test(path)) answer = { total_count: 0, check_runs: [] };
    else if (/^\/commits\/[^/]+\/status(es)?$/.test(path)) {
      const list = first ? (statuses[path.split("/")[2]!] ?? []) : [];
      answer = path.endsWith("statuses") ? list : { state: "success", statuses: list };
    } else if (path === "/issues") answer = first ? issues : [];
    else if (method !== "GET") writes.push(`${method} ${path}`);
    const text = JSON.stringify(answer);
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) as unknown } as never;
  };
  /** Merge a pull request, whose merge commit shows the update's status. */
  const merge = (n: number, state = "success", at = "2026-12-20T00:00:00Z"): void => {
    const sha = String(n).repeat(40);
    Object.assign(pulls[n - 1]!, { state: "closed", merged_at: at, updated_at: at, merge_commit_sha: sha });
    statuses[sha] = [{ context: "plywood/up", state }];
  };
  return { fetch, pulls, issues, writes, merge };
}
