/**
 * `apply.when: release`, the default with `promotion` (plywood#192): the keys in plywood.yml, the pipeline
 * chant folds, and the workflows `plywood init` and `plywood ci` write on
 * each forge. test/release-delivery.test.ts runs the result with pulumi.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { foldPipelineSource, type PipelineSpec } from "@intentius/chant/pipeline";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests, type ChantProduct } from "../src/chant-product";
import { configCheck } from "../src/config-check";
import { applyWhenOf } from "../src/config/apply";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { promoteRelease } from "../src/stack-ops";
import { ci, type StageIo } from "../src/stages";
import { up } from "../src/up";
import { CHANT_DEFAULTS } from "./chant-defaults";

/** `promotion` with no `apply.when`, which delivers by release. */
const YML = `stacks:
  shop/dev: { dir: . }
  shop/prod: { dir: ., gate: always }
promotion: [dev, prod]
`;
const RELEASE = `${YML}apply: { when: release }\n`;
const MERGE = `${YML}apply: { when: merge }\n`;
const findings = (yml: string) => checkConfig(parseConfig(yml)).map((p) => `${p.severity} ${p.key} ${p.message}`);
const errors = (yml: string) => findings(yml).filter((f) => f.startsWith("error"));

afterEach(() => setChantProductForTests("reset"));

describe("the keys", () => {
  it("take apply.when: release with promotion, and the approval binding and the first version beside it", () => {
    expect(findings(RELEASE)).toEqual([]);
    for (const approval of ["per-wave", "pull-request", "promotion"]) expect(findings(`${RELEASE}promote: { approval: ${approval} }\n`)).toEqual([]);
    expect(findings(`${RELEASE}release: { first: 1.0.0 }\n`)).toEqual([]);
    expect(findings(`${YML}release: { first: v0.2.0 }\n`)).toEqual([]);
  });

  it("refuse a release with no promotion, an approval binding outside a release, and a value neither takes", () => {
    expect(errors("stacks:\n  shop/dev: {}\napply: { when: release }\n").join("\n")).toContain("plywood.yml has no promotion");
    expect(errors(`${MERGE}promote: { approval: promotion }\n`).join("\n")).toContain("set apply.when: release");
    expect(errors(`${RELEASE}promote: { approval: each }\n`).join("\n")).toContain("per-wave, pull-request, promotion");
    expect(errors(`${RELEASE}promote: { first: true }\n`).join("\n")).toContain("promote");
    expect(errors(`${RELEASE}release: { first: soon }\n`).join("\n")).toContain("is a version such as 0.1.0");
    expect(errors(`${YML}apply: { when: later }\n`).join("\n")).toContain("give one of merge, pull-request, release");
    expect(errors(`${RELEASE.replace("when: release", "when: release, requires: [approval]")}`).join("\n")).toContain("apply.requires");
  });

  it("update from a release where plywood.yml sets promotion and does not say, and on merge where it has none", () => {
    expect(applyWhenOf(parseConfig(YML).doc)).toBe("release");
    expect(applyWhenOf(parseConfig("stacks:\n  shop/dev: {}\n").doc)).toBe("merge");
    expect(applyWhenOf(parseConfig(MERGE).doc)).toBe("merge");
    expect(applyWhenOf(parseConfig(`${YML}apply: { merge: manual }\n`).doc)).toBe("release");
    // The approval binding goes with the default as with the key.
    expect(findings(`${YML}promote: { approval: promotion }\n`)).toEqual([]);
  });
});

const FILES = {
  github: { pr: ".github/workflows/plywood.yml", dir: ".github/workflows", ext: ".yml" },
  forgejo: { pr: ".forgejo/workflows/plywood.yml", dir: ".forgejo/workflows", ext: ".yml" },
  gitlab: { pr: ".gitlab/plywood.yml", dir: ".", ext: ".gitlab-ci.yml" },
} as const;
type Forge = keyof typeof FILES;

