/**
 * The release cut under `apply.when: release` (plywood#192). A merge updates
 * no stack there, so chant's pipeline has no wave whose last step cuts the
 * release, and plywood writes the job that does:
 *
 *   GitHub, Forgejo   plywood-release.yml, on a push to the default branch
 *   GitLab            plywood-release.gitlab-ci.yml, a job in the `.post`
 *                     stage of a push pipeline, which GitLab runs once every
 *                     other job of the pipeline passed
 *
 * The command is chant's own release hook (`releaseCutHook`): `plywood
 * release cut <label> --yes --wait-checks`. Under `release.green:
 * forge-checks` the cut waits for the checks of the merge commit. On GitHub
 * and Forgejo those are the other workflows' checks, the pull request
 * workflow's `record` job among them. On GitLab the cut is in the merge's own
 * pipeline, so it counts that job by name (`--own-run-jobs`).
 *
 * `release.cut: false` writes no job, and a person cuts with `plywood
 * release cut`.
 */
import { ACTION_PINS, usesRef } from "@intentius/chant/action-pins";
import type { OpWavesSpec } from "@intentius/chant/op";
import type { PipelineSpec } from "@intentius/chant/pipeline";
import { emitYAMLEntry } from "@intentius/chant/yaml";
import type { ForgeKind } from "./chant-product";
import { PRODUCT } from "./words";

/** The workflow's file name for each forge, beside the pipeline's. */
export const RELEASE_WORKFLOW: Readonly<Record<ForgeKind, string>> = {
  github: `${PRODUCT}-release.yml`,
  forgejo: `${PRODUCT}-release.yml`,
  gitlab: `${PRODUCT}-release.gitlab-ci.yml`,
};

/** The job's name. */
export const RELEASE_JOB = "release-cut";

/** The runner a job runs on when plywood.yml names none: the forge's own default, as chant's generators use. */
const DEFAULT_RUNS_ON: Record<"github" | "forgejo", string> = { github: "ubuntu-latest", forgejo: "docker" };

/** chant's image, when plywood.yml names none. */
const DEFAULT_IMAGE = "node:22";

/** Longer than the hour `--wait-checks` waits for a merge commit's checks. */
const TIMEOUT_MINUTES = 90;

/** What {@link releaseCutWorkflow} takes. */
export interface ReleaseCutInput {
  forge: ForgeKind;
  /** The folded pipeline, whose `release` names the label and the bin. */
  pipeline: Pick<PipelineSpec, "release">;
  /** The branch a merge pushes to. */
  branch: string;
  /** The pull request workflow's job that records a merge, as its file names it. */
  recordJob?: string;
  runner?: OpWavesSpec["runner"];
  /** plywood's image (src/images.ts `chantPipelineOptions`). */
  image?: string;
  /** The engine install lines every job runs first. */
  beforeScript?: string[];
}

/** The workflow's text, or undefined under `release.cut: false`. */
export async function releaseCutWorkflow(i: ReleaseCutInput): Promise<string | undefined> {
  const { releaseCutHook } = await import("@intentius/chant/pipeline");
  const hook = releaseCutHook(i.pipeline, i.forge === "gitlab" && i.recordJob ? [i.recordJob] : []);
  if (!hook) return undefined;
  const command = hook.command.join(" ");
  const image = i.image ?? DEFAULT_IMAGE;
  const install = i.beforeScript ?? [];
  const { runner } = i;
  if (i.forge === "gitlab") {
    const tags = typeof runner === "string" ? [runner] : Array.isArray(runner) ? [...runner] : undefined;
    return entries([
      [
        RELEASE_JOB,
        {
          stage: ".post",
          image,
          ...(tags ? { tags } : {}),
          timeout: `${TIMEOUT_MINUTES} minutes`,
          resource_group: `${PRODUCT}-release`,
          variables: { GIT_DEPTH: "0" },
          rules: [{ if: `$CI_PIPELINE_SOURCE == "push" && $CI_COMMIT_BRANCH == ${JSON.stringify(i.branch)}` }],
          script: [...install, command],
        },
      ],
    ]);
  }
  return entries([
    ["name", `${PRODUCT} release`],
    ["on", { push: { branches: [i.branch] } }],
    ["permissions", {}],
    // One cut at a time: each reads the release before it for the next version.
    ["concurrency", { group: `${PRODUCT}-release`, "cancel-in-progress": false }],
    [
      "jobs",
      {
        [RELEASE_JOB]: {
          "runs-on": runner ?? DEFAULT_RUNS_ON[i.forge],
          container: image,
          "timeout-minutes": TIMEOUT_MINUTES,
          // The cut pushes its tag and its line on chant/lifecycle, and reads the commit's checks.
          permissions: { contents: "write", actions: "read", checks: "read", statuses: "read" },
          steps: [
            { name: "Check out the merge commit with its history", uses: usesRef(ACTION_PINS.checkout7), with: { "fetch-depth": 0 } },
            ...install.map((run) => ({ run })),
            { name: "Cut the release", env: { GITHUB_TOKEN: "${{ github.token }}" }, run: command },
          ],
        },
      },
    ],
  ]);
}

const entries = (doc: Array<[string, unknown]>): string => doc.map(([k, v]) => emitYAMLEntry(k, v)).join("\n") + "\n";
