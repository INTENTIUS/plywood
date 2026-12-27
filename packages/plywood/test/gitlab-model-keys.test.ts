/**
 * The model keys on GitLab, which hands a project's CI/CD variables to every
 * job. plywood gives chant's generators one list, the review's, the agent's
 * and the wave summary's, and each job that runs a merge request's code
 * unsets it first. The pipelines here are `plywood ci`'s, from chant's real
 * generators.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests, type ForgeKind } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ci, type StageIo } from "../src/stages";

afterEach(() => setChantProductForTests("reset"));

const KEYS = "REVIEW_KEY AGENT_KEY SUMMARY_KEY";
const YML = [
  "stacks: { shop/dev: {}, shop/prod: {} }",
  "identity:",
  '  preview: { aws: "arn:aws:iam::111111111111:role/preview" }',
  '  up: { aws: "arn:aws:iam::111111111111:role/up" }',
  "review: { key_env: REVIEW_KEY }",
  "review_stacks: { template: shop/dev }",
  "agent:",
  "  comment: true",
  "  key_env: AGENT_KEY",
  "  wave-refused: { key_secret: SUMMARY_KEY }",
  "respond: { wave-refused: summary, commit: true }",
];
const SETUPS = {
  "apply on merge": [],
  "apply before merge": ["apply: { when: pull-request }"],
  promotion: ["promotion: [dev, prod]", "apply: { when: merge }"],
};

/** Every file `plywood init` and `plywood ci` leave in a repository on `forge`, by path. */
async function rendered(forge: ForgeKind, extra: string[]): Promise<Record<string, string>> {
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-keys-")), "shop");
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), [`forge: ${forge}`, ...YML, ...extra, ""].join("\n"));
  const said: string[] = [];
  const io: StageIo = { cwd: dir, env: {}, out: () => {}, err: (s) => said.push(s) };
  const was = process.cwd();
  process.chdir(dir);
  try {
    expect((await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, io)).ok, said.join("\n")).toBe(true);
    expect(await ci([], false, EXIT, io), said.join("\n")).toBe(EXIT.done);
  } finally {
    process.chdir(was);
  }
  const tree = (at: string): [string, string][] => readdirSync(at).flatMap((f): [string, string][] => {
    const p = join(at, f);
    if (f === ".git") return [];
    return statSync(p).isDirectory() ? tree(p) : [[relative(dir, p), readFileSync(p, "utf8")]];
  });
  return Object.fromEntries(tree(dir).sort(([a], [b]) => a.localeCompare(b)));
}

/** The script of every job in the GitLab files of `files`, by job name. */
function jobs(files: Record<string, string>): Record<string, string[]> {
  return Object.fromEntries(Object.entries(files)
    .filter(([name]) => name.endsWith(".gitlab-ci.yml") || name === ".gitlab/plywood.yml")
    .flatMap(([, text]) => Object.entries(parseYAML(text) as Record<string, { script?: string[] }>))
    .flatMap(([name, job]) => (Array.isArray(job?.script) ? [[name, job.script]] : [])));
}

/** The jobs that run a merge request's code, its setup lines included. */
const RUNS_THE_CHANGE = /^(shop-plan|shop-check|shop-comment-preview|shop-env-plan|shop-env-up|shop-apply|shop-record|shop-plywood-fmt|shop-plywood-review|(pulumi-up|plywood-dev)-record-plans)$/;
/**
 * The other jobs: they run the target branch's commit, before a merge or
 * after it, or a release's. The review's model job and the agent's job are
 * checked on their own.
 */
const RUNS_NONE_OF_IT = /^(shop-plan-note|shop-comment-preview-note|note-commands|shop-stale-notes|stale-notes|shop-env-(check|post|record|down|sweep)|(pulumi-up|plywood-dev)-(record-plans-write|approval-status)|wave-\d+-(dev|prod)|apply-status-\d+|promote-prod|shop-plywood-(fmt|agent)-push|shop-plywood-review-note)$/;
/** A line that runs something of the checkout: an engine install, plywood or chant. */
const RUNS = /command -v pulumi|\bplywood (preview|ci|run|commit|components)\b|^chant /;

describe("the model keys on GitLab", () => {
  it.each(Object.entries(SETUPS))("with %s, every job that runs a merge request's code unsets them first", async (_, extra) => {
    const all = jobs(await rendered("gitlab", extra));
    const agents = ["shop-plywood-agent", "shop-plywood-review-model"];
    const changes = Object.keys(all).filter((name) => RUNS_THE_CHANGE.test(name));
    expect(Object.keys(all).filter((name) => !RUNS_THE_CHANGE.test(name) && !RUNS_NONE_OF_IT.test(name) && !agents.includes(name))).toEqual([]);
    expect(changes).toEqual(expect.arrayContaining(["shop-plan", "shop-check", "shop-comment-preview", "shop-env-plan", "shop-env-up", "shop-plywood-fmt", "shop-plywood-review"]));
    for (const name of changes) {
      const script = all[name]!;
      const unset = script.indexOf(`unset ${KEYS}`);
      expect(unset, name).toBeGreaterThanOrEqual(0);
      // The commit job starts on the default branch, so its setup is that branch's; `commit prepare` checks out the head.
      expect(unset, name).toBeLessThan(script.findIndex((l) => (name === "shop-plywood-fmt" ? /\bplywood commit prepare\b/ : RUNS).test(l)));
    }

    const model = all["shop-plywood-review-model"]!;
    expect(model.join("\n")).toContain('REVIEW_KEY="$chant_model_key" node');
    const agent = all["shop-plywood-agent"]!;
    const run = agent.findIndex((l) => l.includes("plywood agent run "));
    expect(agent.indexOf("unset REVIEW_KEY SUMMARY_KEY")).toBeGreaterThanOrEqual(0);
    expect(agent.indexOf("unset REVIEW_KEY SUMMARY_KEY")).toBeLessThan(run);
    expect(agent.join("\n")).not.toMatch(/unset .*\bAGENT_KEY\b/);
  }, 120_000);

  it("has apply before merge and the recorded plans among the jobs it checks", async () => {
    expect(Object.keys(jobs(await rendered("gitlab", SETUPS["apply before merge"])))).toEqual(expect.arrayContaining(["shop-apply", "shop-record"]));
    expect(Object.keys(jobs(await rendered("gitlab", SETUPS["apply on merge"])))).toContain("pulumi-up-record-plans");
    expect(Object.keys(jobs(await rendered("gitlab", SETUPS.promotion)))).toContain("plywood-dev-record-plans");
  }, 120_000);

  it.each(["github", "forgejo"] as const)("leaves %s without the list: a secret reaches only the step that names it", async (forge) => {
    for (const extra of Object.values(SETUPS)) {
      const files = await rendered(forge, extra);
      expect(Object.values(files).join("\n")).not.toMatch(/modelKeys|unset (REVIEW|AGENT|SUMMARY)_KEY/);
    }
  }, 120_000);
});
