/**
 * The jobs that log in to a cloud beside those chant's contract adds for
 * each pipeline (`pipelineContract`, a preview, a record and an up job), so
 * the trust `plywood config identities` prints and `plywood forge check`
 * reads back names the token each job presents.
 *
 *   forge_environments  the waves' update jobs and the drift jobs run in
 *                       their stack's forge environment on GitHub and
 *                       GitLab, which GitHub names in the token's subject.
 *                       An update before the merge runs in none, and a promote
 *                       in its stage's `forge_environment`
 *   apply.runtime       a machine updates each wave with its own token, and
 *                       the job that starts it logs in to no cloud, or with
 *                       `role` to the AWS role that starts a build. A stack
 *                       `stacks` leaves out keeps an up job of its own
 *   apply.when: pull-request
 *                       a job of its own previews the approved head with the
 *                       preview identity before the one that updates it
 *   review_stacks       the jobs that make, remove and sweep a review stack
 *                       take the up identity of the rules that name `pr-*`,
 *                       and the job that plans it their preview identity
 *                       (`identity: plan-then-apply`). The contract writes
 *                       these, with the token each forge gives them
 *
 * An update's token is told from a preview's by chant's `applyStage`: the
 * environment `plywood-apply` on GitHub where the stack has none of its own,
 * and an audience of its own on GitLab and Forgejo.
 */
import { resolveCloudIdentity, resolvePrEnvCloudIdentity, resolveTargetCloudIdentity, type CloudIdentityDeclaration, type CloudTradeSpec } from "@intentius/chant/ci-identity";
import type { ForgeCheckContract, ForgeCheckJob, ForgeCheckRepository, JobEvent } from "@intentius/chant/forge-check";
import type { ForgeTarget } from "@intentius/chant/product/api";
import { applyWhenOf } from "./config/apply";
import { driftSettingsOf } from "./config/drift";
import type { JobSettings } from "./config/jobs";
import { promotionOf } from "./config/promotion";
import { reviewIdentityOf } from "./config/review-stacks";
import { hasActions, stacksOf } from "./config/stacks";
import type { RawConfig } from "./config/types";
import { environmentFor, startTrade } from "./jobs";
import { holdsStartSecret, startEnvironment, stageForgeEnvironment } from "./start-environments";
import { PRODUCT_WORDS } from "./words";
import type { RuntimeIdentity } from "./runtime-identity";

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
  /** Who updates `env` under `apply.runtime`. */
  runtime?: RuntimeIdentity;
}

/** chant's writers of a job's token and identities, from `@intentius/chant/forge-check`. */
export type JobTokens = Pick<typeof import("@intentius/chant/forge-check"), "jobIdentities" | "jobToken" | "pipelineContract">;

/** The part of a contract's job that says who it is: its token, its forge environment and its identities. */
type UpdateToken = Omit<ForgeCheckJob, "name" | "identity" | "runner">;

/** An update job's token and trade as chant's generators render the job (`applyStage`), read from the up job of a contract with that one pipeline. */
function updateToken(i: IdentityJobsInput, { pipelineContract }: JobTokens, spec: CloudTradeSpec, forgeEnvironment?: string): UpdateToken {
  const { jobs } = pipelineContract({ forge: i.forge, repository: i.repository, words: PRODUCT_WORDS, pipelines: [{ name: "update", identity: { plan: spec, apply: spec }, ...(forgeEnvironment ? { forgeEnvironment } : {}) }] });
  const { name: _name, identity: _identity, ...token } = jobs.find((j) => j.identity === "apply")!;
  return token;
}

/** The name the contract's review jobs start with. */
const REVIEW = "pull request";

/** The jobs of the review stacks, as chant's contract writes them. */
function reviewJobs(i: IdentityJobsInput, { pipelineContract }: JobTokens): ForgeCheckJob[] {
  const apply = i.doc.review_stacks === undefined ? undefined : resolvePrEnvCloudIdentity(i.cloud, undefined, "apply");
  if (!apply) return [];
  const plan = reviewIdentityOf(i.doc) === "plan-then-apply" ? resolvePrEnvCloudIdentity(i.cloud, undefined, "plan") : undefined;
  const { jobs } = pipelineContract({ forge: i.forge, repository: i.repository, words: PRODUCT_WORDS, pipelines: [{ name: REVIEW, identity: { plan: apply, apply }, review: { ...(plan ? { plan } : {}), apply } }] });
  return jobs.filter((j) => j.name.startsWith(`${REVIEW} review `));
}

/** Whether every job that takes an up identity is a stack's own, so those stand for the pipeline's up job. The day-2 action job runs for any stack, in no forge environment. */
const wavesAlone = (doc: RawConfig): boolean => applyWhenOf(doc) === "merge" && promotionOf(doc) === undefined && !hasActions(doc);

