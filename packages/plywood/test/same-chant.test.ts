import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { comparePins, main, type Manifest } from "../../../scripts/same-chant.mjs";

const manifest = (path: string, dependencies: Record<string, string>, devDependencies: Record<string, string> = {}): Manifest => ({
  path,
  json: { dependencies, devDependencies },
});
const chant = (version: string, lexicons: Record<string, string> = {}) => ({
  "@intentius/chant": version,
  ...Object.fromEntries(Object.entries(lexicons).map(([name, v]) => [`@intentius/chant-lexicon-${name}`, v])),
});

describe("comparePins", () => {
  it("passes on the same chant and shared lexicons, and ignores a lexicon only one side has", () => {
    const own = [manifest("package.json", {}, chant("1.0.0")), manifest("p", chant("1.0.0", { github: "1.0.1", pulumi: "1.0.2" }))];
    const peer = [manifest("t", chant("1.0.0", { terraform: "9.9.9" }), chant("1.0.0", { github: "1.0.1" }))];
    expect(comparePins(own, peer)).toEqual({ shared: ["@intentius/chant", "@intentius/chant-lexicon-github"], problems: [] });
  });

  it("names a chant pin that differs, with the manifests that hold each version", () => {
    expect(comparePins([manifest("a", chant("1.0.0"))], [manifest("b", chant("1.0.1"))]).problems).toEqual([
      "@intentius/chant: plywood pins 1.0.0 (a), terragucci pins 1.0.1 (b)",
    ]);
  });

  it("names a shared lexicon that differs", () => {
    const problems = comparePins([manifest("a", chant("1.0.0", { gitlab: "1.0.0" }))], [manifest("b", chant("1.0.0", { gitlab: "1.0.3" }))]).problems;
    expect(problems).toEqual(["@intentius/chant-lexicon-gitlab: plywood pins 1.0.0 (a), terragucci pins 1.0.3 (b)"]);
  });

  it("fails when one side's own manifests disagree", () => {
    const problems = comparePins([manifest("a", chant("1.0.0")), manifest("b", chant("1.0.1"))], [manifest("t", chant("1.0.0"))]).problems;
    expect(problems).toEqual(["@intentius/chant: plywood pins 1.0.0 (a) and 1.0.1 (b), terragucci pins 1.0.0 (t)"]);
  });

  it("fails when a side pins no chant, so an empty read does not pass", () => {
    expect(comparePins([manifest("a", chant("1.0.0"))], [manifest("t", {})]).problems).toEqual(["terragucci pins no @intentius/chant"]);
  });
});

describe("main", () => {
  const repo = (files: Record<string, Record<string, string>>): string => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-same-chant-"));
    for (const [path, dependencies] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), JSON.stringify({ dependencies }));
    }
    return dir;
  };
  const own = () => repo({ "package.json": chant("1.0.0"), "packages/plywood/package.json": chant("1.0.0") });
  const peer = (version: string) => repo({ "package.json": chant(version), "packages/terragucci/package.json": chant(version) });
  const quiet = { out: () => {}, err: () => {} };

  it("exits 0 on matching pins and 1 on differing ones, read from a --peer checkout", async () => {
    expect(await main(["--peer", peer("1.0.0")], { root: own(), ...quiet })).toBe(0);
    expect(await main(["--peer", peer("1.0.1")], { root: own(), ...quiet })).toBe(1);
  });

  it("exits 2 when a manifest cannot be read or the arguments are wrong", async () => {
    expect(await main(["--peer", join(tmpdir(), "plywood-no-such-checkout")], { root: own(), ...quiet })).toBe(2);
    expect(await main(["--peer"], { root: own(), ...quiet })).toBe(2);
  });
});
