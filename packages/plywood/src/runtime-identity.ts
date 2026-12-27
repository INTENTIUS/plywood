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
 * issuer. A part nothing names is a placeholder in angle brackets.
 */
import type { ForgeCheckJob, ForgeCheckRepository } from "@intentius/chant/forge-check";
import { applyRuntimeOf, flyOrganization, type ApplyRuntime } from "./config/apply";
import { isObject, type RawConfig } from "./config/types";
import { promotionOf } from "./config/promotion";
import { PIPELINE_NAME } from "./pipeline";
import { readWavesSpec } from "./stages";

/** One job that starts a machine, and the identity that machine holds. */
export interface RuntimeUpdate {
  /** The forge job that starts it, as the waves spec names it. */
  job: string;
  stacks: string[];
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
  /** The cloud identities the profile names for the machine, on Fly. Absent when it names none or could not be read. */
  clouds?: Pick<ForgeCheckJob, "aws" | "gcp" | "azure">;
  /** Why chant.config.ts gave no profile. */
  problem?: string;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const block = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});

/** The runtime's profile in chant.config.ts, or why there is none. */
async function profileOf(root: string, r: ApplyRuntime): Promise<{ profile: Record<string, unknown>; problem?: string }> {
  try {
    const { loadChantConfig } = await import("@intentius/chant");
    const { config } = await loadChantConfig(root);
    const lexicon = block((config as Record<string, unknown>)[r.on]);
    const name = r.profile ?? text(lexicon.defaultProfile);
    if (name === undefined) return { profile: {}, problem: `chant.config.ts sets no ${r.on}.defaultProfile and plywood.yml no apply.runtime.profile` };
    const profile = block(lexicon.profiles)[name];
    if (!isObject(profile)) return { profile: {}, problem: `chant.config.ts has no profile ${name} under ${r.on}.profiles` };
    return { profile };
  } catch (e) {
    return { profile: {}, problem: `chant.config.ts could not be read: ${(e as Error).message}` };
  }
}

/** What the machine trades its Fly token for, with the audiences chant's Fly lexicon asks for. */
function flyClouds(profile: Record<string, unknown>): RuntimeIdentity["clouds"] {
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
export type RuntimeIdentityOf = (repository: Pick<ForgeCheckRepository, "host" | "path">) => RuntimeIdentity;

/**
 * Reads the runtime's profile and the waves spec beside plywood.yml, in
 * `root`. Undefined without `apply.runtime`, and for an `environment` of
 * `promotion` after the first, which a promote updates on the forge's
 * runner. Under promotion the machines are named for the first stage's spec.
 */
export async function loadRuntimeIdentity(doc: RawConfig, root: string, env: NodeJS.ProcessEnv, environment: string): Promise<RuntimeIdentityOf | undefined> {
  const r = applyRuntimeOf(doc);
  const first = promotionOf(doc)?.[0];
  if (!r || (first !== undefined && first !== environment)) return undefined;
  const { profile, problem } = await profileOf(root, r);
  const { opWaveMachines } = await import("@intentius/chant/cli/handlers/wave-host");
  const spec = readWavesSpec(root, first !== undefined ? `${PIPELINE_NAME}-${first}` : undefined);
  return (repository) => runtimeIdentity({ r, profile, problem, spec, opWaveMachines, env }, repository);
}

interface RuntimeSources {
  r: ApplyRuntime;
  profile: Record<string, unknown>;
  problem?: string;
  spec: ReturnType<typeof readWavesSpec>;
  opWaveMachines: typeof import("@intentius/chant/cli/handlers/wave-host").opWaveMachines;
  env: NodeJS.ProcessEnv;
}

function runtimeIdentity({ r, profile, problem, spec, opWaveMachines, env }: RuntimeSources, repository: Pick<ForgeCheckRepository, "host" | "path">): RuntimeIdentity {
  const machines = spec ? opWaveMachines(spec, text(profile.repo) ?? repositoryUrl(repository)) : [];
  const started = machines.map((m) => {
    const wave = spec!.waves[m.wave - 1];
    const runs = m.group !== undefined ? wave?.jobs?.find((g) => g.name === m.group)?.runs : wave?.runs?.map((x) => x.target);
    return { job: m.job, stacks: [...(runs ?? [])] as string[], machine: m.machine as string | undefined };
  });
  // A spec from before the key was set starts no machine, so the job and the machine have no name yet.
  if (started.length === 0) started.push({ job: "up", stacks: [], machine: undefined });
  const updates = started.map(({ machine, ...u }): RuntimeUpdate => {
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
    return { ...named, token: { issuer: `https://oidc.fly.io/${org}`, subject: `${org}:${part(text(profile.app), "app")}:${part(machine, "machine")}` } };
  });
  const clouds = r.on === "fly" ? flyClouds(profile) : undefined;
  return { ...r, updates, ...(clouds ? { clouds } : {}), ...(problem ? { problem } : {}) };
}

/** The text lines for `config identities`. */
export function runtimeLines(r: RuntimeIdentity): string[] {
  const lines = [`  Updates run on ${r.on}, ${r.profile !== undefined ? `profile ${r.profile}` : "its default profile"}, with the machine's own identity; no job on the forge holds an up identity for them`];
  for (const u of r.updates) {
    lines.push(`    ${u.stacks.join(", ") || "every stack"}`, `      started by  ${u.job}`);
    if (u.machine !== undefined && r.on === "fly") lines.push(`      machine  ${u.machine}`);
    if (u.token) lines.push(`      trust  issuer ${u.token.issuer}, subject ${u.token.subject}`);
    if (u.project !== undefined) lines.push(`      trust  the service role of the CodeBuild project ${u.project}`);
  }
  if (r.role !== undefined) lines.push(`    the jobs that start a build take ${r.role}`);
  const open = [...new Set(r.updates.flatMap((u) => u.placeholders))];
  if (open.length) lines.push(`    placeholders to fill in  ${open.map((p) => `<${p}>`).join(", ")}`);
  return lines;
}
