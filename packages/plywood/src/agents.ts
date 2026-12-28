/**
 * Agents (plywood#19): plywood's tools on chant's read-only MCP server, and
 * the review agent's jobs.
 *
 *   plywood mcp [--report-url <url>] [--propose]
 *       chant's `serve mcp --read-only` (chant#4543) in process, with
 *       plywood's tools through chant's product tool hook (chant#4555,
 *       `runChantInProcess(argv, words, { mcp })`). The server serves chant's
 *       read tools (the ledger, the reports, the workspace graph) and
 *       plywood's, `plywood:stacks`, `plywood:settings`, `plywood:tips`,
 *       `plywood:verbs` and the records of src/mcp-reads.ts, each declared read-only. It refuses every run tool:
 *       chant leaves op-run and op-approve out, and will not start with a
 *       product tool named as a write. `--propose` (plywood#41) is chant's
 *       propose tier (chant#4655): the same read tools plus
 *       `plywood:request_from_template`, declared `forgeWrite`, which opens
 *       one pull request as `plywood request` does (plywood#40).
 *
 *   plywood ci, with `review` set
 *       writes ops/plywood-review.op.ts, a pull request Op that previews
 *       the change (writing .chant/pr/change-set.json) and runs chant's
 *       reviewAgent step in handoff mode, and .chant/ops/plywood-review.spec.json
 *       with `reviewAgent: { keyEnv }`, then has chant's Op pipeline generator
 *       write the three jobs: the review, which runs the change's code with no
 *       forge write token and no model key; the model job, which checks
 *       nothing out and holds the key in one step; and the note job that posts
 *       the one note. On GitLab the note job runs from a default-branch
 *       schedule (chant#4544).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { McpToolContribution, ProductMcpContext, ProductMcpHook } from "@intentius/chant/product/api";
import { actorOf } from "@intentius/chant/actor";
import { gitlabForgeEnvironment, gitlabModelEnvironment } from "@intentius/chant/ci-gitlab-secrets";
import type { CatalogFetch } from "@intentius/chant/lifecycle/release-catalog-read";
import { ownOpsFile } from "./agent-jobs";
import { appRows, requestApp, templateRows, templatesCatalog, templatesContext } from "./app-templates";
import { toChantSettings } from "./chant-config";
import { type ChantProduct, type ForgeKind } from "./chant-product";
import { configCheck } from "./config-check";
import { modelKeysOptions, reviewOf } from "./config/agents";
import { findConfig, loadConfig, type RawConfig } from "./config/index";
import { stacksOf } from "./config/stacks";
import { isObject } from "./config/types";
import type { ExitTable } from "./exit-codes";
import { chantPipelineOptions } from "./images";
import { proposeTools, type ProposeContext } from "./mcp-propose";
import { recordTools } from "./mcp-reads";
import { checkoutReads } from "./sharing";
import { takeFlag, usage, withChant, type StageIo } from "./stages";
import { tipLines, TIPS } from "./tips";
import { headedFor, readerLines } from "./generated-files";
import { BIN, PR_GATE, PRODUCT, PRODUCT_WORDS, TAGLINE, TEMPLATE_REQUEST_WORDS, VERBS, type ProductWordsInput } from "./words";

/** chant's `McpToolContribution`, as plywood fills it: a read tool, or a tool that opens a pull request (`forgeWrite`, served on `--propose` only, chant#4655). */
export type PlywoodMcpTool = McpToolContribution & ({ readOnly: true; forgeWrite?: never } | { forgeWrite: true; readOnly?: never });

/** chant's `ProductMcpHook` (chant#4555), as plywood fills it; `propose` is chant#4655's tier. */
export type PlywoodMcpHook = ProductMcpHook & { tools(ctx: ProductMcpContext): PlywoodMcpTool[]; readOnly: true; instructions: string };

/** The verbs that need a person, for `plywood:verbs`: an agent opens a pull request and leaves these to a person. */
export const PERSON_VERBS = ["up", "approve", "override"] as const;

/** For tests: the environment, the forge and the catalog's host. */
type ToolIo = Pick<ProposeContext, "env" | "fetch"> & { catalogFetch?: CatalogFetch };

