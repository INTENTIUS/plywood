/**
 * plywood.yml's `env`, `pass`, `parallelism` and `environments` on the jobs
 * (plywood#29, src/config/jobs.ts):
 *
 *   waves spec   each wave's `variables`; its forge `environment` when all
 *                its stacks share one, else one job group per environment;
 *                `parallelism` on the spec (chant#4625); and the cloud
 *                login of each job, from `identity` (plywood#14)
 *   drift Ops    each Op's `variables` and its stack's `environment`
 *   pull request `runners`, `variables`, `secrets` and `parallelism` for
 *                chant's product pipeline (chant#4625)
 *   forge check  each pipeline's `forgeEnvironment`
 *
 * A passed secret is written as the forge's reference to it
 * (`${{ secrets.<name> }}` on GitHub and Forgejo, `$<name>` on GitLab),
 * never as a value.
 */
import { cloudIdentityGroups, resolveCloudIdentity, type CloudIdentityDeclaration, type CloudIdentityGroup, type CloudTradeSpec } from "@intentius/chant/ci-identity";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { OpWave, OpWaveJobGroup } from "@intentius/chant/product/api";
import { isOneRunner, type ChantRunner, type ChantRunnerSpec } from "./chant-config";
import type { ForgeKind, ProductPipelineOptions } from "./chant-product";
import { applyMergeOf, applyRuntimeOf, applyWhenOf, mixedWaveProblem, runtimeCovers, runtimeProfileFor, sharedProfileProblem, startSecrets, type ApplyRuntime } from "./config/apply";
import type { ForgeEnvironment, JobSettings } from "./config/jobs";
import { globMatches } from "./config/images";
import type { RawConfig } from "./config/types";

/** The forge's reference to a secret, as a job's variable value. */
export function secretReference(forge: ForgeKind, secret: string): string {
  return forge === "gitlab" ? `$${secret}` : `\${{ secrets.${secret} }}`;
}

/** `env` and `pass` as one job's variables on `forge`. */
export function jobVariables(forge: ForgeKind, s: Pick<JobSettings, "variables" | "secrets">): Record<string, string> {
  const out: Record<string, string> = { ...s.variables };
  for (const [name, secret] of Object.entries(s.secrets)) {
    // On GitLab every CI/CD variable is in the job already; a secret under its own name needs no line.
    if (forge === "gitlab" && name === secret) continue;
    out[name] = secretReference(forge, secret);
  }
  return out;
}

/** The forge environment `environments` gives `stack`: the first glob that matches it. */
export function environmentFor(stack: string, s: Pick<JobSettings, "environments">): ForgeEnvironment | undefined {
  return s.environments.find((e) => globMatches(e.glob, stack))?.environment;
}

type OpWaveRuntime = NonNullable<OpWave["runtime"]>;

const GROUP_NAME = /[^a-z0-9_-]+/g;

/** plywood.yml's identities and the environment its rules are matched against, for the waves' jobs. */
export interface WaveIdentity {
  cloud: CloudIdentityDeclaration;
  env: string;
}

/** The preview identities a job that previews `stacks` and updates none logs in with: their one, or every one the environment's rules give. */
function previewTrade(identity: WaveIdentity, stacks: readonly string[]): CloudTradeSpec | undefined {
  const groups = cloudIdentityGroups(identity.cloud, identity.env, undefined, stacks);
  return (groups.length === 1 ? groups[0]!.identity : resolveCloudIdentity(identity.cloud, identity.env))?.plan;
}

/**
 * The login of the job that records a pull request's plans (chant's
 * `recordPlans`) for `spec`'s waves. The job runs the pull request's
 * program, so it takes the preview identities and never an up identity.
 */
export function recordPlansLogin(identity: WaveIdentity | undefined, spec: Pick<OpWavesSpec, "waves">): { recordPlans?: { cloud: CloudTradeSpec } } {
  const stacks = (spec.waves ?? []).flatMap((w) => (w.runs ?? []).map((r) => r.target));
  const cloud = identity && stacks.length ? previewTrade(identity, stacks) : undefined;
  return cloud ? { recordPlans: { cloud } } : {};
}

/** The variable a runtime hands the machine's git from: it clones the repository and pushes `chant/lifecycle`. */
export const MACHINE_GIT_TOKEN = "CHANT_GIT_TOKEN";

/** `apply.runtime`, with where its `role` is traded for: AWS's STS as `identity` names it. */
export interface JobRuntime extends ApplyRuntime {
  start?: CloudTradeSpec;
}

/** The cloud login of the jobs that start a machine: `apply.runtime.role`, traded for as the other AWS roles are. */
export function startTrade(role: string, cloud: CloudIdentityDeclaration | undefined): CloudTradeSpec {
  const { region = "us-east-1", audience = "sts.amazonaws.com", endpoint } = cloud?.aws ?? {};
  return { aws: { role, region, audience, ...(endpoint !== undefined ? { endpoint } : {}) } };
}

