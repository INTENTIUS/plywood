import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { CHANT_DEFAULTS, productPipelineJobs } from "./chant-defaults";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, type Io } from "../src/cli";
import { chantProduct, setChantProductForTests, type ChantProduct, type ProductPipelineOptions } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { toChantSettings } from "../src/chant-config";
import { parseConfig } from "../src/config/index";
import { configCheck } from "../src/config-check";
import { chantPipelineOptions } from "../src/images";
import { renderWorkflow } from "../src/init/workflow";
import { check, ci, passthrough, pipelineShape, preview, workflowPlan, type StageIo } from "../src/stages";
import { TIPS } from "../src/tips";
import { PRODUCT_WORDS, wordsForJobs } from "../src/words";
import { fakeOf } from "./fake-of";

/** A fake chant: records each in-process call and answers with `code`. */
function fakeChant(code = 0) {
  const calls: Array<{ argv: string[]; words: unknown }> = [];
  const pipelines: Array<{ forge: string; env: string; options: ProductPipelineOptions }> = [];
  const api: ChantProduct = fakeOf<ChantProduct>({
    assertProductWords: (w) => w as never,
    productPipelineJobs: (forge, env, options) => {
      pipelines.push({ forge, env, options });
      return productPipelineJobs(forge as "github", env, options);
    },
    approveLine: () => "plywood approve up --plan sha256:x --sign",
    ...CHANT_DEFAULTS,
    runChantInProcess: async (argv, words) => {
      calls.push({ argv, words });
      // The generator writes the file it is given, as chant's build does.
      const out = argv.indexOf("--output");
      if (code === 0 && argv[0] === "build" && out >= 0) {
        mkdirSync(dirname(argv[out + 1]!), { recursive: true });
        writeFileSync(argv[out + 1]!, "jobs:\n  plan:\n    steps:\n      - run: npx --no-install plywood components pr-plan\n");
      }
      return code;
    },
  });
  return { api, calls, pipelines };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): StageIo & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, cwd, env, out: (s) => stdout.push(s), err: (s) => stderr.push(s) };
}

/** A directory with plywood.yml holding `yml`. It is no git repository: chant is a fake here, and the base commits have made-up names. */
function repo(yml = "stacks:\n  shop/dev: {}\n  shop/prod: {}\n"): string {
  const dir = mkdtempSync(join(tmpdir(), "plywood-stages-"));
  writeFileSync(join(dir, "plywood.yml"), yml);
  return dir;
}

afterEach(() => {
  setChantProductForTests("reset");
});

describe("words", () => {
  it("are chant#4550's plywood words, verbatim", () => {
    expect(PRODUCT_WORDS).toMatchObject({
      product: "plywood",
      stages: { plan: "preview", apply: "up" },
      op: "pulumi-up",
      prGate: "up",
      gateName: "wave-{k}",
      bin: "npx --no-install plywood",
    });
    // The waves an approval covers are chant's default, or apply.approval's.
    expect(PRODUCT_WORDS).not.toHaveProperty("approval");
  });

  it("leave out a comment command with no job", () => {
    expect(wordsForJobs(["plan"]).commands).toEqual({ preview: "plan" });
    expect(wordsForJobs(["plan", "apply", "lock", "unlock"]).commands).toEqual(PRODUCT_WORDS.commands);
  });
});

