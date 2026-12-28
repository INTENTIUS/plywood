/**
 * The pipelines GitLab creates from what `plywood init` and `plywood ci`
 * write. GitLab reads one root file: a pipeline is created when a rule of
 * its `workflow` matches, and then holds each job, of the root and of the
 * files it includes, whose own rules match. Each test names a pipeline by
 * its variables and lists every job it has.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseYAML } from "@intentius/chant/yaml";
import { afterEach, describe, expect, it } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { EXIT } from "../src/exit-codes";

afterEach(() => setChantProductForTests("reset"));

/** The file with plywood's jobs, which `.gitlab-ci.yml` includes. */
const JOBS_FILE = ".gitlab/plywood.yml";
const MOVED = "plywood: the GitLab jobs are in .gitlab/plywood.yml now, and .gitlab-ci.yml includes it";

type Rule = { if?: string; when?: string };
type Vars = Record<string, string>;
type Doc = Record<string, { rules?: Rule[]; script?: unknown } | null>;

/** Whether a rule's condition holds, for the operators chant's generators write. */
function holds(condition: string, vars: Vars): boolean {
  const js = condition
    .split(/("[^"]*"|\/\^(?:[^/\\]|\\.)*\/)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/=~/g, "~").replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name: string) => `v(${JSON.stringify(name)})`)))
    .join("")
    .replace(/(v\("[^"]+"\))\s*~\s*(\/\^(?:[^/\\]|\\.)*\/)/g, "$2.test($1 ?? '')");
  return Boolean(new Function("v", `return ${js};`)((name: string) => vars[name] ?? null));
}

const runs = (rules: Rule[] | undefined, vars: Vars): boolean => {
  if (!rules) return true;
  const hit = rules.find((r) => r.if === undefined || holds(r.if, vars));
  return hit !== undefined && hit.when !== "never";
};

/** The jobs of the pipeline GitLab creates in `dir`, or undefined when it creates none. */
function pipeline(dir: string, vars: Vars): string[] | undefined {
  const files = [...readdirSync(dir).filter((f) => f.endsWith(".gitlab-ci.yml")).sort(), JOBS_FILE];
  const docs = files.map((f) => parseYAML(readFileSync(join(dir, f), "utf8")) as Doc);
  // The rules are the included file's, and no other file has any to take their place.
  expect(files.filter((_f, i) => docs[i]!.workflow !== undefined)).toEqual([JOBS_FILE]);
  const root = docs.at(-1)!;
  const all = { CI_DEFAULT_BRANCH: "main", CI_COMMIT_BRANCH: "main", ...vars };
  if (!runs(root.workflow!.rules, all)) return undefined;
  return Object.entries(Object.assign({}, ...docs) as Doc).filter(([, j]) => j !== null && typeof j === "object" && "script" in j && runs(j.rules, all)).map(([name]) => name).sort();
}

/** The stages GitLab reads for `dir`: the root's own, else those of the last file it includes that lists any. */
function stagesOf(dir: string): string[] {
  const read = (f: string) => parseYAML(readFileSync(join(dir, f), "utf8")) as { include?: { local?: string }[]; stages?: string[] };
  const root = read(".gitlab-ci.yml");
  const listed = (root.include ?? []).flatMap((i) => (i.local && existsSync(join(dir, i.local)) ? [read(i.local).stages] : []));
  return root.stages ?? listed.filter((s) => s !== undefined).at(-1) ?? [];
}

/** A repository `plywood init` and then `plywood ci` set up for `yml`; `again` runs a command and gives what it said on stderr. */
async function repo(yml: string): Promise<{ dir: string; again: (...argv: string[]) => Promise<string[]> }> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-gitlab-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), `forge: gitlab\nstacks: { shop/dev: {}, shop/prod: {} }\n${yml}`);
  const again = async (...argv: string[]): Promise<string[]> => {
    const err: string[] = [];
    const was = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(argv, { out: (s) => err.push(s), err: (s) => err.push(s) }), err.join("\n")).toBe(EXIT.done);
    } finally {
      process.chdir(was);
    }
    return err;
  };
  await again("init", "--yes", "--no-bucket-check");
  await again("ci");
  return { dir, again };
}

const POLL = { CHANT_NOTE_COMMANDS: "1" };

