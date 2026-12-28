/**
 * The identity a wave's updates take under `apply.runtime`, for `plywood
 * config identities` and `plywood forge check`. The machine a runtime starts
 * holds it, so the cloud trusts the machine in place of the forge's up job:
 *
 *   fly  the machine's token: issuer https://oidc.fly.io/<org>, subject
 *        <org>:<app>:<machine name>, the same for every run of one job
 *   k8s  the Job's service account: system:serviceaccount:<namespace>:<account>
 *   aws  the CodeBuild project's service role, which takes no token
 *
 * The app, namespace, account and project are the profile's in
 * chant.config.ts, which chant loads. The machine names are chant's
 * (`opWaveMachines`) for the committed waves spec. A Fly organization is in
 * neither file, so it comes from `FLY_ORG`, the variable chant's Fly lexicon
 * reads it from, or from `apply.runtime.issuer`, which also names a cluster's
 * issuer. A part nothing names is a placeholder in angle brackets. The
 * machine that updates before a merge is one, unless its profile keeps its
 * machines.
 */
import type { ForgeCheckJob, ForgeCheckRepository } from "@intentius/chant/forge-check";
import type { OpWaveMachine } from "@intentius/chant/cli/handlers/wave-host";
import { readDeclarationText } from "@intentius/chant/components/product-hooks";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { ForgeTarget } from "@intentius/chant/product/api";
import { parseDeclaration } from "@intentius/chant/workspace/declaration";
import { memberAtCwd } from "@intentius/chant/workspace/security";
import { applyRuntimeOf, applyWhenOf, flyOrganization, runtimeCovers, runtimeProfileFor, type ApplyRuntime } from "./config/apply";
import { isObject, type RawConfig } from "./config/types";
import { listedPromotionStacks, promotionOf, promotionTargets, stageTargetsOf } from "./config/promotion";
import { chantPipeline } from "./pipeline";
import { readWavesSpec } from "./stages";

/** One job that starts a machine, and the identity that machine holds. */
export interface RuntimeUpdate {
  /** The forge job that starts it, as the waves spec names it. */
  job: string;
  stacks: string[];
  /** The forge environment that job runs in. */
  environment?: string;
  /** It updates an open pull request, for every stack and in no forge environment. */
  beforeMerge?: true;
  /** The runtime's profile; absent for the lexicon's default. */
  profile?: string;
  /** The cloud identities the profile names for the machine, on Fly. Absent when it names none or could not be read. */
  clouds?: Pick<ForgeCheckJob, "aws" | "gcp" | "azure">;
  /** The machine's name; absent with no waves spec to read it from. */
  machine?: string;
  /** The token the cloud trusts. An AWS runtime has none. */
  token?: { issuer: string; subject: string };
  /** An AWS runtime's CodeBuild project, whose service role updates. */
  project?: string;
  placeholders: string[];
}

export interface RuntimeIdentity extends ApplyRuntime {
  updates: RuntimeUpdate[];
  /** With `stacks`, the environment's stacks it does not cover, which update in jobs of the forge. Absent when it covers all of them. */
  onRunner?: string[];
  /** Why chant.config.ts gave no profile for one of them. */
  problem?: string;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const block = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});

/** A runtime profile by its name (the lexicon's default when absent), or why there is none. */
type ProfileOf = (name: string | undefined) => { profile: Record<string, unknown>; problem?: string };

/** The runtime's profiles in chant.config.ts. */
async function profilesOf(root: string, r: ApplyRuntime): Promise<ProfileOf> {
  let lexicon: Record<string, unknown>;
  try {
    const { loadChantConfig } = await import("@intentius/chant");
    const { config } = await loadChantConfig(root);
    lexicon = block((config as Record<string, unknown>)[r.on]);
  } catch (e) {
    return () => ({ profile: {}, problem: `chant.config.ts could not be read: ${(e as Error).message}` });
  }
  return (wanted) => {
    const name = wanted ?? text(lexicon.defaultProfile);
    if (name === undefined) return { profile: {}, problem: `chant.config.ts sets no ${r.on}.defaultProfile and plywood.yml no apply.runtime.profile` };
    const profile = block(lexicon.profiles)[name];
    return isObject(profile) ? { profile } : { profile: {}, problem: `chant.config.ts has no profile ${name} under ${r.on}.profiles` };
  };
}

