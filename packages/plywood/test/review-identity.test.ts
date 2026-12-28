/**
 * The credentials of each review stack job (`ephemeral`), read from the
 * pull request workflow `plywood init` writes on each forge: under
 * `ephemeral.identity: plan-then-apply` the pull request's code plans with
 * the preview identity, and the up identity goes to a job that starts once a
 * person approved the head commit with that plan. `apply` keeps the one job
 * that holds the up identity throughout.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";

afterEach(() => setChantProductForTests("reset"));

const FORGES = ["github", "forgejo", "gitlab"] as const;
type Forge = (typeof FORGES)[number];
type Job = { needs?: unknown; if?: string; rules?: unknown; permissions?: Record<string, string>; id_tokens?: object; "enable-openid-connect"?: boolean };

const ROLE = "arn:aws:iam::111111111111:role";
const YML = `stacks:
  shop/dev: {}
  shop/prod: {}
identity:
  preview: { aws: "${ROLE}/preview" }
  up: { aws: "${ROLE}/up" }
  stacks:
    "**":
      environments: ["pr-*"]
      preview: { aws: "${ROLE}/pr-preview" }
      up: { aws: "${ROLE}/pr-up" }
`;
const FILES: Record<Forge, string[]> = { github: [".github/workflows/plywood.yml"], forgejo: [".forgejo/workflows/plywood.yml"], gitlab: [".gitlab/plywood.yml"] };

/** The review stack jobs of the pull request workflow, by the name after the member's, and the workspace's `ci.prEnvironment`. */
async function reviewJobs(forge: Forge, ephemeral: string): Promise<{ jobs: Record<string, Job>; declared: unknown }> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-review-identity-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${YML}ephemeral: ${ephemeral}\n`);
  const was = process.cwd();
  process.chdir(dir);
  const r = await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, { cwd: dir, env: {}, out: () => {}, err: () => {} }).finally(() => process.chdir(was));
  expect(r.ok, JSON.stringify([r.notes, r.files])).toBe(true);
  const doc = parseYAML(readFileSync(join(dir, FILES[forge].find((f) => existsSync(join(dir, f)))!), "utf8")) as Record<string, unknown>;
  const all = (doc.jobs ?? doc) as Record<string, Job>;
  const jobs = Object.fromEntries(Object.entries(all).flatMap(([name, job]) => (/(^|-)(env-[a-z]+(-identity)?)$/.test(name) ? [[/(env-[a-z]+(-identity)?)$/.exec(name)![1]!, job]] : [])));
  return { jobs, declared: (JSON.parse(readFileSync(join(dir, "chant.workspace.json"), "utf8")) as { ci: { prEnvironment: unknown } }).ci.prEnvironment };
}

/** The roles a job names, without the account. */
const roles = (job: Job | undefined): string[] => [...new Set([...JSON.stringify(job).matchAll(/:role\/([a-z-]+)/g)].map((m) => m[1]!))].sort();
/** Whether the job may ask its forge for an OIDC token. */
const asksToken = (job: Job): boolean => job.id_tokens !== undefined || job.permissions?.["id-token"] === "write" || job["enable-openid-connect"] === true;

describe("the review stack jobs log in", () => {
  it.each(FORGES)("on %s, to plan as the preview identity, and to update as the up identity after an approval", async (forge) => {
    const { jobs, declared } = await reviewJobs(forge, "{ template: shop/dev }");
    expect(declared).toEqual({ template: "shop/dev", ttl: "24h", identity: "plan-then-apply" });
    // On Forgejo a job that runs none of the pull request's code logs in, and hands the credentials to the one that does.
    const own = forge === "forgejo";
    expect(Object.fromEntries(Object.entries(jobs).map(([name, job]) => [name, roles(job)]))).toMatchObject({
      ...(own ? { "env-plan-identity": ["pr-preview"], "env-plan": [], "env-up-identity": ["pr-up"], "env-up": [] } : { "env-plan": ["pr-preview"], "env-up": ["pr-up"] }),
      "env-check": [], "env-post": [], "env-down": ["pr-up"], "env-sweep": ["pr-up"],
    });
    for (const name of ["env-check", "env-post", ...(own ? ["env-plan", "env-up"] : [])]) expect(asksToken(jobs[name]!), name).toBe(false);
    if (forge === "gitlab") return;
    // env-up starts only once env-check read the approval; the jobs that run the pull request's code write nothing on the forge.
    for (const name of own ? ["env-up-identity", "env-up"] : ["env-up"]) {
      expect(jobs[name], name).toMatchObject({ needs: ["env-check", ...(name === "env-up" && own ? ["env-up-identity"] : [])], if: expect.stringContaining("needs.env-check.outputs.CHANT_PR_ENV_APPROVED == 'true'") });
    }
    if (forge !== "github") return;
    expect(Object.fromEntries(["env-plan", "env-check", "env-up", "env-post"].map((name) => [name, jobs[name]!.permissions]))).toEqual({
      "env-plan": { contents: "read", "id-token": "write" },
      "env-check": { contents: "read" },
      "env-up": { contents: "read", "id-token": "write" },
      "env-post": { contents: "write", "pull-requests": "write", statuses: "write" },
    });
  }, 60_000);

  it.each(FORGES)("on %s, in one job as the up identity under ephemeral.identity: apply, with a ttl of its own", async (forge) => {
    const { jobs, declared } = await reviewJobs(forge, "{ template: shop/dev, identity: apply, ttl: 72h }");
    expect(declared).toEqual({ template: "shop/dev", ttl: "72h", identity: "apply" });
    expect(jobs["env-plan"]).toBeUndefined();
    expect(jobs["env-check"]).toBeUndefined();
    const takes = forge === "forgejo" ? "env-up-identity" : "env-up";
    expect(roles(jobs[takes])).toEqual(["pr-up"]);
    expect(asksToken(jobs[takes]!)).toBe(true);
    expect(asksToken(jobs["env-up"]!)).toBe(forge !== "forgejo");
  }, 60_000);
});
