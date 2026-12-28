/**
 * The pull request workflow file, for `plywood init` and `plywood ci` alike:
 * chant's product plan generator writes it (chant#5709) and plywood holds no
 * job YAML of its own. {@link repositoryPipeline} reads what the repository's
 * chant.workspace.json says about the jobs, src/stages.ts `workflowPlan` puts
 * plywood.yml's part beside it, and {@link writeWorkflow} has the forge's
 * generator render both, keeps the team's own jobs from the old file
 * (`keepOwnJobs`, chant#4769), and says whether anything changed. The old
 * file stays as it is when the generator refuses.
 *
 * On GitLab the jobs are in `.gitlab/plywood.yml`, and the repository's own
 * `.gitlab-ci.yml` includes it: chant's `gitlabRootFile` writes the include
 * and the stages of every included file, and moves the jobs out of a root an
 * earlier plywood wrote whole.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { GITLAB_ROOT_FILE, gitlabRootFile, keepOwnJobs } from "@intentius/chant/ci-own-jobs";
import { GENERATED_MARKER } from "@intentius/chant/discovery/files";
import { readDeclarationText } from "@intentius/chant/components/product-hooks";
import type { ForgeKind, ProductPipelineOptions } from "../chant-product";
import { PRODUCT } from "../words";

/** What chant's product plan generators take: the pipeline's options, with the plan, and the image and lines every job runs. */
export type WorkflowOptions = ProductPipelineOptions & { productPlan: NonNullable<ProductPipelineOptions["productPlan"]>; image?: string; beforeScript?: string[]; header?: string[]; includedFiles?: string[] };

/** Where the pull request workflow is written for each forge. */
export const WORKFLOW_FILE: Readonly<Record<ForgeKind, string>> = {
  github: ".github/workflows/plywood.yml",
  forgejo: ".forgejo/workflows/plywood.yml",
  gitlab: ".gitlab/plywood.yml",
};

/** The file with the pull request jobs as the repository has them, or undefined: on GitLab an earlier plywood wrote them in the root file. */
export function committedWorkflow(root: string, forge: ForgeKind, output: string = WORKFLOW_FILE[forge]): string | undefined {
  const files = [output, ...(forge === "gitlab" && output === WORKFLOW_FILE.gitlab ? [GITLAB_ROOT_FILE] : [])];
  const file = files.map((f) => (isAbsolute(f) ? f : join(root, f))).find((f) => existsSync(f));
  return file === undefined ? undefined : readFileSync(file, "utf8");
}

/** The path of `forge`'s pull request workflow when the repository has it. On GitLab a root file counts when its jobs run plywood. */
export function workflowFileOf(root: string, forge: ForgeKind): string | undefined {
  if (existsSync(join(root, WORKFLOW_FILE[forge]))) return WORKFLOW_FILE[forge];
  if (forge !== "gitlab" || !existsSync(join(root, GITLAB_ROOT_FILE))) return undefined;
  return new RegExp(`\\b${PRODUCT} (?:preview|components)\\b`).test(readFileSync(join(root, GITLAB_ROOT_FILE), "utf8")) ? GITLAB_ROOT_FILE : undefined;
}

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
    if (problem) throw new Error(`${problem}; an update before merge runs in one job or on one machine, so give its stacks one up identity`);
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
  /** GitLab's `.gitlab-ci.yml`, when `file` is the one it includes. `notice` is set the one time the jobs move out of it. */
  root?: { file: string; status: "written" | "unchanged"; notice?: string };
  /** Why chant's generator wrote nothing. */
  error?: string;
}

/**
 * `options` with the waves as they are written, their control job among them.
 * chant reads the waves' stages from it for GitLab's root, so `init` and `ci`
 * give the same ones and write one list.
 */
export function withWrittenWaves(options: WorkflowOptions, written: WorkflowOptions["waves"]): WorkflowOptions {
  return options.waves !== undefined && written !== undefined ? { ...options, waves: written } : options;
}

/** A file GitLab's root includes by `local:`, by its path from the repository's root, or undefined when the repository has none there. */
export function localInclude(root: string, path: string): string | undefined {
  const at = join(root, path);
  if (relative(root, at).startsWith("..") || !existsSync(at) || !statSync(at).isFile()) return undefined;
  return readFileSync(at, "utf8");
}

/**
 * The text of each GitLab file chant generated for the root file to include:
 * the waves, a stage's waves, the promotes and rechecks, the scheduled drift
 * jobs and the agents'. GitLab creates a pipeline from one file's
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
 * Writes the workflow file, and on GitLab the root file that includes it. It
 * goes last there, after the other files ({@link includedGitlabFiles}). An
 * `output` of the caller's own is written alone.
 */
export async function writeWorkflow(input: WriteWorkflowInput): Promise<WriteWorkflowResult> {
  const file = isAbsolute(input.output) ? input.output : join(input.root, input.output);
  const previous = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  const included = input.forge === "gitlab" && input.output === WORKFLOW_FILE.gitlab;
  const rootFile = join(input.root, GITLAB_ROOT_FILE);
  let text: string;
  let kept: string[];
  let root: { text: string; previous?: string; notice?: string } | undefined;
  try {
    const bin = input.options.words.bin;
    const bins = bin ? [bin] : [PRODUCT];
    const options = input.forge === "gitlab" ? { ...input.options, includedFiles: includedGitlabFiles(input.root, file) } : input.options;
    const own = keepOwnJobs(previous, await renderWorkflow(input.forge, input.env, options), input.forge, { bins });
    text = own.text;
    // The stages chant puts in belong to the kept jobs and files, so the include alone is named.
    kept = [...own.kept, ...own.keys.filter((k) => k === "include").map((k) => `${k}:`)];
    if (included) {
      const before = existsSync(rootFile) ? readFileSync(rootFile, "utf8") : undefined;
      const next = gitlabRootFile(before, { path: input.output, content: text, product: PRODUCT, bins, wroteRoot: true, read: (path) => localInclude(input.root, path) });
      root = { text: next.text, ...(before !== undefined ? { previous: before } : {}), ...(next.notice ? { notice: next.notice } : {}) };
      kept = [...kept, ...next.kept];
    }
  } catch (e) {
    return { file, status: "failed", kept: [], error: (e as Error).message };
  }
  /** Both texts are known before either file is written, so a refusal leaves the two as they were. */
  const write = (at: string, now: string, was: string | undefined): "written" | "unchanged" => {
    if (now === was) return "unchanged";
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, now);
    return "written";
  };
  return {
    file,
    status: write(file, text, previous),
    kept,
    ...(root ? { root: { file: GITLAB_ROOT_FILE, status: write(rootFile, root.text, root.previous), ...(root.notice ? { notice: root.notice } : {}) } } : {}),
  };
}
