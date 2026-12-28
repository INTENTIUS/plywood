/**
 * The status a branch rule requires, and the rule that still requires the
 * check of an earlier plywood. An update before merge was one job named
 * `apply`, which a rule could require. It is now `apply-check`, `apply-plan`,
 * `apply-gate`, `apply` and `apply-record`, in a workflow of the default
 * branch, so a rule that requires `apply` waits on a pull request for a check
 * that never reports.
 */
import { REF_GATE_STATUS } from "@intentius/chant/ref-gate-rules";
import { applyWhenOf } from "./config/apply";
import { evidenceOf } from "./config/evidence";
import type { RawConfig } from "./config/types";
import { PRODUCT } from "./words";

/** The check an earlier plywood's update before merge reported. */
export const EARLIER_CHECK = "apply";

/** The status to require: the preview's, or with `evidence` chant's ref gate's, which decides the whole update (chant#4964). */
export function requiredStatus(doc: RawConfig): string {
  return evidenceOf(doc) ? REF_GATE_STATUS : `${PRODUCT}/preview`;
}

/** Whether `workflow` is an earlier plywood's, with the whole update before merge in the one job `apply`. On GitLab the member's name may come first. */
export function hasEarlierCheck(workflow: string | undefined): boolean {
  if (workflow === undefined || !new RegExp(`\\b${PRODUCT} (?:up|components pr-apply)\\b`).test(workflow)) return false;
  const jobs = [...workflow.matchAll(/^\s*["']?([\w.-]+)["']?:\s*$/gm)].map((m) => m[1]!);
  return jobs.some((j) => j === EARLIER_CHECK || j.endsWith(`-${EARLIER_CHECK}`)) && !jobs.some((j) => j === "apply-check" || j.endsWith("-apply-check"));
}

/** The rule to change, for a repository whose committed workflow has the earlier job; undefined for one without it. */
export function ruleChange(workflow: string | undefined, doc: RawConfig): string | undefined {
  if (!hasEarlierCheck(workflow)) return undefined;
  return `the committed workflow updates before merge in one job named ${EARLIER_CHECK}: where a branch rule requires the check ${EARLIER_CHECK}, require ${requiredStatus(doc)} in its place with this change`;
}

/** `config check`'s line on the status to require; under an update before merge it names the earlier check too. */
export function requiredLine(doc: RawConfig): string {
  const status = requiredStatus(doc);
  return `  required     ${status} on the default branch${applyWhenOf(doc) === "pull-request" ? `; where a branch rule requires the check ${EARLIER_CHECK}, require ${status} in its place` : ""}`;
}

/** A row of chant's forge check, as far as this reads it. */
interface StatusRow {
  check: string;
  expected: string;
  found: string;
}

/** The branch whose live rule requires the earlier check, from chant's `required-status` rows: each names the branch and lists every check the rule requires. */
export function ruleRequiringEarlier(rows: readonly StatusRow[]): string | undefined {
  for (const row of rows) {
    if (row.check !== "required-status") continue;
    const checks = /^required: (.*)$/.exec(row.found)?.[1]?.split(", ") ?? [];
    // Forgejo names a check `<workflow> / <job> (<event>)`.
    if (checks.some((c) => c === EARLIER_CHECK || new RegExp(` / ${EARLIER_CHECK}(?: \\([^)]*\\))?$`).test(c))) return / requires /.test(row.expected) ? row.expected.split(" requires ", 1)[0]! : "the default branch";
  }
  return undefined;
}
