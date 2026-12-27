/**
 * The cloud login of each job a merge runs (plywood#14), read from the
 * workflows `plywood init` writes on each forge: the up identity on the jobs
 * that update, the preview identity on a job that only previews, and one up
 * identity to a job. Every step after the login starts without the variables
 * an OIDC token is requested with.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CloudIdentityDeclaration } from "@intentius/chant/ci-identity";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { withJobSettings } from "../src/jobs";
import { stageIdentities } from "../src/pipeline-jobs";

afterEach(() => setChantProductForTests("reset"));

const FORGES = ["github", "forgejo", "gitlab"] as const;
type Forge = (typeof FORGES)[number];
type Job = { needs?: string[]; steps?: Array<{ name?: string; run?: string; env?: Record<string, string> }>; script?: string[]; id_tokens?: Record<string, unknown>; permissions?: Record<string, string>; "enable-openid-connect"?: boolean };

const ROLE = "arn:aws:iam::111111111111:role";
const IDENTITY = `identity:\n  preview: { aws: "${ROLE}/preview" }\n  up: { aws: "${ROLE}/up" }\n`;
const DEV = `  stacks:\n    shop/dev:\n      preview: { aws: "${ROLE}/dev-preview" }\n      up: { aws: "${ROLE}/dev-up" }\n`;
const STACKS = "stacks:\n  shop/dev: {}\n  shop/prod: {}\n";

/** Every job `plywood init` writes for `yml`, by name. */
async function jobsOf(forge: Forge, yml: string): Promise<Record<string, Job>> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-wave-identity-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${STACKS}${yml}`);
  const was = process.cwd();
  process.chdir(dir);
  const r = await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, { cwd: dir, env: {}, out: () => {}, err: () => {} }).finally(() => process.chdir(was));
  expect(r.ok, JSON.stringify([r.notes, r.files])).toBe(true);
  const out: Record<string, Job> = {};
  for (const sub of [".github/workflows", ".forgejo/workflows", "."]) {
    if (!existsSync(join(dir, sub))) continue;
    for (const f of readdirSync(join(dir, sub)).filter((x) => (sub === "." ? /gitlab-ci\.yml$/ : /\.yml$/).test(x))) {
      const doc = parseYAML(readFileSync(join(dir, sub, f), "utf8")) as Record<string, unknown>;
      const jobs = (doc.jobs ?? Object.fromEntries(Object.entries(doc).filter(([, v]) => v !== null && typeof v === "object" && "script" in v))) as Record<string, Job>;
      Object.assign(out, jobs);
    }
  }
  return out;
}

/** The roles a job's block names, without the account. */
const roles = (job: Job | undefined): string[] => [...new Set([...JSON.stringify(job).matchAll(/:role\/([a-z-]+)/g)].map((m) => m[1]!))].sort();

/** The job is there, names no identity and cannot ask for an OIDC token. */
function noLogin(job: Job | undefined): void {
  expect(job).toBeDefined();
  expect(roles(job)).toEqual([]);
  // A trade is the CHANT_CLOUD_TRADE variable or the script that reads it; a job's `unset` line names it too.
  expect(JSON.stringify(job)).not.toMatch(/CHANT_CLOUD_TRADE":|CHANT_CLOUD_TRADE_VARS|"id-token"|id_tokens|enable-openid-connect/);
}

/** The job logs in first, and nothing after the login can request another token. */
function loginThenNoRequest(forge: Forge, job: Job): void {
  if (forge === "gitlab") {
    expect(Object.keys(job.id_tokens ?? {})).toEqual(["CHANT_ID_TOKEN_AWS"]);
    const login = job.script!.findIndex((l) => l.includes("CHANT_CLOUD_TRADE"));
    const dropped = job.script!.findIndex((l) => /^unset .*CHANT_ID_TOKEN_AWS/.test(l) || /unset [^;]*CHANT_ID_TOKEN_AWS/.test(l));
    const command = job.script!.findIndex((l) => l.includes("plywood run wave"));
    expect(login).toBeGreaterThanOrEqual(0);
    expect(dropped).toBeGreaterThanOrEqual(login);
    expect(command).toBeGreaterThan(dropped);
    return;
  }
  const at = job.steps!.findIndex((s) => s.env?.CHANT_CLOUD_TRADE !== undefined);
  expect(at).toBeGreaterThanOrEqual(0);
  // chant's checkout in the plans job runs git alone, before any of the change's code.
  const later = job.steps!.slice(at + 1).filter((s) => s.run !== undefined && s.name !== "Check out the pull request");
  expect(later.some((s) => s.run!.includes("plywood run wave"))).toBe(true);
  for (const s of later) expect(s.run!.split("\n")[0], s.name).toMatch(/(^|; )unset [^;]*\bACTIONS_ID_TOKEN_REQUEST_TOKEN ACTIONS_ID_TOKEN_REQUEST_URL\b/);
}

describe("the merge's jobs log in", () => {
  it.each(FORGES)("on %s, each wave job as the up identity and no other", async (forge) => {
    const jobs = await jobsOf(forge, IDENTITY);
    for (const name of ["wave-1-dev", "wave-2-prod"]) {
      expect(roles(jobs[name]), name).toEqual(["up"]);
      loginThenNoRequest(forge, jobs[name]!);
    }
    for (const name of ["apply-status-1", "apply-status-2", "stale-notes"]) {
      expect(roles(jobs[name]), name).toEqual([]);
      expect(jobs[name]!.id_tokens ?? jobs[name]!.permissions?.["id-token"] ?? jobs[name]!["enable-openid-connect"], name).toBeUndefined();
    }
  }, 60_000);

  it.each(FORGES)("on %s, not at all where plywood.yml sets no identity", async (forge) => {
    const jobs = await jobsOf(forge, "");
    for (const name of ["wave-1-dev", "wave-2-prod"]) expect(JSON.stringify(jobs[name]), name).not.toMatch(/CHANT_CLOUD_TRADE"|"id-token"|id_tokens|enable-openid-connect/);
  }, 60_000);

  it.each(FORGES)("on %s, a wave whose stacks update as two identities in a job each, decided with the preview identities", async (forge) => {
    const jobs = await jobsOf(forge, `${IDENTITY}${DEV}waves: [[shop/dev, shop/prod]]\n`);
    expect(roles(jobs["wave-1-wave-1-decide"])).toEqual(["dev-preview", "preview"]);
    expect(roles(jobs["wave-1-wave-1-shop-dev"])).toEqual(["dev-up"]);
    expect(roles(jobs["wave-1-wave-1-default"])).toEqual(["up"]);
  }, 60_000);

  it.each(FORGES)("on %s, not at all in the job of a wave's stacks no identity rule covers", async (forge) => {
    const jobs = await jobsOf(forge, `identity:\n${DEV}waves: [[shop/dev, shop/prod]]\n`);
    expect(roles(jobs["wave-1-wave-1-decide"])).toEqual(["dev-preview"]);
    expect(roles(jobs["wave-1-wave-1-shop-dev"])).toEqual(["dev-up"]);
    noLogin(jobs["wave-1-wave-1-default"]);
  }, 60_000);
});

describe("the job that records a pull request's plans logs in", () => {
  it.each(FORGES)("on %s, as the preview identity alone, and its steps then start without the token request", async (forge) => {
    const jobs = await jobsOf(forge, IDENTITY);
    const job = jobs[forge === "gitlab" ? "pulumi-up-record-plans" : "record-plans"]!;
    expect(roles(job)).toEqual(["preview"]);
    loginThenNoRequest(forge, job);
    if (forge === "github") expect(job.permissions).toEqual({ contents: "read", "id-token": "write" });
    // The record is written by a job of its own, at the base commit, with no identity.
    const write = jobs[forge === "gitlab" ? "pulumi-up-record-plans-write" : "record-plans-write"]!;
    noLogin(write);
    expect(write.needs).toEqual([forge === "gitlab" ? "pulumi-up-record-plans" : "record-plans"]);
    expect(JSON.stringify(write)).toContain(forge === "gitlab" ? "$CI_MERGE_REQUEST_DIFF_BASE_SHA" : "github.event.pull_request.base.sha");
    expect(JSON.stringify(write)).toContain("--record-plans --from ");
    if (forge === "github") expect(write.permissions).toEqual({ contents: "write" });
  }, 60_000);

  it.each(FORGES)("on %s, not at all where plywood.yml sets no identity", async (forge) => {
    noLogin((await jobsOf(forge, ""))[forge === "gitlab" ? "pulumi-up-record-plans" : "record-plans"]);
  }, 60_000);

  it.each(FORGES)("on %s, under promotion on merge, as the first stage's preview identity", async (forge) => {
    const jobs = await jobsOf(forge, `${IDENTITY}${DEV}promotion: [dev, prod]\napply: { when: merge }\n`);
    expect(roles(jobs[forge === "gitlab" ? "plywood-dev-record-plans" : "record-plans"])).toEqual(["dev-preview"]);
  }, 60_000);
});

describe("under promotion", () => {
  it.each(FORGES)("on %s, a stage whose stack takes its own identity updates as that one, on merge and by a promote", async (forge) => {
    const merge = await jobsOf(forge, `${IDENTITY}${DEV}promotion: [dev, prod]\napply: { when: merge }\n`);
    expect(roles(merge["wave-1-dev"])).toEqual(["dev-up"]);
    expect(roles(merge["promote-prod"])).toEqual(["up"]);
    const release = await jobsOf(forge, `${IDENTITY}${DEV}promotion: [dev, prod]\n`);
    expect(roles(release["promote-dev"])).toEqual(["dev-up"]);
    expect(roles(release["promote-prod"])).toEqual(["up"]);
    expect(roles(release["release-cut"])).toEqual([]);
  }, 120_000);

  const cloud = {
    aws: { rules: [{ targets: ["shop/a"], plan: "a-preview", apply: "a-up" }, { environments: ["prod"], plan: "p-preview", apply: "p-up" }, { plan: "preview", apply: "up" }] },
  } as unknown as CloudIdentityDeclaration;
  const wave = (...targets: string[]) => [{ name: "w", runs: targets.map((target) => ({ target })) }];

  it("a stage gets its stacks' one identity; one updated on merge with several gets none, and a promote with several is named", () => {
    expect(stageIdentities(cloud, { dev: wave("shop/a"), prod: wave("shop/b") }, "dev")).toEqual({
      cloud: { aws: { rules: [{ environments: ["dev"], plan: "a-preview", apply: "a-up" }, { environments: ["prod"], plan: "p-preview", apply: "p-up" }] } },
      several: [],
    });
    expect(stageIdentities(cloud, { dev: wave("shop/a", "shop/b") }, "dev")).toEqual({ cloud: {}, several: [] });
    const promoted = stageIdentities(cloud, { dev: wave("shop/a", "shop/b") });
    expect(promoted.several).toEqual(["dev"]);
    expect(promoted.cloud.aws!.rules).toEqual([
      { environments: ["dev"], targets: ["shop/a"], plan: "a-preview", apply: "a-up" },
      { environments: ["dev"], plan: "preview", apply: "up" },
    ]);
  });
});

describe("withJobSettings with identities", () => {
  const cloud = { aws: { rules: [{ targets: ["shop/dev"], plan: "dp", apply: "du" }, { plan: "p", apply: "u" }] } } as unknown as CloudIdentityDeclaration;
  const spec = (over: object = {}) => ({ name: "pulumi-up", op: "pulumi-up", waves: [{ name: "all", runs: [{ target: "shop/dev" }, { target: "shop/prod" }], ...over }] });
  const settings = { variables: {}, secrets: {}, environments: [{ glob: "shop/prod", environment: { name: "production" } }] };
  const applies = (w: { jobs?: Array<{ name: string; cloud?: "none" | { aws?: { role?: string } } }> }) => w.jobs?.map((g) => [g.name, g.cloud === "none" ? "none" : g.cloud?.aws?.role]);

  it("splits by environment and identity together, one job for each pair", () => {
    const [w] = withJobSettings(spec(), settings, "github", { cloud, env: "production" }).waves;
    expect(applies(w!)).toEqual([["default-shop-dev", "du"], ["production-default", "u"]]);
  });

  it("takes an earlier run's logins and split off once the identities are gone", () => {
    const earlier = withJobSettings(spec(), undefined, "github", { cloud, env: "production" });
    expect(applies(earlier.waves[0]!)).toEqual([["shop-dev", "du"], ["default", "u"]]);
    expect(withJobSettings(earlier, undefined, "github")).toEqual(spec());
  });

  it("refuses a wave of several up identities that is split into shares", () => {
    expect(() => withJobSettings(spec({ shares: 2 }), undefined, "github", { cloud, env: "production" })).toThrow(/update as 2 identities and is split into 2 shares.*one up identity/);
  });
});