describe("plywood preview", () => {
  it("runs chant's pr-plan with plywood's words and gate", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    expect(await preview(["--base", "abc", "--pr", "7", "--forge", "forgejo"], false, EXIT, io(repo()))).toBe(0);
    expect(chant.calls).toEqual([
      { argv: ["components", "pr-plan", "--base", "abc", "--pr", "7", "--gate", "up", "--forge", "forgejo"], words: PRODUCT_WORDS },
    ]);
  });

  it.each<[string, string, object, string]>([
    ["a release by default", "promotion: [dev, prod]\n", { applyMode: "release" }, "On merge the plan is recorded, and a release deploys it."],
    ["the merge, named with promotion", "promotion: [dev, prod]\napply: { when: merge }\n", {}, "On merge the waves are updated in order, each under an approval of its own gate"],
    ["the merge, with no promotion", "gate: always\n", {}, "On merge the waves are updated in order, each under an approval of its own gate"],
    ["the merge, under the pull request's approval", "apply: { when: merge, approval: pull-request }\n", { approval: "pull-request" }, "On merge the waves are updated in order under this approval"],
  ])("gives the note the words of a repository that updates from %s", async (_from, yml, more, sentence) => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const cwd = repo();
    writeFileSync(join(cwd, "plywood.yml"), yml);
    await preview(["--base", "abc", "--pr", "7"], false, EXIT, io(cwd));
    await passthrough(["components", "pr-post", "--pr", "7"], EXIT, io(cwd));
    const words = { ...PRODUCT_WORDS, ...more };
    expect(chant.calls.map((c) => c.words)).toEqual([words, words]);
    // chant's sentence for each: a merge that runs waves, or one that records.
    const { prMergeSentence } = await import("@intentius/chant/pr-loop");
    const { resolveProductWords } = await import("@intentius/chant/ci-product-words");
    const said = prMergeSentence({ gate: "up" } as never, resolveProductWords(words as never));
    expect(said.slice(0, sentence.length)).toBe(sentence);
  });

  it("narrows to one stack, positional or --stack", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    await preview(["dev", "--base", "abc", "--pr", "7"], false, EXIT, io(repo()));
    await preview(["--stack", "dev", "--base", "abc", "--pr", "7"], false, EXIT, io(repo()));
    for (const c of chant.calls) expect(c.argv.slice(c.argv.indexOf("--member"), c.argv.indexOf("--member") + 2)).toEqual(["--member", "dev"]);
  });

  it("reads BASE_SHA and PR_NUMBER as a generated job sets them", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    await preview([], false, EXIT, io(repo(), { BASE_SHA: "b", PR_NUMBER: "9" }));
    expect(chant.calls[0]!.argv).toEqual(["components", "pr-plan", "--base", "b", "--pr", "9", "--gate", "up"]);
  });

  it("passes chant's exit code through: a CrossGuard denial is 7", async () => {
    setChantProductForTests(fakeChant(7).api);
    expect(await preview(["--base", "a", "--pr", "1"], false, EXIT, io(repo()))).toBe(7);
  });

  it("passes each --target to pr-plan on a chant with chant#4620, beside a named stack (plywood#28)", async () => {
    const chant = fakeChant();
    setChantProductForTests(fakeOf<ChantProduct>({ ...chant.api }));
    const urn = "urn:pulumi:prod::shop::aws:sqs/queue:Queue::events";
    expect(await preview(["shop/prod", "--base", "a", "--pr", "1", "--target", urn, "--target", "urn:y"], false, EXIT, io(repo()))).toBe(0);
    const argv = chant.calls[0]!.argv;
    expect(argv).toEqual(expect.arrayContaining(["--member", "shop/prod", "--target", urn, "--target", "urn:y"]));
    expect(argv.filter((a) => a === "shop/prod")).toHaveLength(1);
  });

  it("refuses a --target with no value", async () => {
    setChantProductForTests(fakeOf<ChantProduct>({ ...fakeChant().api }));
    expect(await preview(["--base", "a", "--pr", "1", "--target"], false, EXIT, io(repo()))).toBe(1);
  });

  it("needs a base and a pull request", async () => {
    setChantProductForTests(fakeChant().api);
    expect(await preview(["--pr", "1"], false, EXIT, io(repo()))).toBe(1);
    expect(await preview(["--base", "a"], false, EXIT, io(repo()))).toBe(1);
  });
});

