/**
 * Who may override a policy denial (plywood#194): `.chant/overriders` at
 * base. The spec is the one `plywood init` writes, with the engine's step
 * swapped for a plan the policy denied, and the override and the wave run
 * through plywood's own commands and the installed chant.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { override, WAVES_SPEC_FILE } from "../src/up";
import { unwrapWavesSpec } from "../src/waves-workflow";

const RULE = "main.deny_public_bucket";
const cwd = process.cwd();

afterEach(() => {
  process.chdir(cwd);
  setChantProductForTests("reset");
});

/** A repository whose first wave's plan a policy denied, with `overriders` committed at base. */
async function denied(overriders: string): Promise<string> {
  setChantProductForTests("reset");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plywood-override-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "ci");
  git("config", "user.email", "ci@example.com");
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  writeFileSync(join(dir, "Pulumi.dev.yaml"), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), "forge: github\ngate: never\npreview: false\n");
  process.chdir(dir);
  const r = await runInit({ preset: "merge", bucketCheck: false, dryRun: false, yes: true, forge: "github" }, EXIT, { cwd: dir, env: {}, out: () => {}, err: () => {} });
  expect(existsSync(join(dir, WAVES_SPEC_FILE)), JSON.stringify(r.files)).toBe(true);
  const { step: _step, ...spec } = unwrapWavesSpec(JSON.parse(readFileSync(join(dir, WAVES_SPEC_FILE), "utf8"))) as { step?: unknown; override?: unknown };
  // plywood names no file of its own, so chant reads its default.
  expect(spec.override).toBeUndefined();
  writeFileSync(join(dir, "plan.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], JSON.stringify({ runs: [{ target: "shop/dev", planDigest: "sha256:${"a".repeat(64)}", denied: { rules: ["${RULE}"] } }] }));\n`);
  writeFileSync(join(dir, WAVES_SPEC_FILE), JSON.stringify({ ...spec, planWave: ["node", "plan.mjs", "{plans}"], applyWave: ["node", "-e", "require('fs').writeFileSync('updated','')", "{runs}"] }));
  mkdirSync(join(dir, ".chant"), { recursive: true });
  writeFileSync(join(dir, ".chant/overriders"), overriders);
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  git("commit", "-q", "--allow-empty", "-m", "two");
  return dir;
}

const io = (dir: string) => ({ cwd: dir, env: {}, out: () => {}, err: () => {} });
/** The command the generated wave job runs. */
const wave = (dir: string) => main(["run", "wave", "--spec", WAVES_SPEC_FILE, "--wave", "1"], io(dir));
const overrides = (dir: string, who: string) => override(["shop/dev", "--rule", RULE, "--reason", "launch day", "--approver", who], false, EXIT, io(dir));

describe("an override of a policy denial", () => {
  it("is refused from a person outside .chant/overriders, and counts from one it lists", async () => {
    const dir = await denied("# who may override\nalice\n");
    expect(await wave(dir)).toBe(EXIT.denied);
    expect(await overrides(dir, "mallory")).toBe(EXIT.done);
    expect(await wave(dir)).toBe(EXIT.denied);
    expect(existsSync(join(dir, "updated"))).toBe(false);
    expect(await overrides(dir, "alice")).toBe(EXIT.done);
    expect(await wave(dir)).toBe(EXIT.done);
    expect(existsSync(join(dir, "updated"))).toBe(true);
  }, 90_000);

  it("names exactly the rules the recorded denial holds", async () => {
    const dir = await denied("alice\n");
    expect(await wave(dir)).toBe(EXIT.denied);
    expect(await override(["shop/dev", "--rule", "main.other", "--reason", "launch day", "--approver", "alice"], false, EXIT, io(dir))).toBe(EXIT.failed);
    expect(await wave(dir)).toBe(EXIT.denied);
  }, 90_000);
});
