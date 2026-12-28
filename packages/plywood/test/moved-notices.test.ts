/** The defaults that moved, as each command that writes the workflows says them: once, on stderr, before it writes. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ci, type StageIo } from "../src/stages";
import { upgrade, type Exec } from "../src/upgrade";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";
const YML = "stacks: { shop/dev: {}, shop/prod: {}, net/dev: {}, net/prod: {} }\nreview_stacks: { template: shop/dev }\n";
const IDS = ["config.locks.when", "stage.merge approval coverage", "config.ephemeral.ttl"];
const LINES = [/locks are taken at up.*locks\.when: preview/, /each wave a merge applies waits.*apply\.approval: pull-request/, /taken down 24h.*ephemeral\.ttl: 72h/];
const times = (text: string, line: RegExp): number => text.split("\n").filter((l) => line.test(l)).length;

describe("the defaults that moved", () => {
  it.each([["ci", ["ci"]], ["init", INIT]] as const)("are said once by %s, and are in its JSON object", async (_name, argv) => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": YML }, ORIGIN);
    expect((await r.run(INIT)).code).toBe(0);
    const ran = await r.run([...argv, "--json"]);
    expect(ran.code, ran.err).toBe(0);
    for (const line of LINES) expect(times(ran.err, line), `${line}`).toBe(1);
    const moved = (JSON.parse(ran.out.at(-1)!) as { moved: Array<{ id: string }> }).moved.map((m) => m.id);
    expect(moved).toEqual(expect.arrayContaining(IDS));
  }, 60_000);

  it.each(["ci", "init"] as const)("are said by %s before it writes a file", async (name) => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": YML }, ORIGIN);
    const seen: string[][] = [];
    const before = Object.keys(r.files());
    const io: StageIo = { cwd: r.dir, env: {}, out: () => {}, err: (l) => void (/ttl: 72h/.test(l) && seen.push(Object.keys(r.files()))) };
    if (name === "ci") await ci([], false, EXIT, io);
    else await runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, io);
    expect(seen).toEqual([before]);
    expect(Object.keys(r.files()).length).toBeGreaterThan(before.length);
  }, 60_000);

  it("say nothing in a repository init sets up, which had no default before", async () => {
    const ran = await repository(TWO_PROJECTS, ORIGIN).run(INIT);
    expect(ran.code).toBe(0);
    expect(ran.err).not.toMatch(/to keep it/);
  }, 60_000);

  it.each([false, true])("are said once by upgrade, its plywood ci included (--json %s)", async (json) => {
    const r = repository({ "plywood.yml": `forge: github\n${YML}`, "package.json": JSON.stringify({ devDependencies: { "@intentius/plywood": "0.1.0", "@intentius/chant": "0.124.54" } }) });
    const newer = { id: "config.new", from: 1, to: 2, notice: "plywood: a default the new release moved" };
    let pins: string | undefined;
    const exec: Exec = async (bin, args, opts) => {
      if (args[0] === "view") return { code: 0, stdout: JSON.stringify({ version: "0.2.0", dependencies: { "@intentius/chant": "0.125.0" } }), stderr: "" };
      if (bin === "npm") {
        mkdirSync(join(opts.cwd, "node_modules/@intentius/plywood"), { recursive: true });
        writeFileSync(join(opts.cwd, "node_modules/@intentius/plywood/package.json"), '{"version":"0.2.0"}');
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: args.includes("--json") ? `${JSON.stringify({ command: "ci", moved: [newer] })}\n` : "", stderr: `${err.filter((l) => /to keep it/.test(l)).join("\n")}\n${newer.notice}\nplywood ci: done\n` };
    };
    const out: string[] = [];
    const err: string[] = [];
    const io = { cwd: r.dir, env: {}, out: (s: string) => void out.push(s), err: (s: string) => { if (/ttl: 72h/.test(s)) pins ??= r.read("package.json"); err.push(s); }, exec };
    expect(await upgrade([], json, EXIT, io)).toBe(0);
    for (const line of [...LINES, /the new release moved/]) expect(times(err.join("\n"), line), `${line}`).toBe(1);
    expect(pins).toContain('"@intentius/plywood":"0.1.0"');
    if (json) expect((JSON.parse(out[0]!) as { moved: Array<{ id: string }> }).moved.map((m) => m.id)).toEqual(expect.arrayContaining([...IDS, "config.new"]));
  });
});
