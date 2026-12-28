import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { CHANT_DEFAULTS, productPipelineJobs } from "./chant-defaults";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { productWavesSpec } from "@intentius/chant/ci-product";
import { parseYAML } from "@intentius/chant/yaml";
import { setChantProductForTests, type ChantProduct, type ProductPipelineOptions } from "../src/chant-product";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { CHANT_PIN, initLines, parseInitArgs, PULUMI_LEXICON_PIN, runInit, type InitIo, type InitOptions } from "../src/init";
import { bucketTarget, setBucketCheckForTests, type BucketReport } from "../src/init/backend";
import { detect, environmentOf, forgeOfRemote, stackNames } from "../src/init/detect";
import { jobBlocks, keepOwnJobs, OWN_JOBS_LINE } from "@intentius/chant/ci-own-jobs";
import { writeWorkflow } from "../src/init/workflow";
import { componentsFile, plywoodYml, wavesOf, wavesSpec, workspaceDeclaration } from "../src/init/render";
import { template } from "../src/templates";
import { PRODUCT_WORDS } from "../src/words";
import { setupPrompt } from "../../../site/src/prompts";
import { workflowPlan } from "../src/stages";
import { unwrapWavesSpec } from "../src/waves-workflow";
import { imageFor, imageReference } from "../src/images";
import { publishedImage } from "./published-image";
import { fakeOf } from "./fake-of";
import type { BucketCheckModule, BucketTarget } from "@intentius/chant/product/api";

/** The repository the fake chant's relative paths resolve against, as process.cwd() does for the real one. */
let fakeRoot = "";

/**
 * A fake chant: its op-waves generator writes one waves workflow naming the
 * spec. The jobs and the pull request workflow are chant's own.
 */
function fakeChant(code = 0) {
  const calls: Array<{ argv: string[] }> = [];
  const pipelines: ProductPipelineOptions[] = [];
  const api: ChantProduct = fakeOf<ChantProduct>({
    assertProductWords: (w) => w as never,
    productPipelineJobs: (forge, env, options) => {
      pipelines.push(options);
      return productPipelineJobs(forge, env, options);
    },
    approveLine: () => "",
    ...CHANT_DEFAULTS,
    runChantInProcess: async (argv) => {
      calls.push({ argv });
      const out = argv.indexOf("--output");
      if (code === 0 && argv[0] === "run") {
        const spec = argv[argv.indexOf("--spec") + 1]!;
        const file = join(fakeRoot, argv[out + 1]!, "pulumi-up-waves.yml");
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `# chant run --generate --spec ${spec}\njobs: {}\n`);
        return code;
      }
      return code;
    },
    productWavesSpec,
  });
  return { api, calls, pipelines };
}

function io(cwd: string, env: NodeJS.ProcessEnv = {}): InitIo & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, cwd, env, out: (s) => stdout.push(s), err: (s) => stderr.push(s) };
}

/** Updates on merge, chosen by name: the files each stack's wave is read from. */
const OPTS: InitOptions = { preset: "merge", env: "production", bucketCheck: true, dryRun: false, yes: true };
/** What `plywood init --yes` runs with. */
const DEFAULTS: InitOptions = { bucketCheck: false, dryRun: false, yes: true };

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

/** A repository with `remote` as origin and `files`. */
function repo(remote: string | undefined, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "plywood-init-"));
  mkdirSync(join(root, ".git", "refs", "remotes", "origin"), { recursive: true });
  writeFileSync(join(root, ".git", "config"), remote ? `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n` : "[core]\n");
  writeFileSync(join(root, ".git", "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/main\n");
  write(root, files);
  fakeRoot = root;
  return root;
}

/** One project with three stacks. */
const ONE_PROJECT = {
  "infra/Pulumi.yaml": "name: shop\nruntime: nodejs\n",
  "infra/Pulumi.dev.yaml": "config: {}\n",
  "infra/Pulumi.staging.yaml": "config: {}\n",
  "infra/Pulumi.prod.yaml": "config: {}\n",
};

/** Two projects, one with a stackConfigDir. */
const TWO_PROJECTS = {
  "network/Pulumi.yaml": "name: network\nruntime: go\n",
  "network/Pulumi.dev.yaml": "",
  "network/Pulumi.prod.yaml": "",
  "app/Pulumi.yaml": "name: app\nruntime: python\nstackConfigDir: stacks\n",
  "app/stacks/Pulumi.dev.yaml": "",
  "app/stacks/Pulumi.prod.yaml": "",
  "node_modules/dep/Pulumi.yaml": "name: ignored\nruntime: nodejs\n",
};

afterEach(() => {
  setChantProductForTests("reset");
  setBucketCheckForTests("reset");
});

