/**
 * `comment_allow`: who may run `/plywood preview` and `/plywood agent`,
 * beyond write access (plywood#194). Each lists logins and
 * `team:<org>/<team>` entries, and chant's jobs read them from the workflow
 * on the default branch (chant's `commentAllow`), so a pull request cannot
 * add its author. On GitLab the note poll judges `preview` against the
 * note's author. It starts no agent job, so `agent` is refused there.
 *
 * The two commands are the ones whose jobs make the check. The lock jobs
 * and an update before merge check write access alone, so a list for them
 * would look like a limit and be none; it is refused here. An update's own
 * limit is its approval.
 */
import { commentAllowProblems, type CommentAllow } from "@intentius/chant/ci-product";
import { error, isObject, type ConfigGroup, type ConfigProblem, type RawConfig } from "./types";

/** The commands a list may name, and chant's command for each. */
export const COMMENT_ALLOW_COMMANDS = { preview: "plan", agent: "agent" } as const;
/** The secret that holds a token able to read the teams' members. */
export const TEAM_TOKEN = "PLYWOOD_TEAM_TOKEN";

/** Why GitLab takes no `comment_allow.agent`: no comment starts the agent there. */
export const GITLAB_AGENT_LIST = "limits the comments that start the agent, and on GitLab a person starts it from a pipeline of the default branch; limit who may run pipelines on that branch";

const entries = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((e) => typeof e === "string");

/** chant's `commentAllow` for one command, or undefined when plywood.yml limits it to nobody in particular. */
export function commentAllowFor(doc: RawConfig, command: keyof typeof COMMENT_ALLOW_COMMANDS): { allow: CommentAllow; tokenSecret?: string } | undefined {
  const list = isObject(doc.comment_allow) ? doc.comment_allow[command] : undefined;
  if (!entries(list)) return undefined;
  return { allow: { [COMMENT_ALLOW_COMMANDS[command]]: [...list] }, ...(list.some((e) => e.startsWith("team:")) ? { tokenSecret: TEAM_TOKEN } : {}) };
}

const listSchema = (command: string) => ({ type: "array", minItems: 1, items: { type: "string", pattern: "\\S" }, description: `Who may comment /plywood ${command}: logins and team:<org>/<team> entries. Everyone with write access when absent.` });

export const commentAllow: ConfigGroup = {
  name: "comment_allow",
  keys: ["comment_allow"],
  schema: {
    comment_allow: {
      type: "object",
      additionalProperties: false,
      description: "Who may run a comment command beyond write access. On GitLab only preview takes a list. Read from the workflow on the default branch.",
      properties: Object.fromEntries(Object.keys(COMMENT_ALLOW_COMMANDS).map((c) => [c, listSchema(c)])),
    },
  },
  check(doc) {
    const v = doc.comment_allow;
    if (v === undefined) return [];
    if (!isObject(v)) return [error("comment_allow", "maps preview and agent to lists of logins and team:<org>/<team> entries")];
    const out: ConfigProblem[] = [];
    const forge = isObject(doc.forge) ? doc.forge.kind : doc.forge;
    if (forge === "gitlab" && v.agent !== undefined) out.push(error("comment_allow.agent", GITLAB_AGENT_LIST));
    for (const [command, list] of Object.entries(v)) {
      const key = `comment_allow.${command}`;
      if (!(command in COMMENT_ALLOW_COMMANDS)) out.push(error(key, `is not a command a list limits; the ones that are: ${Object.keys(COMMENT_ALLOW_COMMANDS).join(", ")}`));
      else if (!Array.isArray(list) || list.length === 0) out.push(error(key, "is a list of logins and team:<org>/<team> entries"));
      // chant checks the entries, each problem led by the path of the one it names.
      else for (const p of commentAllowProblems({ agent: list }, "comment_allow")) out.push(error(key, p.replace(/^comment_allow\.agent(\[\d+\])? /, (_m, i: string | undefined) => (i ? `${i} ` : ""))));
    }
    if (v.agent !== undefined && !(isObject(doc.agent) && doc.agent.comment === true)) out.push(error("comment_allow.agent", "limits /plywood agent, which nothing answers without agent.comment: true"));
    return out;
  },
  translate() {
    // The generators read the lists themselves (src/stages.ts workflowPlan, src/agent-jobs.ts writeAgentJobs).
  },
};
