/**
 * `respond.commit` on chant's commit job (plywood#194): with it true,
 * `/plywood fmt` on a pull request runs the repository's `format` script on
 * the pull request's head and commits what it changed to the branch. Off by
 * default, and then `plywood ci` writes no commit job and no command word.
 *
 * The jobs are chant's (`commits` of productPipelineJobs), and take no cloud
 * identity. The commit job reads the pull request and runs the command with
 * no forge token. The push job runs no code of the pull request: it checks
 * the patch and pushes it on one step, with the token in
 * `PLYWOOD_COMMIT_TOKEN`. A push with the job's own token would start no
 * preview of the new commit, so the token is always a named one.
 *
 * The change may touch program files alone ({@link COMMIT_FILES}), and
 * nothing chant or plywood guards: the pipelines, plywood.yml and the policy
 * directory. `comment_allow.commit` limits who may ask.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProductPipelineOptions } from "@intentius/chant/product/api";
import { agentGuarded, agentOpSpec, OP_OUTPUT_DIR, writeIfChanged } from "./agent-jobs";
import type { ChantProduct, ForgeKind } from "./chant-product";
import { commentAllowFor } from "./config/comment-allow";
import { commitOf } from "./config/drift";
import type { RawConfig } from "./config/index";
import type { ExitTable } from "./exit-codes";
import type { StageIo } from "./stages";
import { COMMIT_COMMAND, COMMIT_WORD, PRODUCT, type ProductWordsInput } from "./words";

/** The commit job's Op name: its workflow, its jobs and its runs on the ledger. */
export const COMMIT_OP = `${PRODUCT}-${COMMIT_WORD}`;
export const COMMIT_SPEC_FILE = `.chant/ops/${COMMIT_OP}.spec.json`;
/** The Op file chant's generator discovers the commit job's Op from. */
export const COMMIT_OP_FILE = `ops/${COMMIT_OP}.op.ts`;
/** The secret (a CI/CD variable on GitLab) holding the token the push job pushes with. */
export const COMMIT_TOKEN = "PLYWOOD_COMMIT_TOKEN";
/** The command `/plywood fmt` runs: the root package.json's script. */
export const FORMAT_COMMAND = ["npm", "run", "format"] as const;
/** The files a formatter's commit may touch, in any directory: the source files of Pulumi's languages. */
export const COMMIT_FILES = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.py", "*.go", "*.cs", "*.fs", "*.vb", "*.java"] as const;

/** chant's `commits` for plywood: the one command a comment may ask to commit. */
export function plywoodCommits(doc: RawConfig): NonNullable<ProductPipelineOptions["commits"]> {
  return [{ word: COMMIT_WORD, command: [...FORMAT_COMMAND], allowed: [], allowedFiles: [...COMMIT_FILES], tokenEnv: COMMIT_TOKEN, guarded: agentGuarded(doc) }];
}

/** The words the commit job's pipeline takes: the preview and the commit commands, as the agent's takes its own (src/agent-jobs.ts). */
function commitWords(words: ProductWordsInput): ProductWordsInput {
  const commands = Object.fromEntries(Object.entries(words.commands ?? {}).filter(([, c]) => c === "plan"));
  return { ...words, commands: { ...commands, ...COMMIT_COMMAND } };
}

/** The commit job's Op file. Its workflow runs chant's commit jobs under this Op's name, and chant's generator needs the Op to exist. */
export function commitOpFile(): string {
  return [
    `// Written by '${PRODUCT} ci' from plywood.yml's respond.commit, and written again on each run: edit plywood.yml, not this file.`,
    `// The workflow answers /${PRODUCT} ${COMMIT_WORD} under this Op's name and records its runs under ${COMMIT_OP}.`,
    `// chant's generator needs the Op to exist. The commit and push jobs are chant's and do not run this phase.`,
    `import { Op, phase, shell } from "@intentius/chant/op";`,
    "",
    "export default Op({",
    `  name: ${JSON.stringify(COMMIT_OP)},`,
    `  overview: "/${PRODUCT} ${COMMIT_WORD} on a pull request commits what ${FORMAT_COMMAND.join(" ")} changes",`,
    "  phases: [",
    `    phase("Commit", [shell(${JSON.stringify(`echo "${COMMIT_OP} runs from its workflow, on /${PRODUCT} ${COMMIT_WORD}"`)})]),`,
    "  ],",
    "});",
    "",
  ].join("\n");
}

