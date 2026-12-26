/**
 * chant's product pipeline (`@intentius/chant/ci-product`, chant#4550),
 * imported on first use. Tests stand in a fake with
 * {@link setChantProductForTests}.
 */
import type { CiProductModule, ForgeKind as ChantForgeKind } from "@intentius/chant/product/api";

export type { CiProductModule as ChantProduct, CiProductWords as ProductWords, PendingGateByPlan, ProductActionRequest, ProductPipelineJobs, ProductPipelineOptions } from "@intentius/chant/product/api";

/** The forges plywood writes jobs for: chant's, without Azure DevOps, which plywood refuses by name. */
export type ForgeKind = Exclude<ChantForgeKind, "azure-devops">;

declare const __PLYWOOD_CHANT__: string | undefined;

/** The chant version this bundle was built with, set by scripts/build-cli.mjs. */
export const BUILT_CHANT = typeof __PLYWOOD_CHANT__ === "string" ? __PLYWOOD_CHANT__ : "unknown";

let cached: Promise<CiProductModule> | undefined;

/** chant's product pipeline. */
export function chantProduct(): Promise<CiProductModule> {
  cached ??= import("@intentius/chant/ci-product");
  return cached;
}

/** Tests stand in a fake chant. `reset` goes back to the real import. */
export function setChantProductForTests(fake: CiProductModule | "reset"): void {
  cached = fake === "reset" ? undefined : Promise.resolve(fake);
}
