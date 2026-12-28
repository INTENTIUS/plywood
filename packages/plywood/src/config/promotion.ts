/**
 * `promotion` and `environments.<name>.targets`: the order a release moves
 * through the environments, and the stack each project updates in each one
 * (the words of chant's CI product config page).
 *
 *   promotion                              a list of environment names, first
 *                                          to last; chant.config.ts lists them
 *                                          as `environments`, which chant's
 *                                          promotion order reads
 *   environments.<name>.targets.<project>  the stack the project updates in
 *                                          that environment, when its name
 *                                          does not say so
 *
 * A stack glob's forge deployment environment is `forge_environments`
 * (src/config/jobs.ts). `environments` took those globs before it held
 * stages, and still reads them: an entry whose value is a name, or a mapping
 * of `name` and `url`, is a glob's, read as `forge_environments`; any other
 * mapping is a stage entry.
 *
 * With `promotion`, plywood init writes one component per project, whose
 * `pulumi-up` step carries an `environments` map with each environment's
 * stack. chant resolves the entry for the environment a promote, rollback or
 * redeploy acts on before the step runs, so `plywood promote --to staging`
 * updates the staging stacks only.
 *
 * A project takes one stack per environment, and each of its stacks is one
 * environment's target. Without `targets`, an environment's stack is the one
 * named after it (`shop/staging` for `staging`), else the one whose name's
 * environment part is it (`shop/prod-east` for `prod`).
 */
import { releaseTargets } from "@intentius/chant-lexicon-pulumi/release-targets";
import type { ReleaseComponentTargets, ReleaseTargets } from "@intentius/chant/pipeline";
import type { ChantGatePolicy } from "../chant-config";
import { environmentOf } from "../init/detect";
import { gateOf } from "./approval";
import { stacksOf } from "./stacks";
import { stageEntryProblems, STAGE_ENTRY_KEYS } from "./stage";
import { error, isObject, type ConfigGroup, type ConfigProblem, type RawConfig } from "./types";

/** An environment name: lowercase letters, digits, `-` and `_`, as chant names an environment. */
export const ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9_-]*$/;

/** The keys a stage entry under `environments.<name>` takes: `targets` and the stage keys (src/config/stage.ts). */
export const STAGE_KEYS = STAGE_ENTRY_KEYS;

/** The pull request environments chant names `pr-<n>`, which no stage may take. */
const PR_ENVIRONMENT = /^pr-[0-9]+$/;

/** `promotion` as written, or undefined when plywood.yml leaves it out. */
export function promotionOf(doc: RawConfig): string[] | undefined {
  return Array.isArray(doc.promotion) && doc.promotion.every((e) => typeof e === "string") ? (doc.promotion as string[]) : undefined;
}

/**
 * Whether an `environments` value is a glob's forge environment, the form
 * `forge_environments` takes and `environments` took before stages: a name,
 * or a mapping of `name` and `url`.
 */
export function isForgeEnvironmentEntry(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((k) => k === "name" || k === "url");
}

/**
 * Whether an `environments` entry is a stage entry: a mapping of stage keys
 * (src/config/stage.ts), any mapping that is not a glob's forge environment.
 * A mapping with a key no stage takes is a stage entry too, and the stage
 * check names the key.
 */
export function isStageEntry(value: unknown): value is { targets?: unknown } & Record<string, unknown> {
  return isObject(value) && !isForgeEnvironmentEntry(value);
}

/** Each stage entry's targets: environment to project to the stack written there. */
export function stageTargetsOf(doc: RawConfig): Record<string, Record<string, string>> {
  if (!isObject(doc.environments)) return {};
  const out: Record<string, Record<string, string>> = {};
  for (const [env, entry] of Object.entries(doc.environments)) {
    if (!isStageEntry(entry) || !isObject(entry.targets)) continue;
    out[env] = Object.fromEntries(Object.entries(entry.targets).filter((e): e is [string, string] => typeof e[1] === "string"));
  }
  return out;
}

/** The environment `plywood ci`, `init` and `preview` plan in: promotion's first, else `production`. */
export function planEnvironment(doc: RawConfig): string {
  return promotionOf(doc)?.[0] ?? "production";
}

/** A stack as the promotion reads it. */
export interface PromotionStack {
  /** `project/stack`, plywood.yml's key. */
  key: string;
  project: string;
  stack: string;
}

/**
 * Each project's stack in each environment of `promotion`, from chant's
 * pulumi lexicon (`releaseTargets`, chant#5677): the one `targets` names,
 * else the stack named after the environment, else the one whose environment
 * part is it. A project with no stack in an environment, with two there, or
 * with a stack no environment takes is a problem, since a release updates
 * one stack of a project per environment. `targetKey` names a target in those
 * problems as plywood.yml writes it.
 */
