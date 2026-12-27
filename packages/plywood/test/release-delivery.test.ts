/**
 * Delivery by release run for real (plywood#192), as a repository gets it from
 * `plywood init` alone and from a `plywood.yml` with `promotion`, over a file backend in a
 * temp directory with the pulumi on PATH: `plywood init` writes the
 * repository, the command of the release workflow cuts a release, and
 * `plywood promote` carries it into dev and then prod through their waves.
 * The programs hold a `Stash`, a resource the engine keeps itself, so nothing
 * downloads a provider or reaches a cloud. Skipped with no pulumi on PATH.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { EXIT } from "../src/exit-codes";

const hasPulumi = spawnSync("pulumi", ["version"], { encoding: "utf8" }).status === 0;
const PROJECTS = ["net", "shop"] as const;
const STACKS = PROJECTS.flatMap((p) => ["dev", "prod"].map((s) => `${p}/${s}`));

const program = (project: string, state: string): string => `name: ${project}
runtime: yaml
backend:
  url: file://${state}
config:
  value:
    type: string
    default: v1
resources:
  it:
    type: pulumi:index:Stash
    properties:
      input: \${value}
`;

let restore = (): void => {};
afterEach(() => restore());

/** The repository, its origin and its backend, with plywood run in process at its root. */
function estate(yml: string | undefined) {
  const root = mkdtempSync(join(tmpdir(), "plywood-release-"));
  const dir = join(root, "repo");
  const state = join(root, "state");
  mkdirSync(state);
  const saved = { ...process.env };
  const here = process.cwd();
  restore = () => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  };
  Object.assign(process.env, {
    PULUMI_CONFIG_PASSPHRASE: "plywood-test",
    PULUMI_SKIP_UPDATE_CHECK: "1",
    PULUMI_HOME: join(root, "pulumi-home"),
    GIT_AUTHOR_NAME: "ana", GIT_AUTHOR_EMAIL: "ana@example.com", GIT_COMMITTER_NAME: "ana", GIT_COMMITTER_EMAIL: "ana@example.com",
  });
  delete process.env.GIT_DIR;
  delete process.env.CHANT_ENV;
  const run = (cmd: string, args: string[], cwd = dir): string => {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}${r.stdout}`);
    return r.stdout.trim();
  };
  const git = (...args: string[]): string => run("git", args);
  for (const p of PROJECTS) {
    mkdirSync(join(dir, p), { recursive: true });
    writeFileSync(join(dir, p, "Pulumi.yaml"), program(p, state));
    for (const s of ["dev", "prod"]) {
      writeFileSync(join(dir, p, `Pulumi.${s}.yaml`), "config: {}\n");
      run("pulumi", ["stack", "init", s, "--no-select", "--non-interactive"], join(dir, p));
    }
  }
  if (yml !== undefined) writeFileSync(join(dir, "plywood.yml"), yml);
  // The project has plywood installed, as `npx --no-install plywood` in its workflows expects; here it is this source.
  const bin = join(dir, "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "plywood"), `#!/bin/sh\nexec "${process.execPath}" "${join(here, "node_modules", "tsx", "dist", "cli.mjs")}" "${join(here, "packages", "plywood", "src", "bin.ts")}" "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  run("git", ["init", "-q", "--bare", join(root, "origin.git")]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(root, "origin.git"));

  /** Each command is a process of its own, as in a job: chant keeps what it read of the workspace for a process's life. */
  const plywood = async (...args: string[]): Promise<{ code: number; text: string }> => {
    const r = spawnSync(join(bin, "plywood"), args, { cwd: dir, encoding: "utf8" });
    return { code: r.status ?? 1, text: stripVTControlCharacters(`${r.stderr}${r.stdout}`) };
  };
  /** What the stack's Stash holds, or undefined before its first update. */
  const held = (stack: string): string | undefined => {
    const [project, name] = stack.split("/") as [string, string];
    const { deployment } = JSON.parse(run("pulumi", ["stack", "export", "--stack", name, "--non-interactive"], join(dir, project))) as { deployment: { resources?: { type: string; inputs?: { input?: string } }[] } };
    return deployment.resources?.find((r) => r.type === "pulumi:index:Stash")?.inputs?.input;
  };
  /** A merge to main whose checks passed: this origin is a bare directory with no forge, so the cut reads chant's green tag. */
  const merge = (message: string): void => {
    git("add", "-A");
    git("commit", "-qm", message);
    git("push", "-q", "origin", "main");
    git("tag", "-a", `ci/green/${git("rev-parse", "HEAD")}`, "-m", "green");
  };
  /** The command of the release workflow, without the wait for a forge's checks. */
  const cut = async (): Promise<string> => {
    const line = /run: (npx --no-install plywood .*)$/m.exec(readFileSync(join(dir, ".github", "workflows", "plywood-release.yml"), "utf8"))?.[1];
    expect(line).toContain("--wait-checks");
    const r = await plywood(...line!.replace("npx --no-install plywood ", "").replace(" --wait-checks", "").split(" "));
    expect(r.code, r.text).toBe(EXIT.done);
    return git("tag", "--list", "release/*", "--sort=-creatordate").split("\n")[0]!.slice("release/".length);
  };
  /** Another person runs the approve line the run printed. */
  const approve = async (text: string): Promise<string> => {
    const line = /plywood (approve \S+ --plan \S+)/.exec(text)?.[1];
    expect(line, text).toBeDefined();
    const r = await plywood(...line!.split(" "), "--approver", "bo", "--yes");
    expect(r.code, `${line}\n${r.text}`).toBe(EXIT.done);
    return line!;
  };
  const byHand = (stack: string, value: string): void => {
    const [project, name] = stack.split("/") as [string, string];
    const config = join(root, `${project}-${name}.yaml`);
    if (!existsSync(config)) writeFileSync(config, "config: {}\n");
    run("pulumi", ["up", "--yes", "--non-interactive", "--stack", name, "--config-file", config, "--config", `value=${value}`], join(dir, project));
  };
  /** Promotes `release` into `to` as ana until it updated, bo approving each gate it waits at; the gates, in order. */
  const through = async (to: string, release: string): Promise<string[]> => {
    const gates: string[] = [];
    for (let round = 0; round < 4; round++) {
      const r = await plywood("promote", "--to", to, "--release", release, "--actor", "ana");
      if (r.code === EXIT.done) return gates;
      expect(r.code, r.text).toBe(EXIT.waiting);
      gates.push((await approve(r.text)).split(" ")[1]!);
    }
    throw new Error(`promote --to ${to} still waits after ${gates.join(", ")}`);
  };
  return { dir, git, plywood, held, merge, cut, approve, byHand, through };
}

