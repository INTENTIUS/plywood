/**
 * The pull request workflow file, for `plywood init` and `plywood ci` alike:
 * chant's product plan generator writes it (chant#5709) and plywood holds no
 * job YAML of its own. {@link repositoryPipeline} reads what the repository's
 * chant.workspace.json says about the jobs, src/stages.ts `workflowPlan` puts
 * plywood.yml's part beside it, and {@link writeWorkflow} has the forge's
 * generator render both, keeps the team's own jobs from the old file
 * (`keepOwnJobs`, chant#4769), and says whether anything changed. The old
 * file stays as it is when the generator refuses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { keepOwnJobs } from "@intentius/chant/ci-own-jobs";
import { readDeclarationText } from "@intentius/chant/components/product-hooks";
import type { ForgeKind, ProductPipelineOptions } from "../chant-product";
import { PRODUCT } from "../words";

/** What chant's product plan generators take: the pipeline's options, with the plan, and the image and lines every job runs. */
export type WorkflowOptions = ProductPipelineOptions & { productPlan: NonNullable<ProductPipelineOptions["productPlan"]>; image?: string; beforeScript?: string[]; header?: string[] };

/** What the repository says about its pull request jobs, in chant's options. */
export interface RepositoryPipeline {
  options: Pick<ProductPipelineOptions, "identity" | "prEnvIdentity" | "environmentSets" | "requireReview" | "requireRunnerStart" | "lockGrain" | "branch" | "engineSetup">;
  /** The workspace member at the repository's root, such as the project of a root `Pulumi.yaml`. */
  member?: string;
  /** `ci.reportUrl`, which the preview copies its report to. */
  reportUrl?: string;
}

/**
 * The repository's part of the pull request jobs, from chant.workspace.json:
 * the cloud identities and config sets `env` takes, the security groups, the
 * lock grain, the branch the root's member is routed to, and the report URL;
 * and the engine lines chant's own image needs. Throws on a declaration chant
 * does not read, on one written for another forge's CI, and on two apply
 * identities for the one job that updates before merge.
 */
export async function repositoryPipeline(root: string, forge: ForgeKind, env: string, uses: { applyBeforeMerge?: boolean; reviewStacks?: boolean; image?: string } = {}): Promise<RepositoryPipeline> {
  const { pulumiCiSetup } = await import("@intentius/chant-lexicon-pulumi/ci-setup");
  const engineSetup = uses.image === undefined ? { engineSetup: pulumiCiSetup({ dir: root }) } : {};
  const text = readDeclarationText(root);
  if (!text) return { options: engineSetup };
  const { parseDeclaration } = await import("@intentius/chant/workspace/declaration");
  const { memberAtCwd, securityGroupsAt } = await import("@intentius/chant/workspace/security");
  const { routedBranch } = await import("@intentius/chant/workspace/ci-branches");
  const { declaredCloudIdentity, declaredEnvironmentSets, declaredPrEnvCloudIdentity } = await import("@intentius/chant/workspace/ci-cloud-identity");
  const declaration = parseDeclaration(text.text, text.file);
  const ci = declaration.ci;
  if (ci?.forgeCi && ci.forgeCi.ci !== forge) throw new Error(`${text.file} names ci.system ${ci.forgeCi.ci} for the ${ci.forgeCi.forge} forge, and the workflow is ${forge}'s; change ci.system or plywood.yml's forge`);
  const member = memberAtCwd({ declaration, rootOnDisk: root }, root) ?? undefined;
  const [identity, environmentSets, prEnvIdentity] = await Promise.all([
    declaredCloudIdentity(root, env, member),
    declaredEnvironmentSets(root),
    uses.reviewStacks ? declaredPrEnvCloudIdentity(root, member) : undefined,
  ]);
  if (identity && uses.applyBeforeMerge) {
    const { oneApplyIdentityProblem } = await import("@intentius/chant/ci-identity");
    const problem = oneApplyIdentityProblem(identity.apply);
    if (problem) throw new Error(`${problem}; an update before merge is one job, so give its stacks one up identity`);
  }
  // Read at the base commit, as chant reads them, so a change cannot lift them from its own pipeline.
  const groups = securityGroupsAt(root);
  const branch = member !== undefined ? routedBranch(ci?.branches ?? undefined, member) : null;
  const grain = declaration.members.find((m) => m.name === member)?.ciLockGrain ?? ci?.lockGrain;
  return {
    options: {
      ...engineSetup,
      ...(identity ? { identity } : {}),
      ...(prEnvIdentity ? { prEnvIdentity } : {}),
      ...(environmentSets ? { environmentSets } : {}),
      ...(groups.has("review-rules") ? { requireReview: true } : {}),
      ...(groups.has("isolated-runners") ? { requireRunnerStart: true } : {}),
      ...(grain === "repo" ? { lockGrain: "repo" as const } : {}),
      ...(branch ? { branch } : {}),
    },
    ...(member !== undefined ? { member } : {}),
    ...(ci?.reportUrl ? { reportUrl: ci.reportUrl } : {}),
  };
}

