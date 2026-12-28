/** `--json` prints one JSON object on stdout, on a failure as on a success. */
import { afterEach, describe, expect, it } from "vitest";
import { chantProduct, setChantProductForTests } from "../src/chant-product";
import { INIT, repository, TWO_PROJECTS } from "./repository";

afterEach(() => setChantProductForTests("reset"));

const ORIGIN = "https://github.com/acme/infra.git";
const one = (out: string[]): Record<string, unknown> => {
  expect(out).toHaveLength(1);
  return JSON.parse(out[0]!) as Record<string, unknown>;
};

describe("--json on a failure", () => {
  it.each([
    ["packages", ["packages"]],
    ["query", ["query", "audit"]],
    // An unknown forge fails before any request, so the case holds in a forge job too.
    ["forge check", ["forge", "check", "--forge", "nope"]],
    ["state export", ["state", "export"]],
    ["check", ["check"]],
    ["preview", ["preview"]],
    ["up", ["up", "--pr"]],
    ["approve", ["approve"]],
    ["ci", ["ci", "--forge"]],
    ["ci", ["ci", "--nope"]],
    ["upgrade", ["upgrade", "--nope"]],
    ["init", ["init", "--nope"]],
    ["control", ["control"]],
    ["guard", ["guard"]],
    ["notify", ["notify"]],
  ])("%s says why in error (%j)", async (command, argv) => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "stacks: { shop/dev: {} }\n" });
    const ran = await r.run([...argv, "--json"]);
    expect(ran.code).not.toBe(0);
    const said = one(ran.out);
    expect(said).toMatchObject({ schema: 1, command, ok: false, exitCode: ran.code });
    expect(said.error).toEqual(expect.stringMatching(/\S/));
  });

  it("drift keeps its own object, with each stack's error", async () => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "stacks: { shop/dev: {} }\n" });
    const ran = await r.run(["drift", "--json"]);
    expect(ran.code).not.toBe(0);
    expect(JSON.stringify(one(ran.out).results)).toMatch(/error/);
  });

  it("prints one object when a command throws, and throws on", async () => {
    setChantProductForTests({ ...(await chantProduct()), runChantInProcess: () => Promise.reject(new Error("the ledger is locked")) });
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "promotion: [dev, prod]\n" });
    const out: string[] = [];
    const { main } = await import("../src/cli");
    const was = process.cwd();
    process.chdir(r.dir);
    try {
      await expect(main(["pause", "dev", "--reason", "an incident", "--json"], { out: (s) => out.push(s), err: () => {} })).rejects.toThrow("the ledger is locked");
    } finally {
      process.chdir(was);
    }
    expect(one(out)).toMatchObject({ command: "pause", ok: false, error: "the ledger is locked" });
  });
});

describe("plywood ci --json", () => {
  it("prints one object for --check, with promotion and without", async () => {
    const r = repository(TWO_PROJECTS, ORIGIN);
    expect((await r.run([...INIT, "--preset", "merge"])).code).toBe(0);
    const none = await r.run(["ci", "--check", "--json"]);
    expect(none.code).toBe(0);
    expect(one(none.out)).toMatchObject({ command: "ci", ok: true, check: true, promotion: false });
    r.write("plywood.yml", "promotion: [dev, prod]\n");
    expect((await r.run(INIT)).code).toBe(0);
    r.write(".chant/pipeline.ts", "export default {};\n");
    const stale = await r.run(["ci", "--check", "--json"]);
    expect(stale.code).not.toBe(0);
    expect(one(stale.out)).toMatchObject({ command: "ci", ok: false, check: true, promotion: true, error: expect.stringMatching(/\S/) });
    expect(one((await r.run(["ci", "--json"])).out)).toMatchObject({ command: "ci", ok: true, exitCode: 0 });
    const current = await r.run(["ci", "--check", "--json"]);
    expect(current.code, current.err).toBe(0);
    expect(one(current.out)).toMatchObject({ command: "ci", ok: true, check: true, promotion: true });
  }, 60_000);

  it("prints the failure alone when a later file fails", async () => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "review: { key_secret: REVIEW_KEY }\n" }, ORIGIN);
    expect((await r.run(INIT)).code).toBe(0);
    const real = await chantProduct();
    setChantProductForTests({ ...real, runChantInProcess: async (argv, words, options) => (argv.some((a) => a.includes("plywood-review")) ? 3 : real.runChantInProcess(argv, words, options)) });
    const ran = await r.run(["ci", "--json"]);
    expect(ran.code).toBe(3);
    expect(one(ran.out)).toMatchObject({ command: "ci", ok: false, exitCode: 3, error: expect.stringMatching(/\S/) });
  }, 60_000);
});