/** What the machine trades its Fly token for, with the audiences chant's Fly lexicon asks for. */
function flyClouds(profile: Record<string, unknown>): RuntimeUpdate["clouds"] {
  const identity = block(profile.identity);
  const role = text(block(identity.aws).roleArn);
  const provider = text(block(identity.gcp).provider);
  const clientId = text(block(identity.azure).clientId);
  if (!role && !provider && !clientId) return undefined;
  return {
    ...(role ? { aws: { roles: [role], audience: "sts.amazonaws.com" } } : {}),
    ...(provider ? { gcp: { provider, audience: `https://iam.googleapis.com/${provider}` } } : {}),
    ...(clientId ? { azure: { clientIds: [clientId], audience: "api://AzureADTokenExchange" } } : {}),
  };
}

/** The repository's URL, which chant makes the machine's name from. A clone URL's trailing `.git` changes no name. */
const repositoryUrl = (r: Pick<ForgeCheckRepository, "host" | "path">): string => `https://${r.host}/${r.path}`;

/** Who updates in `repository` under plywood.yml's `apply.runtime`. */
export type RuntimeIdentityOf = (repository: Pick<ForgeCheckRepository, "host" | "path">, forge: ForgeTarget["kind"]) => RuntimeIdentity;

/**
 * Reads the runtime's profiles and the waves beside plywood.yml, in `root`.
 * Undefined without `apply.runtime`, for an `environment` that `promotion`
 * leaves out, and for one whose stacks `apply.runtime.stacks` covers none of. Under promotion the machines are named for the
 * environment's stage of `.chant/pipeline.ts`, whose waves a merge runs in
 * the first one under `apply.when: merge` and a promote runs in the others.
 */
export async function loadRuntimeIdentity(doc: RawConfig, root: string, env: NodeJS.ProcessEnv, environment: string): Promise<RuntimeIdentityOf | undefined> {
  const r = applyRuntimeOf(doc);
  const promotion = promotionOf(doc);
  if (!r || (promotion && !promotion.includes(environment))) return undefined;
  const profileOf = await profilesOf(root, r);
  const chant = await import("@intentius/chant/cli/handlers/wave-host");
  // An update before merge has no waves: one job starts one machine for every stack of the environment pull requests preview.
  if (applyWhenOf(doc) === "pull-request" && (!promotion || environment === promotion[0])) {
    const wave = { name: "apply", runtime: { name: r.on, ...(typeof r.profile === "string" ? { profile: r.profile } : {}) } };
    const kept = await chant.opWaveKeptMachines({ name: "apply", waves: [wave] } as unknown as OpWavesSpec, { cwd: root }).catch(() => undefined);
    return (repository, forge) => beforeMergeIdentity({ r, profileOf, env, kept: (repo) => kept?.(wave.runtime, repo), job: forge === "gitlab" ? `${memberAt(root)}apply` : "apply" }, repository);
  }
  const spec = promotion ? await stageSpec(root, environment) : readWavesSpec(root);
  const targets = environmentStacks(doc, environment, spec);
  if (targets.length > 0 && !targets.some((stack) => runtimeCovers(r, stack))) return undefined;
  // A profile that keeps machines has any of them take a wave, so the cloud trusts each. A config chant cannot load keeps none here, and the profile's problem says why.
  const kept = spec ? await chant.opWaveKeptMachines(spec, { cwd: root }).catch(() => undefined) : undefined;
  const opWaveMachines: RuntimeSources["opWaveMachines"] = (waves, repo) => chant.opWaveMachines(waves, repo, kept ? { kept } : {});
  const promoted = promotion !== undefined && (applyWhenOf(doc) === "release" || environment !== promotion[0]);
  return (repository) => runtimeIdentity({ r, targets, profileOf, spec, opWaveMachines, env, prefix: promoted ? `promote-${environment}-` : "" }, repository);
}

/** The stacks that update in `environment`: its waves', else the ones plywood.yml lists for it. */
function environmentStacks(doc: RawConfig, environment: string, spec: OpWavesSpec | undefined): string[] {
  const runs = (spec?.waves ?? []).flatMap((w) => (w.runs ?? []).map((x) => x.target));
  if (runs.length) return runs;
  const listed = listedPromotionStacks(doc);
  const promotion = promotionOf(doc);
  return promotion ? promotionTargets(promotion, listed, stageTargetsOf(doc)).components.flatMap((c) => c.byEnvironment[environment] ?? []) : listed.map((s) => s.key);
}

