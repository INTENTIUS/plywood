/**
 * `plywood config check`'s warnings about what two environments share
 * (plywood#194), so neither the forge nor the cloud can keep one's update
 * apart from the other's. Each is a warning; none fails the check.
 *
 *   identity  one `up` or `preview` identity that stacks of two environments
 *             take, so it reaches the state of each
 *   runners   a runner outside the forge's own fleet that can take both a
 *             pull request's preview and an update
 *   reads     a stack whose StackReference (from its checked-in export) or
 *             waves.after entry names a stack of another environment, so its
 *             identities read that environment's state
 *
 * A stack's environment is the one `promotion` gives it, else the one its
 * name ends in, as plywood's default waves read it.
 */
import { dirname } from "node:path";
import { targetGlobMatch } from "@intentius/chant/ci-identity";
import { chantIdentityOf, IDENTITY_CLOUDS, STAGES, stackIdentities } from "./config/identity";
import { listedPromotionStacks, planEnvironment, promotionOf, promotionTargets, stageTargetsOf } from "./config/promotion";
import { findConfig, loadConfig } from "./config/index";
import { stacksOf, wavesMappingOf } from "./config/stacks";
import { isObject, warning, type ConfigProblem, type RawConfig } from "./config/types";
import type { ForgeKind } from "./chant-product";
import { environmentOf } from "./init/detect";
import { stackOrder, type StackEdge } from "./stack-order";
import { CLOUD_NAMES } from "./words";

/** Each listed stack's environment. */
export function stackEnvironments(doc: RawConfig): Map<string, string> {
  const promotion = promotionOf(doc);
  const stacks = listedPromotionStacks(doc);
  const out = new Map(stacks.map((s) => [s.key, environmentOf(s.stack)]));
  if (promotion) {
    const read = promotionTargets(promotion, stacks, stageTargetsOf(doc));
    for (const c of read.components) for (const [env, key] of Object.entries(c.byEnvironment)) out.set(key, env);
  }
  return out;
}

/** `a and b`, `a, b and c`. */
const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`);

/** The identities stacks of two or more environments take. */
export function sharedIdentities(doc: RawConfig): ConfigProblem[] {
  if (!chantIdentityOf(doc)) return [];
  const promotion = promotionOf(doc);
  const users = new Map<string, { cloud: string; stage: string; id: string; envs: Set<string> }>();
  for (const [stack, env] of stackEnvironments(doc)) {
    // A rule's `environments` match the environment the job runs in: the stage's under promotion, else the one plan.
    const ids = stackIdentities(doc, stack, promotion ? env : planEnvironment(doc), targetGlobMatch);
    for (const cloud of IDENTITY_CLOUDS)
      for (const stage of STAGES) {
        const id = ids[cloud]?.[stage];
        if (id === undefined) continue;
        const key = `${cloud} ${stage} ${id}`;
        const at = users.get(key) ?? { cloud: CLOUD_NAMES[cloud], stage, id, envs: new Set<string>() };
        at.envs.add(env);
        users.set(key, at);
      }
  }
  return [...users.values()]
    .filter((u) => u.envs.size > 1)
    .map((u) => warning("identity", `gives the stacks of ${listed([...u.envs])} one ${u.cloud} ${u.stage} identity, ${u.id}, so it reaches the state of each environment; give each environment's stacks their own in identity.stacks`));
}

interface Placed {
  group?: string;
  labels: string[];
}

/** Where a runner spec places a job, or undefined for the forge's own hosted runners, which start clean for each job. */
function placed(spec: unknown, forge: ForgeKind | undefined): Placed | undefined {
  if (spec === undefined) return undefined;
  const p: Placed = typeof spec === "string" ? { labels: [spec] } : Array.isArray(spec) ? { labels: spec as string[] } : { group: String((spec as { group: string }).group), labels: (spec as { labels?: string[] }).labels ?? [] };
  if ((forge === "github" || forge === undefined) && p.group === undefined && !p.labels.includes("self-hosted")) return undefined;
  if (forge === "gitlab" && p.labels.length > 0 && p.labels.every((l) => l.startsWith("saas-"))) return undefined;
  return p;
}

const within = (x: readonly string[], y: readonly string[]): boolean => x.every((l) => y.includes(l));
const described = (p: Placed): string => [...(p.group !== undefined ? [`group ${p.group}`] : []), ...(p.labels.length ? [`labels ${p.labels.join(", ")}`] : [])].join(" and ");

/** The runner that can take both a preview and an update. */
export function sharedRunner(doc: RawConfig, forge: ForgeKind | undefined): ConfigProblem[] {
  const r = doc.runners;
  const at = (stage: "preview" | "up"): Placed | undefined => placed(isObject(r) && !("group" in r) ? (r[stage] ?? r.default) : r, forge);
  const preview = at("preview");
  const up = at("up");
  if (!preview || !up) return [];
  if (preview.group !== undefined && up.group !== undefined && preview.group !== up.group) return [];
  if (!within(preview.labels, up.labels) && !within(up.labels, preview.labels)) return [];
  const where = described(preview) === described(up) ? `both on ${described(up)}` : `preview on ${described(preview)}, up on ${described(up)}`;
  return [warning("runners", `lets one runner take a pull request's preview and an update (${where}), so the program previewed there can leave files or processes for an update; give runners.up labels no preview job uses, and use runners that start clean for each job`)];
}

/** The stacks that read a stack of another environment. */
export function crossEnvironmentReads(doc: RawConfig, edges: readonly StackEdge[]): ConfigProblem[] {
  const envs = stackEnvironments(doc);
  return edges.flatMap((e) => {
    const [mine, theirs] = [envs.get(e.reader), envs.get(e.upstream)];
    if (mine === undefined || theirs === undefined || mine === theirs) return [];
    const how = e.because === "stack-reference" ? "reads" : "updates after";
    return [warning(`stacks.${e.reader}`, `(${mine}) ${how} ${e.upstream} (${theirs}), so the identities that preview and update it read the state of another environment`)];
  });
}

/** The reads between the listed stacks, from the checkout alone: nothing here asks a cloud or a store. None for a config that does not load. */
export async function checkoutReads(cwd: string, file?: string): Promise<StackEdge[]> {
  try {
    const path = file ?? findConfig(cwd);
    if (!path) return [];
    const { doc } = loadConfig(path);
    const settings = stacksOf(doc);
    const stacks = listedPromotionStacks(doc).map((s) => ({ ...s, dir: settings[s.key]?.dir ?? "." }));
    return (await stackOrder(dirname(path), stacks, wavesMappingOf(doc).after, { checkoutOnly: true })).edges;
  } catch {
    return [];
  }
}