/** plywood's read tools. Each reads plywood.yml or plywood's own words, and changes nothing. */
export function plywoodMcpTools(ctx: { cwd: string; reportUrl?: string } & ToolIo): PlywoodMcpTool[] {
  const none = { type: "object" as const, properties: {} };
  const doc = (): RawConfig => {
    const file = findConfig(ctx.cwd);
    return file ? loadConfig(file).doc : {};
  };
  return [
    {
      name: "stacks",
      description: "The stacks plywood.yml lists, each with its directory, gate, backend and actions, and the waves they update in.",
      inputSchema: none,
      readOnly: true,
      handler: async () => {
        const d = doc();
        return { stacks: stacksOf(d), waves: Array.isArray(d.waves) ? d.waves : null };
      },
    },
    {
      name: "settings",
      description: "plywood.yml checked, with every problem and the settings in force, as `plywood config check --json` prints them.",
      inputSchema: none,
      readOnly: true,
      handler: async () => {
        const r = configCheck(ctx.cwd, undefined, await checkoutReads(ctx.cwd));
        return { ok: r.ok, ...r.envelope };
      },
    },
    {
      name: "tips",
      description: "The tips a plywood preview can name, such as a rename with no aliases.",
      inputSchema: none,
      readOnly: true,
      handler: async () => ({ tips: TIPS, text: tipLines().join("\n") }),
    },
    {
      name: "verbs",
      description: "plywood's commands, and which of them a person runs: an agent opens a pull request, and the update, approvals and overrides stay with people.",
      inputSchema: none,
      readOnly: true,
      handler: async () => ({ verbs: VERBS, person: PERSON_VERBS }),
    },
    {
      name: "templates",
      description: "The templates the release catalog lists, each with its versions and inputs, and the apps this repository made from them. request_from_template on plywood mcp --propose makes another.",
      inputSchema: none,
      readOnly: true,
      handler: async () => {
        const c = templatesContext(ctx.cwd, ctx);
        const catalog = await templatesCatalog(c);
        return { templates: templateRows(catalog, c.doc), apps: await appRows(c, catalog) };
      },
    },
    ...recordTools(ctx),
  ];
}

/**
 * The tools `plywood mcp --propose` adds (chant#4655's tier). Each declares
 * `forgeWrite: true`: it may write to the forge and nothing else.
 * `propose` and `request_plan` are src/mcp-propose.ts's.
 * `request_from_template` runs the function `plywood request` runs
 * (src/app-templates.ts).
 */
export function plywoodProposeTools(ctx: { cwd: string } & ToolIo = { cwd: process.cwd() }): PlywoodMcpTool[] {
  return [
    ...proposeTools(ctx),
    {
      name: TEMPLATE_REQUEST_WORDS.tool,
      description: TEMPLATE_REQUEST_WORDS.description,
      inputSchema: {
        type: "object",
        properties: {
          template: { type: "string", description: "The template's name in the catalog." },
          version: { type: "string", description: "The template's version; the newest when left out." },
          name: { type: "string", description: "The app's name, which names its directory and the request branch." },
          app: { type: "string", description: "The app an add-on template joins." },
          inputs: { type: "object", description: "The template's inputs, by name." },
        },
        required: ["template", "name", "inputs"],
      },
      forgeWrite: true,
      handler: async (args) => {
        const word = (key: string): string | undefined => {
          const v = args[key];
          if (v !== undefined && typeof v !== "string") throw new Error(`${key} is a string`);
          return v;
        };
        const inputs = args.inputs ?? {};
        if (!isObject(inputs)) throw new Error("inputs is a mapping of an input's name to its value");
        const c = templatesContext(ctx.cwd, ctx);
        const said: string[] = [];
        const r = await requestApp(c, {
          template: word("template") ?? "",
          name: word("name") ?? "",
          version: word("version"),
          app: word("app"),
          inputs,
          via: "mcp",
          requestedBy: actorOf({ env: c.env, repo: c.root }),
          footer: TEMPLATE_REQUEST_WORDS.footer,
          log: (line) => said.push(line),
        });
        if (!r.ok) throw new Error(r.refusals.map((x) => `${x.code}: ${x.reason}`).join("\n"));
        if (r.dryRun) throw new Error("the request opened nothing");
        return { branch: r.branch, pull_request: r.pullRequest, url: r.url, existing: r.existing, files: r.files, ...(said.length ? { notes: said } : {}) };
      },
    },
  ];
}

