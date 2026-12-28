/** `respond.commit`: the jobs `/plywood fmt` starts, on chant's commit job and each forge's real generator (plywood#194). */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseYAML } from "@intentius/chant/yaml";
import { afterEach, describe, expect, it } from "vitest";
import { setChantProductForTests, type ChantProduct, type ForgeKind } from "../src/chant-product";
import { main } from "../src/cli";
import { COMMIT_FILES, COMMIT_OP_FILE, COMMIT_SPEC_FILE, COMMIT_TOKEN } from "../src/commit-jobs";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { passthrough } from "../src/stages";
import { COMMIT_NOTE_WORDS, COMMIT_WORDS, NOTE_WORDS } from "../src/words";
import { CHANT_DEFAULTS } from "./chant-defaults";
import { fakeOf } from "./fake-of";

afterEach(() => setChantProductForTests("reset"));

const FORGES: ForgeKind[] = ["github", "forgejo", "gitlab"];
const FILE: Record<ForgeKind, string> = {
  github: ".github/workflows/shop-plywood-fmt.yml",
  forgejo: ".forgejo/workflows/shop-plywood-fmt.yml",
  gitlab: "shop-plywood-fmt.gitlab-ci.yml",
};
const IDENTITY = "identity: { preview: { aws: arn:aws:iam::111111111111:role/preview }, up: { aws: arn:aws:iam::111111111111:role/up } }\n";
const config = (forge: ForgeKind, yml: string): string => `forge: ${forge}\nstacks: { shop/dev: {}, shop/prod: {} }\n${IDENTITY}${yml}`;

async function repo(forge: ForgeKind, yml: string) {
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-commit-")), "shop");
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  const set = (text: string) => writeFileSync(join(dir, "plywood.yml"), config(forge, text));
  set(yml);
  const again = async (...argv: string[]): Promise<string> => {
    const said: string[] = [];
    const was = process.cwd();
    process.chdir(dir);
    try {
      expect(await main(argv, { out: (s) => said.push(s), err: (s) => said.push(s) }), said.join("\n")).toBe(EXIT.done);
    } finally {
      process.chdir(was);
    }
    return said.join("\n");
  };
  await again("init", "--yes", "--no-bucket-check");
  const said = await again("ci");
  return { dir, said, again, set, read: (f: string) => readFileSync(join(dir, f), "utf8") };
}

/** Every file under `dir` but plywood.yml, by path. */
function tree(dir: string, at = dir): Record<string, string> {
  return Object.assign({}, ...readdirSync(at).map((f) => {
    const p = join(at, f);
    if (statSync(p).isDirectory()) return tree(dir, p);
    return f === "plywood.yml" ? {} : { [relative(dir, p)]: readFileSync(p, "utf8") };
  }));
}

type Step = { name?: string; run?: string; env?: Record<string, string> };
type Job = { permissions?: Record<string, string>; steps?: Step[]; script?: string[]; environment?: unknown; id_tokens?: unknown; variables?: Record<string, string>; env?: Record<string, string> };