/** The waves of a stage of the repository's pipeline; undefined before `plywood ci` wrote it. */
async function stageSpec(root: string, stage: string): Promise<OpWavesSpec | undefined> {
  const { readMemberPipeline, stageWavesSpec } = await chantPipeline();
  const read = readMemberPipeline(root);
  return read.status === "folded" && read.spec.stages.some((s) => s.name === stage) ? stageWavesSpec(read.spec, stage) : undefined;
}

interface RuntimeSources {
  r: ApplyRuntime;
  /** The environment's stacks; empty when nothing names them yet. */
  targets: readonly string[];
  profileOf: ProfileOf;
  spec: OpWavesSpec | undefined;
  /** The machines of the waves for a repository, one entry for each a profile keeps. */
  opWaveMachines: (spec: OpWavesSpec, repo: string) => OpWaveMachine[];
  env: NodeJS.ProcessEnv;
  /** What the promote workflow puts before a wave job's name. */
  prefix: string;
}

function runtimeIdentity({ r, targets, profileOf, spec, opWaveMachines, env, prefix }: RuntimeSources, repository: Pick<ForgeCheckRepository, "host" | "path">): RuntimeIdentity {
  // A machine is named for the repository its profile clones, so each is read under its own.
  const own = repositoryUrl(repository);
  const machines = spec ? opWaveMachines(spec, own).map((m, i) => {
    const repo = text(profileOf(m.profile).profile.repo);
    return repo === undefined ? m : opWaveMachines(spec, repo)[i]!;
  }) : [];
  const started = machines.map((m): StartedMachine => {
    const wave = spec!.waves[m.wave - 1];
    const group = m.group !== undefined ? wave?.jobs?.find((g) => g.name === m.group) : undefined;
    const runs = group ? group.runs : wave?.runs?.map((x) => x.target);
    const environment = (group?.environment ?? wave?.environment)?.name;
    return { job: `${prefix}${m.job}`, stacks: [...(runs ?? [])], machine: m.machine, ...(m.profile !== undefined ? { profile: m.profile } : {}), ...(environment !== undefined ? { environment } : {}) };
  });
  if (r.stacks && targets.length > 0) {
    // The committed waves may be from before `stacks` was set or changed: a machine of a stack it leaves out goes, and one it covers has no name yet.
    const named = started.filter((u) => u.stacks.every((stack) => runtimeCovers(r, stack)));
    const waiting = new Map<string | undefined, string[]>();
    for (const stack of targets) {
      if (!runtimeCovers(r, stack) || named.some((u) => u.stacks.includes(stack))) continue;
      const profile = runtimeProfileFor(r, stack);
      waiting.set(profile, [...(waiting.get(profile) ?? []), stack]);
    }
    for (const [profile, stacks] of waiting) named.push({ job: `${prefix}up`, stacks, ...(profile !== undefined ? { profile } : {}) });
    const onRunner = targets.filter((stack) => !runtimeCovers(r, stack));
    return { ...identityOf(r, profileOf, env, named), ...(onRunner.length ? { onRunner } : {}) };
  }
  // A spec from before the key was set starts no machine, so the job and the machine have no name yet.
  if (started.length === 0) {
    const profiles = typeof r.profile === "object" ? [...new Set(Object.values(r.profile))] : [r.profile];
    for (const profile of profiles) started.push({ job: `${prefix}up`, stacks: [], ...(profile !== undefined ? { profile } : {}) });
  }
  return identityOf(r, profileOf, env, started);
}

interface BeforeMergeSources {
  r: ApplyRuntime;
  profileOf: ProfileOf;
  env: NodeJS.ProcessEnv;
  /** The machines the profile keeps for a repository, when it keeps any. */
  kept: (repo: string) => readonly string[] | undefined;
  /** The forge job that starts the machine. */
  job: string;
}

