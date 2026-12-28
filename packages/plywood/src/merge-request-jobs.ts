/**
 * GitLab's two pipelines, and the CI/CD variables each may hold.
 *
 * The jobs that run a merge request's code on GitLab run in that request's
 * own pipeline, which holds no protected variable. A comment, or a job of
 * the default branch, starts them there with `CHANT_FORGE_TOKEN`
 * (`@intentius/chant/ci-merge-request-job`, chant's), and `plywood ci
 * merge-request-job` is chant's handler under plywood's name.
 *
 * A variable that is scoped to an environment reaches the jobs that name it
 * and no other. chant's generators name `plywood-forge` on the default
 * branch's jobs and `plywood-model` on the ones that run a model
 * (`@intentius/chant/ci-gitlab-secrets`), so {@link gitlabSecretScopes} says
 * where each secret plywood.yml names belongs.
 */
import { GITLAB_EVIDENCE_ENVIRONMENT } from "@intentius/chant/ci-evidence-jobs";
import { gitlabForgeEnvironment, gitlabModelEnvironment } from "@intentius/chant/ci-gitlab-secrets";
import { AGENT_PUSH_ENVIRONMENT } from "./agent-jobs";
import { GITLAB_READ_TOKEN } from "./chant-next";
import { COMMIT_OP, COMMIT_TOKEN } from "./commit-jobs";
import { agentOf, DEFAULT_KEY_ENV, reviewOf, waveSummaryOf } from "./config/agents";
import { applyMergeOf, applyRuntimeOf, applyWhenOf, startSecrets } from "./config/apply";
import { controlOf } from "./config/control";
import { commitOf } from "./config/drift";
import { evidenceOf } from "./config/evidence";
import { environmentsOf } from "./config/jobs";
import type { RawConfig } from "./config/types";
import { MACHINE_GIT_TOKEN } from "./jobs";
import { startEnvironments } from "./start-environments";
import { PRODUCT } from "./words";

/** The environment of the default branch's jobs, and the one of the jobs that run a model. */
const FORGE_ENVIRONMENT = gitlabForgeEnvironment(PRODUCT);
const MODEL_ENVIRONMENT = gitlabModelEnvironment(PRODUCT);

/** The manual jobs of a merge request's pipeline that a job of the default branch plays, without the member's name. plywood renders its waves after a merge, so none of them is a wave's. */
export function playedJobs(doc: RawConfig): string[] {
  return [...(applyWhenOf(doc) === "pull-request" ? ["apply-plan-run"] : []), ...(commitOf(doc) ? [`${COMMIT_OP}-run`] : [])];
}

/** A CI/CD variable, and the environments whose jobs read it. */
export interface SecretScope {
  name: string;
  environments: string[];
  /** The review's key: its job is in the merge request's own pipeline, which holds no protected variable. */
  unprotected?: true;
}

/** Each secret of plywood.yml's jobs on GitLab with its scope, the forge token first. */
export function gitlabSecretScopes(doc: RawConfig): SecretScope[] {
  const out = new Map<string, SecretScope>();
  const add = (name: string | undefined, ...environments: string[]): void => {
    if (name === undefined) return;
    const at = out.get(name) ?? { name, environments: [] };
    at.environments.push(...environments.filter((e) => !at.environments.includes(e)));
    out.set(name, at);
  };
  const afterMerge = applyWhenOf(doc) !== "pull-request";
  // A wave in a forge environment of its own names that one in place of plywood-forge, and the job that starts a machine is in one no other job names.
  const starts = startEnvironments(doc, "gitlab");
  const updates = [...new Set([FORGE_ENVIRONMENT, ...(afterMerge ? environmentsOf(doc).map((e) => e.environment.name) : []), ...starts])];
  const agent = agentOf(doc);
  const runtime = applyRuntimeOf(doc);
  const control = controlOf(doc);
  const summary = waveSummaryOf(doc);
  const review = reviewOf(doc)?.keyEnv;

  add(GITLAB_READ_TOKEN, ...updates);
  if (agent && agent.tokenEnv === undefined) add(GITLAB_READ_TOKEN, AGENT_PUSH_ENVIRONMENT);
  add(agent?.comment ? "CHANT_GITLAB_TOKEN" : undefined, FORGE_ENVIRONMENT);
  add(agent?.tokenEnv, AGENT_PUSH_ENVIRONMENT);
  add(commitOf(doc) ? COMMIT_TOKEN : undefined, `*${COMMIT_OP}-push`);
  add(applyMergeOf(doc)?.tokenEnv, FORGE_ENVIRONMENT);
  for (const name of startSecrets(runtime)) add(name, ...starts);
  add(runtime && afterMerge && runtime.on !== "aws" ? MACHINE_GIT_TOKEN : undefined, ...starts);
  if (control) for (const name of [control.tokenSecret ?? "CHANT_CONTROL_TOKEN", control.readTokenSecret ?? "CHANT_CONTROL_READ_TOKEN"]) add(name, FORGE_ENVIRONMENT);
  // The jobs that sign are apart from the ones that preview and update, in an environment of their own.
  add(evidenceOf(doc)?.chant.runnerKeySecret, GITLAB_EVIDENCE_ENVIRONMENT);
  for (const fact of [agent?.alert, agent?.applyFailed, agent?.verifyFailed]) if (fact) add(fact.relayKeyEnv ?? "CHANT_RELAY_KEY", ...updates);
  add(agent?.keyEnv, MODEL_ENVIRONMENT);
  // Before a merge a job of its own writes the summary; after one, the wave's job does.
  if (summary) add(summary.keyEnv ?? DEFAULT_KEY_ENV, ...(afterMerge ? updates : [MODEL_ENVIRONMENT]));
  add(review, MODEL_ENVIRONMENT);
  return [...out.values()].map((s) => (s.name === review ? { ...s, unprotected: true as const } : s));
}

/** The variables `forge check` asks to be protected and scoped: each of them but the review's key. */
export const protectedSecrets = (doc: RawConfig): string[] => gitlabSecretScopes(doc).filter((s) => !s.unprotected).map((s) => s.name);

const scopeLine = ({ name, environments, unprotected }: SecretScope): string => `${name} to ${environments.join(" and to ")}${unprotected ? " and left unprotected" : ""}`;

/** The token those jobs need, and the branches that have to take the new pipeline first. */
export function mergeRequestTokenLine(doc: RawConfig): string {
  const played = playedJobs(doc);
  return `a /${PRODUCT} preview comment starts a pipeline of the merge request with ${GITLAB_READ_TOKEN}${played.length ? `, and ${played.join(" and ")} ${played.length > 1 ? "are" : "is"} played in one` : ""}: add it as a protected and masked CI/CD variable with the api scope, scoped to environment ${FORGE_ENVIRONMENT}, for a user who may run that pipeline${played.length ? " and play its manual jobs" : ""}. Rebase a branch that was opened before this pipeline was merged`;
}

/** The scope of that token and of every other secret, for `plywood ci` and `plywood init`. A variable with two scopes is added once for each. */
export function secretScopesLine(doc: RawConfig): string {
  const scopes = gitlabSecretScopes(doc);
  return `under Settings > CI/CD > Variables, protect and mask each variable and scope it to the environment whose jobs read it: ${scopes.map(scopeLine).join("; ")}.${scopes.some((s) => s.environments.length > 1) ? " Add a variable once for each of its environments." : ""} A job that works on a merge request's code stops with exit 9 when one of the forge tokens or keys reaches it`;
}
