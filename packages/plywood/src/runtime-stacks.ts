/**
 * `apply.runtime.stacks` against the repository's stacks and waves, for
 * `plywood config check` and `plywood init`: each glob matches a stack, and
 * each wave's stacks update all on the runtime or all on the forge's runner.
 * `plywood ci` holds the committed waves to the same rule as it writes their
 * jobs (src/jobs.ts `withJobSettings`, src/pipeline-jobs.ts).
 */
import { applyRuntimeOf, applyWhenOf, mixedWaveProblem, unmatchedStacksProblem } from "./config/apply";
import { listedPromotionStacks, promotionOf, promotionTargets, stageTargetsOf, type PromotionStack } from "./config/promotion";
import { stacksOf, wavesMappingOf } from "./config/stacks";
import { error, type ConfigProblem, type RawConfig } from "./config/types";
import { wavesOf } from "./init/render";
import { orderWaves, type StackEdge } from "./stack-order";

/** The problem with `apply.runtime.stacks` for `stacks` and the waves a merge runs. Under `promotion` those are the first environment's, and each later one's hold the same projects' stacks there. */
export function runtimeStacksProblem(doc: RawConfig, stacks: readonly PromotionStack[], waves: ReadonlyArray<{ name: string; stacks: ReadonlyArray<{ key: string }> }>): string | undefined {
  const r = applyRuntimeOf(doc);
  if (!r?.stacks || applyWhenOf(doc) === "pull-request") return undefined;
  const none = unmatchedStacksProblem(r, stacks.map((s) => s.key));
  if (none) return none;
  const promotion = promotionOf(doc);
  const components = promotion ? promotionTargets(promotion, stacks, stageTargetsOf(doc)).components : [];
  for (const wave of waves) {
    const keys = wave.stacks.map((s) => s.key);
    for (const env of promotion ?? [undefined]) {
      const there = env === undefined ? keys : components.filter((c) => Object.values(c.byEnvironment).some((key) => key !== undefined && keys.includes(key))).flatMap((c) => c.byEnvironment[env] ?? []);
      const mixed = mixedWaveProblem(r, env === undefined ? wave.name : `${wave.name} of ${env}`, there);
      if (mixed) return mixed;
    }
  }
  return undefined;
}

/** The same for the stacks plywood.yml lists, in the waves its `waves` and `reads` (src/sharing.ts `checkoutReads`) give them. */
export function listedRuntimeStacks(doc: RawConfig, reads: readonly StackEdge[]): ConfigProblem[] {
  const stacks = listedPromotionStacks(doc);
  if (!applyRuntimeOf(doc)?.stacks || stacks.length === 0) return [];
  const settings = stacksOf(doc);
  const promotion = promotionOf(doc);
  const first = promotion && new Set(promotionTargets(promotion, stacks, stageTargetsOf(doc)).components.map((c) => c.byEnvironment[promotion[0]!]));
  const merged = stacks.filter((s) => !first || first.has(s.key)).map((s) => ({ ...s, dir: settings[s.key]?.dir ?? "." }));
  const { waves } = orderWaves(wavesOf(merged, Array.isArray(doc.waves) ? (doc.waves as string[][]) : undefined), reads, wavesMappingOf(doc).canary);
  const problem = runtimeStacksProblem(doc, stacks, waves);
  return problem ? [error("apply.runtime.stacks", problem)] : [];
}