describe("detection", () => {
  it("finds each Pulumi.yaml and its stacks, dev before staging before prod, and skips node_modules", () => {
    const root = repo("https://github.com/acme/shop.git", { ...ONE_PROJECT, ...TWO_PROJECTS });
    const d = detect(root);
    expect(d.projects.map((p) => [p.name, p.dir, p.stacks])).toEqual([
      ["app", "app", ["dev", "prod"]],
      ["shop", "infra", ["dev", "staging", "prod"]],
      ["network", "network", ["dev", "prod"]],
    ]);
    expect(d.stacks.map((s) => s.key)).toEqual(["app/dev", "network/dev", "shop/dev", "shop/staging", "app/prod", "network/prod", "shop/prod"]);
    expect(d.defaultBranch).toBe("main");
  });

  it("reads the forge from the origin remote", () => {
    expect(forgeOfRemote("git@github.com:acme/shop.git")?.kind).toBe("github");
    expect(forgeOfRemote("https://gitlab.com/acme/shop.git")).toEqual({ kind: "gitlab", because: "origin is on gitlab.com" });
    expect(forgeOfRemote("ssh://git@gitlab.acme.internal:2222/acme/shop.git")).toMatchObject({ kind: "gitlab", url: "https://gitlab.acme.internal" });
    expect(forgeOfRemote("https://codeberg.org/acme/shop.git")?.kind).toBe("forgejo");
    expect(forgeOfRemote("http://forgejo.localhost:3000/acme/shop.git")).toMatchObject({ kind: "forgejo", url: "http://forgejo.localhost:3000" });
    expect(forgeOfRemote("https://git.example.com/acme/shop.git")).toBeUndefined();
  });

  it("names a stack's environment from its first segment", () => {
    expect(environmentOf("prod-east")).toBe("prod");
    expect(environmentOf("dev")).toBe("dev");
    expect(environmentOf("blue")).toBe("blue");
    const dir = mkdtempSync(join(tmpdir(), "plywood-stacks-"));
    write(dir, { "Pulumi.prod.yaml": "", "Pulumi.dev.yaml": "", "Pulumi.blue.yaml": "", "Pulumi.yaml": "" });
    expect(stackNames(dir)).toEqual(["dev", "blue", "prod"]);
  });

  it("names a pulumi/actions workflow and a pre-commit config", () => {
    const root = repo("git@github.com:acme/shop.git", {
      ...ONE_PROJECT,
      ".github/workflows/pulumi.yml": "jobs:\n  up:\n    steps:\n      - uses: pulumi/actions@v6\n",
      ".github/workflows/lint.yml": "jobs:\n  lint:\n    steps:\n      - run: npm run lint\n",
      ".pre-commit-config.yaml": "repos: []\n",
    });
    const d = detect(root);
    expect(d.pulumiActions).toEqual([".github/workflows/pulumi.yml"]);
    expect(d.preCommit).toBe(".pre-commit-config.yaml");
  });
});

const TOKEN = { GITHUB_TOKEN: "${{ github.token }}" };

describe("the pins init writes", () => {
  // Lexicons are released on their own versions, so the pulumi lexicon's pin is its own, not chant's.
  it("pins the pulumi lexicon at plywood's own dependency on it, which is the installed release", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(PULUMI_LEXICON_PIN).toBe(pkg.dependencies["@intentius/chant-lexicon-pulumi"]);
    expect(CHANT_PIN).toBe(pkg.dependencies["@intentius/chant"]);
    const installed = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "..", "node_modules", "@intentius", "chant-lexicon-pulumi", "package.json"), "utf8")) as { version: string };
    expect(installed.version).toBe(PULUMI_LEXICON_PIN);
  });
});