/** A repository of `yml` on `forge`, set up by `plywood init` with the installed chant. */
async function repo(forge: Forge, yml: string, stacks: readonly string[] = ["dev", "prod"]) {
  setChantProductForTests("reset");
  const dir = mkdtempSync(join(tmpdir(), "plywood-release-mode-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  for (const s of stacks) writeFileSync(join(dir, `Pulumi.${s}.yaml`), "config: {}\n");
  const said: string[] = [];
  const io = { cwd: dir, env: {}, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  const inside = async <T>(run: () => Promise<T>): Promise<T> => {
    const was = process.cwd();
    process.chdir(dir);
    try {
      return await run();
    } finally {
      process.chdir(was);
    }
  };
  const init = async (text: string): Promise<void> => {
    writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${text}`);
    const r = await inside(() => runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, io));
    expect(r.ok, r.notes.join("\n")).toBe(true);
  };
  await init(yml);
  const at = FILES[forge];
  const file = (name: string): string => join(dir, at.dir, `plywood-${name}${at.ext}`);
  return {
    dir,
    said,
    init,
    ci: (...args: string[]) => inside(() => ci(args, false, EXIT, io)),
    has: (name: string) => existsSync(file(name)),
    read: (name: string) => readFileSync(file(name), "utf8"),
    pr: () => readFileSync(join(dir, at.pr), "utf8"),
    ignore: () => readFileSync(join(dir, ".gitignore"), "utf8").split("\n"),
    spec: (): PipelineSpec => {
      const fold = foldPipelineSource(readFileSync(join(dir, ".chant", "pipeline.ts"), "utf8"));
      if (!("spec" in fold)) throw new Error(fold.finding.message);
      return fold.spec;
    },
  };
}

for (const forge of ["github", "forgejo", "gitlab"] as const) {
  describe(`release delivery on ${forge}`, () => {
    it.each([["by default", YML], ["with the key", RELEASE]])("writes a promote job for every environment and a job that cuts on merge, and the merge updates nothing, %s", async (_how, yml) => {
      const r = await repo(forge, yml);
      const promote = r.read("promote");
      for (const env of ["dev", "prod"]) {
        expect(promote).toContain(`promote-${env}:`);
        expect(promote).toContain(`plywood components promote --to ${env} --release "$CHANT_PROMOTE_RELEASE" --checkout-release`);
      }
      expect(r.has("dev")).toBe(false);
      expect(r.has("dev-plans")).toBe(false);
      for (const f of readdirSync(join(r.dir, FILES[forge].dir)).filter((n) => /\.ya?ml$/.test(n))) expect(readFileSync(join(r.dir, FILES[forge].dir, f), "utf8"), f).not.toContain("run wave");

      const cut = parseYAML(r.read("release")) as Record<string, any>;
      const command = "npx --no-install plywood release cut auto --first 0.1.0 --yes --wait-checks";
      if (forge === "gitlab") {
        const job = cut["release-cut"];
        expect(job).toMatchObject({ stage: ".post", variables: { GIT_DEPTH: "0" }, resource_group: "plywood-release", rules: [{ if: '$CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == "main"' }] });
        // The cut is in the merge's own pipeline, so it names the job whose result it counts, as the root file names it.
        expect(job.script.at(-1)).toBe(`${command} --own-run-jobs shop-record`);
        expect(r.pr()).toMatch(/^shop-record:$/m);
      } else {
        const job = cut.jobs["release-cut"];
        expect(cut.on).toEqual({ push: { branches: ["main"] } });
        expect(cut.concurrency).toEqual({ group: "plywood-release", "cancel-in-progress": false });
        expect(job["runs-on"]).toBe(forge === "github" ? "ubuntu-latest" : "docker");
        // The tag, the ledger line and the checks the cut reads; Forgejo takes no permissions block.
        expect(cut.permissions).toEqual(forge === "github" ? { contents: "write", actions: "read", checks: "read", statuses: "read" } : undefined);
        expect(job.steps[0].with).toEqual({ "fetch-depth": 0 });
        expect(job.steps.at(-1)).toMatchObject({ run: command, env: { GITHUB_TOKEN: "${{ github.token }}" } });
      }
      // The merge is recorded and marks the open pull requests' notes in the pull request workflow, whose checks the cut waits for.
      expect(r.pr()).toContain("ci run record");
      expect(r.pr()).toContain("components pr-post --stale");
    }, 60_000);

    it("declares the promote through the waves, each run with its project's target and component, and no approval binding until plywood.yml sets one", async () => {
      const r = await repo(forge, RELEASE);
      const spec = r.spec();
      expect(spec.promote).toEqual({ through: "waves", first: true });
      expect(spec.stages.map((s) => s.waves!.flatMap((w) => w.runs!.map((x) => [x.target, x.release, x.input])))).toEqual([
        [["shop/dev", { env: "dev", component: "shop" }, { dir: ".", stack: "dev", member: "shop" }]],
        [["shop/prod", { env: "prod", component: "shop" }, { dir: ".", stack: "prod", member: "shop" }]],
      ]);
      // A promote plans again, so neither the pull request's recorded plans nor its approval stand in for the wave's.
      expect(spec.defaults?.approvals).toBeUndefined();
      for (const w of spec.stages.flatMap((s) => s.waves!)) {
        expect(w).not.toHaveProperty("approval");
        expect(w).not.toHaveProperty("variables");
      }
      expect(await r.ci("--check")).toBe(EXIT.done);

      await r.init(`${RELEASE}promote: { approval: promotion }\nrelease: { first: 1.0.0, label: auto }\n`);
      expect(r.spec().promote).toEqual({ through: "waves", first: true, approval: "promotion" });
      expect(r.read("release")).toContain("release cut auto --first 1.0.0 --yes");

      // promote.approval: pull-request names the pull request's gate itself.
      await r.init(`${RELEASE}promote: { approval: pull-request }\n`);
      expect(r.spec().promote).toEqual({ through: "waves", first: true, approval: "pull-request" });
      expect(r.spec().defaults?.approvals).toEqual({ pullRequest: { gate: "up" } });
    }, 60_000);

    it("changes from merge to release and back, each time removing the files the other mode wrote", async () => {
      const r = await repo(forge, MERGE);
      const stageSpec = join(r.dir, ".chant", "op-waves", "plywood-dev.spec.json");
      expect([r.has("dev"), r.has("release"), existsSync(stageSpec)]).toEqual([true, false, true]);
      expect(r.spec().promote).toBeUndefined();
      // The run's component is on the merge's record too, which plywood rollback reads.
      expect(r.spec().stages[0]!.waves![0]!.runs![0]!.release).toEqual({ env: "dev", component: "shop" });

      await r.init(RELEASE);
      expect([r.has("dev"), r.has("dev-plans"), r.has("release"), existsSync(stageSpec)]).toEqual([false, false, true, false]);
      expect(r.ignore()).toEqual(expect.arrayContaining([".chant/op-waves/*/", ".chant/op-waves/plywood-*.spec.json"]));
      expect(r.said.join("\n")).toContain("a merge cuts a release and updates nothing");

      await r.init(MERGE);
      expect([r.has("dev"), r.has("release"), existsSync(stageSpec)]).toEqual([true, false, true]);
      expect(r.ignore()).toContain(".chant/op-waves/*/");
      expect(r.ignore()).not.toContain(".chant/op-waves/plywood-*.spec.json");
    }, 120_000);

    it("writes no cut job under release.cut: false, and removes the one it wrote", async () => {
      const r = await repo(forge, RELEASE);
      expect(r.has("release")).toBe(true);
      await r.init(`${RELEASE}release: { cut: false }\n`);
      expect(r.has("release")).toBe(false);
      expect(r.has("promote")).toBe(true);
      expect(r.said.join("\n")).toContain("'plywood release cut' cuts a release");
    }, 60_000);
  });
}

it.each(["github", "forgejo", "gitlab"] as const)("tells the control repo after the first environment's promote on %s", async (forge) => {
  const r = await repo(forge, `${RELEASE}control: github.com/acme/control\n`);
  expect(await r.ci()).toBe(EXIT.done);
  expect(r.said.join("\n")).toContain("after the first environment's promote, tells");
  expect(r.read("promote")).toContain("control-dispatch:");
}, 60_000);

describe.each(["github", "forgejo", "gitlab"] as const)("a repository on %s whose workflows update on merge and whose plywood.yml leaves apply.when out", (forge) => {
  const change = [
    "delivery changes from merge to release: the committed workflows update dev on merge, and plywood.yml now updates each environment from a release",
    "a merge then cuts a release and updates nothing, and 'plywood promote --to dev --release <version>' updates dev",
    "apply.when is not set, and with promotion it is release; to keep updates on merge, set apply: { when: merge } in plywood.yml",
    "let the running waves finish before you merge the new workflows",
  ];
  /** The workflows a merge updates with, then plywood.yml without the key that wrote them. */
  const before = async () => {
    const r = await repo(forge, MERGE);
    writeFileSync(join(r.dir, "plywood.yml"), `forge: ${forge}\n${YML}`);
    r.said.length = 0;
    return r;
  };

  it("is told by config check, by ci --check, which finds the file stale, and by the ci that writes release delivery", async () => {
    const r = await before();
    const config = configCheck(r.dir);
    expect(config.ok).toBe(true);
    for (const line of ["apply.when   release (the default with promotion)", "the next 'plywood ci' changes how this repository delivers", ...change]) expect(config.lines.join("\n")).toContain(line);
    expect(config.envelope.delivery).toMatchObject({ from: "merge", to: "release" });

    expect(await r.ci("--check")).toBe(EXIT.failed);
    for (const line of change) expect(r.said.join("\n")).toContain(line);
    expect([r.has("dev"), r.has("release")]).toEqual([true, false]);

    r.said.length = 0;
    expect(await r.ci()).toBe(EXIT.done);
    for (const line of change) expect(r.said.join("\n")).toContain(line);
    expect([r.has("dev"), r.has("release")]).toEqual([false, true]);

    // Once written, nothing is left to say.
    r.said.length = 0;
    expect(await r.ci("--check")).toBe(EXIT.done);
    expect(await r.ci()).toBe(EXIT.done);
    expect(`${r.said.join("\n")}\n${configCheck(r.dir).lines.join("\n")}`).not.toContain("delivery changes");
  }, 60_000);

  it("keeps its workflows byte for byte with apply: { when: merge }", async () => {
    const r = await before();
    const files = () => readdirSync(join(r.dir, FILES[forge].dir), { withFileTypes: true }).filter((f) => f.isFile()).map((f) => [f.name, readFileSync(join(r.dir, FILES[forge].dir, f.name), "utf8")]).filter(([f]) => f !== "plywood.yml");
    const was = files();
    writeFileSync(join(r.dir, "plywood.yml"), `forge: ${forge}\n${MERGE}`);
    expect(await r.ci()).toBe(EXIT.done);
    expect(files()).toEqual(was);
    expect(r.said.join("\n")).not.toContain("delivery changes");
  }, 60_000);
});

it("says a change back to merge, and one from waves that update every stack", async () => {
  const r = await repo("github", YML);
  writeFileSync(join(r.dir, "plywood.yml"), `forge: github\n${MERGE}`);
  expect(configCheck(r.dir).lines.join("\n")).toContain("delivery changes from release to merge");
  const plain = await repo("github", "stacks:\n  shop/dev: { dir: . }\n  shop/prod: { dir: . }\n");
  expect(configCheck(plain.dir).lines.join("\n")).toContain("apply.when   merge (the default without promotion)");
  expect(configCheck(plain.dir).envelope).not.toHaveProperty("delivery");
  writeFileSync(join(plain.dir, "plywood.yml"), `forge: github\n${YML}`);
  expect(configCheck(plain.dir).lines.join("\n")).toContain("the committed workflows update the stacks on merge");
}, 60_000);

describe.each(["github", "forgejo", "gitlab"] as const)("plywood init with a control repo on %s", (forge) => {
  it.each([["release", RELEASE], ["merge", MERGE], ["merge with no promotion", "stacks:\n  shop/dev: { dir: . }\n  shop/prod: { dir: . }\n"]])("writes the files plywood ci writes, the dispatch among them: %s", async (_mode, yml) => {
    const r = await repo(forge, `${yml}control: github.com/acme/control\n`);
    const files = () => Object.fromEntries(readdirSync(r.dir, { recursive: true, encoding: "utf8" }).filter((f) => !f.startsWith(".git/") && statSync(join(r.dir, f)).isFile()).sort().map((f) => [f, readFileSync(join(r.dir, f), "utf8")]));
    const init = files();
    expect(Object.values(init).join("\n")).toContain("control-dispatch:");
    expect(await r.ci()).toBe(EXIT.done);
    expect(files()).toEqual(init);
  }, 60_000);
});

describe.each(["github", "forgejo", "gitlab"] as const)("the plywood/up status on %s", (forge) => {
  const all = (dir: string) => readdirSync(join(dir, FILES[forge].dir), { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith(FILES[forge].ext)).map((f) => readFileSync(join(dir, FILES[forge].dir, f.name), "utf8")).join("\n");

  it("is posted after each wave a merge runs, with and without promotion, and by no job of a release", async () => {
    const plain = all((await repo(forge, "stacks:\n  shop/dev: { dir: . }\n  shop/prod: { dir: . }\n")).dir);
    for (const k of [1, 2]) expect(plain).toMatch(new RegExp(`plywood run wave --op pulumi-up --wave ${k} --of 2 --apply-status plywood/up/shop --at \\S+ --forge ${forge}`));
    const merge = all((await repo(forge, MERGE)).dir);
    expect(merge).toMatch(/--op plywood-dev --wave 1 --of 1 --apply-status plywood\/up\/shop /);
    expect(all((await repo(forge, RELEASE)).dir)).not.toContain("--apply-status");
  }, 90_000);
});

describe.each(["github", "forgejo"] as const)("apply.resume and apply.point on %s", (forge) => {
  const PLAIN = "stacks:\n  shop/dev: { dir: . }\n  shop/prod: { dir: . }\n";
  const text = (dir: string, name: string) => readFileSync(join(dir, FILES[forge].dir, name), "utf8");

  it.each([["pulumi-up", PLAIN], ["plywood-dev", MERGE.replace(/apply:.*\n/, "")]])("write a scheduled job that starts an approved wave again, and take it away when the key goes: %s", async (name, yml) => {
    const r = await repo(forge, `${yml}apply: { when: merge, resume: 10 }\n`);
    const job = parseYAML(text(r.dir, `${name}-resume.yml`)) as { on: { schedule: Array<{ cron: string }> }; permissions?: Record<string, string>; jobs: { resume: { steps: Array<{ run?: string }> } } };
    expect(job.on.schedule).toEqual([{ cron: "*/10 * * * *" }]);
    if (forge === "github") expect(job.permissions).toEqual({ contents: "read", actions: "write" });
    expect(job.jobs.resume.steps.at(-1)!.run).toBe(`npx --no-install plywood run resume --op ${name}`);
    await r.init(`${yml}apply: { when: merge }\n`);
    expect(existsSync(join(r.dir, FILES[forge].dir, `${name}-resume.yml`))).toBe(false);
  }, 90_000);

  it("have every wave's gate ask the point, in the spec read at base", async () => {
    const r = await repo(forge, `${PLAIN}apply: { when: merge, point: prod-apply }\n`);
    const file = JSON.parse(readFileSync(join(r.dir, ".chant/op-waves/pulumi-up.spec.json"), "utf8")) as { waves: { point?: string } };
    expect(file.waves.point).toBe("prod-apply");
    expect(existsSync(join(r.dir, FILES[forge].dir, "pulumi-up-resume.yml"))).toBe(false);
  }, 60_000);
});

it.each(["github", "forgejo"] as const)("writes comment_allow into the jobs that answer the comment, with the team token as a secret, on %s", async (forge) => {
  const jobsOf = (r: { dir: string }, name: string) => (parseYAML(readFileSync(join(r.dir, FILES[forge].dir, name), "utf8")) as { jobs: Record<string, { steps: Array<{ id?: string; env?: Record<string, string> }> }> }).jobs;
  const r = await repo(forge, `${MERGE}agent: { comment: true }\ncomment_allow: { preview: [alice, "team:acme/platform"], agent: [alice] }\n`);
  expect(await r.ci()).toBe(EXIT.done);
  const decide = jobsOf(r, "plywood.yml")["comment-preview-start"]!.steps.find((s) => s.id === "decide")!;
  expect(JSON.parse(decide.env!["CHANT_COMMENT_ALLOW"]!)).toEqual({ plan: ["alice", "team:acme/platform"] });
  expect(decide.env!["CHANT_COMMENT_ALLOW_TOKEN"]).toBe("${{ secrets.PLYWOOD_TEAM_TOKEN }}");
  const agent = readFileSync(join(r.dir, FILES[forge].dir, "shop-plywood-agent.yml"), "utf8");
  expect(agent).toMatch(/CHANT_COMMENT_ALLOW: '\{"agent":\["alice"\]\}'/);
  expect(agent).not.toContain("PLYWOOD_TEAM_TOKEN");
}, 60_000);

it("gives GitLab's note poll the preview list, and the team token to no other job", async () => {
  const r = await repo("gitlab", `${MERGE}comment_allow: { preview: [alice, "team:acme/platform"] }\n`);
  expect(await r.ci()).toBe(EXIT.done);
  const text = r.pr();
  const jobs = parseYAML(text) as Record<string, { script?: string[] }>;
  const poll = jobs["note-commands"]!.script!.find((l) => l.includes("pr-notes"))!;
  expect(poll).toContain(`CHANT_COMMENT_ALLOW='{"plan":["alice","team:acme/platform"]}'`);
  expect(poll).toContain('CHANT_COMMENT_ALLOW_TOKEN="$PLYWOOD_TEAM_TOKEN"');
  expect(text.split("PLYWOOD_TEAM_TOKEN")).toHaveLength(2);
}, 60_000);

it.each(["github", "forgejo", "gitlab"] as const)("on %s, risk.questions gives a promote held on risk the read of the review, on GitHub as pull-requests: read, and nothing more", async (forge) => {
  const text = (questions: string) => `${RELEASE}recheck: { schedule: "0 * * * *" }\nrisk: { approve_above: 0.5${questions} }\n`;
  const asks = await repo(forge, text(", questions: [{ id: data, text: Does it lose data?, weight: 1 }]"));
  const plain = await repo(forge, text(""));
  type Job = { permissions?: Record<string, string>; variables?: Record<string, string> };
  const jobsOf = (yaml: string) => Object.entries(((d) => d.jobs ?? d)(parseYAML(yaml) as Record<string, any>) as Record<string, Job>).filter(([name]) => /^(promote|recheck)-/.test(name));
  expect(jobsOf(asks.read("promote")).length).toBeGreaterThan(1);
  if (forge === "gitlab") {
    // A GitLab job token reads no notes; the jobs read with CHANT_FORGE_TOKEN, a CI/CD variable every job has.
    expect(asks.read("promote")).toBe(plain.read("promote"));
    return;
  }
  // The step that promotes is handed the job's own token, and Forgejo's takes no permission list.
  const steps = (yaml: string) => jobsOf(yaml).map(([, job]) => (job as { steps: Array<{ env?: Record<string, string>; run?: string }> }).steps.filter((s) => s.run?.includes("components promote")).every((s) => s.env?.GITHUB_TOKEN === "${{ github.token }}"));
  expect(steps(asks.read("promote"))).not.toContain(false);
  if (forge === "forgejo") {
    for (const [name, job] of jobsOf(asks.read("promote"))) expect(job.permissions, name).toBeUndefined();
    return;
  }
  for (const [name, job] of jobsOf(plain.read("promote"))) expect(job.permissions?.["pull-requests"], name).toBeUndefined();
  for (const [name, job] of jobsOf(asks.read("promote"))) {
    expect(job.permissions?.["pull-requests"], name).toBe("read");
    expect(job.permissions?.actions, name).toBeUndefined();
  }
}, 60_000);

it.each([["release", RELEASE], ["merge", MERGE]])("runs the note poll and no other job in the poll's own schedule on GitLab, with apply.when: %s", async (_when, yml) => {
  const r = await repo("gitlab", `${yml}recheck: { schedule: "*/15 * * * *" }\ncontrol: github.com/acme/control\nreview_stacks: { template: shop/dev, ttl: 72h }\n`);
  expect(await r.ci()).toBe(EXIT.done);
  const scheduled = [FILES.gitlab.pr, ...readdirSync(r.dir).filter((f) => f.endsWith(".gitlab-ci.yml"))].flatMap((f) =>
    Object.entries(parseYAML(readFileSync(join(r.dir, f), "utf8")) as Record<string, { rules?: Array<{ if?: string }> }>)
      .filter(([name]) => name !== "workflow")
      .flatMap(([name, job]) => (Array.isArray(job?.rules) ? job.rules : []).filter((rule) => rule.if?.includes("schedule")).map((rule) => ({ name, if: rule.if! }))),
  );
  // A rule that asks for a variable of its own schedule matches in that schedule alone.
  const others = scheduled.filter((s) => s.name !== "note-commands" && !/\$CHANT_(PLAN_NOTES|APPROVAL_STATUS) == "1"/.test(s.if));
  expect(others.map((s) => s.name).sort()).toEqual(expect.arrayContaining(["shop-env-sweep"]));
  expect(others.length).toBeGreaterThan(1);
  for (const s of others) expect(s.if, s.name).toMatch(/\$CHANT_NOTE_COMMANDS (!= "1"|== null)/);
  expect(scheduled.filter((s) => s.if.includes('$CHANT_NOTE_COMMANDS == "1"')).map((s) => s.name)).toEqual(["note-commands"]);
}, 60_000);

it("refuses a comment_allow list no job reads", () => {
  expect(errors("forge: gitlab\ncomment_allow: { preview: [alice] }\n")).toEqual([]);
  expect(errors("forge: gitlab\nagent: { comment: true }\ncomment_allow: { agent: [alice] }\n")).toEqual([]);
  expect(errors("comment_allow: { up: [alice], default: [alice] }\n")).toHaveLength(2);
  expect(errors("comment_allow: { agent: [alice] }\n").join("\n")).toContain("agent.comment: true");
  expect(errors("comment_allow: { preview: ['team:acme'] }\n").join("\n")).toMatch(/comment_allow\.preview \[0\] .*not a team/);
});

it("hands approvals.involved to the waves on a merge and to every stage under promotion, and refuses it with no rules to count for", async () => {
  const INVOLVED = "approval_rules: { '*': { count: 1 } }\napprovals: { involved: { agents: [acme-bot], exclude: true } }\n";
  const involved = { agents: ["acme-bot"], exclude: true };
  const plain = await repo("github", `stacks:\n  shop/dev: { dir: . }\n  shop/prod: { dir: . }\n${INVOLVED}`);
  const spec = (JSON.parse(readFileSync(join(plain.dir, ".chant/op-waves/pulumi-up.spec.json"), "utf8")) as { waves: { approvals: object } }).waves;
  expect(spec.approvals).toMatchObject({ quorum: [{ count: 1, notAuthor: true }], involved });
  expect((await repo("github", `${RELEASE}${INVOLVED}`)).spec().defaults?.approvals).toMatchObject({ involved });
  expect(errors("approvals: { involved: { exclude: true } }\n").join("\n")).toContain("plywood.yml sets none");
  expect(errors(`approval_rules: { '*': {} }\napprovals: { involved: { exclude: sure } }\n`).join("\n")).toContain("exclude must be true or false");
}, 60_000);

it("refuses apply.resume and apply.point outside a merge's waves, out of range, and a point beside approval", () => {
  expect(errors(`${RELEASE.replace("when: release", "when: release, resume: 10, point: a")}`).join("\n")).toMatch(/apply\.resume is for the waves a merge runs.*\n.*apply\.point is for the waves/);
  expect(errors("apply: { when: merge, resume: 2 }\n").join("\n")).toContain("from 5 to 60");
  expect(errors("apply: { when: merge, point: Prod }\n").join("\n")).toContain("names a decision point");
  expect(errors("approval: ledger\napply: { when: merge, point: prod }\n").join("\n")).toContain("drop approval");
});

describe("the scopes a release cut reads the commit's checks with on GitHub", () => {
  type Jobs = Record<string, { permissions?: Record<string, string> }>;
  const doc = (text: string) => parseYAML(text) as { permissions?: Record<string, string>; jobs: Jobs };
  /** The jobs of a workflow by name, with the permissions each one runs under. */
  const scopes = (text: string) => Object.fromEntries(Object.entries(doc(text).jobs).map(([name, job]) => [name, job.permissions ?? doc(text).permissions]));

  it("are on the merge's wave jobs, read only, beside what the waves had", async () => {
    // What the cut's own job holds is what the cut needs.
    const cut = scopes((await repo("github", RELEASE)).read("release"))["release-cut"]!;
    expect(cut).toEqual({ contents: "write", actions: "read", checks: "read", statuses: "read" });
    const merge = scopes((await repo("github", MERGE)).read("dev"));
    expect(merge["wave-1-dev"]).toEqual({ ...cut, "pull-requests": "read" });
    // The other job of the merge keeps the scopes it had.
    expect(merge["stale-notes"]).toEqual({ contents: "read", "pull-requests": "write", statuses: "write" });
    // The status job runs none of the change's code and holds nothing else.
    expect(merge["apply-status-1"]).toEqual({ contents: "read", statuses: "write" });
  }, 60_000);

  it("stay off a merge that cuts no release", async () => {
    const r = await repo("github", `${MERGE}release: { cut: false }\n`);
    expect(scopes(r.read("dev"))["wave-1-dev"]).toEqual({ contents: "write", "pull-requests": "read" });
  }, 60_000);

  it("are asked for on GitHub alone: Forgejo's jobs take no permissions", async () => {
    expect(scopes((await repo("forgejo", MERGE)).read("dev"))["wave-1-dev"]).toBeUndefined();
  }, 60_000);
});

it("keeps the first stage's workflow when an environment is named release", async () => {
  const stacks = "stacks:\n  shop/release: { dir: . }\n  shop/prod: { dir: . }\npromotion: [release, prod]\n";
  const r = await repo("github", `${stacks}apply: { when: merge }\n`, ["release", "prod"]);
  expect(r.read("release")).toContain("run wave");
  await r.init(`${stacks}apply: { when: release }\n`);
  expect(r.read("release")).toContain("release cut");
}, 60_000);

describe("the commands", () => {
  const at = (yml: string) => {
    const cwd = mkdtempSync(join(tmpdir(), "plywood-release-cli-"));
    writeFileSync(join(cwd, "plywood.yml"), yml);
    const text: string[] = [];
    const io: StageIo = { cwd, env: {}, out: (s) => text.push(s), err: (s) => text.push(s) };
    return { io, text };
  };
  const chant = (code: number) => {
    const calls: string[][] = [];
    setChantProductForTests({ assertProductWords: (w: unknown) => w, productPipelineJobs: () => ({}), approveLine: () => "", ...CHANT_DEFAULTS, runChantInProcess: async (argv: string[]) => (calls.push(argv), code) } as unknown as ChantProduct);
    return calls;
  };

  it("promotes into the first environment, and says how each stop is cleared", async () => {
    const calls = chant(EXIT.waiting);
    const waits = at(RELEASE);
    expect(await promoteRelease(["--to", "dev", "--release", "0.1.0"], false, EXIT, waits.io)).toBe(EXIT.waiting);
    expect(calls).toEqual([["components", "promote", "--to", "dev", "--release", "0.1.0"]]);
    expect(waits.text.join("\n")).toContain("approve line printed above");
    chant(EXIT.moved);
    const moved = at(RELEASE);
    expect(await promoteRelease(["--to", "prod"], false, EXIT, moved.io)).toBe(EXIT.moved);
    expect(moved.text.join("\n")).toContain("run this command again");
    expect(moved.text.join("\n")).not.toContain("approve up");
  });

  it("points /plywood up at the promote", async () => {
    chant(0);
    const r = at(RELEASE);
    expect(await up(["--pr", "7", "--base", "abc"], false, EXIT, r.io)).toBe(EXIT.failed);
    expect(r.text.join("\n")).toContain("plywood promote --to <env>");
  });
});
