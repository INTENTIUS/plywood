/**
 * The jobs that log in to a cloud beside those chant's contract adds for
 * each pipeline (`pipelineContract`, a preview, a record and an up job), so
 * the trust `plywood config identities` prints and `plywood forge check`
 * reads back names the token each job presents.
 *
 *   forge_environments  the waves' update jobs and the drift jobs run in
 *                       their stack's forge environment on GitHub and
 *                       GitLab, which GitHub names in the token's subject.
 *                       A promote and an update before the merge run in none.
 *   review_stacks       the jobs that make, remove and sweep a review stack
 *                       take the up identity of the rules that name `pr-*`
 */
import { resolvePrEnvCloudIdentity, resolveTargetCloudIdentity, type CloudIdentityDeclaration, type CloudTradeSpec } from "@intentius/chant/ci-identity";
import type { ForgeCheckContract, ForgeCheckJob, ForgeCheckRepository, JobEvent } from "@intentius/chant/forge-check";
import type { ForgeTarget } from "@intentius/chant/product/api";
import { applyWhenOf } from "./config/apply";
import { driftSettingsOf } from "./config/drift";
import type { JobSettings } from "./config/jobs";
import { promotionOf } from "./config/promotion";
import { hasActions, stacksOf } from "./config/stacks";
import type { RawConfig } from "./config/types";
import { environmentFor } from "./jobs";

export interface IdentityJobsInput {
  doc: RawConfig;
  cloud: CloudIdentityDeclaration | undefined;
  /** The environment the identity rules are matched against. */
  env: string;
  forge: ForgeTarget["kind"];
  repository: ForgeCheckRepository;
  jobs?: Pick<JobSettings, "environments">;
  /** The up jobs' runner. */
  runner?: ForgeCheckJob["runner"];
}

/** chant's writers of a job's token and identities, from `@intentius/chant/forge-check`. */
export type JobTokens = Pick<typeof import("@intentius/chant/forge-check"), "jobIdentities" | "jobToken">;

/** Whether every job that takes an up identity is a stack's own, so those stand for the pipeline's up job. The day-2 action job runs for any stack, in no forge environment. */
const wavesAlone = (doc: RawConfig): boolean => applyWhenOf(doc) === "merge" && promotionOf(doc) === undefined && !hasActions(doc);

const stacksInEnvironments = (i: IdentityJobsInput): boolean =>
  i.forge !== "forgejo" && !!i.jobs && Object.keys(stacksOf(i.doc)).some((s) => environmentFor(s, i.jobs!) !== undefined);

/** plywood's own jobs that take an identity, named as the contract names its pipelines' jobs. */
export function identityJobs(i: IdentityJobsInput, { jobIdentities, jobToken }: JobTokens): ForgeCheckJob[] {
  if (!i.cloud) return [];
  const out: ForgeCheckJob[] = [];
  const add = (name: string, identity: "plan" | "apply", spec: CloudTradeSpec | undefined, event: JobEvent): void => {
    if (!spec) return;
    const forgeEnvironment = event.on === "branch" ? event.forgeEnvironment : undefined;
    out.push({
      name,
      identity,
      token: jobToken(i.forge, i.repository, event),
      ...(forgeEnvironment ? { forgeEnvironment } : {}),
      ...(identity === "apply" && i.runner ? { runner: i.runner } : {}),
      ...jobIdentities(spec),
    });
  };

  if (stacksInEnvironments(i)) {
    const drift = driftSettingsOf(i.doc);
    // Under promotion the merge updates the first stage alone, and a promote runs in no forge environment.
    const updatedOnMerge = applyWhenOf(i.doc) === "merge" && (promotionOf(i.doc)?.[0] ?? i.env) === i.env;
    for (const stack of Object.keys(stacksOf(i.doc))) {
      const ids = resolveTargetCloudIdentity(i.cloud, i.env, stack, stack);
      const forgeEnvironment = environmentFor(stack, i.jobs!)?.name;
      const event: JobEvent = { on: "branch", ...(forgeEnvironment ? { forgeEnvironment } : {}) };
      if (updatedOnMerge && (forgeEnvironment || wavesAlone(i.doc))) add(`${stack} up`, "apply", ids?.apply, event);
      if (!forgeEnvironment || drift.schedule === undefined || !drift.stacks.includes(stack)) continue;
      add(`${stack} drift`, "plan", ids?.plan, event);
      if (drift.respond === "up") add(`${stack} drift up`, "apply", ids?.apply, event);
    }
  }

  if (i.doc.review_stacks !== undefined) {
    const spec = resolvePrEnvCloudIdentity(i.cloud);
    add("review stack up", "apply", spec, { on: "pull-request" });
    add("review stack down", "apply", spec, { on: "pull-request" });
    add("review stack sweep", "apply", spec, { on: "branch" });
  }
  return out;
}

/**
 * The contract without the pipelines' own up jobs where every update runs in
 * a job of its stack's ({@link identityJobs}): with a forge environment on
 * the stack, a token of the default branch alone is no update job's, and no
 * up role should take it.
 */
export function withStackJobs(contract: ForgeCheckContract, i: IdentityJobsInput, own: readonly ForgeCheckJob[]): ForgeCheckContract {
  if (!i.cloud || !stacksInEnvironments(i) || !wavesAlone(i.doc)) return contract;
  return { ...contract, jobs: contract.jobs.filter((j) => j.identity === "plan" || own.includes(j)) };
}