describe("golden files", () => {
  it("--preset merge on one project with three stacks: a plywood.yml that says so, a wave per environment, a component per stack", async () => {
    const chant = fakeChant();
    setChantProductForTests(chant.api);
    const root = repo("git@github.com:acme/shop.git", ONE_PROJECT);
    const r = await runInit(OPTS, EXIT, io(root));
    expect(r.ok).toBe(true);
    expect(r.waves).toEqual([
      { name: "dev", stacks: ["shop/dev"] },
      { name: "staging", stacks: ["shop/staging"] },
      { name: "prod", stacks: ["shop/prod"] },
    ]);
    expect(readFileSync(join(root, "plywood.yml"), "utf8")).toBe(plywoodYml({ apply: { when: "merge" }, replan_job: "replan" }));
    expect(checkConfig(parseConfig(readFileSync(join(root, "plywood.yml"), "utf8"))).filter((p) => p.severity === "error")).toEqual([]);
    // plywood#22: the file carries the waves jobs' install lines for chant's generator beside the spec.
    const file = JSON.parse(readFileSync(join(root, ".chant/op-waves/pulumi-up.spec.json"), "utf8"));
    expect(Object.keys(file)).toEqual(["waves", "options"]);
    expect(file.options.beforeScript.length).toBeGreaterThan(0);
    expect(file.options.image).toBe(publishedImage("pulumi"));
    expect(unwrapWavesSpec(file)).toEqual({
      name: "pulumi-up",
      op: "pulumi-up",
      gate: "up",
      gateName: "wave-{k}",
      branches: ["main"],
      step: { kind: "pulumi-up" },
      // approvals.preview is on unless plywood.yml says `preview: false` (plywood#56), with the wave token it needs.
      approvals: { preview: true },
      // No approval: each wave waits for one of its own plan on the ledger.
      waves: [
        { name: "dev", gate: "on-destructive", runs: [{ target: "shop/dev", input: { dir: "infra", stack: "dev", member: "shop" } }], variables: TOKEN },
        { name: "staging", gate: "on-destructive", runs: [{ target: "shop/staging", input: { dir: "infra", stack: "staging", member: "shop" } }], variables: TOKEN },
        { name: "prod", gate: "on-destructive", runs: [{ target: "shop/prod", input: { dir: "infra", stack: "prod", member: "shop" } }], variables: TOKEN },
      ],
    });
    expect(JSON.parse(readFileSync(join(root, "chant.workspace.json"), "utf8"))).toEqual({
      name: expect.any(String),
      schema: 1,
      members: [{ name: "shop", dir: "infra", kind: "pulumi" }],
      pins: [{ package: "@intentius/chant-lexicon-pulumi", version: "0.125.1" }],
      ci: { workflow: "trunk-curated+apply-on-merge", locks: "apply" },
    });
    const components = readFileSync(join(root, "plywood.component.ts"), "utf8");
    expect(components).toContain('export const shop_dev = {"name":"shop-dev","dependsOn":[],"deploy":[{"phase":"up","steps":[{"kind":"pulumi-up","dir":"infra","stack":"dev","member":"shop"}]}]};');
    expect(components.split("\n").filter((l) => l.startsWith("export const"))).toHaveLength(3);
    expect(readFileSync(join(root, "chant.config.ts"), "utf8")).toContain('lexicons: ["pulumi"]');
    // plywood#22: the Op the spec names, written before chant's waves generator runs, a preview per stack in wave order.
    expect(r.files.find((f) => f.file === "ops/pulumi-up.op.ts")?.status).toBe("written");
    const op = readFileSync(join(root, "ops/pulumi-up.op.ts"), "utf8");
    expect(op).toContain('name: "pulumi-up",');
    expect(op).toContain('phase("dev", [pulumiPreviewStep("shop", { dir: "infra", stack: "dev", id: "dev-shop-dev" })]),');
    expect(op.indexOf('phase("staging"')).toBeLessThan(op.indexOf('phase("prod"'));
  });

  it("preview: false in plywood.yml leaves approvals.preview and the wave token out (plywood#56)", async () => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/shop.git", { ...ONE_PROJECT, "plywood.yml": "preview: false\n" });
    const r = await runInit(OPTS, EXIT, io(root));
    expect(r.ok).toBe(true);
    const spec = unwrapWavesSpec(JSON.parse(readFileSync(join(root, ".chant/op-waves/pulumi-up.spec.json"), "utf8"))) as { approvals?: object; waves: Array<{ variables?: object }> };
    expect(spec.approvals).toBeUndefined();
    expect(spec.waves.map((w) => w.variables)).toEqual([undefined, undefined, undefined]);
  });

  it("two projects: a member each, and their stacks share a wave per environment", async () => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/estate.git", TWO_PROJECTS);
    const r = await runInit(OPTS, EXIT, io(root));
    expect(r.waves).toEqual([
      { name: "dev", stacks: ["app/dev", "network/dev"] },
      { name: "prod", stacks: ["app/prod", "network/prod"] },
    ]);
    const decl = JSON.parse(readFileSync(join(root, "chant.workspace.json"), "utf8"));
    expect(decl.members).toEqual([
      { name: "app", dir: "app", kind: "pulumi" },
      { name: "network", dir: "network", kind: "pulumi" },
    ]);
  });

  it("writes the pipeline for the forge origin names", async () => {
    for (const [remote, file, forge] of [
      ["git@github.com:acme/shop.git", ".github/workflows/plywood.yml", "github"],
      ["https://gitlab.com/acme/shop.git", ".gitlab/plywood.yml", "gitlab"],
      ["https://codeberg.org/acme/shop.git", ".forgejo/workflows/plywood.yml", "forgejo"],
    ] as const) {
      const chant = fakeChant();
      setChantProductForTests(chant.api);
      const root = repo(remote, ONE_PROJECT);
      const r = await runInit(OPTS, EXIT, io(root));
      expect(r.forge.kind).toBe(forge);
      expect(r.files.find((f) => f.file === file)?.status).toBe("written");
      // The pipeline is chant's generator output: plywood holds no job YAML.
      expect(readFileSync(join(root, file), "utf8")).toContain("npx --no-install plywood preview --output .chant/pr --no-status --env production");
      expect(chant.calls.map((c) => c.argv[0])).not.toContain("build");
      expect(chant.pipelines[0]!.waves).toMatchObject({ name: "pulumi-up" });
    }
  });

  it.each<[string, string, string | undefined, object]>([
    ["the pull request's approval under apply.approval: pull-request, as before the key", "apply: { when: merge, approval: pull-request }\n", "pull-request", { pullRequest: { gate: "up" }, preview: true }],
    ["the approval plywood.yml names under per-wave", "approval: sealed\n", "sealed", { preview: true }],
    ["the pull request's approval where approval is named too", "approval: ledger\napply: { approval: pull-request }\n", "pull-request", { pullRequest: { gate: "up" }, preview: true }],
  ])("gives each wave %s", async (_what, yml, approval, approvals) => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/shop.git", ONE_PROJECT);
    writeFileSync(join(root, "plywood.yml"), yml);
    expect((await runInit(OPTS, EXIT, io(root))).ok).toBe(true);
    const spec = unwrapWavesSpec(JSON.parse(readFileSync(join(root, ".chant/op-waves/pulumi-up.spec.json"), "utf8"))) as { waves: Array<{ approval?: string }>; approvals?: unknown };
    expect(spec.waves.map((w) => w.approval)).toEqual([approval, approval, approval]);
    expect(spec.approvals).toEqual(approvals);
  });

  it("refuses a written locks.when: preview on GitLab and writes nothing, and takes the default there", async () => {
    setChantProductForTests(fakeChant().api);
    const written = repo("https://gitlab.com/acme/shop.git", ONE_PROJECT);
    writeFileSync(join(written, "plywood.yml"), "locks: { when: preview }\n");
    const refused = await runInit(OPTS, EXIT, io(written));
    expect(refused.ok).toBe(false);
    expect(refused.notes.join("\n")).toContain("plywood.yml: locks.when is preview and the forge is GitLab");
    for (const f of [".gitlab-ci.yml", ".gitlab/plywood.yml"]) expect(existsSync(join(written, f)), f).toBe(false);
    const unset = await runInit(OPTS, EXIT, io(repo("https://gitlab.com/acme/shop.git", ONE_PROJECT)));
    expect(unset.ok).toBe(true);
  });

  it("writes the forge and a self-hosted URL only when the remote does not settle them", async () => {
    setChantProductForTests(fakeChant().api);
    const hosted = repo("ssh://git@gitlab.acme.internal/acme/shop.git", ONE_PROJECT);
    await runInit(OPTS, EXIT, io(hosted));
    expect(readFileSync(join(hosted, "plywood.yml"), "utf8")).toContain("forge: gitlab\nforge_url: https://gitlab.acme.internal");
    const unknown = repo("https://git.example.com/acme/shop.git", ONE_PROJECT);
    const r = await runInit(OPTS, EXIT, io(unknown));
    expect(r.forge.kind).toBe("github");
    expect(readFileSync(join(unknown, "plywood.yml"), "utf8")).toContain("forge: github");
  });

  it("writes a preset's keys, the gate flag and a backend only the environment names", async () => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/shop.git", ONE_PROJECT);
    await runInit({ ...OPTS, preset: "before-merge", gate: "always", bucketCheck: false }, EXIT, io(root, { PULUMI_BACKEND_URL: "file:///tmp/state" }));
    const yml = readFileSync(join(root, "plywood.yml"), "utf8");
    expect(yml).toContain("apply:\n  when: pull-request");
    expect(yml).toContain("gate: always");
    expect(yml).toContain("backend: file:///tmp/state");
    const spec = unwrapWavesSpec(JSON.parse(readFileSync(join(root, ".chant/op-waves/pulumi-up.spec.json"), "utf8"))) as { waves: Array<{ gate: string }> };
    expect(spec.waves.every((w: { gate: string }) => w.gate === "always")).toBe(true);
  });
});