export function promotionTargets(promotion: readonly string[], stacks: readonly PromotionStack[], targets: Readonly<Record<string, Readonly<Record<string, string>>>> = {}): ReleaseTargets {
  return releaseTargets({
    environments: promotion,
    units: stacks.map((s) => s.key),
    targets,
    // chant reads the environment as the name spells it; plywood finds `Prod-East` for `prod` too.
    environmentOf: (key) => {
      const stack = key.slice(key.lastIndexOf("/") + 1);
      const env = environmentOf(stack);
      return !promotion.includes(stack) && promotion.includes(env) ? env : undefined;
    },
    targetKey: (env, c) => `environments.${env}.targets${c ? `.${c}` : ""}`,
  });
}

/** The gate of each environment of a project: its stack's `gate`, else the top-level gate. */
export function stageGates(doc: RawConfig, project: ReleaseComponentTargets): Record<string, ChantGatePolicy> {
  const listed = stacksOf(doc);
  return Object.fromEntries(Object.entries(project.byEnvironment).map(([env, key]) => [env, listed[key]?.gate ?? gateOf(doc)]));
}

/** The stacks plywood.yml lists, as the promotion reads them. */
export function listedPromotionStacks(doc: RawConfig): PromotionStack[] {
  return Object.keys(stacksOf(doc)).flatMap((key) => {
    const [project, stack] = key.split("/");
    return project && stack ? [{ key, project, stack }] : [];
  });
}

export const promotion: ConfigGroup = {
  name: "promotion",
  keys: ["promotion"],
  schema: {
    promotion: {
      type: "array",
      minItems: 2,
      uniqueItems: true,
      items: { type: "string", pattern: ENVIRONMENT_NAME.source },
      description:
        "The order a release moves through the environments, first to last. Goes with apply.when: release or merge. A merge cuts a release, and plywood promote carries it into each one behind its gate; with apply.when: merge, the merge updates the first one's stacks. Each project takes one stack per environment: the one named after it, or the one environments.<name>.targets names. Off when absent.",
    },
  },
  check(doc) {
    const out: ConfigProblem[] = [];
    const p = doc.promotion;
    const stageEntries = isObject(doc.environments) ? Object.entries(doc.environments).filter(([, e]) => isStageEntry(e)) : [];
    if (p === undefined) {
      for (const [env, entry] of stageEntries) {
        const first = Object.keys(entry as Record<string, unknown>).find((k) => (STAGE_KEYS as readonly string[]).includes(k)) ?? "targets";
        out.push(error(`environments.${env}.${first}`, first === "targets" ? "names a stack for a stage, and plywood.yml has no promotion; list the environments in order under promotion" : "sets a stage, and plywood.yml has no promotion; list the environments in order under promotion"));
      }
      return out;
    }
    if (!Array.isArray(p) || p.some((e) => typeof e !== "string")) return [error("promotion", "must be a list of environment names, first to last")];
    const names = p as string[];
    if (isObject(doc.apply) && doc.apply.when === "pull-request") out.push(error("promotion", "carries a release through the environments after a merge, and apply.when: pull-request updates the stacks before it. Set apply.when to release or merge, or drop promotion"));
    if (names.length < 2) out.push(error("promotion", "lists at least two environments: a release moves from each one to the next"));
    for (const name of names) {
      if (!ENVIRONMENT_NAME.test(name)) out.push(error("promotion", `${JSON.stringify(name)} is not an environment name: lowercase letters, digits, - and _, with no pattern`));
      else if (PR_ENVIRONMENT.test(name)) out.push(error("promotion", `${name} is the name of a pull request's environment; give the stage another name`));
    }
    const twice = names.filter((n, i) => names.indexOf(n) !== i);
    if (twice.length) out.push(error("promotion", `lists ${[...new Set(twice)].join(", ")} twice; each environment comes once`));
    for (const [env, entry] of stageEntries) {
      const e = entry as Record<string, unknown>;
      if (!names.includes(env)) out.push(error(`environments.${env}`, `is a stage, and promotion does not list ${env}`));
      if (e.targets !== undefined && (!isObject(e.targets) || Object.values(e.targets).some((v) => typeof v !== "string" || v === ""))) {
        out.push(error(`environments.${env}.targets`, "maps each project to the stack it updates in the environment, as stack or project/stack"));
      }
      // plywood#156: the stage keys, as chant's vocabulary names them.
      out.push(...stageEntryProblems(env, e, doc, names));
    }
    const listed = listedPromotionStacks(doc);
    if (out.length === 0 && listed.length > 0) {
      for (const problem of promotionTargets(names, listed, stageTargetsOf(doc)).problems) out.push(error("promotion", problem));
    }
    return out;
  },
  translate() {},
};
