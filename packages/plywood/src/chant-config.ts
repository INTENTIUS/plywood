/**
 * plywood.yml turned into chant's settings. plywood's keys wrap chant's
 * (plywood#2 ruling A), so plywood.yml never holds a chant key and this
 * module is the one place a plywood key meets chant's name for it.
 *
 * The settings come in three parts:
 *
 *   ci       chant's workspace `ci` block, under chant's own key names
 *            (`ci.workflow`, `ci.locks`, `ci.lockGrain`, `ci.prEnvironment`,
 *            `ci.policy`, `ci.identity`, `ci.reportUrl`, `ci.branches`, `ci.labels`).
 *   members  one entry per stack, as a Pulumi member: its directory, and the
 *            engine and backend chant's pulumi lexicon takes as the member's
 *            config (chant#4559, the first rule `pulumiMemberEngine` asks);
 *            `memberDefaults` for a stack plywood.yml does not list.
 *   pipeline what plywood hands chant's product pipeline in process
 *            (chant#4550 ruling C): gate policy, approval source and rules,
 *            waves, what an open pull request needs before `/plywood up`,
 *            and the image, engine install lines and runners (plywood#12).
 *
 * `ci.lockGrain` is chant#4552's key (ruling A: target, resource or repo),
 * which chant reads at base.
 *
 * Each config group writes its own part (src/config/<group>.ts).
 */
import type { CiResponses } from "@intentius/chant/product/api";
import { GROUPS, type PlywoodConfig } from "./config/index";
import type { AgentSettings, ReviewSettings } from "./config/agents";
import type { DriftSettings } from "./config/drift";
import type { JobSettings } from "./config/jobs";
import type { ChantIdentitySettings } from "./config/identity";
import type { CostSettings } from "./config/cost";
import type {
  CiLockGrain,
  CiLocks,
  CiPrEnvironment,
  CiRunner,
  CiWorkflow,
  ControlSettingsInput,
  GateApprovalSource,
  GatePolicySettings,
  GateQuorumAll,
  GateQuorumAny,
  GateQuorumNode,
  NotifyConfig,
  OpWaveGatePolicy,
  PipelineEvidence,
  WaveSummarySpec,
} from "@intentius/chant/product/api";
import type { PulumiPolicyPack } from "@intentius/chant-lexicon-pulumi/product";

/** chant's own types for the settings plywood writes, under the names the config groups use. */
export type {
  CiLockGrain as ChantLockGrain,
  CiLocks as ChantCiLocks,
  CiRunner as ChantRunnerSpec,
  CiWorkflow as ChantCiWorkflow,
  ControlSettingsInput as ChantControlSettings,
  GateApprovalSource as ChantApprovalSource,
  GateQuorumNode as ChantQuorumNode,
  GateQuorumRule as ChantQuorumRule,
  OpWaveGatePolicy as ChantGatePolicy,
  WaveSummarySpec as ChantWaveSummary,
} from "@intentius/chant/product/api";
/** A group of rules (chant#5354): met when all of them are, or one. */
export type ChantQuorumGroup = GateQuorumAll | GateQuorumAny;

export interface ChantCiSettings {
  workflow?: CiWorkflow;
  locks?: CiLocks;
  lockGrain?: CiLockGrain;
  prEnvironment?: Pick<CiPrEnvironment, "template"> & Partial<Pick<CiPrEnvironment, "ttl">>;
  /** chant's gate policy over the change set, read at base (chant#4294). */
  policy?: GatePolicySettings;
  /** chant's plan and apply identities per cloud, Pulumi Cloud's included (chant#4296, #4549). */
  identity?: ChantIdentitySettings;
  /** The cost estimate of each preview, read at base (chant#5334 `ci.cost`; plywood.yml `cost`). */
  cost?: CostSettings;
  /** Where chant keeps each run's HTML report (chant#4554). */
  reportUrl?: string;
  branches?: Record<string, string[]>;
  labels?: Record<string, string[]>;
  /** The change risk each preview scores (chant#5325 `ChangeRiskSettings`), from plywood.yml's `risk`, read at base. */
  risk?: { approveAbove?: number; questions?: Array<{ id: string; text: string; weight: number; approveAbove?: number }> };
  /** Each environment's config and secret set (chant#5348 `EnvironmentSets`), from `environments.<name>` and `config_sets`. */
  environmentSets?: { environments: Record<string, unknown>; configSets?: Record<string, unknown> };
}