describe("a new repository's delivery (plywood#192)", () => {
  /** init on the installed chant, whose generators resolve the repository they run in. */
  async function init(files: Record<string, string>, opts: Partial<InitOptions> = {}, remote = "git@github.com:acme/shop.git") {
    setChantProductForTests("reset");
    const root = repo(remote, files);
    const out = io(root);
    const was = process.cwd();
    process.chdir(root);
    const r = await runInit({ ...DEFAULTS, ...opts }, EXIT, out).finally(() => process.chdir(was));
    const yml = existsSync(join(root, "plywood.yml")) ? readFileSync(join(root, "plywood.yml"), "utf8") : undefined;
    return { root, r, yml, doc: yml === undefined ? undefined : parseConfig(yml).doc, notes: r.notes.join("\n"), has: (f: string) => existsSync(join(root, f)) };
  }

  it.each([
    ["github", "git@github.com:acme/shop.git", ".github/workflows/", ".yml"],
    ["forgejo", "https://codeberg.org/acme/shop.git", ".forgejo/workflows/", ".yml"],
    ["gitlab", "https://gitlab.com/acme/shop.git", "", ".gitlab-ci.yml"],
  ])("is by release on %s: init writes the order it read, the release and promote workflows, and no wave on merge", async (forge, remote, dir, ext) => {
    const { root, r, yml, notes, has } = await init(ONE_PROJECT, {}, remote);
    expect(r.ok, notes).toBe(true);
    expect(yml).toBe(plywoodYml({ apply: { when: "release" }, promotion: ["dev", "staging", "prod"], ...(forge === "gitlab" ? {} : { replan_job: "replan" }) }));
    expect(notes).toContain("promotion is dev, staging, prod, the order init read from the stacks' names");
    expect([has(`${dir}plywood-release${ext}`), has(`${dir}plywood-promote${ext}`), has(`${dir}plywood-dev${ext}`), has(`${dir}pulumi-up${ext}`)]).toEqual([true, true, false, false]);
    expect(readFileSync(join(root, `${dir}plywood-promote${ext}`), "utf8")).toContain("promote-dev:");
    // A second run keeps every file.
    const was = process.cwd();
    process.chdir(root);
    const again = await runInit(DEFAULTS, EXIT, io(root)).finally(() => process.chdir(was));
    expect(again.files.filter((f) => f.status === "written")).toEqual([]);
  }, 60_000);

  it("takes each region as an environment where a project has two stacks of one, and gates every wave under approve-all", async () => {
    const { yml, doc } = await init({ ...ONE_PROJECT, "infra/Pulumi.prod.yaml": "", "infra/Pulumi.prod-us.yaml": "", "infra/Pulumi.prod-eu.yaml": "" }, { preset: "approve-all" });
    expect(doc?.promotion, yml).toEqual(["dev", "staging", "prod", "prod-eu", "prod-us"]);
    expect(doc).toMatchObject({ apply: { when: "release" }, gate: "always" });
  }, 60_000);

  it.each<[string, Record<string, string>, string]>([
    ["one environment", { "Pulumi.yaml": "name: shop\nruntime: yaml\n", "Pulumi.prod.yaml": "" }, "prod is the only environment, and a release moves through at least two"],
    ["a name with no place in the order", { "Pulumi.yaml": "name: shop\nruntime: yaml\n", "Pulumi.dev.yaml": "", "Pulumi.blue.yaml": "" }, "the name blue does not say which environment comes first"],
    ["a project with no stack in an environment", { ...TWO_PROJECTS, "app/stacks/Pulumi.qa.yaml": "" }, "a merge updates the stacks"],
  ])("stays on merge with %s, and says why", async (_case, files, why) => {
    const { r, yml, notes, has } = await init(files);
    expect(r.ok, notes).toBe(true);
    expect(yml).toBe(plywoodYml({ replan_job: "replan" }));
    expect(notes).toContain(why);
    expect(notes).toContain("list the environments in order under promotion");
    expect(has(".github/workflows/pulumi-up.yml")).toBe(true);
    // Asked for by name, a release has to have its environments.
    const asked = await init(files, { preset: "release" });
    expect([asked.r.ok, asked.yml]).toEqual([false, undefined]);
    expect(asked.notes).toContain("--preset release:");
  }, 60_000);

  it.each([["merge", "merge", true], ["before-merge", "pull-request", false]] as const)("is the one --preset %s names", async (preset, when, waves) => {
    const { r, yml, has } = await init(ONE_PROJECT, { preset });
    expect(r.ok).toBe(true);
    expect(yml).toBe(plywoodYml({ apply: { when }, replan_job: "replan" }));
    expect([has(".github/workflows/pulumi-up.yml"), has(".github/workflows/plywood-release.yml")]).toEqual([waves, false]);
  }, 60_000);

  it("refuses an --env other than the first environment, before it writes a file", async () => {
    const { r, yml, notes } = await init(ONE_PROJECT, { env: "production" });
    expect([r.ok, yml]).toEqual([false, undefined]);
    expect(notes).toContain("--env production: updates come from a release, and the pull request jobs plan in dev");
  });

  it("keeps the delivery an import reads", async () => {
    const step = (branch: string, on: string) => `on:\n  ${on}\njobs:\n  up:\n    steps:\n${["dev", "prod"].map((s) => `      - uses: pulumi/actions@v6\n        with: { command: up, stack-name: ${s}, work-dir: infra }\n`).join("")}`.replace("BRANCH", branch);
    const files = (text: string) => ({ "infra/Pulumi.yaml": "name: shop\nruntime: yaml\n", "infra/Pulumi.dev.yaml": "", "infra/Pulumi.prod.yaml": "", ".github/workflows/up.yml": text });
    const from = { from: { source: "pulumi-actions" as const, files: [] } };
    const before = await init(files(step("", "pull_request: {}")), from);
    expect(before.doc?.apply).toEqual({ when: "pull-request" });
    expect(before.doc).not.toHaveProperty("promotion");
    const main = await init(files(step("main", "push: { branches: [BRANCH] }")), from);
    expect(main.doc).toMatchObject({ apply: { when: "release" }, promotion: ["dev", "prod"], branches: { main: ["shop/dev", "shop/prod"] } });
    const other = await init(files(step("live", "push: { branches: [BRANCH] }")), from);
    expect(other.doc).not.toHaveProperty("promotion");
    expect(other.notes).toContain("the imported settings have stacks that update from live, and a release is cut from main");
  }, 60_000);
});