/** The machine of an update before merge, or each one its profile keeps. chant names any other machine as it starts it, so its name is a placeholder. */
function beforeMergeIdentity({ r, profileOf, env, kept, job }: BeforeMergeSources, repository: Pick<ForgeCheckRepository, "host" | "path">): RuntimeIdentity {
  const profile = typeof r.profile === "string" ? r.profile : undefined;
  const machines = kept(text(profileOf(profile).profile.repo) ?? repositoryUrl(repository)) ?? [undefined];
  return identityOf(r, profileOf, env, machines.map((machine) => ({ job, stacks: [], beforeMerge: true as const, ...(machine !== undefined ? { machine } : {}), ...(profile !== undefined ? { profile } : {}) })));
}

/** What chant puts before a job's name in GitLab's one file: the member at the repository's root. */
function memberAt(root: string): string {
  const text = readDeclarationText(root);
  if (!text) return "";
  const member = memberAtCwd({ declaration: parseDeclaration(text.text, text.file), rootOnDisk: root }, root);
  return member === null ? "" : `${member}-`;
}

/** The identity of each machine started, from its profile. */
function identityOf(r: ApplyRuntime, profileOf: ProfileOf, env: NodeJS.ProcessEnv, started: readonly StartedMachine[]): RuntimeIdentity {
  const problems = new Set<string>();
  const updates = started.map(({ machine, ...u }): RuntimeUpdate => {
    const { profile, problem } = profileOf(u.profile);
    if (problem) problems.add(problem);
    const placeholders: string[] = [];
    const part = (value: string | undefined, name: string): string => {
      if (value !== undefined) return value;
      placeholders.push(name);
      return `<${name}>`;
    };
    const named = { ...u, ...(machine !== undefined ? { machine } : {}), placeholders };
    if (r.on === "aws") return { ...named, project: part(text(profile.project), "project") };
    if (r.on === "k8s") {
      const run = block(profile.run);
      const namespace = part(text(run.namespace), "namespace");
      const account = text(run.serviceAccount) ?? (isObject(profile.run) ? "default" : part(undefined, "account"));
      return { ...named, token: { issuer: r.issuer ?? `https://${part(undefined, "cluster-issuer")}`, subject: `system:serviceaccount:${namespace}:${account}` } };
    }
    const org = part(flyOrganization(r.issuer) ?? text(env.FLY_ORG) ?? text(env.FLY_ORG_SLUG), "org");
    const clouds = flyClouds(profile);
    return { ...named, token: { issuer: `https://oidc.fly.io/${org}`, subject: `${org}:${part(text(profile.app), "app")}:${part(machine, "machine")}` }, ...(clouds ? { clouds } : {}) };
  });
  return { ...r, updates, ...(problems.size ? { problem: [...problems].join("; ") } : {}) };
}

type StartedMachine = Pick<RuntimeUpdate, "job" | "stacks" | "machine" | "profile" | "environment" | "beforeMerge">;

/** The text lines for `config identities`. */
export function runtimeLines(r: RuntimeIdentity): string[] {
  const profile = (p: string | undefined): string => (p !== undefined ? `profile ${p}` : "its default profile");
  const several = typeof r.profile === "object";
  const lines = [`  ${r.stacks ? `Updates of ${r.updates.flatMap((u) => u.stacks).join(", ") || r.stacks.join(", ")}` : "Updates"} run on ${r.on}, ${typeof r.profile === "object" ? "a profile each" : profile(r.profile)}, with the machine's own identity; no job on the forge holds an up identity for them`];
  for (const u of r.updates) {
    lines.push(`    ${u.stacks.join(", ") || r.stacks?.join(", ") || "every stack"}`, `      started by  ${u.job}`);
    if (several) lines.push(`      runs under  ${profile(u.profile)}`);
    if (u.machine !== undefined && r.on === "fly") lines.push(`      machine  ${u.machine}`);
    if (u.token) lines.push(`      trust  issuer ${u.token.issuer}, subject ${u.token.subject}`);
    if (u.project !== undefined) lines.push(`      trust  the service role of the CodeBuild project ${u.project}`);
  }
  if (r.role !== undefined) lines.push(`    the jobs that start a build take ${r.role}`);
  if (r.onRunner) lines.push(`  Updates of ${r.onRunner.join(", ")} run on the forge's runner, each job with its own stacks' up identity`);
  const open = [...new Set(r.updates.flatMap((u) => u.placeholders))];
  if (open.length) lines.push(`    placeholders to fill in  ${open.map((p) => `<${p}>`).join(", ")}`);
  return lines;
}
