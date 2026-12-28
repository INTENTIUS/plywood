/**
 * The forge environments of the jobs that start a machine under
 * `apply.runtime`, and the secrets that belong in them. chant's generators
 * place each job: in the environment `forge_environments` or the stage gives
 * it, else in `plywood-apply`. A promote's job on GitLab is in
 * `<environment>-apply`, since the stage's own environment is the deciding
 * job's there. Forgejo has no environments, and its secrets are the
 * repository's.
 */
import { applyEnvironmentName, startCredentialNames } from "@intentius/chant/ci-apply-stage";
import type { ForgeTarget } from "@intentius/chant/product/api";
import { applyRuntimeOf, applyWhenOf, runtimeCovers } from "./config/apply";
import { environmentsOf } from "./config/jobs";
import { listedPromotionStacks, promotionOf, promotionTargets, stageTargetsOf } from "./config/promotion";
import { isObject, type RawConfig } from "./config/types";
import { environmentFor, startVariables } from "./jobs";
import { PRODUCT } from "./words";

type ForgeKind = ForgeTarget["kind"];

/** The forge environment `environments.<env>.forge_environment` gives the stage's jobs. */
export function stageForgeEnvironment(doc: RawConfig, env: string): string | undefined {
  const stage = isObject(doc.environments) ? doc.environments[env] : undefined;
  const at = isObject(stage) ? stage.forge_environment : undefined;
  const name = isObject(at) ? at.name : at;
  return typeof name === "string" ? name : undefined;
}

/** The environment of a job that starts a machine, given the one its stacks name. */
export const startEnvironment = (forge: ForgeKind, named: string | undefined, promoted: boolean): string =>
  named === undefined ? applyEnvironmentName(PRODUCT) : promoted && forge === "gitlab" ? `${named}-apply` : named;

/** The environment of every job that starts a machine for `doc`; none without `apply.runtime`. With no stacks listed, each environment such a job may be in. */
export function startEnvironments(doc: RawConfig, forge: ForgeKind): string[] {
  const runtime = applyRuntimeOf(doc);
  if (!runtime) return [];
  const when = applyWhenOf(doc);
  if (when === "pull-request" || forge === "forgejo") return [applyEnvironmentName(PRODUCT)];
  const environments = environmentsOf(doc);
  const listed = listedPromotionStacks(doc);
  const promotion = promotionOf(doc);
  const components = promotion ? promotionTargets(promotion, listed, stageTargetsOf(doc)).components : [];
  const out = (promotion ?? [undefined]).flatMap((env) => {
    const promoted = env !== undefined && (when === "release" || env !== promotion![0]);
    const stage = env === undefined ? undefined : stageForgeEnvironment(doc, env);
    const stacks = env === undefined ? listed.map((s) => s.key) : components.flatMap((c) => c.byEnvironment[env] ?? []);
    const named = listed.length > 0 ? stacks.filter((s) => runtimeCovers(runtime, s)).map((s) => environmentFor(s, { environments })?.name ?? stage) : [stage, ...environments.map((e) => e.environment.name)];
    return named.map((name) => startEnvironment(forge, name, promoted));
  });
  return [...new Set(out)];
}

/** The forge's secrets that start a machine, with each environment they belong in: chant's `startSecrets`. Empty where a machine starts with a role or the runner's own access. */
export function startSecretPlaces(doc: RawConfig, forge: ForgeKind): Array<{ names: string[]; environment: string }> {
  const runtime = applyRuntimeOf(doc);
  const names = runtime ? startCredentialNames(startVariables(forge === "gitlab" ? forge : "github", runtime)) : [];
  return names.length ? startEnvironments(doc, forge).map((environment) => ({ names, environment })) : [];
}

/**
 * Whether GitLab would hand a start credential to every job in the
 * environment `name`. A scheduled drift job of a stack in one runs merged
 * code, so it stays out of it.
 */
export const holdsStartSecret = (doc: RawConfig, forge: ForgeKind, name: string | undefined): boolean => forge === "gitlab" && name !== undefined && startSecretPlaces(doc, forge).some((p) => p.environment === name);