describe("plywood check", () => {
  it("checks plywood.yml, then runs chant's check stage at base", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    expect(await check(["--base", "abc", "shop/dev"], false, EXIT, io(repo()))).toBe(0);
    expect(chant.calls).toEqual([{ argv: ["ci", "check", "--base", "abc", "shop/dev"], words: PRODUCT_WORDS }]);
  });

  it("fails with chant's code when a user hook fails", async () => {
    setChantProductForTests(fakeChant(1).api);
    expect(await check(["--base", "abc"], false, EXIT, io(repo()))).toBe(1);
  });

  it("stops at a bad plywood.yml before any hook runs", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    expect(await check(["--base", "abc"], false, EXIT, io(repo("ci:\n  workflow: x\n")))).toBe(1);
    expect(chant.calls).toEqual([]);
  });
});

describe("plywood ci", () => {
  it("has a preview job, and lock jobs when locks are taken at preview", () => {
    expect(pipelineShape({}, "github", undefined)).toEqual({ jobs: ["plan"], applyBeforeMerge: false, waves: false });
    expect(pipelineShape({}, "gitlab", undefined)).toEqual({ jobs: ["plan"], applyBeforeMerge: false, waves: false });
    // locks.when: preview, the default before, keeps the lock jobs and their comments.
    for (const forge of ["github", "forgejo"] as const) expect(pipelineShape({ locks: { when: "preview" } }, forge, undefined)).toEqual({ jobs: ["plan", "lock", "unlock"], applyBeforeMerge: false, waves: false, locks: "plan" });
    expect(pipelineShape({ apply: { when: "pull-request" } }, "github", undefined).jobs).toContain("apply");
    expect(pipelineShape({ locks: { when: "up" } }, "github", {}).jobs).toEqual(["plan", "apply"]);
  });

  it("refuses locks.when: preview on GitLab, in ci and config check", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const written = io(repo("forge: { kind: gitlab }\nlocks: { when: preview }\n"));
    expect(await ci(["--dry-run"], false, EXIT, written)).toBe(1);
    expect(written.stderr.join("\n")).toContain("locks.when is preview and the forge is GitLab");
    const refused = configCheck(written.cwd);
    expect(refused.ok).toBe(false);
    expect(refused.lines.join("\n")).toContain("Set locks.when: up");
    for (const kind of ["gitlab", "github"]) expect(configCheck(repo(`forge: { kind: ${kind} }\n`)).lines.join("\n")).toMatch(/locks\.when {3}up \(ci\.locks apply\)/);
    expect(configCheck(repo("forge: { kind: github }\nlocks: { when: preview }\n")).lines.join("\n")).toMatch(/locks\.when {3}preview \(ci\.locks plan\)/);
  });

  it("checks the words against productPipelineJobs, then has chant's product plan generator write the file", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const dir = repo("locks: { when: preview }\n");
    expect(await ci(["--forge", "forgejo"], false, EXIT, io(dir))).toBe(0);
    // The second call is the commit job's, which respond.commit turns on (src/commit-jobs.ts).
    expect(chant.pipelines).toHaveLength(2);
    expect(chant.pipelines[1]!.options).toMatchObject({ respond: { commit: false } });
    expect(chant.pipelines[0]!.options).toMatchObject({ locks: "plan", words: { commands: { preview: "plan", lock: "lock", unlock: "unlock" } } });
    expect(chant.calls).toEqual([]);
    const text = readFileSync(join(dir, ".forgejo/workflows/plywood.yml"), "utf8");
    expect(text).toMatch(/npx --no-install plywood preview --output \.chant\/pr --no-status --env production/);
    // plywood#51: a newer push cancels an older preview, and no other run.
    expect(text).toMatch(/^concurrency:\n {2}group: .*pull_request\.number.*\n {2}cancel-in-progress: true/m);
  });

  it("records a merge that updates nothing, and leaves the record to the update before merge or the waves", async () => {
    for (const [yml, on] of [["stacks:\n  shop/dev: {}\n", true], ["stacks:\n  shop/dev: {}\napply:\n  when: pull-request\n", undefined]] as const) {
      const chant = fakeChant();
      setChantProductForTests(chant.api);
      expect(await ci(["--forge", "github"], false, EXIT, io(repo(yml)))).toBe(0);
      expect(chant.pipelines[0]!.options.productPlan!["recordOnMerge" as never]).toBe(on);
      expect(chant.pipelines[0]!.options.productPlan).toMatchObject({ jobNames: { replan: "comment-preview", replanNote: "comment-preview-note" } });
    }
  });

  it("copies the report to ci.reportUrl from the preview, and keeps the root's member", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const dir = repo();
    writeFileSync(join(dir, "chant.workspace.json"), JSON.stringify({ name: "shop", schema: 1, members: [{ name: "shop", dir: ".", kind: "pulumi" }], ci: { reportUrl: "s3://acme/plywood" } }));
    expect(await ci(["--forge", "github"], false, EXIT, io(dir))).toBe(0);
    expect(readFileSync(join(dir, ".github/workflows/plywood.yml"), "utf8")).toContain('plywood preview --output .chant/pr --no-status --env production --member shop --report-url "s3://acme/plywood"');
  });

  it("leaves the file as it was and names the reason when chant's generator refuses", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const dir = repo();
    writeFileSync(join(dir, "chant.workspace.json"), JSON.stringify({ name: "shop", schema: 1, ci: { system: "gitlab" } }));
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, ".github/workflows/plywood.yml"), "old: true\n");
    expect(await ci(["--forge", "github"], false, EXIT, io(dir))).not.toBe(0);
    expect(readFileSync(join(dir, ".github/workflows/plywood.yml"), "utf8")).toBe("old: true\n");
  });

  it("on GitLab takes a push to the default branch with waves on merge, for the waves file it includes", async () => {
    const waves = { name: "pulumi-up", op: "pulumi-up", step: { kind: "pulumi-up" }, waves: [{ name: "dev", runs: [{ target: "shop/dev" }] }] } as never;
    setChantProductForTests("reset");
    const plan = workflowPlan((await chantProduct())!, parseConfig("stacks:\n  shop/dev: {}\n").doc, "gitlab", "production", waves);
    const text = await renderWorkflow("gitlab", "production", plan.options);
    const rules = text.slice(0, text.indexOf("\nstages:"));
    expect(rules.match(/== "push" && \$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH/g)).toHaveLength(1);
  });

  it("keeps plywood.yml's image and engine install lines in the jobs, as plywood init does (plywood#48)", async () => {
    const yml = "image: plywood-tutorial-job:local\nplunge: 0.2.0\nstacks:\n  shop/dev: {}\n";
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const dir = repo(yml);
    expect(await ci(["--forge", "forgejo"], false, EXIT, io(dir))).toBe(0);
    const text = readFileSync(join(dir, ".forgejo/workflows/plywood.yml"), "utf8");
    const want = chantPipelineOptions(toChantSettings(parseConfig(yml)).pipeline);
    expect(want.image).toBe("plywood-tutorial-job:local");
    expect(text).toContain("container: plywood-tutorial-job:local");
    expect(want.beforeScript!.length).toBeGreaterThan(0);
    expect(text).toContain("/opt/plywood/plunge-0.2.0/plunge");
  });

  it("asks for the /plywood preview comment's jobs (chant#4620, plywood#28)", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    expect(await ci(["--forge", "github"], false, EXIT, io(repo()))).toBe(0);
    expect(chant.pipelines[0]!.options.productPlan).toMatchObject({ replan: { flags: true }, record: true });
  });

  it("asks for the note-commands job on GitLab only (chant#4785)", async () => {
    for (const forge of ["gitlab", "github", "forgejo"] as const) {
      const chant = fakeChant();
      setChantProductForTests(chant.api);
      expect(await ci(["--forge", forge], false, EXIT, io(repo()))).toBe(0);
      const gitlab = forge === "gitlab";
      expect(chant.pipelines[0]!.options.noteCommands).toBe(gitlab ? true : undefined);
    }
  });

  it("writes nothing with --dry-run", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const o = io(repo());
    expect(await ci(["--forge", "github", "--dry-run"], true, EXIT, o)).toBe(0);
    expect(chant.calls).toEqual([]);
    expect(JSON.parse(o.stdout[0]!)).toMatchObject({ command: "ci", forge: "github", comments: { plan: "/plywood preview" } });
  });
});