describe("a repository whose merge updates its stacks", () => {
  it("runs each pipeline's own jobs, and creates none where it has no job", async () => {
    const { dir, again } = await repo(`apply: { resume: 15 }\nagent: { comment: true, schedule: { cron: "0 7 * * 1", task: "tidy the stacks" } }\nreview: {}\ndrift: { schedule: "0 6 * * *" }\n`);
    const at = (source: string, vars: Vars = {}) => pipeline(dir, { CI_PIPELINE_SOURCE: source, ...vars });

    // The note poll starts the agent with the merge request and the ask.
    expect(at("api", { CHANT_AGENT_PR: "7", CHANT_AGENT_ASK: "preview it again" })).toEqual(["shop-plywood-agent", "shop-plywood-agent-prepare", "shop-plywood-agent-push"]);
    expect(at("api", { CHANT_AGENT_PR: "x", CHANT_AGENT_ASK: "hi" })).toBeUndefined();

    // Each schedule runs its own job, and one that names no job runs the resume.
    expect(at("schedule", POLL)).toEqual(["note-commands"]);
    expect(at("schedule")).toEqual(["pulumi-up-resume"]);
    for (const stack of ["dev", "prod"]) expect(at("schedule", { CHANT_SCHEDULED_OP: `plywood-drift-shop-${stack}` })).toEqual([`shop-plywood-drift-shop-${stack}`]);

    // The agent on a schedule and the review's note have schedules of their own, and files of their own beside the drift jobs'.
    expect(at("schedule", { CHANT_SCHEDULED_OP: "plywood-schedule-agent" })).toEqual(["shop-plywood-schedule-agent", "shop-plywood-schedule-agent-push"]);
    expect(at("schedule", { CHANT_REVIEW_NOTES: "1" })).toEqual(["shop-plywood-review-note"]);

    for (const source of ["api", "web", "trigger", "chat"]) expect(at(source), source).toBeUndefined();
    expect(at("push", { CI_COMMIT_BRANCH: "feature" })).toBeUndefined();

    // A later init keeps the pipelines of the files ci wrote, and so does a second ci.
    const root = () => [".gitlab-ci.yml", JOBS_FILE].map((f) => readFileSync(join(dir, f), "utf8")).join("---\n");
    const before = root();
    await again("init", "--yes", "--no-bucket-check");
    expect(root()).toBe(before);
    await again("ci");
    expect(root()).toBe(before);
  }, 120_000);
});

