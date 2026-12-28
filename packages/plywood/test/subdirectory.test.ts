/** plywood below the repository's root: the plywood.yml above is used, and every path is read and written where it is. */
import { describe, expect, it } from "vitest";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";

async function made() {
  const r = repository(TWO_PROJECTS, ORIGIN);
  expect((await r.run([...INIT, "--preset", "merge"])).code).toBe(0);
  return r;
}

describe("a command run below the repository's root", () => {
  it("ci writes the root's workflows, and none below", async () => {
    const [root, below] = [await made(), await made()];
    const yml = `${root.read("plywood.yml")}review_stacks: { template: shop/dev }\ndrift: { schedule: "0 6 * * *" }\nreview: { key_secret: REVIEW_KEY }\nagent: { comment: true, key_secret: AGENT_KEY, max_runs: 5 }\nrespond: { commit: true }\n`;
    for (const r of [root, below]) r.write("plywood.yml", yml);
    const at = await root.run(["ci"]);
    expect(at.code, at.err).toBe(0);
    const ran = await below.run(["ci"], "shop");
    expect(ran.code, ran.err).toBe(0);
    expect(ran.err).toContain("using ../plywood.yml");
    expect(Object.keys(below.files())).toEqual(Object.keys(root.files()));
    expect(below.files()).toEqual(root.files());
  }, 60_000);

  it("ci --output, --file and the other paths a person types are read from the directory they are in", async () => {
    const r = await made();
    const ran = await r.run(["ci", "--output", "own.yml"], "shop");
    expect(ran.code, ran.err).toBe(0);
    expect(r.has("shop/own.yml")).toBe(true);
    r.write("shop/bad.yml", "nonsense: 1\n");
    expect((await r.run(["check", "--file", "bad.yml", "--base", "HEAD"], "shop")).err).toContain("nonsense");
  }, 60_000);

  it("up reads the waves spec at the root", async () => {
    const r = await made();
    const ran = await r.run(["up", "--wave", "9"], "shop");
    expect(ran.code).toBe(1);
    expect(ran.err).toContain("so there is no wave 9");
  }, 60_000);

  it("control init and guard install write at the root", async () => {
    const r = repository(TWO_PROJECTS, ORIGIN);
    expect((await r.run(["control", "init"], "shop")).code).toBe(0);
    expect((await r.run(["guard", "install"], "shop")).code).toBe(0);
    expect((await r.run(["guard", "install", "--dir", "."], "net")).code).toBe(0);
    const files = Object.keys(r.files());
    expect(files.some((f) => f.startsWith(".github/workflows/"))).toBe(true);
    expect(files.some((f) => f.startsWith(".claude/"))).toBe(true);
    expect(files.filter((f) => f.startsWith("shop/") && !f.startsWith("shop/Pulumi"))).toEqual([]);
    expect(files.some((f) => f.startsWith("net/.claude/"))).toBe(true);
  });
});