const stacksInEnvironments = (i: IdentityJobsInput): boolean =>
  i.forge !== "forgejo" && !!i.jobs && Object.keys(stacksOf(i.doc)).some((s) => environmentFor(s, i.jobs!) !== undefined);

/** Whether a scheduled drift job updates a stack from no forge environment, with the default branch's token. */
const driftUpOnBranch = (i: IdentityJobsInput): boolean => {
  const drift = driftSettingsOf(i.doc);
  return drift.schedule !== undefined && drift.respond === "up" && drift.stacks.some((s) => i.forge === "forgejo" || !i.jobs || environmentFor(s, i.jobs) === undefined);
};

/** The forge environment named for a machine's update of `stack`: its job group's, the stack's, or the stage's. */
const updateEnvironment = (i: IdentityJobsInput, u: RuntimeIdentity["updates"][number], stack: string | undefined): string | undefined =>
  u.environment ?? (i.jobs && stack !== undefined ? environmentFor(stack, i.jobs)?.name : undefined) ?? stageForgeEnvironment(i.doc, i.env);

/**
 * The updates `apply.runtime` runs on machines. Each is a job of the
 * contract whose token is the machine's, and it keeps the forge environment
 * and runner of the job that starts it, since that job holds the start
 * token. An AWS runtime's build takes its project's service role, so its job
 * is the one that starts it, with `apply.runtime.role` or nothing to trust.
 */
function runtimeJobs(i: IdentityJobsInput, r: RuntimeIdentity, tokens: JobTokens): ForgeCheckJob[] {
  const { jobIdentities, jobToken } = tokens;
  return r.updates.flatMap((u): ForgeCheckJob[] => {
    const stacks = u.stacks.length ? u.stacks : Object.keys(stacksOf(i.doc));
    const named = u.beforeMerge ? undefined : updateEnvironment(i, u, stacks[0]);
    const forgeEnvironment = i.forge === "forgejo" ? undefined : startEnvironment(i.forge, named, u.job.startsWith("promote-"));
    const job = {
      name: `${u.stacks.join(", ") || i.env} up on ${r.on}`,
      identity: "apply" as const,
      ...(forgeEnvironment ? { forgeEnvironment } : {}),
      ...(i.runner ? { runner: i.runner } : {}),
    };
    if (!u.token) {
      if (r.role === undefined) return [{ ...job, token: jobToken(i.forge, i.repository, { on: "branch", ...(forgeEnvironment ? { forgeEnvironment } : {}) }) }];
      // The one identity a job of the forge takes for an update: apply.runtime.role, which starts the build.
      return [{ ...job, name: `${u.stacks.join(", ") || i.env} up starts on ${r.on}`, ...updateToken(i, tokens, startTrade(r.role, i.cloud), forgeEnvironment) }];
    }
    const token = { ...u.token, pattern: false, claims: {}, placeholders: u.placeholders };
    if (u.clouds) return [{ ...job, token, ...u.clouds }];
    if (!i.cloud) return [];
    // With no identity in the profile, the stacks' up identities are the ones the machine is meant to take. A machine trades for no Pulumi Cloud token, and a cluster's Google identity is a binding on the account.
    const seen = new Map<string, ForgeCheckJob>();
    for (const stack of stacks) {
      const spec = resolveTargetCloudIdentity(i.cloud, i.env, stack, stack)?.apply;
      if (!spec) continue;
      const { aws, gcp, azure } = jobIdentities(spec);
      const clouds = { ...(aws ? { aws } : {}), ...(gcp && r.on === "fly" ? { gcp } : {}), ...(azure ? { azure } : {}) };
      seen.set(JSON.stringify(clouds), { ...job, token, ...clouds });
    }
    return [...seen.values()];
  });
}

