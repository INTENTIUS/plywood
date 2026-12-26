/**
 * The `promotion` a new plywood.yml gets (plywood#192): the environments the
 * stacks' names show, first to last, so the repository delivers by release.
 * An environment is a stack name's environment part (`prod` of `prod-east`),
 * or the whole name where a project has two stacks of one environment
 * (`prod-us` and `prod-eu`). plywood writes the order only when it knows
 * where every name comes, there are two environments or more, and each project
 * has one stack in each.
 */
import { ENVIRONMENT_NAME, promotionTargets } from "../config/promotion";
import { byEnvironment, environmentOf, knownEnvironment, type DetectedStack } from "./detect";

/** The order, or why the stacks' names give none. */
export function detectedPromotion(stacks: readonly DetectedStack[]): { promotion: string[] } | { why: string } {
  if (stacks.length === 0) return { why: "no stack was found" };
  const unknown = [...new Set(stacks.map((s) => s.stack).filter((s) => !knownEnvironment(s)))];
  if (unknown.length) return { why: `the name${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")} ${unknown.length === 1 ? "does" : "do"} not say which environment comes first` };
  const ordered = (names: string[]): string[] => [...new Set(names)].sort(byEnvironment);
  const parts = ordered(stacks.map((s) => environmentOf(s.stack)));
  if (parts.length < 2) return { why: `${parts[0]} is the only environment, and a release moves through at least two` };
  const problems: string[] = [];
  for (const names of [parts, ordered(stacks.map((s) => s.stack))]) {
    if (!names.every((n) => ENVIRONMENT_NAME.test(n))) continue;
    const found = promotionTargets(names, stacks).problems;
    if (found.length === 0) return { promotion: names };
    problems.push(...found);
  }
  return { why: problems[0] ?? "the stacks' names are not environment names" };
}
