/**
 * plywood.yml's `env`, `pass`, `parallelism` and `environments` on the jobs
 * (plywood#29, src/config/jobs.ts):
 *
 *   waves spec   each wave's `variables`; its forge `environment` when all
 *                its stacks share one, else one job group per environment;
 *                `parallelism` on the spec (chant#4625)
 *   drift Ops    each Op's `variables` and its stack's `environment`
 *   pull request `runners`, `variables`, `secrets` and `parallelism` for
 *                chant's product pipeline (chant#4625)
 *   forge check  each pipeline's `forgeEnvironment`
 *
 * A passed secret is written as the forge's reference to it
 * (`${{ secrets.<name> }}` on GitHub and Forgejo, `$<name>` on GitLab),
 * never as a value.
 */
import type { OpWavesSpec } from "@intentius/chant/op";
import type { OpWave, OpWaveJobGroup } from "@intentius/chant/product/api";
import { isOneRunner, type ChantRunner, type ChantRunnerSpec } from "./chant-config";
import type { ForgeKind, ProductPipelineOptions } from "./chant-product";
import type { ForgeEnvironment, JobSettings } from "./config/jobs";
import { globMatches } from "./config/images";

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

const GROUP_NAME = /[^a-z0-9_-]+/g;

/** A job group's name for an environment: lowercase letters, digits, `-` and `_`. */
export function groupName(environment: ForgeEnvironment | undefined, taken: Set<string>): string {
  let base = environment ? environment.name.toLowerCase().replace(GROUP_NAME, "-").replace(/^-+|-+$/g, "") || "env" : "default";
  if (!/^[a-z0-9]/.test(base)) base = `env-${base}`;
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
 */
export function withJobSettings(spec: OpWavesSpec, s: JobSettings, forge: ForgeKind): OpWavesSpec {
  const variables = jobVariables(forge, s);
  const waves = (spec.waves ?? []).map((wave) => {
    const out: OpWave = { ...wave };
    if (Object.keys(variables).length) out.variables = { ...wave.variables, ...variables };
    if (s.environments.length === 0) return out;
    const runs = (wave.runs ?? []).map((r) => r.target);
    const byEnv = new Map<string, { environment: ForgeEnvironment | undefined; runs: string[] }>();
    for (const target of runs) {
      const environment = environmentFor(target, s);
      const key = environment ? JSON.stringify(environment) : "";
      const at = byEnv.get(key) ?? { environment, runs: [] };
      at.runs.push(target);
      byEnv.set(key, at);
    }
    delete out.environment;
    delete out.jobs;
    // An earlier plywood wrote the jobs under `groups`, a key chant does not read.
    delete (out as { groups?: unknown }).groups;
    if (byEnv.size === 1) {
      const [only] = byEnv.values();
      if (only!.environment) out.environment = { ...only!.environment };
      return out;
    }
    if (wave.shares !== undefined && wave.shares > 1) {
      throw new Error(`wave ${wave.name} holds stacks in ${byEnv.size} environments and is split into ${wave.shares} shares; a wave splits by one or the other, so give its stacks one environment or move them to waves of their own`);
    }
    const taken = new Set<string>();
    out.jobs = [...byEnv.values()].map((g): OpWaveJobGroup => ({ name: groupName(g.environment, taken), runs: g.runs, ...(g.environment ? { environment: { ...g.environment } } : {}) }));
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
