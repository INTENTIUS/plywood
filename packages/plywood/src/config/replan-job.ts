/**
 * `replan_job`: the name of the job that previews a pull request again on a
 * `/plywood preview` comment. Its note job takes the name with `-note`.
 *
 * `replan` is chant's product contract's name, and `plywood init` sets it in
 * the plywood.yml it writes for a new repository. Without the key the jobs
 * stay `comment-preview` and `comment-preview-note`, since branch protection
 * may require a job by name. `plywood ci` and `plywood init` say when the
 * workflow they write names these jobs otherwise than the committed one.
 *
 * On GitLab the comment starts a pipeline of the merge request, whose own
 * plan job previews it again, so neither job is written there and the key
 * changes nothing.
 */
import type { ForgeKind } from "../chant-product";
import { error, type ConfigGroup, type RawConfig } from "./types";

export const REPLAN_JOBS = ["replan", "comment-preview"] as const;
export type ReplanJob = (typeof REPLAN_JOBS)[number];

/** The name without `replan_job`. */
export const DEFAULT_REPLAN_JOB: ReplanJob = "comment-preview";

/** The name `plywood init` gives a new repository. */
export const NEW_REPLAN_JOB: ReplanJob = "replan";

/** The job name `replan_job` picks. */
export function replanJobOf(doc: RawConfig): ReplanJob {
  return REPLAN_JOBS.find((n) => n === doc.replan_job) ?? DEFAULT_REPLAN_JOB;
}

const noteOf = (name: ReplanJob): string => `${name}-note`;

export interface ReplanJobChange {
  from: string[];
  to: string[];
  lines: string[];
}

/**
 * The rename the next workflow makes to `committed`, the workflow file's text
 * now. Undefined when it keeps the names or holds neither pair. On GitLab a
 * job's name may start with the member's, and both jobs go.
 */
export function replanJobChange(committed: string | undefined, doc: RawConfig, forge: ForgeKind): ReplanJobChange | undefined {
  if (committed === undefined) return undefined;
  const keys = [...committed.matchAll(/^\s*["']?([\w.-]+)["']?:\s*$/gm)].map((m) => m[1]!);
  const next = replanJobOf(doc);
  const prefixOf = (name: ReplanJob): string | undefined =>
    keys.filter((k) => k === name || k.endsWith(`-${name}`)).map((k) => k.slice(0, k.length - name.length)).find((p) => keys.includes(p + noteOf(name)));
  if (forge === "gitlab") {
    const had = REPLAN_JOBS.find((n) => prefixOf(n) !== undefined);
    if (had === undefined) return undefined;
    const at = prefixOf(had)!;
    return { from: [at + had, at + noteOf(had)], to: [], lines: [`the jobs ${at + had} and ${at + noteOf(had)} are gone: a /plywood preview comment starts a pipeline of the merge request, whose ${at}plan job previews it again`] };
  }
  if (prefixOf(next) !== undefined) return undefined;
  const was = REPLAN_JOBS.find((n) => n !== next && prefixOf(n) !== undefined);
  if (was === undefined) return undefined;
  const prefix = prefixOf(was)!;
  const from = [prefix + was, prefix + noteOf(was)];
  const to = [prefix + next, prefix + noteOf(next)];
  return {
    from,
    to,
    lines: [
      `the jobs ${from.join(" and ")} are now named ${to.join(" and ")}: where branch protection requires the earlier names, require the new ones with this change`,
      `  to keep the earlier names, set replan_job: ${was} in plywood.yml`,
    ],
  };
}

export const replanJob: ConfigGroup = {
  name: "replan job",
  keys: ["replan_job"],
  schema: {
    replan_job: {
      enum: [...REPLAN_JOBS],
      default: DEFAULT_REPLAN_JOB,
      description: "The name of the job that previews a pull request again on a /plywood preview comment; its note job adds -note. On GitLab the comment starts a merge request pipeline instead. plywood init sets replan in a new plywood.yml.",
    },
  },
  check(doc) {
    const v = doc.replan_job;
    return v === undefined || (REPLAN_JOBS as readonly unknown[]).includes(v) ? [] : [error("replan_job", `is ${JSON.stringify(v)}; give ${REPLAN_JOBS.join(" or ")}`)];
  },
  translate() {},
};
