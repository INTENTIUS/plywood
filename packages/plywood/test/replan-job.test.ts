/**
 * `replan_job`: the job names a new repository gets, the ones an existing
 * repository keeps, and the lines that say when they change. The workflows
 * are the installed chant's.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { jobBlocks } from "@intentius/chant/ci-own-jobs";
import { setChantProductForTests } from "../src/chant-product";
import { checkConfig, parseConfig } from "../src/config/index";
import { replanJobChange, replanJobOf } from "../src/config/replan-job";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ci, WORKFLOW_FILE } from "../src/stages";

type Forge = "github" | "gitlab" | "forgejo";

beforeEach(() => setChantProductForTests("reset"));

/** A repository with one project, `yml` as its plywood.yml when given, and `plywood init` and `ci` to run in it. */
function repo(forge: Forge, yml?: string) {
  const dir = mkdtempSync(join(tmpdir(), "plywood-replan-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  writeFileSync(join(dir, "Pulumi.dev.yaml"), "config: {}\n");
  const config = (text: string) => writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${text}`);
  if (yml !== undefined) config(yml);
  const workflow = join(dir, WORKFLOW_FILE[forge]);
  const inside = async <T>(run: (io: { cwd: string; env: NodeJS.ProcessEnv; out: (s: string) => void; err: (s: string) => void }) => Promise<T>) => {
    const out: string[] = [];
    const err: string[] = [];
    const was = process.cwd();
    process.chdir(dir);
    try {
      return { result: await run({ cwd: dir, env: {}, out: (s) => out.push(s), err: (s) => err.push(s) }), out, err: err.join("\n") };
    } finally {
      process.chdir(was);
    }
  };
  return {
    config,
    workflow,
    yml: () => readFileSync(join(dir, "plywood.yml"), "utf8"),
    init: async () => {
      const r = (await inside((io) => runInit({ preset: "merge", forge, bucketCheck: false, dryRun: false, yes: true }, EXIT, io))).result;
      expect(r.ok, r.notes.join("\n")).toBe(true);
      return r.notes.join("\n");
    },
    ci: async (json = false) => {
      const r = await inside((io) => ci([], json, EXIT, io));
      expect(r.result, r.err).toBe(EXIT.done);
      return r;
    },
    jobs: () => [...jobBlocks(readFileSync(workflow, "utf8"), forge).keys()].filter((j) => /(^|-)(comment-preview|replan)(-note)?$/.test(j)),
  };
}

describe.each(["github", "forgejo"] as const)("the replan jobs on %s", (forge) => {
  const OLD = ["comment-preview", "comment-preview-note"];
  const NEW = ["replan", "replan-note"];

  it("are replan and replan-note in a new repository", async () => {
    const r = repo(forge);
    expect(await r.init()).not.toContain("are now named");
    expect(r.yml()).toContain("replan_job: replan\n");
    expect(r.jobs()).toEqual(NEW);
    expect((await r.ci()).err).not.toContain("are now named");
  }, 60_000);

  it("keep comment-preview in an existing one until plywood.yml names replan, and ci says what changes", async () => {
    const r = repo(forge, "stacks: { shop/dev: {} }\n");
    expect(await r.init()).not.toContain("are now named");
    expect(r.jobs()).toEqual(OLD);
    expect((await r.ci()).err).not.toContain("are now named");

    r.config("stacks: { shop/dev: {} }\nreplan_job: replan\n");
    const renamed = await r.ci(true);
    expect(renamed.err).toContain(`the jobs ${OLD.join(" and ")} are now named ${NEW.join(" and ")}`);
    expect(renamed.err).toContain("set replan_job: comment-preview in plywood.yml");
    expect(JSON.parse(renamed.out[0]!)).toMatchObject({ jobNames: { from: OLD, to: NEW } });
    expect(r.jobs()).toEqual(NEW);
    expect((await r.ci()).err).not.toContain("are now named");

    // Taking the key out again renames them back, which is said too.
    r.config("stacks: { shop/dev: {} }\n");
    expect(await r.init()).toContain(`the jobs ${NEW.join(" and ")} are now named ${OLD.join(" and ")}`);
    expect(r.jobs()).toEqual(OLD);
  }, 60_000);

  it("keep comment-preview where init writes plywood.yml beside a workflow that has it", async () => {
    const r = repo(forge);
    mkdirSync(dirname(r.workflow), { recursive: true });
    writeFileSync(r.workflow, "jobs:\n  comment-preview:\n    runs-on: x\n  comment-preview-note:\n    runs-on: x\n");
    await r.init();
    expect(r.yml()).not.toContain("replan_job");
  }, 60_000);
});

describe("on GitLab, where a comment starts the merge request's own pipeline", () => {
  it("writes neither job, nor the key, and ci says that the two are gone", async () => {
    const r = repo("gitlab");
    await r.init();
    expect(r.yml()).not.toContain("replan_job");
    expect(r.jobs()).toEqual([]);
    expect((await r.ci()).err).not.toContain("are gone");
    writeFileSync(r.workflow, `${readFileSync(r.workflow, "utf8")}\nshop-comment-preview:\n  script:\n    - npx --no-install plywood ci run plan\nshop-comment-preview-note:\n  script:\n    - npx --no-install plywood ci run note\n`);
    const gone = await r.ci(true);
    expect(gone.err).toContain("the jobs shop-comment-preview and shop-comment-preview-note are gone");
    expect(JSON.parse(gone.out[0]!)).toMatchObject({ jobNames: { from: ["shop-comment-preview", "shop-comment-preview-note"], to: [] } });
    expect(r.jobs()).toEqual([]);
  }, 60_000);
});

describe("replan_job", () => {
  it("is comment-preview or replan, and comment-preview without the key", () => {
    expect(replanJobOf({})).toBe("comment-preview");
    expect(replanJobOf({ replan_job: "replan" })).toBe("replan");
    expect(checkConfig(parseConfig("replan_job: replan\n"))).toEqual([]);
    expect(checkConfig(parseConfig("replan_job: preview\n"))).toEqual([{ key: "replan_job", severity: "error", message: 'is "preview"; give replan or comment-preview' }]);
  });

  it("keeps a member's name in front, and reads a job of the same name alone as the team's own", () => {
    expect(replanJobChange("shop-comment-preview:\n  a: 1\nshop-comment-preview-note:\n  a: 1\n", { replan_job: "replan" }, "forgejo")?.to).toEqual(["shop-replan", "shop-replan-note"]);
    expect(replanJobChange("jobs:\n  replan:\n    a: 1\n", {}, "github")).toBeUndefined();
    expect(replanJobChange(undefined, { replan_job: "replan" }, "github")).toBeUndefined();
  });
});