describe("the root file", () => {
  const INIT = ["init", "--yes", "--no-bucket-check"];
  const DRIFT = `drift: { schedule: "0 6 * * *" }\nrollouts: { schedule: "0 * * * *" }\n`;
  /** The root and jobs an earlier plywood wrote: one file, whole. */
  const old = async () => {
    const r = await repo(DRIFT);
    const { dir } = r;
    writeFileSync(join(dir, ".gitlab-ci.yml"), "");
    await r.again("ci", "--output", ".gitlab-ci.yml");
    // The file a repository of an earlier plywood does not have, moved out of the way.
    renameSync(join(dir, JOBS_FILE), join(dir, "unused.txt"));
    return { ...r, file: join(dir, ".gitlab-ci.yml") };
  };
  const allStages = (dir: string) => [JOBS_FILE, ...readdirSync(dir).filter((n) => n.endsWith(".gitlab-ci.yml"))].flatMap((f) => (parseYAML(readFileSync(join(dir, f), "utf8")) as { stages?: string[] }).stages ?? []);

  it("is the include and the stages in a new repository, and covers the files a person includes in any order", async () => {
    const { dir, again } = await repo(DRIFT);
    const file = join(dir, ".gitlab-ci.yml");
    const read = () => parseYAML(readFileSync(file, "utf8")) as { include: unknown; stages: string[] };
    expect(Object.keys(read())).toEqual(["include", "stages"]);
    expect(read().include).toEqual([{ local: JOBS_FILE }]);
    expect(read().stages).toEqual(expect.arrayContaining(allStages(dir)));
    // Below plywood's: its waves, a file of the person's with a stage and an include of its own, and one plywood cannot read.
    mkdirSync(join(dir, "ci"));
    writeFileSync(join(dir, "ci/scan.yml"), "stages:\n  - scan\ninclude:\n  - local: /ci/nested.yml\nscan:\n  stage: scan\n  script:\n    - ./scan\n");
    writeFileSync(join(dir, "ci/nested.yml"), "stages:\n  - nested\nnested:\n  stage: nested\n  script:\n    - ./nested\n");
    const include = [{ local: JOBS_FILE }, { local: "pulumi-up.gitlab-ci.yml" }, { local: "/ci/scan.yml" }, { project: "acme/ci", file: "/audit.yml" }];
    const added = "  - local: pulumi-up.gitlab-ci.yml\n  - local: /ci/scan.yml\n  - project: acme/ci\n    file: /audit.yml\n";
    writeFileSync(file, `${readFileSync(file, "utf8").replace(`  - local: ${JOBS_FILE}\n`, (l) => l + added)}\nlint:\n  stage: test\n  script:\n    - npm run lint\n`);
    expect((await again("ci")).join("\n")).not.toContain(MOVED);
    expect(read()).toMatchObject({ include, lint: { stage: "test", script: ["npm run lint"] } });
    expect(stagesOf(dir)).toEqual(expect.arrayContaining([...allStages(dir), "scan", "nested", "test"]));
    // The stage of an include from another project is the person's to add, and it stays.
    expect(read().stages).not.toContain("audit");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^stages:\n/m, "stages:\n  - audit\n"));
    const before = readFileSync(file, "utf8");
    for (const next of [["ci"], INIT]) {
      await again(...next);
      expect(readFileSync(file, "utf8"), next[0]).toBe(before);
    }
  }, 120_000);

  it("keeps one order of the stages from init to ci, with the waves' control job and the agent's jobs", async () => {
    const { dir, again } = await repo("control: github.com/acme/control\napply: { when: merge }\nagent: { comment: true, max_runs: 3 }\n");
    await again("ci");
    const file = join(dir, ".gitlab-ci.yml");
    const before = readFileSync(file, "utf8");
    expect(stagesOf(dir)).toEqual(expect.arrayContaining(["control", "ops"]));
    await again("ci");
    expect(readFileSync(file, "utf8")).toBe(before);
  }, 120_000);

  it("gains the stages of a root that held the include alone", async () => {
    const { dir, again } = await repo(DRIFT);
    const file = join(dir, ".gitlab-ci.yml");
    writeFileSync(file, `include:\n  - local: ${JOBS_FILE}\n`);
    await again("ci");
    expect(stagesOf(dir)).toEqual(expect.arrayContaining(allStages(dir)));
    expect(Object.keys(parseYAML(readFileSync(file, "utf8")) as object)).toEqual(["include", "stages"]);
  }, 120_000);

  it.each([["ci"], INIT])("of an earlier plywood keeps working, and the next %s moves the jobs out of it once, with the person's own kept", async (...command: string[]) => {
    const { dir, again, file } = await old();
    const text = readFileSync(file, "utf8");
    const before = parseYAML(text) as Record<string, unknown>;
    const own = "include:\n  - local: pulumi-up.gitlab-ci.yml\n  - project: acme/ci\n    file: /scan.yml\n";
    writeFileSync(file, `${text.replace(/^stages:\n/m, `${own}\nstages:\n  - lint\n`)}\n# Ours.\nlint:\n  stage: lint\n  script:\n    - npm run lint\n`);
    const said = await again(...command);
    const line = `${MOVED}; .gitlab-ci.yml keeps your lint, include:. Commit both files`;
    expect(said.join("\n").split(line)).toHaveLength(2);
    const root = () => parseYAML(readFileSync(file, "utf8")) as { include: unknown; stages: string[]; lint?: unknown };
    const jobs = parseYAML(readFileSync(join(dir, JOBS_FILE), "utf8")) as Record<string, unknown>;
    // Each job of the old root is in the included file, as it was.
    expect(jobs).toEqual(before);
    expect(Object.keys(root()).sort()).toEqual(["include", "lint", "stages"]);
    const moved = readFileSync(file, "utf8");
    for (const next of [["ci"], INIT, ["ci"]]) {
      expect(root().include).toEqual([{ local: JOBS_FILE }, { local: "pulumi-up.gitlab-ci.yml" }, { project: "acme/ci", file: "/scan.yml" }]);
      expect(root().lint).toEqual({ stage: "lint", script: ["npm run lint"] });
      expect(stagesOf(dir)).toEqual(expect.arrayContaining(["lint", ...allStages(dir)]));
      expect((await again(...next)).join("\n"), next[0]).not.toContain(MOVED);
      expect(readFileSync(file, "utf8"), next[0]).toBe(moved);
    }
  }, 120_000);

  it("of an earlier plywood with no job of a person's becomes the include and the stages", async () => {
    const { dir, again, file } = await old();
    expect((await again("ci")).filter((l) => l.startsWith(MOVED))).toEqual([`${MOVED}. Commit both files`]);
    const root = parseYAML(readFileSync(file, "utf8")) as { include: unknown };
    expect(Object.keys(root)).toEqual(["include", "stages"]);
    expect(root.include).toEqual([{ local: JOBS_FILE }]);
    expect(stagesOf(dir)).toEqual(expect.arrayContaining(allStages(dir)));
  }, 120_000);
});

describe("a repository with promotion", () => {
  it.each(["merge", "release"])("with apply.when: %s, admits the promote of each environment and the recheck", async (when) => {
    const { dir } = await repo(`promotion: [dev, prod]\napply: { when: ${when} }\nrecheck: { schedule: "0 * * * *" }\n`);
    const promote = (stage: string) => pipeline(dir, { CI_PIPELINE_SOURCE: "web", CHANT_PROMOTE_STAGE: stage, CHANT_PROMOTE_RELEASE: "r1" });
    expect(promote("prod")).toEqual(["promote-prod"]);
    expect(promote("dev")).toEqual(when === "release" ? ["promote-dev"] : undefined);
    expect(promote("nowhere")).toBeUndefined();
    expect(pipeline(dir, { CI_PIPELINE_SOURCE: "schedule" })).toEqual(when === "release" ? ["recheck-dev", "recheck-prod"] : ["recheck-prod"]);
    expect(pipeline(dir, { CI_PIPELINE_SOURCE: "schedule", ...POLL })).toEqual(["note-commands"]);
  }, 120_000);
});
