/**
 * Who may override a policy denial (plywood#194): `.chant/overriders` at
 * base; and `plywood approve` with no gate, which finds the wave that waits.
 * The spec is the one `plywood init` writes, with the engine's step swapped
 * for a plan file, and the commands run through plywood and the installed
 * chant on a real ledger.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { main } from "../src/cli";
import { estate } from "../src/estate";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { recordTools } from "../src/mcp-reads";
import { approve, override, WAVES_SPEC_FILE } from "../src/up";
import { unwrapWavesSpec } from "../src/waves-workflow";

const RULE = "main.deny_public_bucket";
const cwd = process.cwd();

afterEach(() => {
  process.chdir(cwd);
  setChantProductForTests("reset");
});

/** A repository whose one wave changes shop/dev, with `files` committed at base; `denied` has a policy deny the plan. */
async function repository(o: { gate: string; apply?: string; denied?: boolean; files?: Record<string, string> }): Promise<string> {
  setChantProductForTests("reset");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "plywood-override-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "ci");
  git("config", "user.email", "ci@example.com");
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  writeFileSync(join(dir, "Pulumi.dev.yaml"), "config: {}\n");
  writeFileSync(join(dir, "plywood.yml"), `forge: github\ngate: ${o.gate}\npreview: false\n${o.apply ?? ""}`);
  process.chdir(dir);
  const r = await runInit({ preset: "merge", bucketCheck: false, dryRun: false, yes: true, forge: "github" }, EXIT, { cwd: dir, env: {}, out: () => {}, err: () => {} });
  expect(existsSync(join(dir, WAVES_SPEC_FILE)), JSON.stringify(r.files)).toBe(true);
  const { step: _step, ...spec } = unwrapWavesSpec(JSON.parse(readFileSync(join(dir, WAVES_SPEC_FILE), "utf8"))) as { step?: unknown; override?: unknown };
  // plywood names no file of its own, so chant reads its default.
  expect(spec.override).toBeUndefined();
  writeFileSync(join(dir, "plan.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], JSON.stringify({ runs: [{ target: "shop/dev", planDigest: "sha256:${"a".repeat(64)}", ${o.denied ? `denied: { rules: ["${RULE}"] }` : ""} }] }));\n`);
  writeFileSync(join(dir, WAVES_SPEC_FILE), JSON.stringify({ ...spec, planWave: ["node", "plan.mjs", "{plans}"], applyWave: ["node", "-e", "require('fs').writeFileSync('updated','')", "{runs}"] }));
  for (const [file, text] of Object.entries(o.files ?? {})) writeFileSync(join(dir, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", "one");
  git("commit", "-q", "--allow-empty", "-m", "two");
  return dir;
}

const denied = (overriders: string) => repository({ gate: "never", denied: true, files: { ".chant/overriders": overriders } });
const io = (dir: string, said: string[] = []) => ({ cwd: dir, env: {}, out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) });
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

describe("plywood approve with no gate", () => {
  it("finds the wave that waits, says what --dry-run would record, and approves the digest it printed", async () => {
    const dir = await repository({ gate: "always" });
    const run = async (...args: string[]) => {
      const said: string[] = [];
      return { code: await approve(args, false, EXIT, io(dir, said)), said: said.join("\n") };
    };
    expect((await run()).said).toContain("no wave waits for an approval");
    expect(await wave(dir)).toBe(EXIT.waiting);
    const dry = await run("--dry-run");
    expect(dry.code).toBe(EXIT.done);
    const digest = /wave-1 waits on (\S+) since/.exec(dry.said)?.[1];
    expect(digest).toMatch(/sha256:[0-9a-f]{64}$/);
    expect(dry.said).toContain(`nothing recorded. It would record pulumi-up wave-1 --plan ${digest}`);
    expect(await wave(dir)).toBe(EXIT.waiting);
    // Nobody confirms a digest --yes found, so it is named.
    expect(await run("--yes")).toMatchObject({ code: EXIT.failed, said: expect.stringContaining("--yes needs --plan") });
    expect((await run("--plan", "sha256:0000", "--yes")).said).toContain("no wave waits on sha256:0000");
    expect((await run("--plan", digest!, "--yes", "--approver", "alice")).code).toBe(EXIT.done);
    expect(await wave(dir)).toBe(EXIT.done);
    expect(existsSync(join(dir, "updated"))).toBe(true);
    expect((await run()).said).toContain("no wave waits for an approval");
  }, 90_000);
});

describe("apply.point", () => {
  it("has the wave's gate ask the point, so a wave whose point the workspace does not declare updates nothing", async () => {
    const dir = await repository({ gate: "always", apply: "apply: { when: merge, point: prod-apply }\n" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await wave(dir);
    const said = error.mock.calls.flat().join("\n");
    error.mockRestore();
    expect(code).toBe(EXIT.failed);
    expect(said).toContain('gate "wave-1" asks decision point prod-apply');
    expect(existsSync(join(dir, "updated"))).toBe(false);
  }, 60_000);
});

describe("plywood mcp's records (plywood#195)", () => {
  it("serves the waiting gate, the estate, the metrics and the audit record, from the ledger and then the bucket", async () => {
    const dir = await repository({ gate: "always" });
    const call = (reportUrl: string | undefined, name: string, args: Record<string, unknown> = {}) => recordTools({ cwd: dir, ...(reportUrl ? { reportUrl } : {}) }).find((t) => t.name === name)!.handler(args) as Promise<Record<string, unknown>>;
    expect(await wave(dir)).toBe(EXIT.waiting);
    const { waiting } = (await call(undefined, "waiting")) as { waiting: Array<{ gate: string; digest: string; approve: string }> };
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.approve).toBe(`plywood approve ${waiting[0]!.gate} --plan ${waiting[0]!.digest}`);
    expect((await call(undefined, "estate")).schema).toBe("chant.estate/v1");
    await expect(call(undefined, "audit")).rejects.toThrow("reports.bucket");

    const bucket = `file://${mkdtempSync(join(tmpdir(), "plywood-bucket-"))}`;
    await expect(call(bucket, "estate")).rejects.toThrow("'plywood estate' writes it");
    await approve(["--plan", waiting[0]!.digest, "--yes", "--approver", "alice"], false, EXIT, io(dir));
    expect(await wave(dir)).toBe(EXIT.done);
    expect(await estate(["--report-url", bucket], false, EXIT, io(dir))).toBe(EXIT.done);
    expect((await call(bucket, "estate")).schema).toBe("chant.estate/v1");
    expect((await call(bucket, "dora")).schema).toBe("chant.dora/v1");
    const { entries } = (await call(bucket, "audit")) as { entries: Array<{ kind: string; who?: string }> };
    expect(entries.map((e) => e.kind)).toEqual(["approved", "approval-requested"]);
    const approvals = (await call(bucket, "audit", { kind: "approved", limit: 1 })) as { entries: Array<{ kind: string; who?: string }> };
    expect(approvals.entries).toEqual([expect.objectContaining({ kind: "approved", who: "alice" })]);
    expect((await call(bucket, "audit", { project: "none" })).entries).toEqual([]);
  }, 90_000);
});