/** The workflow's text for `forge`, from chant's product plan generator. */
export async function renderWorkflow(forge: ForgeKind, env: string, options: WorkflowOptions, member?: string): Promise<string> {
  const generated = await generate(forge, env, options);
  const yaml = forge === "gitlab" && options.waves ? withPushRule(generated) : generated;
  return member === undefined ? yaml : withMember(yaml, member);
}

async function generate(forge: ForgeKind, env: string, options: WorkflowOptions): Promise<string> {
  switch (forge) {
    case "github":
      return (await import("@intentius/chant-lexicon-github/components/product-plan-pipeline")).generateProductPlanPipeline(env, options).yaml;
    case "forgejo":
      return (await import("@intentius/chant-lexicon-forgejo/components/product-plan-pipeline")).generateForgejoProductPlanPipeline(env, options).yaml;
    case "gitlab":
      return (await import("@intentius/chant-lexicon-gitlab/components/product-plan-pipeline")).generateGitlabProductPlanPipeline(env, options).yaml;
  }
}

/**
 * GitLab's rule for a push to the default branch, with waves on merge. GitLab
 * reads one root file, whose `workflow` rules decide for the files it includes
 * too, so the waves file runs on a merge only when the root's rules take the
 * push. chant writes the rule for a job of the root file that runs on a push,
 * and with waves on merge the waves file holds those jobs.
 */
function withPushRule(yaml: string): string {
  const push = `$CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH`;
  const first = `    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'\n`;
  const at = yaml.indexOf(first);
  const stages = yaml.indexOf("\nstages:");
  if (at < 0 || stages < at) throw new Error("the generated .gitlab-ci.yml has no merge request rule under workflow, so the rule for a merge has no place");
  if (yaml.slice(0, stages).includes(push)) return yaml;
  return `${yaml.slice(0, at + first.length)}    - if: '${push}'\n${yaml.slice(at + first.length)}`;
}

/**
 * `--member` on the lines that post the preview, sign its checks and run its
 * review stack. A
 * project at the repository's root is a workspace member, and chant's update
 * and record jobs find its gate and status by the member of the directory
 * they run in. chant's product plan names a member on these lines only
 * for a target, and takes no update before merge with targets, so
 * plywood adds the name here.
 */
function withMember(yaml: string, member: string): string {
  const named = (line: string): string => (line.includes(" --member ") ? line : line.replace(/ components pr-post /, ` components pr-post --member ${member} `).replace(/ components pr-env (up|post|down|sweep) /, ` components pr-env $1 --member ${member} `).replace(/ ci evidence sign (?=.*--from-report \.chant\/pr )/, ` ci evidence sign --member ${member} `));
  return yaml.split("\n").map(named).join("\n");
}

export interface WriteWorkflowInput {
  /** The repository's root. */
  root: string;
  forge: ForgeKind;
  env: string;
  /** The file, relative to `root` or absolute. */
  output: string;
  options: WorkflowOptions;
  member?: string;
}

export interface WriteWorkflowResult {
  file: string;
  status: "written" | "unchanged" | "failed";
  /** The team's own jobs carried over from the old file. */
  kept: string[];
  /** Why chant's generator wrote nothing. */
  error?: string;
}

export async function writeWorkflow(input: WriteWorkflowInput): Promise<WriteWorkflowResult> {
  const file = isAbsolute(input.output) ? input.output : join(input.root, input.output);
  const previous = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  let text: string;
  let kept: string[];
  try {
    const bin = input.options.words.bin;
    ({ text, kept } = keepOwnJobs(previous, await renderWorkflow(input.forge, input.env, input.options, input.member), input.forge, { bins: bin ? [bin] : [PRODUCT] }));
  } catch (e) {
    return { file, status: "failed", kept: [], error: (e as Error).message };
  }
  if (text === previous) return { file, status: "unchanged", kept };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { file, status: "written", kept };
}
