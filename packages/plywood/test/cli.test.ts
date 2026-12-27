import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { CHANT_DEFAULTS } from "./chant-defaults";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { helpText, main, type Io } from "../src/cli";
import { jsonObject } from "../src/envelope";
import { EXIT } from "../src/exit-codes";
import { VERBS } from "../src/words";
import { setChantProductForTests } from "../src/chant-product";
import { fakeOf } from "./fake-of";
import type { ChantProduct } from "../src/chant-product";

const RULED = ["check", "preview", "up", "drift", "approve", "override"];

function capture(): Io & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (s) => stdout.push(s), err: (s) => stderr.push(s) };
}

describe("plywood CLI", () => {
  it("lists the ruled verbs in --help", async () => {
    expect(VERBS.map((v) => v.verb)).toEqual(RULED);
    const io = capture();
    expect(await main(["--help"], io)).toBe(0);
    for (const v of RULED) expect(io.stdout.join("\n")).toMatch(new RegExp(`^  ${v}\\s`, "m"));
    expect(helpText()).toContain("Pulumi ops and governance.");
  });

  it("prints the help and exits 1 with no arguments, and 0 when the help is asked for", async () => {
    const bare = capture();
    expect(await main([], bare)).toBe(1);
    expect(bare.stdout.join("\n")).toBe(helpText());
    for (const ask of ["--help", "-h", "help"]) expect(await main([ask], capture()), ask).toBe(0);
    const json = capture();
    expect(await main(["--json"], json)).toBe(1);
    expect(JSON.parse(json.stdout[0]!)).toMatchObject({ command: "help", ok: false, exitCode: 1 });
  });

  it("names the plywood.yml it reads from a directory above, and says nothing of one beside it", async () => {
    // The process's own path, which a temp directory's may be a link to.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plywood-above-")));
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "infra"));
    writeFileSync(join(root, "plywood.yml"), "forge: github\n");
    const was = process.cwd();
    const said = async (dir: string, ...argv: string[]) => {
      process.chdir(dir);
      const io = capture();
      await main(argv, io).finally(() => process.chdir(was));
      return [...io.stderr, ...io.stdout];
    };
    const line = "plywood: using ../plywood.yml";
    expect(await said(join(root, "infra"), "override")).toContain(line);
    expect(await said(root, "override")).not.toContain(line);
    for (const argv of [["promote"], ["query", "audit"], ["audit", "record"], ["forge", "check", "--forge", "none"], ["view", "--publish"]]) expect(await said(join(root, "infra"), ...argv), argv.join(" ")).toContain(line);
    // These name the file themselves or read none.
    for (const argv of [["tips"], ["config", "check"], ["config", "identities"], ["view", "--port"], ["guard"], ["estate", "--file"]]) expect(await said(join(root, "infra"), ...argv), argv.join(" ")).not.toContain(line);
    // plywood.yml is read where both names are, and a file above a directory outside a repository is not.
    writeFileSync(join(root, "plywood.yaml"), "forge: gitlab\n");
    expect(await said(join(root, "infra"), "override")).toContain(line);
    const stray = realpathSync(mkdtempSync(join(tmpdir(), "plywood-stray-")));
    mkdirSync(join(stray, "infra"));
    writeFileSync(join(stray, "plywood.yml"), "forge: github\n");
    expect(await said(join(stray, "infra"), "override")).not.toContain(line);
    // config check names the file in its answer.
    expect((await said(join(root, "infra"), "config", "check"))[0]!.split("\n")[0]).toBe(`${join(root, "plywood.yml")}: ok`);
  });

  it("lists each exit code of chant's table in --help", () => {
    const listed = helpText().split("Exit codes:\n")[1]!.split("\n").map((l) => l.trim().split(/ +/).slice(0, 2));
    expect(listed).toEqual(Object.entries(EXIT).map(([name, code]) => [String(code), name]));
  });

  it("prints one JSON object with --json", async () => {
    const io = capture();
    expect(await main(["apply", "--json"], io)).toBe(EXIT.failed);
    expect(io.stdout).toHaveLength(1);
    expect(JSON.parse(io.stdout[0])).toEqual({ schema: 1, command: "apply", ok: false, exitCode: 1, status: "failed", results: null, error: "unknown command 'apply'. Run 'plywood --help' for the commands." });
    expect(io.stderr).toEqual([]);
  });

  it("reads the older flag spellings and names the new one on stderr, beside the JSON on stdout", async () => {
    const file = join(import.meta.dirname, "no-such.yml");
    for (const [line, notice] of [
      [["config", "check", "--file", file], "plywood: --file is now --config"],
      [["config", "identities", "--file", file], "plywood: --file is now --config"],
      [["config", "identities", "--config", file, "--branch", "trunk"], "plywood: --branch is now --default-branch"],
      [["forge", "check", "--file", file, "--branch", "trunk"], "plywood: --file is now --config"],
      [["forge", "check", "--config", file, "--branch", "trunk"], "plywood: --branch is now --default-branch"],
    ] as const) {
      const old = capture();
      expect(await main([...line, "--json"], old)).toBe(EXIT.failed);
      expect(old.stderr).toContain(notice);
      expect([...old.stderr, ...old.stdout].join("\n")).toContain("no-such.yml");
    }
    const now = capture();
    await main(["config", "check", "--config", file, "--json"], now);
    expect(now.stderr).toEqual([]);
    expect(helpText()).not.toContain("config check [--file");
  });

  it("reads the older command names, says the new one, and runs it", async () => {
    // Outside a repository each command stops at its first check, whose words are the new command's.
    const was = process.cwd();
    process.chdir(mkdtempSync(join(tmpdir(), "plywood-cli-")));
    try {
      for (const [line, notice, said] of [
        [["export", "shop/dev"], "'export' is now 'state export'", "state export needs --out"],
        [["cancel", "shop/dev", "--lock"], "'cancel' is now 'state unlock'", "--lock takes the lock id"],
        [["init", "--from", "ci.yml"], "'init --from' is now 'import'", "ci.yml is not one of pulumi-actions"],
        [["init", "--dry-run", "--from=ci.yml"], "'init --from' is now 'import'", "ci.yml is not one of pulumi-actions"],
        [["estate", "--report-url", "ftp://x"], "--report-url is now --bucket", "ftp://x"],
        [["control", "put", "defaults", "--file"], "--file is now --settings", "--settings, --approver"],
      ] as const) {
        const io = capture();
        expect(await main([...line], io), line.join(" ")).toBe(EXIT.failed);
        expect(io.stderr[0]).toBe(`plywood: ${notice}`);
        expect(io.stderr.join("\n")).toContain(said);
      }
      const unknown = capture();
      expect(await main(["state", "list"], unknown)).toBe(EXIT.failed);
      expect(unknown.stderr).toEqual([expect.stringContaining("state takes export or unlock")]);
    } finally {
      process.chdir(was);
    }
    for (const name of ["state export <stack>", "state unlock <stack>", "import <source>", "estate [--bucket", "[--settings <yml>]"]) expect(helpText()).toContain(name);
  });

  it("holds a command's fields under results and, as before, beside the envelope", () => {
    expect(jsonObject("config check", 0, { file: "plywood.yml" })).toEqual({ schema: 1, command: "config check", ok: true, exitCode: 0, status: "ok", results: { file: "plywood.yml" }, file: "plywood.yml" });
    expect(jsonObject("state unlock", 5, { error: "a run is live", refusal: "live-run" })).toEqual({ schema: 1, command: "state unlock", ok: false, exitCode: 5, status: "held", results: { refusal: "live-run" }, error: "a run is live", refusal: "live-run" });
  });

  it("keeps the status and the results a command printed for itself, and puts the envelope's under run", () => {
    expect(jsonObject("ci", 0, { status: "written" })).toEqual({ schema: 1, command: "ci", ok: true, exitCode: 0, status: "written", run: { status: "ok" }, results: { status: "written" } });
    expect(jsonObject("move", 4, { status: "failed" })).toMatchObject({ exitCode: 4, status: "failed", run: { status: "moved" } });
    expect(jsonObject("control import", 0, { results: [{ entry: "a" }] })).toMatchObject({ status: "ok", results: [{ entry: "a" }], run: { results: { results: [{ entry: "a" }] } } });
    expect(() => jsonObject("ci", 0, { schema: "x" })).toThrow(/holds schema/);
  });

  it("runs the statement of query --sql, and reads one on its own as that, with one notice", async () => {
    expect(helpText()).toContain('query --sql "<sql>"');
    const calls: string[][] = [];
    setChantProductForTests(fakeOf<ChantProduct>({ assertProductWords: (w) => w as never, ...CHANT_DEFAULTS, runChantInProcess: async (argv) => (calls.push(argv), 0) }));
    const SQL = "SELECT * FROM gates";
    try {
      const now = capture();
      expect(await main(["query", "--sql", SQL, "--member", "shop"], now)).toBe(0);
      expect(now.stderr).toEqual([]);
      const earlier = capture();
      expect(await main(["query", SQL, "--member", "shop"], earlier)).toBe(0);
      expect(earlier.stderr).toEqual([`plywood: 'query "<sql>"' is now 'query --sql "<sql>"'`]);
      expect(await main(["query", "--json", "--sql", SQL], capture())).toBe(0);
      expect(calls).toEqual([["query", SQL, "--member", "shop"], ["query", SQL, "--member", "shop"], ["query", SQL, "--json"]]);
      expect(await main(["query", "--sql"], capture())).toBe(EXIT.failed);
      // A table is chant's ledger read, and --config names the repository.
      calls.length = 0;
      const rows = capture();
      expect(await main(["query", "gates", "--where", "op=pulumi-up", "--where", "gate=wave-1", "--since", "7d", "--at", "abc123", "--json"], rows)).toBe(0);
      expect(await main(["query", "applies", "--config", "/repo/plywood.yml"], rows)).toBe(0);
      expect(rows.stderr).toEqual([]);
      expect(calls).toEqual([["ledger", "gates", "--where", "op=pulumi-up", "--where", "gate=wave-1", "--since", "7d", "--at", "abc123", "--json"], ["ledger", "applies", "/repo"]]);
      for (const line of [["query"], ["query", "gates", "runs"], ["query", "gates", "--sql", SQL], ["query", "--sql", SQL, "--since", "7d"], ["query", "gates", "--bucket", "s3://b"]]) expect(await main(line, capture()), line.join(" ")).toBe(EXIT.failed);
      expect(calls).toHaveLength(2);
    } finally {
      setChantProductForTests("reset");
    }
  });

  it("lists resume in --help and runs chant run resume through plywood's words (plywood#26)", async () => {
    expect(helpText()).toMatch(/^  resume \[--op <op>\] \[--wave <k>\]/m);
    const calls: string[][] = [];
    setChantProductForTests(fakeOf<ChantProduct>({
      assertProductWords: (w) => w as never,
      productPipelineJobs: () => ({}) as never,
      approveLine: () => "",
      ...CHANT_DEFAULTS,
      runChantInProcess: async (argv) => (calls.push(argv), 0),
    }));
    try {
      expect(await main(["resume", "--wave", "1"], capture())).toBe(0);
      expect(calls).toEqual([["run", "resume", "--op", "pulumi-up", "--gate", "wave-1"]]);
    } finally {
      setChantProductForTests("reset");
    }
  });

  it("exits 1 on an unknown command", async () => {
    const io = capture();
    expect(await main(["apply"], io)).toBe(1);
    expect(io.stderr.join("\n")).toContain("unknown command 'apply'");
  });
});

describe("exit codes", () => {
  it("are chant's table, with chant#4624's misplaced", () => {
    expect(EXIT).toEqual({ done: 0, failed: 1, drift: 2, waiting: 3, moved: 4, held: 5, superseded: 6, denied: 7, declined: 8, misplaced: 9 });
  });
});

describe("placement", () => {
  // plywood holds words; chant runs pulumi, plunge and git (CONTRIBUTING.md).
  // plywood upgrade (plywood#23) spawns npm and npx; plywood view starts behold through chant's viewer.
  it("no module under src runs pulumi, plunge or git", () => {
    const src = join(import.meta.dirname, "../src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(src, f), "utf8");
      if (f === "upgrade.ts") {
        expect([...text.matchAll(/\bexec\("([^"]+)"/g)].map((m) => m[1])).toEqual(["npm", "npm", "npx"]);
        continue;
      }
      expect(text, f).not.toMatch(/node:child_process|["']child_process["']|\bexeca\b|Bun\.spawn/);
    }
  });
});
