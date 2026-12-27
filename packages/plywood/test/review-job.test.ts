/**
 * The review job as `plywood ci` renders it with identities set (plywood#200).
 * It previews the pull request's program, so it logs in to no cloud, asks
 * the forge for no OIDC token, and starts that program without the variables
 * a token is requested with. The rendered step runs here in a shell, with
 * every such variable set and a stand-in for chant that writes down what the
 * program would see.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ci, type StageIo } from "../src/stages";

afterEach(() => setChantProductForTests("reset"));

const YML = [
  "stacks: { shop/dev: {} }",
  "identity:",
  '  preview: { aws: "arn:aws:iam::111111111111:role/preview" }',
  '  up: { aws: "arn:aws:iam::111111111111:role/up" }',
  "review: true",
  "",
].join("\n");
const DIRS = { github: ".github/workflows", forgejo: ".forgejo/workflows", gitlab: "." } as const;
type Forge = keyof typeof DIRS;
type Job = { steps?: Array<{ uses?: string; run?: string; env?: Record<string, string> }>; script?: string[]; id_tokens?: unknown; env?: Record<string, string>; variables?: Record<string, string>; permissions?: Record<string, string> };

/** The review workflow's text and its review job. */
async function review(forge: Forge): Promise<{ text: string; job: Job; model: Job; said: string }> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-review-job-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  writeFileSync(join(dir, "Pulumi.dev.yaml"), "config: {}\n");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${YML}`);
  const said: string[] = [];
  const io: StageIo = { cwd: dir, env: {}, out: () => {}, err: (s) => said.push(s) };
  const was = process.cwd();
  process.chdir(dir);
  try {
    expect((await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, io)).ok).toBe(true);
    expect(await ci([], false, EXIT, io)).toBe(EXIT.done);
  } finally {
    process.chdir(was);
  }
  const file = readdirSync(join(dir, DIRS[forge])).find((f) => (forge === "gitlab" ? f === "shop-plywood-review.gitlab-ci.yml" : f.includes("plywood-review")))!;
  const text = readFileSync(join(dir, DIRS[forge], file), "utf8");
  const doc = parseYAML(text) as { jobs?: Record<string, Job> } & Record<string, Job>;
  const [jobs, name] = forge === "gitlab" ? ([doc, "shop-plywood-review"] as const) : ([doc.jobs!, "plywood-review"] as const);
  return { text, job: jobs[name]!, model: jobs[`${name}-model`]!, said: said.join("\n") };
}

/** What `chant run plywood-review` sees when a runner runs `script` with the token variables set. */
function seenBy(script: string): string {
  const top = mkdtempSync(join(tmpdir(), "plywood-review-run-"));
  mkdirSync(join(top, "bin"));
  writeFileSync(join(top, "bin", "chant"), `#!/bin/sh\necho "ran $*" >> "${top}/seen"\nenv >> "${top}/seen"\n`);
  chmodSync(join(top, "bin", "chant"), 0o755);
  writeFileSync(join(top, "step.sh"), `${script}\n`);
  execFileSync("sh", ["-e", join(top, "step.sh")], {
    cwd: top,
    env: {
      PATH: `${top}/bin:${process.env.PATH ?? ""}`, HOME: top, GITHUB_OUTPUT: join(top, "output"),
      ACTIONS_ID_TOKEN_REQUEST_URL: "http://127.0.0.1:1/oidc", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret", CHANT_ID_TOKEN_AWS: "request-secret",
      GITHUB_TOKEN: "forge-secret", CI_JOB_TOKEN: "forge-secret",
    },
  });
  return readFileSync(join(top, "seen"), "utf8");
}

describe("the review job", () => {
  it.each(["github", "forgejo", "gitlab"] as const)("on %s, asks for no OIDC token and names no cloud identity", async (forge) => {
    const { text, job } = await review(forge);
    expect(text).not.toMatch(/id-token|enable-openid-connect|id_tokens|:role\//);
    expect(job.id_tokens).toBeUndefined();
  }, 60_000);

  it.each(["github", "forgejo", "gitlab"] as const)("on %s, the program it previews starts with no token and no way to ask for one", async (forge) => {
    const { job } = await review(forge);
    const lines = job.script?.filter((l) => /^unset |^chant run /.test(l));
    const seen = seenBy(lines ? lines.join("\n") : job.steps!.find((s) => s.run?.includes("chant run plywood-review"))!.run!);
    expect(seen).toContain("ran run plywood-review");
    expect(seen).not.toMatch(/request-secret|forge-secret|ACTIONS_ID_TOKEN_REQUEST/);
  }, 60_000);

  it.each(["github", "forgejo", "gitlab"] as const)("on %s, no step that runs the change's code holds the model's key", async (forge) => {
    const { job, said } = await review(forge);
    expect(said).toContain("plywood-review-model job reads the model's key");
    if (forge === "gitlab") {
      // Every job has the project's CI/CD variables, so the shell drops the key before the change's code runs.
      const unset = job.script!.indexOf("unset ANTHROPIC_API_KEY");
      expect(unset).toBeGreaterThanOrEqual(0);
      expect(unset).toBeLessThan(job.script!.findIndex((l) => l.startsWith("chant run ")));
      expect(JSON.stringify(job.variables)).not.toContain("ANTHROPIC_API_KEY");
    } else expect(JSON.stringify(job)).not.toContain("ANTHROPIC_API_KEY");
  }, 60_000);

  it.each(["github", "forgejo", "gitlab"] as const)("on %s, the model's job checks nothing out and gives the key to one step", async (forge) => {
    const { model } = await review(forge);
    expect(JSON.stringify(model)).not.toMatch(/actions\/checkout|git fetch|git clone|git checkout/);
    if (forge === "gitlab") {
      expect(model.variables).toEqual({ GIT_STRATEGY: "none" });
      expect(model.script!.filter((l) => l.startsWith("ANTHROPIC_API_KEY="))).toHaveLength(1);
    } else {
      expect(model.steps!.some((s) => s.uses !== undefined)).toBe(false);
      expect(model.env?.ANTHROPIC_API_KEY).toBeUndefined();
      expect(model.steps!.filter((s) => s.env?.ANTHROPIC_API_KEY !== undefined)).toHaveLength(1);
    }
  }, 60_000);
});
