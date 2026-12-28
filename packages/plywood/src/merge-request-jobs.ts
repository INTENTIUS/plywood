/**
 * The jobs that run a merge request's code on GitLab run in that request's
 * own pipeline, which holds no protected variable. A comment, or a job of
 * the default branch, starts them there with `CHANT_FORGE_TOKEN`
 * (`@intentius/chant/ci-merge-request-job`, chant's).
 */
import { GITLAB_READ_TOKEN } from "./chant-next";
import { COMMIT_OP } from "./commit-jobs";
import { applyWhenOf } from "./config/apply";
import { commitOf } from "./config/drift";
import type { RawConfig } from "./config/types";
import { PRODUCT } from "./words";

/** The manual jobs of a merge request's pipeline that a job of the default branch plays, without the member's name. */
export function playedJobs(doc: RawConfig): string[] {
  return [...(applyWhenOf(doc) === "pull-request" ? ["apply-plan-run"] : []), ...(commitOf(doc) ? [`${COMMIT_OP}-run`] : [])];
}

/** The token those jobs need, and the branches that have to take the new pipeline first. */
export function mergeRequestTokenLine(doc: RawConfig): string {
  const played = playedJobs(doc);
  return `a /${PRODUCT} preview comment starts a pipeline of the merge request with ${GITLAB_READ_TOKEN}${played.length ? `, and ${played.join(" and ")} ${played.length > 1 ? "are" : "is"} played in one` : ""}: add it as a protected and masked CI/CD variable with the api scope, for a user who may run that pipeline${played.length ? " and play its manual jobs" : ""}. Rebase a branch that was opened before this pipeline was merged`;
}
