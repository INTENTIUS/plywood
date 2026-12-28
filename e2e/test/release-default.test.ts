/**
 * The bench's promotion overlays with the delivery plywood gives them by
 * default. Each overlay names `apply: { when: merge }` for its scenario;
 * without that line `promotion` alone delivers by release, and plywood init
 * and ci write that repository's files.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyWhenOf } from "../../packages/plywood/src/config/apply";
import { parseConfig } from "../../packages/plywood/src/config/index";
import { INIT, repository } from "../../packages/plywood/test/repository";
import { readOverlay } from "../overlays";
import { BASE_OVERLAYS_DIR } from "../scenarios";

const BASE = readFileSync(join(import.meta.dirname, "..", "scenarios", "base", "plywood.yml"), "utf8");
const MERGE = "apply: { when: merge }\n";
const WORKFLOWS = ".forgejo/workflows";
const STAGES = ["dev", "staging", "prod-us", "prod-eu"];
const SHOP = Object.fromEntries([["Pulumi.yaml", "name: shop\nruntime: yaml\n"], ...STAGES.map((s) => [`Pulumi.${s}.yaml`, "config: {}\n"])]) as Record<string, string>;
const staged = readdirSync(BASE_OVERLAYS_DIR)
  .map((f) => f.replace(/\.json$/, ""))
  .filter((name) => readOverlay(BASE_OVERLAYS_DIR, name).append?.["plywood.yml"]?.includes("promotion:"));

/** The files plywood writes for the bench's repository with `overlay`, and with its delivery line left out where `byDefault`. */
async function written(overlay: string, byDefault: boolean): Promise<{ yml: string; files: Record<string, string> }> {
  const spec = readOverlay(BASE_OVERLAYS_DIR, overlay);
  const append = spec.append!["plywood.yml"]!;
  expect(append).toContain(MERGE);
  const yml = BASE + (byDefault ? append.replace(MERGE, "") : append);
  const r = repository({ ...SHOP, ...((spec.files ?? {}) as Record<string, string>), "plywood.yml": yml });
  const checked = await r.run(["config", "check"]);
  expect(checked.code, checked.err).toBe(0);
  for (const argv of [INIT, ["ci"], ["ci", "--check"]]) {
    const ran = await r.run(argv);
    expect(ran.code, `${argv.join(" ")}: ${ran.err}`).toBe(0);
  }
  return { yml, files: r.files() };
}

describe("a promotion overlay without its apply line", () => {
  it.each(staged)("%s delivers by release", async (overlay) => {
    const { yml, files } = await written(overlay, true);
    expect(applyWhenOf(parseConfig(yml).doc)).toBe("release");
    // A merge cuts the release and updates nothing; every stage, the first one too, is a promote.
    expect(Object.keys(files)).toContain(`${WORKFLOWS}/plywood-release.yml`);
    expect(Object.keys(files)).not.toContain(`${WORKFLOWS}/plywood-dev.yml`);
    expect(Object.keys(files)).not.toContain(`${WORKFLOWS}/pulumi-up.yml`);
    const promote = files[`${WORKFLOWS}/plywood-promote.yml`]!;
    for (const stage of STAGES) expect(promote, stage).toMatch(new RegExp(`\\b${stage}\\b`));
  }, 60_000);

  it("updates the first environment on merge with the line", async () => {
    const { files } = await written("promotion", false);
    expect(Object.keys(files)).toContain(`${WORKFLOWS}/plywood-dev.yml`);
    expect(Object.keys(files)).not.toContain(`${WORKFLOWS}/plywood-release.yml`);
  }, 60_000);
});