const READ_INSTRUCTIONS = `To change a stack, open a pull request: ${PRODUCT} previews it, and its update runs after a person approves the digest.`;

/** The hook `plywood mcp` hands chant; with `propose`, the hook for chant#4655's tier. */
export function plywoodMcpHook(reportUrl?: string, propose = false): PlywoodMcpHook {
  return {
    product: PRODUCT,
    // A read-only server without the tier refuses to start with a forgeWrite tool, so they go only where chant says it serves them.
    tools: (ctx) => [...plywoodMcpTools({ cwd: ctx.cwd, ...(reportUrl ? { reportUrl } : {}) }), ...(propose && ctx.propose === true ? plywoodProposeTools(ctx) : [])],
    readOnly: true,
    ...(propose ? { propose: true } : {}),
    ...(reportUrl ? { reportUrl } : {}),
    instructions: propose
      ? `${PRODUCT} (${TAGLINE}) serves read tools, propose, request_plan and ${TEMPLATE_REQUEST_WORDS.tool}. Those three may open a pull request or comment on one, and nothing else. ${READ_INSTRUCTIONS}`
      : `${PRODUCT} (${TAGLINE}) serves read tools only. ${READ_INSTRUCTIONS}`,
  };
}

/**
 * `plywood mcp [--report-url <url>] [--propose]`: chant's read-only MCP
 * server over stdio, with plywood's tools. `--propose` is chant's propose
 * tier (`serve mcp --read-only --propose`, chant#4655), which also serves
 * plywood's `forgeWrite` tools.
 */
export async function mcp(args: string[], _json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const propose = args.includes("--propose");
  const report = takeFlag(args.filter((a) => a !== "--propose"), "--report-url");
  if (report.missing) return usage("--report-url takes a URL", table, io);
  if (report.rest.length) return usage(`mcp does not take ${report.rest.join(" ")}`, table, io);
  return withChant(`${PRODUCT} mcp`, table, io, (chant) => {
    // stdout is the protocol's: every word of plywood's goes to stderr.
    const argv = ["serve", "mcp", "--read-only", ...(propose ? ["--propose"] : [])];
    return chant.runChantInProcess(argv, PRODUCT_WORDS, { mcp: plywoodMcpHook(report.value, propose) });
  });
}

/** The pull request Op `plywood ci` writes for the review agent. */
export const REVIEW_OP = "plywood-review";
export const REVIEW_OP_FILE = "ops/plywood-review.op.ts";
export const REVIEW_SPEC_FILE = ".chant/ops/plywood-review.spec.json";
/** Where the preview in the review job writes the change set the model reads. */
export const REVIEW_CHANGE_SET = ".chant/pr/change-set.json";

/**
 * The preview the review job runs before the model: chant's pr-plan through
 * plywood's bin, with the base branch and the pull request's number read
 * from the forge's variables, and nothing posted.
 */
export const REVIEW_PREVIEW_LINE =
  `${BIN} components pr-plan --base "origin/\${GITHUB_BASE_REF:-$CI_MERGE_REQUEST_TARGET_BRANCH_NAME}" ` +
  `--pr "\${CI_MERGE_REQUEST_IID:-$(node -p 'require(process.env.GITHUB_EVENT_PATH).pull_request.number')}" --gate ${PR_GATE} --no-status`;

/** The review Op's file: a preview, then chant's reviewAgent in handoff mode. */
export function reviewOpFile(doc: RawConfig): string {
  const r = reviewOf(doc) ?? { keyEnv: "ANTHROPIC_API_KEY" };
  const step: Record<string, unknown> = {
    op: REVIEW_OP,
    changeSetFile: REVIEW_CHANGE_SET,
    mode: "handoff",
    ...(r.instructions ? { instructions: r.instructions } : {}),
    ...(r.command ? { command: r.command } : {}),
    keyEnv: r.keyEnv,
    ...(r.timeout ? { timeout: r.timeout } : {}),
  };
  const fields = Object.entries(step).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
  return [
    ...readerLines("//", "Ops"),
    `// The model reviews the pull request against its stacks' previews and posts one note. It approves and gates nothing.`,
    `import { Op, phase, reviewAgent, shell } from "@intentius/chant/op";`,
    "",
    "export default Op({",
    `  name: ${JSON.stringify(REVIEW_OP)},`,
    `  overview: "A model reviews the pull request against its stacks' previews",`,
    "  phases: [",
    `    phase("Preview", [shell(${JSON.stringify(REVIEW_PREVIEW_LINE)})]),`,
    `    phase("Review", [reviewAgent({ ${fields} })]),`,
    "  ],",
    "});",
    "",
  ].join("\n");
}