export interface ChantMemberSettings {
  /** The stack, as `project/stack`. */
  name: string;
  dir?: string;
  /** Paths whose change plans the stack, beside its directory. */
  paths?: string[];
  /** Set only when plywood.yml names the engine, or a `plunge+` backend names it; otherwise chant's pulumi lexicon decides. */
  engine?: "pulumi" | "plunge";
  backend?: string;
  gate?: OpWaveGatePolicy;
  /** The engine release plywood.yml's `pulumi:` or `plunge:` pins for the stack. */
  engineVersion?: string;
  /** The engine binary for a stack pinned to a release other than the one on PATH (src/images.ts `engineBin`). */
  engineBin?: string;
  /** Where that release is installed (src/images.ts `ENGINE_ROOT`), the pulumi-up step's `engineRoot` (chant#4592). */
  engineRoot?: string;
}

/** plywood.yml's `runners`: one runner for every job, or one per stage over a default. */
export type ChantRunner = CiRunner | Partial<Record<"default" | "preview" | "up" | "drift", CiRunner>>;

/** True for one runner for every job, false for a runner per stage. */
export function isOneRunner(runner: ChantRunner): runner is CiRunner {
  return typeof runner === "string" || Array.isArray(runner) || "group" in runner;
}

export interface ChantPipelineSettings {
  gate?: OpWaveGatePolicy;
  approval?: GateApprovalSource;
  /** The rules a gate's approvals must meet. */
  quorum?: GateQuorumNode[];
  /** An approval by the pull request's author never counts. */
  excludeAuthor?: boolean;
  waves?: string[][];
  /** The stacks that update first, in a wave of their own (plywood.yml `waves.canary`, plywood#18). */
  canary?: string[];
  /** Each stack to the stacks it updates after, beside its StackReferences (plywood.yml `waves.after`). */
  after?: Record<string, string[]>;
  /** The control repo this repository tells after each update on merge (plywood.yml `control`, chant#4568's `ControlSettingsInput`). */
  control?: ControlSettingsInput;
  /** What an open pull request needs before `/plywood up` updates it. */
  applyRequires?: string[];
  /** The review stack name pattern; `{number}` is the pull request's number. */
  reviewStackName?: string;
  forge?: { kind?: string; url?: string };
  /** The image every job runs in, by digest. Absent: chant's default image (src/images.ts `chantPipelineOptions`). */
  image?: string;
  /** The verified engine install lines; each skips an engine the image already carries. */
  engineSetup?: string[];
  /** The runner the jobs run on. */
  runner?: ChantRunner;
  /** CrossGuard packs every stack's pulumi-up step runs, relative to the repository root (chant#4541). */
  policyPacks?: PulumiPolicyPack[];
  /** The wave cost hold, set when `cost.approve_above` is (chant#5341 `holds.cost`). */
  cost?: CostSettings;
  /** The waves spec's notify (chant `NotifyConfig`): the variables holding each webhook. */
  notify?: NotifyConfig;
  /** The scheduled drift check and its response (plywood#8): chant's scheduled Op jobs and `plywood drift`. */
  drift?: DriftSettings;
  /** The review agent's step (plywood#19): a reviewAgent in handoff mode, in the pull request Op plywood ci writes. */
  review?: ReviewSettings;
  /** The agents' settings and spend limit (plywood#19). */
  agent?: AgentSettings;
  /** `env`, `pass`, `parallelism` and `environments` (plywood#29): src/jobs.ts puts them on the jobs. */
  jobs?: JobSettings;
  /** `respond.wave_refused`, `apply_failed` and `description` by chant's event names (chant#4629 `CiResponses`). */
  respond?: CiResponses;
  /** `agent.wave-refused` with `respond.wave_refused: summary`: chant's `WaveSummarySpec` (chant#5335). Absent unless the summary is on. */
  waveSummary?: WaveSummarySpec;
  /** `decide`, for `respond.description: check` (chant#4629). */
  decide?: { backend: string; model: string };
  /** `apply.merge: auto` with its token variable and method (chant#4636 `applyMerge`). */
  applyMerge?: { tokenEnv: string; method?: "merge" | "squash" | "rebase" };
  /** plywood.yml `evidence`: the runner identity the pipelines sign check evidence with (chant#4870, #4869 `PipelineEvidence`). */
  evidence?: PipelineEvidence;
}

export interface ChantSettings {
  ci: ChantCiSettings;
  members: ChantMemberSettings[];
  /** The engine and backend for a stack plywood.yml does not list (one `plywood init` finds later). */
  memberDefaults: Pick<ChantMemberSettings, "engine" | "backend">;
  pipeline: ChantPipelineSettings;
}

/** chant's settings for a config that checked clean (`checkConfig` reports no error). */
export function toChantSettings(config: PlywoodConfig): ChantSettings {
  const out: ChantSettings = { ci: {}, members: [], memberDefaults: {}, pipeline: {} };
  for (const group of GROUPS) group.translate(config.doc, out);
  return out;
}
