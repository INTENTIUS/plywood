import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHANT_DEFAULTS } from "./chant-defaults";
import { setChantProductForTests, type ChantProduct } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { toChantSettings } from "../src/chant-config";
import { checkConfig, parseConfig } from "../src/config/index";
import { reviewStackName } from "../src/config/review-stacks";
import { REVIEW_GATE, reviewSuffixOf } from "../src/review-stacks";
import { componentsFile } from "../src/init/render";
import { workflowPlan } from "../src/stages";
import { approve, approveTarget } from "../src/up";
import type { PRODUCT_WORDS } from "../src/words";

const errors = (text: string) => checkConfig(parseConfig(text)).filter((p) => p.severity === "error");

/** A fake chant product: the jobs chant would name for the words, nothing generated. */
const chant = {
  assertProductWords: (w: unknown) => w,
  productPipelineJobs: (_f: string, _e: string, o: { words: typeof PRODUCT_WORDS }) => ({
    words: { ...o.words },
    plan: { jobName: "plan", command: "npx --no-install plywood components pr-plan --gate up" },
    post: { command: "npx --no-install plywood components pr-post" },
    comments: {},
  }),
  approveLine: () => "",
  ...CHANT_DEFAULTS,
  runChantInProcess: async () => 0,
} as unknown as ChantProduct;


describe("review_stacks", () => {
  it("names each review stack pr-{number}, with an optional suffix, and refuses any other pattern", () => {
    expect(errors("review_stacks: { template: shop/dev }")).toEqual([]);
    expect(errors('review_stacks: { template: shop/dev, name: "pr-{number}-shop", ttl: 72h }')).toEqual([]);
    for (const name of ["review-{number}", "{number}", "pr-{number}/x", "prod", "pr-{number}-Shop"]) {
      expect(errors(`review_stacks: { template: shop/dev, name: "${name}" }`).map((p) => p.key), name).toEqual(["review_stacks.name"]);
    }
    expect(reviewStackName("pr-{number}-shop", 42)).toBe("pr-42-shop");
  });

  it("needs the template as project/stack, and warns when stacks does not list it", () => {
    expect(errors("review_stacks: { template: dev }")[0]!.key).toBe("review_stacks.template");
    const problems = checkConfig(parseConfig("stacks:\n  shop/dev: { dir: infra }\nephemeral: { template: shop/staging }\n"));
    expect(problems).toEqual([expect.objectContaining({ key: "review_stacks.template", severity: "warning" })]);
  });

  it("becomes chant's ci.prEnvironment with the TTL", () => {
    const s = toChantSettings(parseConfig("review_stacks: { template: shop/dev, ttl: 7d }"));
    expect(s.ci.prEnvironment).toEqual({ template: "shop/dev", ttl: "7d", identity: "plan-then-apply" });
    expect(s.pipeline.reviewStackName).toBe("pr-{number}");
  });
});

describe("plywood approve ephemeral", () => {
  afterEach(() => setChantProductForTests("reset"));

  it("is chant's pr-env gate under the pull request's op, by its older word too", () => {
    for (const word of ["ephemeral", "review", "pr-env"]) expect(approveTarget(word, { pr: "12" })).toEqual({ op: "pr-12", gate: REVIEW_GATE });
    expect(approveTarget("ephemeral", {})).toEqual({ error: expect.stringContaining("--pr <n>") });
    // A stage of promotion named review keeps its own gate.
    expect(approveTarget("review", { stages: ["review", "prod"] })).toEqual({ op: "plywood", gate: "review" });
  });

  it("names the new word when the older one is typed", async () => {
    setChantProductForTests(chant);
    const said = async (word: string, yml = "") => {
      const cwd = mkdtempSync(join(tmpdir(), "plywood-ephemeral-"));
      writeFileSync(join(cwd, "plywood.yml"), yml);
      const err: string[] = [];
      expect(await approve([word, "--pr", "12", "--plan", "sha256:abc"], false, EXIT, { cwd, env: {}, out: () => {}, err: (s) => err.push(s) })).toBe(0);
      return err;
    };
    expect(await said("review")).toEqual(["plywood: 'approve review' is now 'approve ephemeral'"]);
    expect(await said("ephemeral")).toEqual([]);
  });
});

describe("the review stack jobs", () => {
  const doc = parseConfig("review_stacks: { template: shop/dev }").doc;

  it("are chant's pr-env jobs when plywood.yml sets review_stacks", () => {
    expect(workflowPlan(chant, doc, "github", "production", undefined).options.prEnvironment).toBe(true);
    expect(workflowPlan(chant, {}, "github", "production", undefined).options.prEnvironment).toBeUndefined();
  });
});

describe("review stacks end to end (chant#4609)", () => {
  it("takes review_stacks.name's suffix as the step's reviewSuffix", () => {
    expect(reviewSuffixOf("pr-{number}-shop")).toBe("shop");
    expect(reviewSuffixOf("pr-{number}")).toBeUndefined();
    expect(reviewSuffixOf(undefined)).toBeUndefined();
  });

  it("writes reviewSuffix on each pulumi-up step only when asked", () => {
    const stacks = [{ key: "shop/dev", project: "shop", stack: "dev", dir: "infra" }] as never;
    expect(componentsFile(stacks, {}, { reviewSuffix: "shop" })).toContain('"reviewSuffix":"shop"');
    expect(componentsFile(stacks)).not.toContain("reviewSuffix");
  });
});