describe("the bin", () => {
  it("passes chant's verbs a generated job runs to chant with plywood's words", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const c: Io = { out: () => {}, err: () => {} };
    await main(["components", "pr-post", "--pr", "1"], c);
    await main(["ci", "run", "plan", "--in-place"], c);
    expect(chant.calls.map((x) => x.argv)).toEqual([
      ["components", "pr-post", "--pr", "1"],
      ["ci", "run", "plan", "--in-place"],
    ]);
    for (const x of chant.calls) expect(x.words).toBe(PRODUCT_WORDS);
  });

  it("prints the tips", async () => {
    const out: string[] = [];
    expect(await main(["tips"], { out: (s) => out.push(s), err: () => {} })).toBe(0);
    for (const t of TIPS) expect(out.join("\n")).toContain(t.id);
    expect(await main(["tips", "nope"], { out: () => {}, err: () => {} })).toBe(1);
  });
});

describe("plywood run wave", () => {
  const MOVED = "wave 1 (dev): the plans moved since #7 previewed them: the head abc planned sha256:a, and the merge plans sha256:b";
  const REFUSAL = `Nothing in wave 1 (dev) or after it ran: ${MOVED}. Approve these plans to apply them: plywood approve wave-1 --plan sha256:b`;

  /** A chant whose run wave logs through stderr, as chant's op-wave job does, then exits with `code`. */
  function waveChant(code: number, lines: string[]): ChantProduct {
    const chant = fakeChant(code).api;
    return fakeOf<ChantProduct>({
      ...chant,
      runChantInProcess: async () => {
        for (const l of lines) process.stderr.write(`${l}\n`);
        return code;
      },
    });
  }

  it("explains exit 4 with the approve line chant printed, and leaves the code as it is", async () => {
    setChantProductForTests(waveChant(EXIT.moved, [REFUSAL]));
    const out = io(repo());
    const was = process.stderr.write;
    const quiet = (() => true) as typeof process.stderr.write;
    process.stderr.write = quiet;
    let code: number;
    try {
      code = await passthrough(["run", "wave", "--spec", "s.json", "--wave", "1"], EXIT, out);
    } finally {
      process.stderr.write = was;
    }
    expect(code).toBe(EXIT.moved);
    const said = out.stderr.join("\n");
    expect(said).toContain("exit 4");
    expect(said).toContain("nothing in it was applied");
    expect(said).toContain("plywood approve wave-1 --plan sha256:b");
    expect(said).toContain("--record-plans");
  });

  it("says nothing more on other codes", async () => {
    for (const code of [0, EXIT.waiting, EXIT.failed]) {
      setChantProductForTests(waveChant(code, ["wave 1 (dev): ran"]));
      const out = io(repo());
      const was = process.stderr.write;
      process.stderr.write = (() => true) as typeof process.stderr.write;
      try {
        expect(await passthrough(["run", "wave", "--spec", "s.json", "--wave", "1"], EXIT, out)).toBe(code);
      } finally {
        process.stderr.write = was;
      }
      expect(out.stderr).toEqual([]);
    }
  });

  it("restores stderr after the run", async () => {
    setChantProductForTests(waveChant(0, []));
    const before = process.stderr.write;
    await passthrough(["run", "wave", "--spec", "s.json", "--wave", "1"], EXIT, io(repo()));
    expect(process.stderr.write).toBe(before);
  });
});
