/**
 * `plywood approve release --plan <digest>`: the op the approval is recorded
 * under, by the gate that waits on the digest. The real run is
 * promotion.test.ts, where the line a gated component prints clears its gate.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PendingApproval } from "@intentius/chant/product/api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setChantProductForTests, type ChantProduct } from "../src/chant-product";
import { EXIT } from "../src/exit-codes";
import { approve } from "../src/up";
import { fakeOf } from "./fake-of";

const waiting: PendingApproval[] = [];
vi.mock("@intentius/chant/ci-product", async (original) => ({
  ...(await original<object>()),
  pendingApprovals: async (i: { env: string; plan?: string }) => waiting.filter((p) => p.environment === i.env && (i.plan === undefined || p.digest === i.plan)),
}));

const PLAN = `jcs1-sha256:${"a".repeat(64)}`;
const fact = (op: string, environment: string, more: Partial<PendingApproval> = {}): PendingApproval => ({
  kind: "component", op, gate: "release", digest: PLAN, environment, matched: "planDigest",
  timestamp: "2026-10-27T10:00:00Z", expiresAt: "2026-11-03T10:00:00Z", approve: [], ...more,
});

let calls: string[][] = [];
beforeEach(() => {
  calls = [];
  waiting.length = 0;
  setChantProductForTests(fakeOf<ChantProduct>({ runChantInProcess: async (argv) => (calls.push(argv), 0) }));
});
afterEach(() => setChantProductForTests("reset"));

async function run(...args: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "plywood-release-gate-"));
  writeFileSync(join(cwd, "plywood.yml"), "stacks:\n  shop/dev: {}\n  shop/prod: {}\npromotion: [dev, prod]\n");
  const err: string[] = [];
  const code = await approve(["release", ...args], false, EXIT, { cwd, env: {}, out: () => {}, err: (s) => void err.push(s) });
  return { code, said: err.join("\n") };
}

it("records under the component whose gate waits on the digest, in its environment", async () => {
  waiting.push(fact("shop", "dev"));
  expect((await run("--plan", PLAN, "--approver", "bo")).code).toBe(EXIT.done);
  expect(calls).toEqual([["approve", "shop", "release", "--plan", PLAN, "--approver", "bo", "--env", "dev"]]);
});

it("keeps chant's release op for a promote's change set, for a digest nothing waits on, and under --op", async () => {
  waiting.push(fact("release", "prod"));
  await run("--plan", PLAN);
  waiting.length = 0;
  await run("--plan", PLAN);
  waiting.push(fact("shop", "dev"));
  await run("--plan", PLAN, "--op", "release");
  // The digest names a release here, and an approval of it is not one of the component's plan.
  waiting.splice(0, 1, fact("shop", "dev", { matched: "releaseDigest" }));
  await run("--plan", PLAN);
  expect(calls).toEqual(Array.from({ length: 4 }, () => ["approve", "release", "release", "--plan", PLAN]));
});

it("records nothing when two gates wait on one digest, and prints the line for each", async () => {
  waiting.push(fact("shop", "dev"), fact("shop", "prod"));
  const both = await run("--plan", PLAN);
  expect(both.code).toBe(EXIT.failed);
  expect(calls).toEqual([]);
  expect(both.said).toContain(`plywood approve release --op shop --env dev --plan ${PLAN}`);
  expect((await run("--plan", PLAN, "--env", "prod")).code).toBe(EXIT.done);
  expect(calls).toEqual([["approve", "shop", "release", "--plan", PLAN, "--env", "prod"]]);
});