/** chant's scheduled Op spec for the review jobs. */
export function reviewOpSpec(doc: RawConfig, forge: ForgeKind = "github"): { ops: unknown[]; options: Record<string, unknown> } {
  const settings = toChantSettings({ doc });
  const p = settings.pipeline;
  const engine = chantPipelineOptions({ ...(p.image ? { image: p.image } : {}), ...(p.engineSetup ? { engineSetup: p.engineSetup } : {}) });
  const r = reviewOf(doc) ?? { keyEnv: "ANTHROPIC_API_KEY" };
  return {
    ops: [
      {
        name: REVIEW_OP,
        trigger: { kind: "pull_request" },
        // Naming the key puts the model in a job of its own: the review job runs the change's code without it.
        reviewAgent: { keyEnv: r.keyEnv, ...(r.command ? { command: r.command } : {}), ...(r.timeout ? { timeout: r.timeout } : {}) },
      },
    ],
    options: {
      ...ownOpsFile(forge, REVIEW_OP),
      ...(engine.beforeScript ? { beforeScript: engine.beforeScript } : {}),
      ...(engine.image ? { image: engine.image } : {}),
      ...modelKeysOptions(doc, forge),
    },
  };
}

const OP_OUTPUT_DIR: Readonly<Record<ForgeKind, string>> = { github: ".github/workflows", forgejo: ".forgejo/workflows", gitlab: "." };

function writeIfChanged(cwd: string, file: string, text: string): boolean {
  const path = join(cwd, file);
  if (existsSync(path) && readFileSync(path, "utf8") === text) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return true;
}

/** The review agent's jobs, for `plywood ci`. Nothing when plywood.yml has no `review`. */
export async function writeReviewJobs(chant: ChantProduct, forge: ForgeKind, doc: RawConfig, words: ProductWordsInput, table: ExitTable, io: StageIo): Promise<number> {
  if (!reviewOf(doc)) return table.done;
  if (writeIfChanged(io.cwd, REVIEW_OP_FILE, reviewOpFile(doc))) io.err(`${PRODUCT} ci: wrote ${REVIEW_OP_FILE}; commit it with the workflow`);
  if (writeIfChanged(io.cwd, REVIEW_SPEC_FILE, JSON.stringify(reviewOpSpec(doc, forge), null, 2) + "\n")) io.err(`${PRODUCT} ci: wrote ${REVIEW_SPEC_FILE}`);
  const outDir = OP_OUTPUT_DIR[forge];
  const code = await chant.runChantInProcess(["run", "--generate", forge, "--spec", REVIEW_SPEC_FILE, "--output", outDir], words);
  if (code !== table.done) return code;
  const files = headedFor(join(io.cwd, outDir), REVIEW_SPEC_FILE).map((f) => basename(f));
  for (const f of files) io.err(`${PRODUCT} ci: review jobs at ${join(outDir, f).replace(/^\.\//, "")}`);
  const r = reviewOf(doc)!;
  const [from, reach] =
    forge === "gitlab"
      ? ["CI/CD variable", `Scope it to environment ${gitlabModelEnvironment(PRODUCT)} and leave it unprotected, since the job is in the merge request's own pipeline. Whoever can push a branch here can read it, so give the review a key of its own, with a spending limit`]
      : ["secret", "No job that runs the pull request's code holds it"];
  io.err(`${PRODUCT} ci: the ${REVIEW_OP}-model job reads the model's key from the ${from} ${r.keyEnv}; set it. ${reach}`);
  if (forge === "gitlab") io.err(`${PRODUCT} ci: on GitLab the note job runs on the default branch with CHANT_REVIEW_NOTES=1 from a pipeline schedule, and posts with a protected CHANT_FORGE_TOKEN scoped to environment ${gitlabForgeEnvironment(PRODUCT)}`);
  return table.done;
}
