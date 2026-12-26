/**
 * `.chant/pipeline.ts` from plywood.yml (plywood#156): `promotion` and the
 * waves build chant's pipeline declaration (chant#5324), which chant folds
 * to the spec the waves and promote jobs read. plywood maps its keys onto
 * chant's `pipelineFromConfig` and writes the file with `pipelineSource`;
 * `plywood ci --check` runs `checkPipelineFile`. Every mechanism is chant's:
 * stage gates, holds, freezes, soaks, the canary, risk, rollback on a failed
 * verify, the stage graph, release artifacts and agent steps.
 *
 *   stages        one per environment of `promotion`, first to last
 *   waves         the first stage's are the waves spec's
 *                 (`.chant/op-waves/pulumi-up.spec.json`); each later
 *                 stage's are the same waves over that environment's stacks
 *                 (src/config/promotion.ts `promotionTargets`)
 *   the canary    `waves.canary`'s wave, first in each stage, marked `canary`
 *   stage keys    `environments.<name>`'s, as chant's vocabulary names them,
 *                 `risk` and `replan_dependents` among them (chant#5425);
 *                 plywood's approval rules in chant's shape, and a stage
 *                 risk without `approve_above` takes the top-level one
 *   approval      a stage with rules and no `approval` anywhere takes
 *                 `pr-review` (src/config/approval.ts `approvalOf`)
 *   defaults      the waves spec's op, step, runner, notify, hooks, holds
 *                 and approvals; `replan_dependents` and `risk.approve_above`
 *   release       cut once the first stage updated, as plywood's bin
 *
 * Nothing here runs pulumi, plunge or git.
 */
import type { OpWavesSpec } from "@intentius/chant/op";
import type { PipelineConfigInput, PipelineDeclaration, PipelineEnvironmentConfig } from "@intentius/chant/pipeline";
import { approvalOf, approvalSet, gateOf, quorumOf, RULES_DEFAULT_APPROVAL, type ApprovalRulesSettings } from "./config/approval";
import { promotionOf, promotionTargets, stageTargetsOf, type PromotionStack } from "./config/promotion";
import { stacksOf } from "./config/stacks";
import { replanDependentsOf } from "./config/stage";
import { isObject, type RawConfig } from "./config/types";
import type { ChantGatePolicy } from "./chant-config";
import { BIN, PRODUCT } from "./words";

/** The file chant reads, beside chant.config.ts. */
export const PIPELINE_FILE = ".chant/pipeline.ts";

/** The pipeline's name: the op its stage gates are recorded under, and the stage specs' prefix (`plywood-<stage>`). */
export const PIPELINE_NAME = PRODUCT;

/** What the file's header names. */
export const PIPELINE_SOURCE = { product: PRODUCT, config: "plywood.yml", command: `${PRODUCT} ci` } as const;

/** The keys of a stage entry plywood keeps to itself or maps on its own, so `pipelineFromConfig` does not read them. */
const OWN_KEYS = new Set(["targets", "config", "secrets", "imports", "risk", "replan_dependents", "approval_rules"]);

/** A wave as the waves spec holds it. */
export type SpecWave = PipelineConfigInput["waves"][string][number];

/** One stack as a later stage's run takes it: its key and the pulumi-up step's input there. */
export interface StageStack {
  key: string;
  project: string;
  input: Record<string, unknown>;
  /** `stacks.<key>.gate`, when plywood.yml sets one. */
  gate?: ChantGatePolicy;
}

/** The waves spec's wave marked `canary` when `waves.canary` puts its stacks in a first wave of their own (plywood#18). */
export function withCanaryWave(waves: readonly SpecWave[], doc: RawConfig): SpecWave[] {
  const canary = isObject(doc.waves) && Array.isArray(doc.waves.canary) && doc.waves.canary.length > 0;
  return waves.map((w, i) => (canary && i === 0 && w.name === "canary" ? { ...w, canary: true } : { ...w }));
}

