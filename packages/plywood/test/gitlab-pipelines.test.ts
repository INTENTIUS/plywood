/**
 * The pipelines GitLab creates from what `plywood init` and `plywood ci`
 * write. GitLab reads one root file: a pipeline is created when a rule of
 * its `workflow` matches, and then holds each job, of the root and of the
 * files it includes, whose own rules match. Each test names a pipeline by
 * its variables and lists every job it has.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseYAML } from "@intentius/chant/yaml";
import { afterEach, describe, expect, it } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { EXIT } from "../src/exit-codes";

afterEach(() => setChantProductForTests("reset"));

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
  const files = readdirSync(dir).filter((f) => f.endsWith(".gitlab-ci.yml")).sort();
  const docs = files.map((f) => parseYAML(readFileSync(join(dir, f), "utf8")) as Doc);
  const root = docs[files.indexOf(".gitlab-ci.yml")]!;
  const all = { CI_DEFAULT_BRANCH: "main", CI_COMMIT_BRANCH: "main", ...vars };
  if (!runs(root.workflow!.rules, all)) return undefined;
  return Object.entries(Object.assign({}, ...docs) as Doc).filter(([, j]) => j !== null && typeof j === "object" && "script" in j && runs(j.rules, all)).map(([name]) => name).sort();
}

/** A repository `plywood init` and then `plywood ci` set up for `yml`. */
async function repo(yml: string): Promise<{ dir: string; again: (...argv: string[]) => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-gitlab-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), `forge: gitlab\nstacks: { shop/dev: {}, shop/prod: {} }\n${yml}`);
  const again = async (...argv: string[]): Promise<void> => {
    const err: string[] = [];
    const was = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(argv, { out: () => {}, err: (s) => err.push(s) }), err.join("\n")).toBe(EXIT.done);
    } finally {
      process.chdir(was);
    }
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
    expect(at("api", { CHANT_AGENT_PR: "7", CHANT_AGENT_ASK: "preview it again" })).toEqual(["shop-plywood-agent", "shop-plywood-agent-push"]);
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
    const root = () => readFileSync(join(dir, ".gitlab-ci.yml"), "utf8");
    const before = root();
    await again("init", "--yes", "--no-bucket-check");
    expect(root()).toBe(before);
    await again("ci");
    expect(root()).toBe(before);
  }, 120_000);
});

describe("a root file a person added to", () => {
  it("keeps their include and job, and names the stages of every file it includes", async () => {
    const { dir, again } = await repo(`drift: { schedule: "0 6 * * *" }\nrollouts: { schedule: "0 * * * *" }\n`);
    const file = join(dir, ".gitlab-ci.yml");
    const text = readFileSync(file, "utf8");
    const own = "include:\n  - local: ci/lint.yml\n  - project: acme/ci\n    file: /scan.yml\n";
    writeFileSync(file, `${text.replace(/^stages:\n/m, `${own}\nstages:\n  - lint\n`)}\nlint:\n  stage: lint\n  script:\n    - npm run lint\n`);
    const root = () => parseYAML(readFileSync(file, "utf8")) as { include: unknown; stages: string[]; lint?: unknown };
    for (const command of [["ci"], ["init", "--yes", "--no-bucket-check"], ["ci"]]) {
      await again(...command);
      expect(root().include, command[0]).toEqual([{ local: "ci/lint.yml" }, { project: "acme/ci", file: "/scan.yml" }]);
      expect(root().lint, command[0]).toEqual({ stage: "lint", script: ["npm run lint"] });
      expect(root().stages, command[0]).toContain("lint");
      // The root's stages replace each included file's own, so it names them all.
      for (const f of readdirSync(dir).filter((n) => n.endsWith(".gitlab-ci.yml"))) {
        const { stages = [] } = parseYAML(readFileSync(join(dir, f), "utf8")) as { stages?: string[] };
        expect(root().stages, f).toEqual(expect.arrayContaining(stages));
      }
    }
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