const YML = `stacks:
  net/dev: { dir: net }
  net/prod: { dir: net }
  shop/dev: { dir: shop }
  shop/prod: { dir: shop }
forge: github
promotion: [dev, prod]
environments:
  dev: {}
  prod: { gate: always }
`;

async function delivered(yml?: string) {
  const e = estate(yml);
  const init = await e.plywood("init", "--yes", "--no-bucket-check");
  expect(init.code, init.text).toBe(EXIT.done);
  const config = join(e.dir, "chant.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace('green: "forge-checks"', 'green: "chant"'));
  e.merge("plywood init");
  return e;
}

describe.runIf(hasPulumi)("a release delivered into every environment", () => {
  it("is the default of a new project: plywood init with no plywood.yml, a merge that updates nothing, and a promote per environment", async () => {
    const e = await delivered();
    expect(readFileSync(join(e.dir, "plywood.yml"), "utf8")).toMatch(/^apply:\n {2}when: release\npromotion:\n {2}- dev\n {2}- prod$/m);
    expect(STACKS.map(e.held)).toEqual([undefined, undefined, undefined, undefined]);
    const release = await e.cut();
    await e.through("dev", release);
    expect(STACKS.map(e.held)).toEqual(["v1", undefined, "v1", undefined]);
    await e.through("prod", release);
    expect(STACKS.map(e.held)).toEqual(["v1", "v1", "v1", "v1"]);
  }, 240_000);

  it("is cut on merge, carried into dev and then prod through each gate, and every approve line plywood prints clears its gate", async () => {
    const e = await delivered(YML);
    // The merge itself updates nothing.
    expect(STACKS.map(e.held)).toEqual([undefined, undefined, undefined, undefined]);
    const release = await e.cut();
    expect(release).toBe("0.1.0");
    const promote = (to: string) => e.plywood("promote", "--to", to, "--release", release, "--actor", "ana");

    const early = await promote("prod");
    expect(early.code, early.text).toBe(EXIT.failed);
    expect(early.text).toContain('has not applied in "dev"');

    const gates = await e.through("dev", release);
    expect(STACKS.map(e.held)).toEqual(["v1", undefined, "v1", undefined]);
    gates.push(...(await e.through("prod", release)));
    expect(STACKS.map(e.held)).toEqual(["v1", "v1", "v1", "v1"]);
    // Each environment's gate over the release, and prod's wave at its own gate: always.
    expect(gates).toEqual(["dev", "prod", "plywood-prod-wave-1"]);
    // The promote's own files leave the tree clean for the next cut.
    expect(e.git("status", "--short")).toBe("");
  }, 240_000);

  it("enters an environment with gate: never on the first promote", async () => {
    const e = await delivered(YML.replace("dev: {}", "dev: { gate: never }"));
    const r = await e.plywood("promote", "--to", "dev", "--release", await e.cut(), "--actor", "ana");
    expect(r.code, r.text).toBe(EXIT.done);
    expect(STACKS.map(e.held)).toEqual(["v1", undefined, "v1", undefined]);
  }, 240_000);

  it("runs the waves on the release's commit with --checkout-release, and exits 1 from a later commit without it", async () => {
    const e = await delivered(YML.replace("dev: {}", "dev: { gate: never }"));
    const release = await e.cut();
    writeFileSync(join(e.dir, "later.txt"), "after the release\n");
    e.merge("later");
    const head = e.git("rev-parse", "HEAD");
    const promote = ["promote", "--to", "dev", "--release", release, "--actor", "ana"];
    const refused = await e.plywood(...promote);
    expect(refused.code, refused.text).toBe(EXIT.failed);
    expect(refused.text).toContain("--checkout-release");
    expect(e.held("shop/dev")).toBeUndefined();

    const ran = await e.plywood(...promote, "--checkout-release");
    expect(ran.code, ran.text).toBe(EXIT.done);
    expect(e.held("shop/dev")).toBe("v1");
    expect(e.git("symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(e.git("rev-parse", "HEAD")).toBe(head);
  }, 240_000);

  it("with no promote.approval, waits with exit 3 at a wave nobody approved and stops with exit 4, naming both digests, at one whose approved plan moved", async () => {
    const e = await delivered(YML.replace("dev: {}", "dev: { gate: never }"));
    const release = await e.cut();
    const promote = (to: string) => e.plywood("promote", "--to", to, "--release", release, "--actor", "ana");
    const dev = await promote("dev");
    expect(dev.code, dev.text).toBe(EXIT.done);

    // prod's own gate over the release, then its wave's over the wave's plan.
    const atStage = await promote("prod");
    expect(atStage.code, atStage.text).toBe(EXIT.waiting);
    expect(await e.approve(atStage.text)).toMatch(/^approve prod /);
    const atWave = await promote("prod");
    expect(atWave.code, atWave.text).toBe(EXIT.waiting);
    const approved = /^approve plywood-prod-wave-1 --plan (\S+)$/.exec(await e.approve(atWave.text))?.[1];
    expect(approved).toBeDefined();

    e.byHand("shop/prod", "by-hand");
    const moved = await promote("prod");
    expect(moved.code, moved.text).toBe(EXIT.moved);
    const now = /plywood approve plywood-prod-wave-1 --plan (\S+)/.exec(moved.text)?.[1];
    expect(now, moved.text).toBeDefined();
    expect(now).not.toBe(approved);
    expect(moved.text).toContain(approved);
    expect(STACKS.map(e.held)).toEqual(["v1", undefined, "v1", "by-hand"]);

    await e.approve(moved.text);
    const done = await promote("prod");
    expect(done.code, done.text).toBe(EXIT.done);
    expect(STACKS.map(e.held)).toEqual(["v1", "v1", "v1", "v1"]);
  }, 240_000);

  it("previews again for the environment under promote.approval: promotion, and stops with exit 4 when an approved plan moved", async () => {
    const e = await delivered(`${YML}promote: { approval: promotion }\n`);
    const release = await e.cut();
    const promote = (to: string) => e.plywood("promote", "--to", to, "--release", release, "--actor", "ana");
    // dev's gate is on-destructive, and creating two resources asks nothing.
    const dev = await promote("dev");
    expect(dev.code, dev.text).toBe(EXIT.done);

    const waits = await promote("prod");
    expect(waits.code, waits.text).toBe(EXIT.waiting);
    await e.approve(waits.text);
    e.byHand("shop/prod", "by-hand");
    const moved = await promote("prod");
    expect(moved.code, moved.text).toBe(EXIT.moved);
    expect(moved.text).toContain("pipeline-plan-moved");
    expect(moved.text).toContain("run this command again");
    expect(STACKS.map(e.held)).toEqual(["v1", undefined, "v1", "by-hand"]);

    await e.approve(moved.text);
    const done = await promote("prod");
    expect(done.code, done.text).toBe(EXIT.done);
    expect(STACKS.map(e.held)).toEqual(["v1", "v1", "v1", "v1"]);
  }, 240_000);
});