/** plywood's own jobs that take an identity, named as the contract names its pipelines' jobs. With `apply.runtime` and no `identity`, the runtime's alone. */
export function identityJobs(i: IdentityJobsInput, tokens: JobTokens): ForgeCheckJob[] {
  const { jobIdentities, jobToken } = tokens;
  const out: ForgeCheckJob[] = i.runtime ? runtimeJobs(i, i.runtime, tokens) : [];
  if (!i.cloud) return out;
  const add = (name: string, identity: "plan" | "apply", spec: CloudTradeSpec | undefined, event: JobEvent): void => {
    if (!spec) return;
    const forgeEnvironment = event.on === "branch" ? event.forgeEnvironment : undefined;
    out.push({
      name,
      identity,
      ...(identity === "apply" && i.runner ? { runner: i.runner } : {}),
      ...(identity === "apply"
        ? updateToken(i, tokens, spec, forgeEnvironment)
        : { token: jobToken(i.forge, i.repository, event), ...(forgeEnvironment ? { forgeEnvironment } : {}), ...jobIdentities(spec) }),
    });
  };

  // GitHub names the environment in a token's subject, so the job that decides a machine's update takes the preview identity from its stack's environment.
  const decides = new Set<string>();
  for (const u of i.forge === "github" ? (i.runtime?.updates ?? []) : []) {
    for (const stack of u.beforeMerge ? [] : u.stacks.length ? u.stacks : Object.keys(stacksOf(i.doc))) {
      const forgeEnvironment = updateEnvironment(i, u, stack);
      if (!forgeEnvironment || decides.has(stack)) continue;
      decides.add(stack);
      add(`${stack} decide`, "plan", resolveTargetCloudIdentity(i.cloud, i.env, stack, stack)?.plan, { on: "branch", forgeEnvironment });
    }
  }

  if (stacksInEnvironments(i)) {
    const drift = driftSettingsOf(i.doc);
    // Under promotion the merge updates the first stage alone, and a promote runs in no forge environment.
    const updatedOnMerge = !i.runtime && applyWhenOf(i.doc) === "merge" && (promotionOf(i.doc)?.[0] ?? i.env) === i.env;
    for (const stack of Object.keys(stacksOf(i.doc))) {
      const ids = resolveTargetCloudIdentity(i.cloud, i.env, stack, stack);
      const forgeEnvironment = environmentFor(stack, i.jobs!)?.name;
      const event: JobEvent = { on: "branch", ...(forgeEnvironment ? { forgeEnvironment } : {}) };
      if (updatedOnMerge && (forgeEnvironment || wavesAlone(i.doc))) add(`${stack} up`, "apply", ids?.apply, event);
      if (!forgeEnvironment || drift.schedule === undefined || !drift.stacks.includes(stack)) continue;
      const drifts: JobEvent = holdsStartSecret(i.doc, i.forge, forgeEnvironment) ? { on: "branch" } : event;
      add(`${stack} drift`, "plan", ids?.plan, drifts);
      if (drift.respond === "up") add(`${stack} drift up`, "apply", ids?.apply, drifts);
    }
  }

  // A promoted stage's `forge_environment` is on the jobs that update it, and in the subject GitHub gives them.
  const stageEnvironment = i.forge === "github" && !i.runtime && promotionOf(i.doc)?.includes(i.env) ? stageForgeEnvironment(i.doc, i.env) : undefined;
  for (const stack of stageEnvironment ? Object.keys(stacksOf(i.doc)) : [])
    add(`${stack} up in ${i.env}`, "apply", resolveTargetCloudIdentity(i.cloud, i.env, stack, stack)?.apply, { on: "branch", forgeEnvironment: stageEnvironment! });

  // With apply.runtime.stacks, the stacks it leaves out update in a wave job of the forge, after a merge and in a promote alike.
  for (const stack of i.runtime?.onRunner ?? []) {
    const forgeEnvironment = i.forge === "forgejo" ? undefined : ((i.jobs && environmentFor(stack, i.jobs)?.name) ?? stageForgeEnvironment(i.doc, i.env));
    add(`${stack} up`, "apply", resolveTargetCloudIdentity(i.cloud, i.env, stack, stack)?.apply, { on: "branch", ...(forgeEnvironment ? { forgeEnvironment } : {}) });
  }

  // The preview an update before merge starts from: a merge request's own pipeline on GitLab, and a pipeline of the default branch on the other forges.
  if (applyWhenOf(i.doc) === "pull-request" && (promotionOf(i.doc)?.[0] ?? i.env) === i.env) add(`${i.env} preview before the update`, "plan", resolveCloudIdentity(i.cloud, i.env)?.plan, { on: i.forge === "gitlab" ? "pull-request" : "branch" });
  out.push(...reviewJobs(i, tokens));
  return out;
}

/**
 * The contract without the pipelines' own up jobs where every update runs in
 * a job of its stack's ({@link identityJobs}): with a forge environment on
 * the stack, a token of the default branch alone is no update job's, and no
 * up role should take it. The same goes where every update runs on a
 * machine, unless a drift job updates with the branch's token. With
 * `apply.runtime.stacks` the stacks on the forge's runner have jobs of their
 * own too, once the environment's stacks are known.
 */
export function withStackJobs(contract: ForgeCheckContract, i: IdentityJobsInput, own: readonly ForgeCheckJob[]): ForgeCheckContract {
  // A runtime holds for a merge and a promote alike, so under promotion too the machines are every update.
  const unknown = i.runtime?.stacks !== undefined && i.runtime.updates.some((u) => u.stacks.length === 0);
  if (!i.cloud || (i.runtime ? unknown || hasActions(i.doc) || driftUpOnBranch(i) : !wavesAlone(i.doc) || !stacksInEnvironments(i))) return contract;
  return { ...contract, jobs: contract.jobs.filter((j) => j.identity === "plan" || own.includes(j)) };
}