describe("a second run", () => {
  it("is a no-op and keeps the team's own job", async () => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/shop.git", ONE_PROJECT);
    await runInit(OPTS, EXIT, io(root));
    const wf = join(root, ".github/workflows/plywood.yml");
    const own = "  smoke:\n    runs-on: ubuntu-latest\n    # our own check\n    steps:\n      - run: ./scripts/smoke.sh\n";
    writeFileSync(wf, readFileSync(wf, "utf8") + own);
    const before = Object.fromEntries(["plywood.yml", "chant.workspace.json", "plywood.component.ts", ".chant/op-waves/pulumi-up.spec.json", "ops/pulumi-up.op.ts"].map((f) => [f, readFileSync(join(root, f), "utf8")]));

    const r = await runInit({ ...OPTS, gate: "never" }, EXIT, io(root));
    for (const [f, text] of Object.entries(before)) expect(readFileSync(join(root, f), "utf8")).toBe(text);
    expect(r.files.find((f) => f.file === "plywood.yml")?.status).toBe("kept");
    // Only the workflow changes: the own job moves under the line that says it is kept.
    expect(r.files.filter((f) => f.status === "written").map((f) => f.file)).toEqual([".github/workflows/plywood.yml"]);
    const after = readFileSync(wf, "utf8");
    expect(after).toContain(OWN_JOBS_LINE);
    expect(after).toContain("# our own check\n    steps:\n      - run: ./scripts/smoke.sh");
    expect(jobBlocks(after, "github").has("smoke")).toBe(true);
    expect(r.notes.join("\n")).toContain("--gate changed nothing");

    // A third run changes nothing at all.
    const third = await runInit(OPTS, EXIT, io(root));
    expect(third.files.filter((f) => f.status === "written")).toEqual([]);
    expect(readFileSync(wf, "utf8")).toBe(after);
  });

  it("merges into a workspace declaration that is already there, keeping its keys", () => {
    const doc = workspaceDeclaration(
      { name: "estate", schema: 1, members: [{ name: "web", dir: "web", kind: "chant" }], ci: { reportUrl: "s3://reports" }, "x-team": "infra" },
      { name: "ignored", projects: [{ name: "shop", dir: "infra", stacks: ["dev"] }], ci: { workflow: "apply-before-merge" }, lexiconVersion: "0.124.54" },
    );
    expect(doc).toEqual({
      name: "estate",
      schema: 1,
      members: [{ name: "web", dir: "web", kind: "chant" }, { name: "shop", dir: "infra", kind: "pulumi" }],
      ci: { reportUrl: "s3://reports", workflow: "apply-before-merge" },
      "x-team": "infra",
      pins: [{ package: "@intentius/chant-lexicon-pulumi", version: "0.124.54" }],
    });
  });

  it("leaves the old workflow as it was when chant refuses the jobs", async () => {
    setChantProductForTests({ ...fakeChant().api, productPipelineJobs: () => { throw new Error("no such job"); } });
    const root = repo("git@github.com:acme/shop.git", { ...ONE_PROJECT, ".github/workflows/plywood.yml": "old: true\n" });
    const r = await runInit(OPTS, EXIT, io(root));
    expect(r.ok).toBe(false);
    expect(r.exitCode).toBe(1);
    expect(r.files.find((f) => f.file === ".github/workflows/plywood.yml")).toMatchObject({ status: "failed", note: "no such job" });
    expect(readFileSync(join(root, ".github/workflows/plywood.yml"), "utf8")).toBe("old: true\n");
  });
});