/**
 * Each stage's waves: the waves spec's waves over that environment's
 * stacks. A run's stack is moved to the stack its project updates in the
 * stage (the same stack in the first stage); a wave's gate is the strictest
 * `stacks.<key>.gate` of its stacks there, and absent when none sets one, so
 * the stage's gate holds. A wave's forge environment and job groups are left
 * for the caller to work out again for the stage's stacks.
 */
export async function stageWaves(first: readonly SpecWave[], promotion: readonly string[], byEnv: ReadonlyMap<string, Readonly<Record<string, StageStack>>>): Promise<{ waves: Record<string, SpecWave[]>; problems: string[] }> {
  const { strictestGate, wavesPerStage } = await chantPipeline();
  const problems: string[] = [];
  const projectOf = new Map(Object.values(byEnv.get(promotion[0]!) ?? {}).map((s) => [s.key, s.project]));
  const waves = wavesPerStage({
    stages: promotion,
    waves: first,
    run: (r, env, w) => {
      const project = projectOf.get(r.target) ?? (typeof r.input?.member === "string" ? r.input.member : r.target.split("/")[0]!);
      const s = byEnv.get(env)?.[project];
      if (s) return { ...r, target: s.key, input: { ...r.input, ...s.input } };
      problems.push(`${project} has no stack in environment ${env}, so its run in wave ${w.name} has no target there`);
      return undefined;
    },
    empty: "keep",
    wave: ({ environment: _environment, jobs: _jobs, gate: _gate, ...rest }, runs, env) => {
      const updated = Object.values(byEnv.get(env) ?? {}).filter((s) => runs.some((r) => r.target === s.key));
      const gate = strictestGate(updated.map((s) => s.gate));
      return { ...rest, ...(gate ? { gate } : {}) };
    },
  });
  return { waves, problems };
}

/**
 * Each environment's stack per project, as later stages take them, from the
 * stacks `plywood init` finds and plywood.yml's `targets`. `input` makes the
 * pulumi-up step's input for a stack.
 */
export function stagesByEnv(
  doc: RawConfig,
  stacks: ReadonlyArray<PromotionStack>,
  input: (key: string) => Record<string, unknown>,
): { byEnv: Map<string, Record<string, StageStack>>; problems: string[] } {
  const promotion = promotionOf(doc) ?? [];
  const { projects, problems } = promotionTargets(promotion, stacks, stageTargetsOf(doc));
  const listed = stacksOf(doc);
  const byEnv = new Map<string, Record<string, StageStack>>();
  for (const env of promotion) {
    const entry: Record<string, StageStack> = {};
    for (const p of projects) {
      const key = p.byEnv[env];
      if (key === undefined) continue;
      const gate = listed[key]?.gate;
      entry[p.project] = { key, project: p.project, input: input(key), ...(gate ? { gate } : {}) };
    }
    byEnv.set(env, entry);
  }
  return { byEnv, problems };
}

/**
 * A stage entry as chant's `pipelineFromConfig` reads it: plywood's own keys
 * left out, its approval rules (the stage's and its risk's) in chant's
 * shape, `replan_dependents` checked, and `approval: pr-review` on a stage
 * that has rules where neither it nor plywood.yml sets `approval`.
 */
export function chantEnvironment(entry: Record<string, unknown> | undefined, doc: RawConfig = {}): PipelineEnvironmentConfig {
  if (!entry) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) if (!OWN_KEYS.has(k)) out[k] = structuredClone(v);
  if (entry.approval_rules !== undefined) out.approval_rules = quorumOf(entry.approval_rules as ApprovalRulesSettings);
  const risk = isObject(entry.risk) ? entry.risk : undefined;
  if (risk) {
    out.risk = {
      ...(typeof risk.approve_above === "number" ? { approve_above: risk.approve_above } : {}),
      ...(risk.approval_rules !== undefined ? { approval_rules: quorumOf(risk.approval_rules as ApprovalRulesSettings) } : {}),
    };
  }
  const replan = replanDependentsOf(entry.replan_dependents);
  if (replan) out.replan_dependents = replan;
  const rules = entry.approval_rules !== undefined || risk?.approval_rules !== undefined;
  if (rules && !approvalSet(entry.approval) && !approvalSet(doc.approval)) out.approval = RULES_DEFAULT_APPROVAL;
  return out as PipelineEnvironmentConfig;
}