/** The generated files of the commit job at `cwd`, from chant's first line, which names the spec. */
function commitFiles(cwd: string, forge: ForgeKind): string[] {
  const dir = join(cwd, OP_OUTPUT_DIR[forge]);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f) && (readFileSync(join(dir, f), "utf8").split("\n", 1)[0] ?? "").includes(`--spec ${COMMIT_SPEC_FILE}`))
    .map((f) => join(OP_OUTPUT_DIR[forge], f).replace(/^\.\//, ""));
}

/** The commit job's files, for `plywood ci`: written with respond.commit true, and named for removal when it is no longer. */
export async function writeCommitJobs(chant: ChantProduct, forge: ForgeKind, env: string, doc: RawConfig, words: ProductWordsInput, table: ExitTable, io: StageIo): Promise<number> {
  const on = commitOf(doc);
  const forCommit = commitWords(words);
  // On GitLab the note poll starts the commit job and holds the list (src/stages.ts workflowPlan).
  const allow = on && forge !== "gitlab" ? commentAllowFor(doc, "commit") : undefined;
  let spec;
  try {
    spec = chant.productPipelineJobs(forge, env, { words: forCommit, commits: plywoodCommits(doc), respond: { commit: on }, ...(allow ? { commentAllow: allow } : {}) }).commits?.[0]?.spec;
  } catch (e) {
    io.err(`${PRODUCT} ci: respond.commit: ${(e as Error).message}`);
    return table.failed;
  }
  if (!on || !spec) {
    const left = commitFiles(io.cwd, forge);
    if (left.length) io.err(`${PRODUCT} ci: respond.commit is off and ${left.join(", ")} still answers /${PRODUCT} ${COMMIT_WORD}; delete it, with ${COMMIT_SPEC_FILE} and ${COMMIT_OP_FILE}`);
    return table.done;
  }
  if (writeIfChanged(io.cwd, COMMIT_OP_FILE, commitOpFile())) io.err(`${PRODUCT} ci: wrote ${COMMIT_OP_FILE}; commit it with the workflow`);
  if (writeIfChanged(io.cwd, COMMIT_SPEC_FILE, JSON.stringify(agentOpSpec(spec, doc, forge), null, 2) + "\n")) io.err(`${PRODUCT} ci: wrote ${COMMIT_SPEC_FILE}`);
  const code = await chant.runChantInProcess(["run", "--generate", forge, "--spec", COMMIT_SPEC_FILE, "--output", OP_OUTPUT_DIR[forge]], forCommit);
  if (code !== table.done) return code;
  for (const f of commitFiles(io.cwd, forge)) io.err(`${PRODUCT} ci: commit jobs at ${f}, answering /${PRODUCT} ${COMMIT_WORD} with a commit of what '${FORMAT_COMMAND.join(" ")}' changes`);
  io.err(`${PRODUCT} ci: the push job pushes with ${COMMIT_TOKEN}; set it from a secret holding a user's or app's token for this repository alone`);
  if (forge === "gitlab") {
    io.err(`${PRODUCT} ci: on GitLab the note-commands job reads /${PRODUCT} ${COMMIT_WORD} on a merge request and starts the commit job; include its file from .gitlab-ci.yml, and limit ${COMMIT_TOKEN} to the push job's environment, *${COMMIT_OP}-push`);
  }
  return table.done;
}