/** plywood.yml's `apply.runtime` for {@link withJobSettings}; undefined where the updates run on the forge's runner. */
export function jobRuntimeOf(doc: RawConfig, cloud: CloudIdentityDeclaration | undefined): JobRuntime | undefined {
  const r = applyRuntimeOf(doc);
  return r && { ...r, ...(r.role !== undefined ? { start: startTrade(r.role, cloud) } : {}) };
}

/** {@link jobRuntimeOf} for the waves a merge runs. An update before merge has none, and takes {@link beforeMergeRuntime}. */
export const wavesRuntimeOf = (doc: RawConfig, cloud: CloudIdentityDeclaration | undefined): JobRuntime | undefined => (applyWhenOf(doc) === "pull-request" ? undefined : jobRuntimeOf(doc, cloud));

/**
 * Each start secret under its own name, by reference. GitLab's jobs have the
 * CI/CD variables of their environment without a line, and chant reads the
 * names here to end every other job of the file that one reaches.
 */
export const startVariables = (forge: ForgeKind, r: Pick<ApplyRuntime, "on" | "secrets">): Record<string, string> => Object.fromEntries(startSecrets(r).map((name) => [name, secretReference(forge, name)]));

const opRuntime = (r: JobRuntime, profile: string | undefined, variables: Record<string, string>): OpWaveRuntime => ({
  name: r.on,
  ...(profile !== undefined ? { profile } : {}),
  ...(r.start ? { cloud: r.start } : {}),
  ...(Object.keys(variables).length ? { variables } : {}),
});

/**
 * `apply.runtime` for an update before merge, chant's `applyRuntime`: the
 * job starts one machine with the start secrets and `role`'s login. The
 * machine runs the pull request's program, so it is given no token that
 * writes to the repository. On GitHub chant adds the job's token, which can
 * only read there, as `CHANT_GIT_READ_TOKEN`.
 */
export function beforeMergeRuntime(forge: ForgeKind, doc: RawConfig, cloud: CloudIdentityDeclaration | undefined): OpWaveRuntime | undefined {
  const r = applyWhenOf(doc) === "pull-request" ? jobRuntimeOf(doc, cloud) : undefined;
  return r && opRuntime(r, typeof r.profile === "string" ? r.profile : undefined, startVariables(forge, r));
}

/**
 * `apply.runtime` as a wave's `runtime`, with what starts the machine on the
 * applying jobs alone: each of {@link startSecrets} under its own name, and
 * with `role` the login that takes it. On GitHub and Forgejo the machine's git takes the job's own
 * token, unless `secrets` names {@link MACHINE_GIT_TOKEN}. On GitLab each
 * CI/CD variable is in its jobs already, and that token is one: git on the
 * machine cannot use a job token there. A CodeBuild build reads its git
 * token from the store its profile names, so an AWS runtime takes none from
 * the job. A Kubernetes runtime starts with the access the runner itself
 * has, and so does an AWS runtime without `role`.
 */
export function waveRuntime(forge: ForgeKind, r: JobRuntime, profile: string | undefined): OpWaveRuntime {
  const variables = startVariables(forge, r);
  if (forge !== "gitlab" && r.on !== "aws") variables[MACHINE_GIT_TOKEN] ??= "${{ github.token }}";
  return opRuntime(r, profile, variables);
}

/**
 * The secrets one job of an update before merge alone reads: the start
 * secrets, for the job that starts the machine, and the merge token, for the
 * one that records the update. GitLab puts every CI/CD variable in every job
 * of a pipeline on the default branch, and some of those run the merge
 * request's program, so each job drops the ones that are not its own as its
 * setup starts. The other forges hand a secret to the step that names it.
 * {@link MACHINE_GIT_TOKEN}, which a runtime of the merge's updates or a
 * promote pushes with, is read by none of them.
 */
function beforeMergeSecrets(forge: ForgeKind, doc: RawConfig): Array<{ job?: "apply" | "apply-record"; secrets: readonly string[] }> {
  if (forge !== "gitlab" || applyWhenOf(doc) !== "pull-request") return [];
  const merge = applyMergeOf(doc)?.tokenEnv;
  return [
    { secrets: [MACHINE_GIT_TOKEN] },
    { job: "apply" as const, secrets: startSecrets(applyRuntimeOf(doc)) },
    { job: "apply-record" as const, secrets: merge === undefined ? [] : [merge] },
  ].filter((s) => s.secrets.length > 0);
}

