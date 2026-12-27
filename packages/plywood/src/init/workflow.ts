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
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { keepOwnJobs } from "@intentius/chant/ci-own-jobs";
import { GENERATED_MARKER } from "@intentius/chant/discovery/files";
import { readDeclarationText } from "@intentius/chant/components/product-hooks";
import type { ForgeKind, ProductPipelineOptions } from "../chant-product";
import { PRODUCT } from "../words";

/** What chant's product plan generators take: the pipeline's options, with the plan, and the image and lines every job runs. */
export type WorkflowOptions = ProductPipelineOptions & { productPlan: NonNullable<ProductPipelineOptions["productPlan"]>; image?: string; beforeScript?: string[]; header?: string[]; includedFiles?: string[] };

/** What the repository says about its pull request jobs, in chant's options. */
export interface RepositoryPipeline {
  options: Pick<ProductPipelineOptions, "identity" | "prEnvIdentity" | "prEnvPlanIdentity" | "environmentSets" | "requireReview" | "requireRunnerStart" | "lockGrain" | "branch" | "engineSetup">;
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
  const [identity, environmentSets, prEnv] = await Promise.all([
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
      // The preview identity plans a review stack, and the up identity updates and removes it.
      ...(prEnv?.apply ? { prEnvIdentity: prEnv.apply } : {}),
      ...(prEnv?.plan ? { prEnvPlanIdentity: prEnv.plan } : {}),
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
export async function renderWorkflow(forge: ForgeKind, env: string, options: WorkflowOptions): Promise<string> {
  switch (forge) {
    case "github":
      return (await import("@intentius/chant-lexicon-github/components/product-plan-pipeline")).generateProductPlanPipeline(env, options).yaml;
    case "forgejo":
      return (await import("@intentius/chant-lexicon-forgejo/components/product-plan-pipeline")).generateForgejoProductPlanPipeline(env, options).yaml;
    case "gitlab":
      return (await import("@intentius/chant-lexicon-gitlab/components/product-plan-pipeline")).generateGitlabProductPlanPipeline(env, options).yaml;
  }
}

export interface WriteWorkflowInput {
  /** The repository's root. */
  root: string;
  forge: ForgeKind;
  env: string;
  /** The file, relative to `root` or absolute. */
  output: string;
  options: WorkflowOptions;
}

export interface WriteWorkflowResult {
  file: string;
  status: "written" | "unchanged" | "failed";
  /** The team's own jobs carried over from the old file, and on GitLab its `include:`. */
  kept: string[];
  /** Why chant's generator wrote nothing. */
  error?: string;
}

/**
 * The text of each GitLab file chant generated beside the root file: the
 * waves, a stage's waves, the promotes and rechecks, the scheduled drift
 * jobs and the agents'. GitLab creates a pipeline from the root's
 * `workflow: rules` alone, so chant's generator reads which pipelines these
 * files have jobs for and admits those, and no other.
 */
export function includedGitlabFiles(root: string, rootFile: string): string[] {
  return readdirSync(root)
    .filter((f) => f.endsWith(".gitlab-ci.yml") && f !== ".gitlab-ci.yml" && join(root, f) !== rootFile)
    .sort()
    .map((f) => readFileSync(join(root, f), "utf8"))
    .filter((text) => (text.split("\n", 1)[0] ?? "").includes(GENERATED_MARKER));
}

/**
 * Writes the workflow file. On GitLab it goes last, after the files it
 * includes ({@link includedGitlabFiles}).
 */
export async function writeWorkflow(input: WriteWorkflowInput): Promise<WriteWorkflowResult> {
  const file = isAbsolute(input.output) ? input.output : join(input.root, input.output);
  const previous = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  let text: string;
  let kept: string[];
  try {
    const bin = input.options.words.bin;
    const options = input.forge === "gitlab" ? { ...input.options, includedFiles: includedGitlabFiles(input.root, file) } : input.options;
    const own = keepOwnJobs(previous, await renderWorkflow(input.forge, input.env, options), input.forge, { bins: bin ? [bin] : [PRODUCT] });
    text = own.text;
    // The stages chant puts in belong to the kept jobs and files, so the include alone is named.
    kept = [...own.kept, ...own.keys.filter((k) => k === "include").map((k) => `${k}:`)];
  } catch (e) {
    return { file, status: "failed", kept: [], error: (e as Error).message };
  }
  if (text === previous) return { file, status: "unchanged", kept };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { file, status: "written", kept };
}
