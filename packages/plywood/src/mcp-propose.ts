/**
 * The tools `plywood mcp --propose` adds for a change an agent wrote
 * (plywood#195): `propose` opens the pull request of a branch on origin,
 * and `request_plan` asks the pipeline to preview one again. Both write to
 * the forge and nothing else: neither approves, updates or merges.
 *
 * The forge is the origin remote's, or the one `forge` names. The token is
 * the server's own environment's, in chant's order (`CHANT_GITHUB_TOKEN`,
 * `CHANT_FORGEJO_TOKEN` or `CHANT_GITLAB_TOKEN` first). plywood runs no git,
 * so the agent pushes its branch itself.
 */
import { dirname } from "node:path";
import { forgeCheckTarget } from "@intentius/chant/forge-check";
import { forgeOfCheckout } from "@intentius/chant/forge-remote";
import { forgeClient, type ForgeFetch, type ForgeTarget, type PrForge } from "@intentius/chant/pr-forge";
import type { PlywoodMcpTool } from "./agents";
import { findConfig, loadConfig, type RawConfig } from "./config/index";
import { isObject } from "./config/types";
import { PRODUCT } from "./words";

/** The branch that holds the approval records. */
export const LIFECYCLE_BRANCH = "chant/lifecycle";
/** The last line of every pull request `propose` opens. */
export const PROPOSED_FOOTER = `Proposed through ${PRODUCT} mcp. Nothing was updated, approved or merged: the pipeline previews this pull request, and a person approves its update.`;

const BRANCH = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/;

export interface ProposeContext {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  fetch?: ForgeFetch;
}

function branchName(v: unknown, what: string): string {
  if (typeof v !== "string" || !BRANCH.test(v) || v.includes("..") || v.endsWith(".") || v.split("/").some((s) => s === "" || s.startsWith(".") || s.endsWith(".lock"))) throw new Error(`${what} ${JSON.stringify(v)} is not a branch name propose takes`);
  return v;
}

/** Why `propose` leaves `branch` alone, or undefined when it may open its pull request. */
export function refusedBranch(branch: string, main: string, doc: RawConfig): string | undefined {
  if (branch === main) return `propose takes no change on the default branch (${main}): put it on a branch of its own`;
  if (branch === LIFECYCLE_BRANCH) return `propose takes no change on ${LIFECYCLE_BRANCH}: it holds the approval records, which belong to people`;
  if (isObject(doc.branches) && Object.hasOwn(doc.branches, branch)) return `propose takes no change on ${branch}: a push to it updates stacks (branches)`;
  return undefined;
}

/** The forge repository the origin remote or `forge` names, with the environment's token when it has one. */
export function forgeTargetOf(root: string, doc: RawConfig, env: NodeJS.ProcessEnv): ForgeTarget {
  const named = isObject(doc.forge) && typeof doc.forge.kind === "string" ? (doc.forge.kind as "github" | "gitlab" | "forgejo") : undefined;
  const origin = forgeOfCheckout(root, named ? { kind: named } : {});
  return forgeCheckTarget(env, { ...(named ?? origin?.kind ? { kind: named ?? origin!.kind } : {}), ...(origin ? { repo: origin.repo } : {}) });
}

/** plywood.yml and its repository's forge, for a call that writes there. */
export function repository(ctx: ProposeContext): { doc: RawConfig; forge: PrForge } {
  const file = findConfig(ctx.cwd);
  const doc = file ? loadConfig(file).doc : {};
  const target = forgeTargetOf(file ? dirname(file) : ctx.cwd, doc, ctx.env ?? process.env);
  if (!target.token) throw new Error(`${PRODUCT} has no forge token in its environment; set CHANT_${target.kind.toUpperCase()}_TOKEN to one that can open pull requests and comment`);
  return { doc, forge: forgeClient(target, ctx.fetch) };
}

export function proposeTools(ctx: ProposeContext): PlywoodMcpTool[] {
  return [
    {
      name: "propose",
      description: `Open a pull request from a branch already pushed to origin, or return the one already open, so the pipeline previews the change. Refuses the default branch, ${LIFECYCLE_BRANCH} and every branch that updates stacks. It never approves, updates or merges; a person does.`,
      inputSchema: {
        type: "object",
        properties: {
          branch: { type: "string", description: "The branch with the change, pushed to origin." },
          title: { type: "string", description: "The pull request's title." },
          body: { type: "string", description: "The pull request's description." },
          base: { type: "string", description: "The branch it merges into. Default: the repository's default branch." },
        },
        required: ["branch", "title"],
      },
      forgeWrite: true,
      handler: async (a) => {
        const branch = branchName(a.branch, "branch");
        if (typeof a.title !== "string" || a.title.trim() === "") throw new Error("propose needs a title");
        const { doc, forge } = repository(ctx);
        const main = await forge.defaultBranch?.();
        if (!main) throw new Error("the forge did not name the repository's default branch, so propose opens nothing");
        const refused = refusedBranch(branch, main, doc);
        if (refused) throw new Error(refused);
        const base = a.base === undefined ? main : branchName(a.base, "base");
        if (base === LIFECYCLE_BRANCH) throw new Error(`a pull request never goes into ${LIFECYCLE_BRANCH}`);
        const commit = await forge.branchHead?.(branch);
        if (!commit) throw new Error(`origin has no branch ${branch}: commit the change to it and push it first`);
        const open = await forge.findPullRequest(branch);
        const pr = open ?? (await forge.openPullRequest({ head: branch, base, title: a.title.trim(), body: [typeof a.body === "string" ? a.body.trim() : "", PROPOSED_FOOTER].filter(Boolean).join("\n\n") }));
        return { branch, commit, base: pr.base ?? base, pull_request: pr.number, ...(pr.url ? { url: pr.url } : {}), existing: open !== undefined, next: `the pipeline previews ${commit.slice(0, 12)} and posts its note on the pull request` };
      },
    },
    {
      name: "request_plan",
      description: `Ask the pipeline to preview a pull request again, as a '/${PRODUCT} preview' comment does. A push to the pull request previews it too.`,
      inputSchema: {
        type: "object",
        properties: { pull_request: { type: "integer", minimum: 1, description: "The pull request's number (the merge request's iid on GitLab)." } },
        required: ["pull_request"],
      },
      forgeWrite: true,
      handler: async (a) => {
        const n = a.pull_request;
        if (typeof n !== "number" || !Number.isInteger(n) || n < 1) throw new Error("pull_request is the pull request's number");
        const { forge } = repository(ctx);
        const head = await forge.pullRequestHead?.(n);
        if (!head) throw new Error(`pull request ${n} was not found`);
        if (!head.open) throw new Error(`pull request ${n} is closed, so there is nothing to preview`);
        const comment = `/${PRODUCT} preview`;
        const said = await forge.addComment(n, comment);
        return { pull_request: n, head: head.sha, comment, ...(said.url ? { url: said.url } : {}) };
      },
    },
  ];
}