describe("respond.commit", () => {
  it.each(FORGES)("writes the same files on %s unset and false, with no commit job", async (forge) => {
    const unset = await repo(forge, "");
    const off = await repo(forge, "respond: { commit: false }\n");
    expect(tree(off.dir)).toEqual(tree(unset.dir));
    expect(Object.values(tree(unset.dir)).join("\n")).not.toMatch(/plywood fmt|plywood-fmt|commit-job/);
    expect(off.said).not.toContain("plywood fmt");
  }, 120_000);

  it.each(["github", "forgejo"] as const)("on %s runs the command with no cloud identity, and gives the named token to the push step alone", async (forge) => {
    const { read, said } = await repo(forge, "respond: { commit: true }\n");
    const text = read(FILE[forge]);
    const { jobs } = parseYAML(text) as { jobs: Record<string, Job> };
    expect(Object.keys(jobs)).toEqual(["plywood-fmt", "plywood-fmt-push"]);
    expect(text).not.toMatch(/id-token: write|role-to-assume|arn:aws/);
    if (forge === "github") {
      expect(jobs["plywood-fmt"]!.permissions).toEqual({ contents: "read", "pull-requests": "read" });
      expect(jobs["plywood-fmt-push"]!.permissions).toEqual({ contents: "read" });
    }
    const holding = Object.entries(jobs).flatMap(([name, j]) => j.steps!.filter((s) => JSON.stringify(s).includes(`secrets.${COMMIT_TOKEN}`)).map((s) => `${name}: ${s.name}`));
    expect(holding).toEqual(["plywood-fmt-push: Push the change to the pull request"]);
    expect(jobs["plywood-fmt"]!.env).toMatchObject({ CHANT_COMMIT_COMMAND: '["npm","run","format"]', CHANT_COMMIT_ALLOWED_FILES: JSON.stringify(COMMIT_FILES) });
    expect(jobs["plywood-fmt"]!.env!.CHANT_COMMIT_GUARDED).toContain("plywood.yml");
    expect(text).toContain(`plywood commit run --forge ${forge}`);
    expect(said).toContain(`the push job pushes with ${COMMIT_TOKEN}`);
  }, 120_000);

  it("on gitlab has the note poll start the job, and the push job in an environment of its own", async () => {
    const { dir, read, said, again } = await repo("gitlab", "respond: { commit: true }\n");
    const jobs = parseYAML(read(FILE.gitlab)) as Record<string, Job>;
    expect(jobs["shop-plywood-fmt"]!.environment).toEqual({ name: "plywood-forge", action: "access" });
    expect(jobs["shop-plywood-fmt-run"]!.environment).toBeUndefined();
    expect(jobs["shop-plywood-fmt-push"]!.environment).toEqual({ name: "shop-plywood-fmt-push", action: "access" });
    expect(read(FILE.gitlab)).not.toContain("id_tokens");
    expect(JSON.stringify(jobs["shop-plywood-fmt"])).not.toContain(COMMIT_TOKEN);
    // The first job plays the second in the merge request's own pipeline, and runs none of its code.
    expect(jobs["shop-plywood-fmt"]!.script!.join("\n")).not.toMatch(/plywood commit (run|land)/);
    expect(jobs["shop-plywood-fmt"]!.script!.at(-1)).toContain("plywood commit start --forge gitlab");
    const script = jobs["shop-plywood-fmt-run"]!.script!;
    expect(script.findIndex((l) => l.includes("plywood commit run"))).toBeGreaterThan(0);
    expect(script.findIndex((l) => l.startsWith("unset ") && l.includes("CI_JOB_TOKEN"))).toBeLessThan(script.findIndex((l) => l.includes("plywood commit run")));
    expect(read(".gitlab/plywood.yml")).toMatch(/components pr-notes .*--commit-job fmt/);
    expect((parseYAML(read(".gitlab-ci.yml")) as { stages: string[] }).stages).toContain("ops");
    expect(said).toContain(`limit ${COMMIT_TOKEN} to the push job's environment`);
    const before = tree(dir);
    await again("ci");
    expect(tree(dir)).toEqual(before);
  }, 120_000);

  it("puts comment_allow.commit on the jobs that check it", async () => {
    const yml = "respond: { commit: true }\ncomment_allow: { preview: [bob], commit: [alice, 'team:acme/platform'] }\n";
    const github = await repo("github", yml);
    const { jobs } = parseYAML(github.read(FILE.github)) as { jobs: Record<string, Job> };
    for (const j of Object.values(jobs)) expect(JSON.parse(j.env!.CHANT_COMMENT_ALLOW!)).toEqual({ commit: ["alice", "team:acme/platform"] });
    const gitlab = await repo("gitlab", yml);
    expect(gitlab.read(".gitlab/plywood.yml")).toContain(`CHANT_COMMENT_ALLOW='{"plan":["bob"],"commit":["alice","team:acme/platform"]}'`);
  }, 120_000);

  it("names the files to delete when it is turned off again", async () => {
    const { dir, set, again } = await repo("github", "respond: { commit: true }\n");
    set("");
    const said = await again("ci");
    expect(said).toContain(`respond.commit is off and ${FILE.github} still answers /plywood fmt; delete it, with ${COMMIT_SPEC_FILE} and ${COMMIT_OP_FILE}`);
    expect(existsSync(join(dir, FILE.github))).toBe(true);
  }, 120_000);

  it("reads the comment again with the commit word, and the poll only when its line has the job", async () => {
    const seen: unknown[] = [];
    setChantProductForTests(fakeOf<ChantProduct>({ ...CHANT_DEFAULTS, assertProductWords: (w) => w as never, runChantInProcess: async (_argv, words) => (seen.push(words), 0) }));
    const io = { cwd: mkdtempSync(join(tmpdir(), "plywood-commit-")), env: {}, out: () => {}, err: () => {} };
    for (const argv of [["commit", "run"], ["components", "pr-notes", "--commit-job", "fmt"], ["components", "pr-notes"]]) await passthrough(argv, EXIT, io);
    expect(seen).toEqual([COMMIT_WORDS, COMMIT_NOTE_WORDS, NOTE_WORDS]);
  });

  it("checks its type and that comment_allow.commit has a job", () => {
    const problems = (yml: string) => checkConfig(parseConfig(`stacks: { shop/dev: {} }\n${yml}`)).map((p) => `${p.severity} ${p.key}`);
    expect(problems("respond: { commit: yes please }")).toContain("error respond.commit");
    expect(problems("comment_allow: { commit: [alice] }")).toContain("error comment_allow.commit");
    expect(problems("respond: { commit: true }\ncomment_allow: { commit: [alice] }").filter((p) => p.startsWith("error"))).toEqual([]);
  });
});