/** The lines that drop them in the pull request pipeline, whose job names start with `prefix`. */
export const dropOtherJobsSecrets = (forge: ForgeKind, doc: RawConfig, prefix: string): string[] =>
  beforeMergeSecrets(forge, doc).map(({ job, secrets }) => `${job === undefined ? "" : `[ "$CI_JOB_NAME" = "${prefix}${job}" ] || `}unset ${secrets.join(" ")}`);

/** The line that drops them in a file with none of those jobs. A name in `spec` is one its own jobs read. */
export function dropBeforeMergeSecrets(forge: ForgeKind, doc: RawConfig, spec: unknown): string[] {
  const own = JSON.stringify(spec);
  const secrets = beforeMergeSecrets(forge, doc).flatMap((s) => s.secrets).filter((name) => !own.includes(JSON.stringify(name)));
  return secrets.length ? [`unset ${secrets.join(" ")}`] : [];
}

const NO_JOB_SETTINGS: JobSettings = { variables: {}, secrets: {}, environments: [] };

/** A runtime profile's part of its job group's name. */
const profileGroup = (profile: string | undefined): string => profile?.toLowerCase().replace(GROUP_NAME, "-") ?? "default";

/** A job group's name for an environment, an identity group (chant's name for it) or both: lowercase letters, digits, `-` and `_`. */
export function groupName(environment: ForgeEnvironment | undefined, taken: Set<string>, identity?: string, byEnvironment = true): string {
  let base = environment ? environment.name.toLowerCase().replace(GROUP_NAME, "-").replace(/^-+|-+$/g, "") || "env" : "default";
  if (identity !== undefined) base = byEnvironment ? `${base}-${identity}` : identity;
  // `decide` and `share-<i>` are the wave's own jobs in chant's spec.
  if (!/^[a-z0-9]/.test(base) || base === "decide" || /^share-\d+$/.test(base)) base = `env-${base}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  taken.add(name);
  return name;
}

/**
 * The waves spec with the jobs' settings on it. A wave whose stacks share
 * an environment runs in it; one whose stacks are in different environments
 * gets a job group per environment (stacks with none in `default`), so each
 * update job holds one environment's protection. A wave already split into
 * shares cannot also split by environment, and is refused by name.
 * `parallelism` goes on the spec only with chant#4625.
 *
 * With `identity`, each job that updates logs in with its stacks' up
 * identity (`cloud`, chant#4332), traded from the job's OIDC token before
 * the checkout. Stacks of one wave that update as different identities get
 * a job each, and the job that decides the wave takes the preview
 * identities, so no job holds two up identities. The job of stacks no rule
 * covers logs in to nothing.
 *
 * With `runtime` (`apply.runtime`) the wave applies on a machine that takes
 * its identity from the runtime's profile, so the wave's `cloud` is the
 * preview identities, for the job that decides it, and no job on the forge
 * holds an up identity. Its stacks then split by environment and, where
 * `profile` maps stack globs, by profile: a job group, and a machine, per
 * profile. Stacks with different up identities under one profile are
 * refused. A runtime an earlier run wrote goes with the key. With
 * `apply.runtime.stacks` this holds for the waves whose stacks it covers, and
 * every other wave updates on the forge's runner as if there were no runtime;
 * a wave with stacks of both kinds is refused by name.
 */
export function withJobSettings(spec: OpWavesSpec, s: JobSettings = NO_JOB_SETTINGS, forge: ForgeKind, identity?: WaveIdentity, applyRuntime?: JobRuntime): OpWavesSpec {
  const variables = jobVariables(forge, s);
  const shared = applyRuntime && identity ? sharedProfileProblem(identity.cloud, { [identity.env]: (spec.waves ?? []).flatMap((w) => (w.runs ?? []).map((r) => r.target)) }, applyRuntime) : undefined;
  if (shared) throw new Error(`apply.runtime.profile ${shared}`);
  const waves = (spec.waves ?? []).map((wave) => {
    const runs = (wave.runs ?? []).map((r) => r.target);
    const mixed = applyRuntime && mixedWaveProblem(applyRuntime, wave.name, runs);
    if (mixed) throw new Error(`apply.runtime.stacks ${mixed}`);
    const runtime = applyRuntime && runs.every((stack) => runtimeCovers(applyRuntime, stack)) ? applyRuntime : undefined;
    const profiles = typeof runtime?.profile === "object";
    const out: OpWave = { ...wave };
    if (Object.keys(variables).length) out.variables = { ...wave.variables, ...variables };
    // The logins and profiles an earlier run wrote go with the ones plywood.yml has now, and so do the jobs it split the wave into for them.
    const loggedIn = wave.cloud !== undefined || (wave.jobs ?? []).some((g) => g.cloud !== undefined || g.profile !== undefined);
    delete out.cloud;
    delete out.runtime;
    const wanted = runtime ? [...new Set((runs.length ? runs : [""]).map((target) => runtimeProfileFor(runtime, target)))] : [];
    // Where the stacks take several profiles, each job group names its own.
    if (runtime) out.runtime = waveRuntime(forge, runtime, wanted.length === 1 ? wanted[0] : undefined);
    if (s.environments.length === 0 && !identity && !loggedIn && !profiles) return out;
    const identities = identity && !runtime ? cloudIdentityGroups(identity.cloud, identity.env, undefined, runs) : [];
    const groups = new Map<string, { environment?: ForgeEnvironment; identity?: CloudIdentityGroup; profile?: string; runs: string[] }>();
    for (const target of runs) {
      const environment = environmentFor(target, s);
      const own = identities.find((g) => g.targets.includes(target));
      const profile = profiles ? runtimeProfileFor(runtime!, target) : undefined;
      const key = JSON.stringify([environment ?? null, own?.name ?? null, profile ?? null]);
      const at = groups.get(key) ?? { ...(environment ? { environment } : {}), ...(own ? { identity: own } : {}), ...(profile !== undefined ? { profile } : {}), runs: [] };
      at.runs.push(target);
      groups.set(key, at);
    }
    if (s.environments.length > 0) delete out.environment;
    delete out.jobs;
    // An earlier plywood wrote the jobs under `groups`, a key chant does not read.
    delete (out as { groups?: unknown }).groups;
    // The deciding job previews every stack of the wave and updates none, so it takes the preview identities.
    const preview = identity ? previewTrade(identity, runs) : undefined;
    if (runtime && preview) out.cloud = preview;
    if (groups.size <= 1) {
      const [only] = groups.values();
      if (only?.environment) out.environment = { ...only.environment };
      if (only?.identity?.identity) out.cloud = only.identity.identity.apply;
      return out;
    }
    const environments = new Set([...groups.values()].map((g) => JSON.stringify(g.environment ?? null))).size;
    if (wave.shares !== undefined && wave.shares > 1) {
      const [holds, one] = environments > 1 ? [`in ${environments} environments`, "environment"] : runtime ? [`that update under ${wanted.length} profiles`, "profile"] : [`that update as ${identities.length} identities`, "up identity"];
      throw new Error(`wave ${wave.name} holds stacks ${holds} and is split into ${wave.shares} shares; a wave splits by one or the other, so give its stacks one ${one} or move them to waves of their own`);
    }
    if (preview) out.cloud = preview;
    const taken = new Set<string>();
    out.jobs = [...groups.values()].map((g): OpWaveJobGroup => ({
      name: groupName(g.environment, taken, wanted.length > 1 ? profileGroup(g.profile) : identities.length > 1 ? g.identity?.name : undefined, environments > 1),
      runs: g.runs,
      ...(wanted.length > 1 && g.profile !== undefined ? { profile: g.profile } : {}),
      ...(g.environment ? { environment: { ...g.environment } } : {}),
      // A group no rule covers says so, or chant gives its job the deciding job's preview identities.
      ...(identity && !runtime ? { cloud: g.identity?.identity?.apply ?? ("none" as const) } : {}),
    }));
    return out;
  });
  return { ...spec, waves, ...(s.parallelism !== undefined && spec.step !== undefined ? { parallelism: s.parallelism } : {}) };
}

/** chant#4625's runner stages from plywood's: preview is plan, up is apply. */
export function prLoopRunners(runner: ChantRunner | undefined): { plan?: ChantRunnerSpec; apply?: ChantRunnerSpec; default?: ChantRunnerSpec } | undefined {
  if (runner === undefined) return undefined;
  if (isOneRunner(runner)) return { default: runner };
  const staged = runner;
  const out = { ...(staged.preview ? { plan: staged.preview } : {}), ...(staged.up ? { apply: staged.up } : {}), ...(staged.default ? { default: staged.default } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/** The part of chant's options plywood.yml's `runners`, `env`, `pass` and `parallelism` fill. */
export type PrLoopJobOptions = Pick<ProductPipelineOptions, "runners" | "variables" | "secrets" | "parallelism">;

/** The pull request pipeline's options from chant#4625, for `productPipelineJobs`. */
export function prLoopJobOptions(s: JobSettings | undefined, runner: ChantRunner | undefined): PrLoopJobOptions {
  const runners = prLoopRunners(runner);
  return {
    ...(runners ? { runners } : {}),
    ...(s && Object.keys(s.variables).length ? { variables: { ...s.variables } } : {}),
    ...(s && Object.keys(s.secrets).length ? { secrets: { ...s.secrets } } : {}),
    ...(s?.parallelism !== undefined ? { parallelism: s.parallelism } : {}),
  };
}