describe("own jobs", () => {
  const options = () => workflowPlan(fakeChant().api, {}, "gitlab", "production", undefined).options;

  it("keeps the team's jobs (chant#4769), names them, and drops plywood's own from before", async () => {
    const root = mkdtempSync(join(tmpdir(), "plywood-own-"));
    const previous = [
      "stages: [plan, test]",
      "old-plywood-job:",
      "  script:",
      "    - npx --no-install plywood ci run plan",
      "unit-tests:",
      "  stage: test",
      "  script:",
      "    - npm test",
      "",
    ].join("\n");
    writeFileSync(join(root, ".gitlab-ci.yml"), previous);
    const r = await writeWorkflow({ root, forge: "gitlab", env: "production", output: ".gitlab-ci.yml", options: options() });
    expect(r).toMatchObject({ status: "written", kept: ["unit-tests"] });
    const text = readFileSync(join(root, ".gitlab-ci.yml"), "utf8");
    expect(text.endsWith(`${OWN_JOBS_LINE}\nunit-tests:\n  stage: test\n  script:\n    - npm test\n`)).toBe(true);
    expect(text).not.toContain("old-plywood-job");
    expect(await writeWorkflow({ root, forge: "gitlab", env: "production", output: ".gitlab-ci.yml", options: options() })).toMatchObject({ status: "unchanged", kept: ["unit-tests"] });
  });

  it("leaves the file as it was, with the reason, when chant's generator refuses", async () => {
    const root = mkdtempSync(join(tmpdir(), "plywood-own-"));
    writeFileSync(join(root, ".gitlab-ci.yml"), "old: true\n");
    for (const output of [".gitlab-ci.yml", ".gitlab/plywood.yml"]) {
      const r = await writeWorkflow({ root, forge: "gitlab", env: "production", output, options: { ...options(), locks: "plan" } });
      expect(r.status).toBe("failed");
      expect(r.error).toBeTruthy();
      expect(readFileSync(join(root, ".gitlab-ci.yml"), "utf8")).toBe("old: true\n");
    }
  });

  it("adds its include to a person's root and changes no other line, and refuses a root whose stages leave plywood's out", async () => {
    const root = mkdtempSync(join(tmpdir(), "plywood-own-"));
    const file = join(root, ".gitlab-ci.yml");
    const write = () => writeWorkflow({ root, forge: "gitlab", env: "production", output: ".gitlab/plywood.yml", options: options() });
    writeFileSync(file, "stages: [test]\nunit-tests:\n  stage: test\n  script: [npm test]\n");
    const refused = await write();
    expect(refused).toMatchObject({ status: "failed", error: expect.stringContaining(".gitlab-ci.yml lists its own stages") });
    expect(existsSync(join(root, ".gitlab/plywood.yml"))).toBe(false);
    const own = "# Ours.\nunit-tests:\n  script: [npm test]\n";
    writeFileSync(file, own);
    expect(await write()).toMatchObject({ status: "written", kept: [], root: { file: ".gitlab-ci.yml", status: "written" } });
    const now = readFileSync(file, "utf8");
    expect(now.replace(/\n# The stages of every included file\.[^\n]*\n#[^\n]*\nstages:\n(?: +- \S+\n)+/, "")).toBe(own.replace("unit-tests", "include:\n  - local: .gitlab/plywood.yml\n\nunit-tests"));
    // Its own job names no stage, which GitLab reads as test.
    expect((parseYAML(now) as { stages: string[] }).stages).toEqual(expect.arrayContaining(["plan", "plan-note", "test"]));
    expect(await write()).toMatchObject({ status: "unchanged", root: { status: "unchanged" } });
  });
});

describe("the bucket check", () => {
  const report: BucketReport = {
    store: "s3",
    bucket: "state",
    namespaces: ["shop/.pulumi"],
    correct: false,
    settings: [
      { setting: "versioning", verdict: "ok", found: "versioning is Enabled", unwaivable: false },
      { setting: "lifecycle", verdict: "fail", found: "no rule expires noncurrent versions", unwaivable: false, fix: "aws s3api put-bucket-lifecycle-configuration --bucket state ..." },
      { setting: "public_access_block", verdict: "ok", found: "all four blocks are on", unwaivable: false },
    ],
  };

  it("takes floci's S3 from the backend URL and the emulator's keys from the environment", () => {
    const env = { AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" };
    expect(bucketTarget("s3://state/shop?region=us-east-1&endpoint=localhost:4566&disableSSL=true&s3ForcePathStyle=true", env)).toEqual({
      ok: true,
      label: "s3://state/shop?region=us-east-1&endpoint=localhost:4566&disableSSL=true&s3ForcePathStyle=true",
      namespaces: ["shop/.pulumi"],
      target: { store: "s3", bucket: "state", region: "us-east-1", endpoint: "http://localhost:4566", credentials: { accessKeyId: "test", secretAccessKey: "test" } },
    });
    expect(bucketTarget("plunge+s3://state", env)).toMatchObject({ ok: true, namespaces: [".pulumi"] });
    expect(bucketTarget("s3://state?endpoint=http://localhost:4566", {})).toMatchObject({ ok: false });
    expect(bucketTarget("gs://state/p", { STORAGE_EMULATOR_HOST: "localhost:4443" })).toMatchObject({ ok: true, target: { store: "gcs", endpoint: "http://localhost:4443", token: null } });
    expect(bucketTarget("azblob://state", {})).toMatchObject({ ok: false });
    expect(bucketTarget("file:///tmp/state", {})).toBeUndefined();
  });

  it("prints the fix for a bucket with no noncurrent-version rule", async () => {
    setChantProductForTests(fakeChant().api);
    const asked: Array<{ target: BucketTarget; namespaces?: readonly string[] }> = [];
    setBucketCheckForTests(fakeOf<BucketCheckModule>({ checkBucket: async (target, o) => (asked.push({ target, namespaces: o?.namespaces }), report) }));
    const root = repo("git@github.com:acme/shop.git", {
      ...ONE_PROJECT,
      "infra/Pulumi.yaml": "name: shop\nruntime: nodejs\nbackend:\n  url: s3://state/shop?region=us-east-1&endpoint=http://localhost:4566\n",
    });
    const r = await runInit(OPTS, EXIT, io(root, { AWS_ACCESS_KEY_ID: "test", AWS_SECRET_ACCESS_KEY: "test" }));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.target).toMatchObject({ store: "s3", bucket: "state", endpoint: "http://localhost:4566" });
    const text = initLines(r).join("\n");
    expect(text).toContain("lifecycle: no rule expires noncurrent versions");
    expect(text).toContain("aws s3api put-bucket-lifecycle-configuration --bucket state");
    expect(r.ok).toBe(true);
  });

});

describe("flags, templates and pure parts", () => {
  it("parses init's flags", () => {
    expect(parseInitArgs(["--gate", "destroy", "--engine", "plunge"])).toMatchObject({ gate: "on-destructive", engine: "plunge", bucketCheck: true });
    expect(parseInitArgs(["--preset", "nope"])).toEqual({ error: expect.stringContaining("not one of release, merge, before-merge, approve-all") });
    expect(parseInitArgs(["--from", "x.yml"])).toEqual({ error: expect.stringContaining("its path names none") });
    expect(parseInitArgs(["--from", ".github/workflows/pulumi.yml"])).toMatchObject({ from: { source: "pulumi-actions", files: [".github/workflows/pulumi.yml"] } });
    expect(parseInitArgs(["--print-prompt"])).toEqual({ printPrompt: true });
    expect(parseInitArgs(["--no-bucket-check", "--dry-run"])).toMatchObject({ bucketCheck: false, dryRun: true });
  });

  it("writes nothing with --dry-run", async () => {
    setChantProductForTests(fakeChant().api);
    const root = repo("git@github.com:acme/shop.git", ONE_PROJECT);
    const r = await runInit({ ...OPTS, dryRun: true }, EXIT, io(root));
    expect(r.files.find((f) => f.file === "plywood.yml")?.status).toBe("written");
    expect(() => readFileSync(join(root, "plywood.yml"))).toThrow();
  });

  it("refuses a repository with no Pulumi program", async () => {
    const r = await runInit(OPTS, EXIT, io(repo(undefined, { "README.md": "" })));
    expect(r).toMatchObject({ ok: false, exitCode: 1 });
  });

  it("the agent prompt template is the site's setup prompt, word for word", () => {
    expect(template("agent-prompt.md").trimEnd()).toBe(setupPrompt);
  });

  it("plywood.yml from keys checks clean", () => {
    const text = plywoodYml({ gate: "always", forge: { kind: "gitlab", url: "https://gitlab.acme.internal" } });
    expect(checkConfig(parseConfig(text)).filter((p) => p.severity === "error")).toEqual([]);
  });

  it("holds a denied wave when Rego rules are configured (plywood#65)", () => {
    const stacks = [{ key: "shop/dev", project: "shop", stack: "dev", dir: ".", backend: "file://" }] as never;
    expect(wavesSpec({ stacks, gate: "never", branch: "main", policy: true })).toMatchObject({ holds: { policy: true } });
    expect(wavesSpec({ stacks, gate: "never", branch: "main" })).not.toHaveProperty("holds");
  });

  it("waves follow plywood.yml when it lists them, and a wave's gate is its strictest stack's", () => {
    const stacks = [
      { key: "a/dev", project: "a", stack: "dev", dir: "a" },
      { key: "a/prod", project: "a", stack: "prod", dir: "a", gate: "always" as const },
      { key: "b/prod", project: "b", stack: "prod", dir: "b" },
    ];
    expect(wavesOf(stacks, [["a/prod"], ["a/dev", "b/prod"]]).map((w) => [w.name, w.stacks.map((s) => s.key)])).toEqual([
      ["wave-1", ["a/prod"]],
      ["wave-2", ["a/dev", "b/prod"]],
    ]);
    const spec = wavesSpec({ stacks, gate: "never", branch: "trunk", runner: "self-hosted" });
    expect(spec).toMatchObject({ branches: ["trunk"], runner: "self-hosted", waves: [{ name: "dev", gate: "never" }, { name: "prod", gate: "always" }] });
    expect(componentsFile(stacks)).toContain("export const a_prod = ");
  });
});