/** The op-waves settings every stage shares, from the waves spec: chant's `defaults`. */
export function pipelineDefaults(spec: OpWavesSpec): NonNullable<PipelineConfigInput["defaults"]> {
  const { op, step, runner, notify, hooks, holds, point } = structuredClone(spec);
  const out: NonNullable<PipelineConfigInput["defaults"]> = Object.fromEntries(Object.entries({ op, step, runner, notify, hooks, holds, point }).filter(([, v]) => v !== undefined));
  if (spec.approvals) {
    const { quorum: _quorum, ...approvals } = spec.approvals;
    if (Object.keys(approvals).length) out.approvals = approvals;
  }
  return out;
}

/** What {@link pipelineInput} takes. */
export interface PipelineInputs {
  doc: RawConfig;
  /** Each stage's waves (src/pipeline.ts {@link stageWaves}). */
  waves: Record<string, SpecWave[]>;
  /** The waves spec the first stage's waves come from, for the defaults. */
  spec: OpWavesSpec;
  /** The waves spec's `control`, told once the first stage updated. */
  control?: OpWavesSpec["control"];
}

/** chant's `pipelineFromConfig` input from plywood.yml. */
export function pipelineInput(i: PipelineInputs): PipelineConfigInput {
  const { doc } = i;
  const promotion = promotionOf(doc) ?? [];
  const entries = isObject(doc.environments) ? (doc.environments as Record<string, unknown>) : {};
  const release = isObject(doc.release) ? doc.release : {};
  const replan = replanDependentsOf(doc.replan_dependents);
  return {
    name: PIPELINE_NAME,
    promotion,
    environments: Object.fromEntries(promotion.map((env) => [env, chantEnvironment(isObject(entries[env]) ? (entries[env] as Record<string, unknown>) : undefined, doc)])),
    ...(doc.approval_rules !== undefined ? { approvalRules: quorumOf(doc.approval_rules as ApprovalRulesSettings) as PipelineConfigInput["approvalRules"] } : {}),
    gate: gateOf(doc),
    approval: approvalOf(doc),
    waves: i.waves,
    // chant refuses a canary wave with no wave after it or no check to soak on, so there its stacks still update first, unmarked.
    canary: "where-it-holds",
    defaults: pipelineDefaults(i.spec),
    // The risk score the first stage's waves make, which a promote into a later stage reads (chant#5387).
    ...(isObject(doc.risk) && typeof doc.risk.approve_above === "number" ? { risk: { approve_above: doc.risk.approve_above } } : {}),
    ...(replan ? { replanDependents: replan } : {}),
    release: { cut: release.cut !== false, label: typeof release.label === "string" ? release.label : "auto", bin: BIN.split(" ") },
    ...(i.control ? { control: i.control } : {}),
    ...(isObject(doc.recheck) && typeof doc.recheck.schedule === "string" ? { recheck: { schedule: doc.recheck.schedule } } : {}),
  };
}

/** chant's pipeline helpers, loaded on first use. */
export async function chantPipeline(): Promise<typeof import("@intentius/chant/pipeline")> {
  return import("@intentius/chant/pipeline");
}

/** The declaration and the file's text, through chant's helpers. Throws chant's message when the declaration does not check. */
export async function pipelineFile(i: PipelineInputs): Promise<{ declaration: PipelineDeclaration; text: string }> {
  const chant = await chantPipeline();
  const declaration = chant.pipelineFromConfig(pipelineInput(i));
  return { declaration, text: chant.pipelineSource(declaration, { ...PIPELINE_SOURCE }) };
}
