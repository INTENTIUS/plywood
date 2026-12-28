/**
 * The plywood CLI. Each verb hands plywood's words to chant, which runs the
 * stage in process (chant#4550 ruling C). `check`, `preview` and `ci` are
 * built (src/stages.ts), and `up`, `approve` and `override` (src/up.ts);
 * and `drift` (src/drift.ts). `config check` reads plywood.yml
 * (src/config-check.ts), and `config identities` and `forge check` the
 * identities (src/identities.ts). `estate` (src/estate.ts) and `notify
 * relay` (src/notify.ts) are chant's estate and relay with plywood's words.
 * `upgrade` (src/upgrade.ts) moves the repository's plywood and chant pins
 * and writes the workflow again with the new release. chant's own verbs (`components`, `ci <sub>`, `run`,
 * `lock`, `unlock`) pass to chant unchanged with plywood's words, for the
 * lines the generated jobs run through the bin.
 *
 * Every command takes `--json`, which prints one JSON object on stdout in
 * place of the text.
 */
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { productAliases, rewriteProductArgv, type ProductNameAlias } from "@intentius/chant/product/contract";
import { productDefault } from "@intentius/chant/product/defaults";
import { lookupConfig } from "./config/index";
import { configCheck, withUpTrust } from "./config-check";
import { EXIT, exitLines, type ExitTable } from "./exit-codes";
import { action } from "./actions";
import { request, templates } from "./app-templates";
import { audit } from "./audit";
import { mcp } from "./agents";
import { drift } from "./drift";
import { estate } from "./estate";
import { notify } from "./notify";
import { guard } from "./guard";
import { configIdentities, forgeCheck } from "./identities";
import { control } from "./control";
import { checkoutReads } from "./sharing";
import { applyTelemetry } from "./telemetry";
import { importSettings, init, type InitIo } from "./init";
import { packages, release } from "./packages";
import { rollout } from "./rollout";
import { query } from "./query";
import { CHANT_PASSTHROUGH, check, ci, passthrough, preview, type StageIo } from "./stages";
import { tipById, tipLines, TIPS } from "./tips";
import { approve, override, resume, up } from "./up";
import { upgrade } from "./upgrade";
import { viewCommand } from "./view";
import { moveStack, promoteRelease, rollbackStack, stackState } from "./stack-ops";
import { stageCommand } from "./stage-commands";
import { PRODUCT, PRODUCT_WORDS, TAGLINE, VERBS, type Verb } from "./words";
import { jsonLine } from "./envelope";

declare const __PLYWOOD_VERSION__: string | undefined;

/** The package version, set by scripts/build-cli.mjs. */
export const VERSION = typeof __PLYWOOD_VERSION__ === "string" ? __PLYWOOD_VERSION__ : "0.0.0-dev";

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
}

const stdio: Io = {
  out: (s) => process.stdout.write(s + "\n"),
  err: (s) => process.stderr.write(s + "\n"),
};

export function helpText(): string {
  const width = Math.max(...VERBS.map((v) => v.verb.length));
  return [
    `${PRODUCT}: ${TAGLINE}`,
    "",
    `Usage: ${PRODUCT} <command> [--json]`,
    "",
    "Commands:",
    ...VERBS.map((v) => `  ${v.verb.padEnd(width)}  ${v.summary}`),
    "",
    "Setup:",
    "  init [--preset <name>] [--gate <when>] [--engine pulumi|plunge] [--forge <kind>]",
    "       [--env <env>] [--no-bucket-check] [--dry-run] [--yes]",
    "                                                      plywood.yml, the stacks and the workflow, from the repository",
    "                                                      --preset is release, merge, before-merge or approve-all",
    "  import <source> [<file>...]                         init, with plywood.yml read from another pipeline's settings:",
    "                                                      pulumi-actions, deployments, spacelift or env0; it takes init's flags",
    "  init --print-prompt                                 the prompt that has a coding agent set plywood up",
  "  upgrade [<version>] [--chant <version>] [--forge <kind>] [--env <env>] [--no-install] [--dry-run]",
  "                                                      move plywood and chant to a release, install, and write the workflow again",
    "",
    "Stages:",
    "  check [--base <rev>] [<target>...]                  plywood.yml, then the check hooks at base",
    "  preview [<stack>] [--base <rev>] [--pr <n>] [--forge <kind>] [--target <urn>]... [--target-dependents] [--refresh]",
    "                                                      preview the stacks the change reaches; --forge posts the note",
    "  ci [--forge <kind>] [--env <env>] [--output <file>] [--dry-run]",
    "                                                      write the pull request workflow; with promotion, .chant/pipeline.ts",
    "                                                      and the workflows that cut a release and promote it",
    "  ci --check                                          whether .chant/pipeline.ts is what plywood.yml writes",
    "  tips [<id>]                                         the tips a preview can name",
    "  up [--wave <k>] [--decide | --share <i> | --group <name>]",
    "                                                      run the merge's waves through the pulumi-up step",
    "  up --pr <n> [--base <rev>]                          update an open pull request (apply.when: pull-request)",
    "  resume [--op <op>] [--wave <k>] [--dry-run]         start the wave jobs an approval has since cleared",
    "  drift [<stack>...] [--resource <urn>] [--forge <kind>] [--respond issue|pull-request|up|none]",
    "                                                      read each stack against the cloud; --forge keeps one issue per stack",
    "",
    "Approvals:",
    "  approve <gate> --plan <digest> [--pr <n>] [--yes]   approve up (a pull request) or wave-<k>;",
    "                                                      up finds its pull request from the digest when --pr is left out",
    "    [--forge <kind>] [--branch <b>]                   then post plywood/approval again on the open pull requests into <b>",
    "  approve ephemeral --pr <n> --plan <digest>          approve the update of a pull request's review stack",
    "  approve [--dry-run]                                 with no gate, the wave or environment that waits; --dry-run records nothing",
    "  override <stack> --rule <id>... --reason <text>     override a policy denial, spent once its update runs",
    "",
    "Stack operations (each waits for a second person's approval):",
    "  state export <stack> --out <file> [--version <v>]   the stack's export, or one version of it, to a file on your machine",
    "  state unlock <stack> [--lock <id>]                  release a stuck stack lock; on file:// it reads the id",
    "  move <urn>... --from <stack> --to <stack>           move resources; both stacks preview no change",
    "  move <stack> --onto plunge                          adopt the stacks onto plunge (plywood.adopt.op.ts)",
    "  promote --to <env> [--release <name>] [--from <env>] [--allow-skip] [--checkout-release]",
    "                                                      carry a release to the next environment of promotion, behind its gate;",
    "                                                      --checkout-release runs its waves on the commit the release was cut from",
    "  promote --to <env> --release <name> --urgent --reason <text>",
    "                                                      pass the stage's gate on its urgent rule",
    "  reject <op> <gate> --plan <digest> --reason <text> [--sign]",
    "                                                      turn down the release a stage's gate waits on",
    "  pause <env> --reason <text>                         stop releases entering a stage of promotion",
    "  resume <env> --reason <text>                        let them in again; the newest release that waited enters",
    "  rollback <stack> [--digest <d>] | <env> --release <name>",
    "                                                      preview a release's program, then update behind its gate",
    "  action <stack> <name> [--anew]                      run an action plywood.yml declares: replace its command resource",
    "",
    "Packages:",
    "  release publish <release> [--yes] [--dry-run]       publish the release's files; with packages.publish, then write the release catalog",
    "  packages [--registry <url>]                         the packages the catalog lists, with each version's status",
    "  packages deprecate <package> <version> --reason <text> [--use <version>]",
    "  packages yank <package> <version> --reason <text> [--use <version>]",
    "  packages restore <package> <version>                make a deprecated or yanked version active again",
    "  packages consumers [--check]                        write the versions this repository's projects pin to .chant/packages.json",
    "  templates [<template>] [--registry <url>]           the templates the catalog lists, or one with its inputs",
    "  templates apps [--template <t>] [--registry <url>]  the apps made from templates, and the upgrade each has",
    "  request <template> --name <app> [--app <existing app>] [--version <v>] [--input <name>=<value>]...",
    "          [--inputs-file <file>] [--registry <url>] [--dry-run]",
    "                                                      open the pull request that adds the app",
    "  rollout <package> [<version>] [--from <v>] [--apply]",
    "                                                      move a package's version as one pull request per wave; a dry run without --apply",
    "  rollout --continue [--apply]                        the next step of every open rollout, then the releases rollouts.watch follows",
    "",
    "Ledger:",
    "  audit [approvals|updates|runs|review-stacks] [--stack <s>] [--since <t>] [--where <f>=<v>]...",
    "                                                      the workspace ledger's rows, as chant ledger reads them",
    "  audit record [--check] [--bucket <url>] [--config <path>]",
    "                                                      build the audit record and store it in the reports bucket;",
    "                                                      --check says whether the stored one is complete and writes nothing",
    "  query <table> [--where <f>=<v>]... [--since <t>] [--at <rev>] [--config <path>]",
    "                                                      one table's rows: a ledger table, or audit, the stored audit record",
    "  query --sql \"<sql>\" [--config <path>]               SQL over the ledger's tables (chant query)",
    "  audit-log unrecorded --audit-log aws[:<region>] --op pulumi-up --since <time>",
    "                                                      the cloud writes no recorded update made (chant's audit-log)",
    "  estate [--bucket <url>] [--prefix <p>] [--fail-overdue]",
    "                                                      the estate page, overdue drift checks and delivery metrics",
    "  notify relay                                        receive Approve clicks from Slack and Teams and record them",
    "",
    "Control repo:",
    "  control init [--forge <kind>]                       in the control repo: the workflow that runs each repository's dependents",
    "  control put <host/owner/name>|defaults [--approver <glob>=<role>[:<n>]]... [--pin <tool>=<v>]... [--settings <yml>]",
    "                                                      one entry's approvers and pins, on the control repo's ledger",
    "  control import <yml> | list | retire <host/owner/name>",
    "  control reconcile [--apply] [--project <key>]       each repository's plywood.yml from its entry, as a pull request",
    "  control dispatch [--sha <sha>]                      tell plywood.yml's control repo this commit applied",
    "",
    "Agents:",
    "  mcp [--report-url <url>] [--propose]                chant's read-only MCP server over stdio, with plywood's read tools;",
    "                                                      --propose adds propose, request_plan and request_from_template, which open a pull request or ask for a preview",
    "  guard check <command line>                          whether the agent guard refuses a command",
    "  guard install [--dir <d>]                           the Claude Code hook and the pulumi and plunge wrappers",
    "",
    "View:",
    "  view [--export <dir> [--publish]] [--port <n>] [--no-open]",
    "                                                      the stacks as one graph in behold, at the version this plywood pins; --publish uploads the export to reports.bucket",
    "",
    "Config:",
    "  config check [--config <path>]",
    "                                check plywood.yml and print the settings in force",
    "  config identities [--config <path>] [--env <env>] [--forge <kind>] [--repo <owner/name>] [--default-branch <b>]",
    "                                the preview and up identity each stack takes, per cloud, and the trust each needs",
    "  forge check [--config <path>] [--env <env>] [--forge <kind>] [--repo <owner/name>] [--default-branch <b>]",
    "              [--require-clouds]",
    "                                the identities next to the forge, cloud and Pulumi Cloud setup",
    "",
    "Options:",
    "  --json     print one JSON object on stdout",
    "  --help     show this help",
    "  --version  print the version",
    "",
    "Exit codes:",
    ...exitLines(),
  ].join("\n");
}

/**
 * The older spellings plywood reads, from chant's alias table: `export`,
 * `cancel` and `init --from`, `estate --report-url`, `control put --file`,
 * and `--file` and `--branch` on `config check`, `config identities` and
 * `forge check`. Each prints one line that names the new one.
 * `approve review` is read in `approve`, which knows whether promotion has a
 * stage named `review` (src/up.ts).
 */
// chant fills the names with the plan and apply stages' words, the two plywood sets.
const OLDER_NAMES: readonly ProductNameAlias[] = productAliases(PRODUCT, PRODUCT_WORDS as unknown as Parameters<typeof productAliases>[1]).filter((a) => !a.name.startsWith("approve "));

/**
 * The commands that print no `using` line for a plywood.yml above the
 * directory: `init`, `import` and `config` name the file in their output,
 * `upgrade` names each file it moves a pin in, `tips` and `guard` read none,
 * and `mcp` is a server that finds the file on each call. `view` reads it
 * with `--publish` alone.
 */
const NAMES_ITS_OWN_CONFIG: readonly string[] = ["init", "import", "config", "tips", "upgrade", "mcp", "guard"];

/** The commands beside plywood's stages and chant's own that read plywood.yml. */
const READS_CONFIG: readonly string[] = ["action", "audit", "ci", "control", "estate", "forge", "move", "notify", "packages", "pause", "promote", "request", "resume", "rollback", "rollout", "state", "templates", "view"];

/** The plywood.yml a command reads from a directory above `cwd`, with chant's line for it; undefined when it is in `cwd`, named with a flag, or not read. */
function configAbove(args: readonly string[], cwd: string): { dir: string; notice: string } | undefined {
  const verb = args[0]!;
  const reads = VERBS.some((v) => v.verb === verb) || (CHANT_PASSTHROUGH as readonly string[]).includes(verb) || READS_CONFIG.includes(verb);
  if (!reads || NAMES_ITS_OWN_CONFIG.includes(verb) || args.includes("--config") || (verb === "estate" && args.includes("--file"))) return undefined;
  if (verb === "view" && !args.includes("--publish")) return undefined;
  const found = lookupConfig(cwd);
  return found?.notice === undefined ? undefined : { dir: dirname(found.path), notice: found.notice };
}

/** Whether chant runs the line as it is, for a generated job or a person; it reads its own paths. */
const passed = (args: readonly string[]): boolean =>
  args[0] === "ci" ? args[1] !== undefined && !args[1].startsWith("-") : (CHANT_PASSTHROUGH as readonly string[]).includes(args[0]!) && args[0] !== "query" && args[0] !== "release";

/** The flags of plywood's commands whose value is a path. `guard` reads its own from the directory it runs in. */
const PATH_FLAGS: readonly string[] = ["--output", "--file", "--spec", "--out", "--dir", "--inputs-file", "--settings", "--export"];

/** `args` with each path a person typed in `cwd` named from `dir` instead. */
function pathsFrom(dir: string, cwd: string, args: readonly string[]): string[] {
  const importFile = args[0] === "control" && args[1] === "import" ? 2 : -1;
  return args.map((a, i) => ((PATH_FLAGS.includes(args[i - 1]!) || i === importFile) && !a.startsWith("-") && !isAbsolute(a) ? relative(dir, resolve(cwd, a)) || "." : a));
}

/** Runs one command line (without the node and script arguments) and returns its exit code. */
export async function main(argv: string[], io: Io = stdio): Promise<number> {
  const was = process.cwd();
  try {
    return argv.includes("--json") ? await oneObject(argv, io) : await runLine(argv, io);
  } finally {
    if (process.cwd() !== was) process.chdir(was);
  }
}

/** The commands whose second word is part of the name in their JSON object. */
const TWO_WORDS: readonly string[] = ["audit", "config", "control", "forge", "guard", "notify", "packages", "state", "templates"];

/** A command line's name as its JSON object gives it: `check`, `forge check`. */
function commandOf(argv: readonly string[]): string {
  const [verb = "help", sub] = argv.filter((a) => a !== "--json");
  return TWO_WORDS.includes(verb) && sub !== undefined && !sub.startsWith("-") ? `${verb} ${sub}` : verb;
}

/**
 * Runs a line with `--json`, and prints the one JSON object when the command
 * wrote nothing on stdout itself: many refusals say why on stderr alone. The
 * last line there is the object's `error`. chant writes some objects straight
 * to the process, so its writes count too. chant's own verbs keep chant's
 * output, and `mcp` speaks its protocol on stdout.
 */
async function oneObject(argv: string[], io: Io): Promise<number> {
  const args = argv.filter((a) => a !== "--json");
  if (args[0] === "mcp" || (args[0] !== undefined && passed(args))) return runLine(argv, io);
  let printed = false;
  let last = "";
  const seen: Io = {
    out: (s) => {
      printed = true;
      io.out(s);
    },
    err: (s) => {
      if (s.trim() !== "") last = s.trim();
      io.err(s);
    },
  };
  const write = process.stdout.write;
  process.stdout.write = function (this: typeof process.stdout, ...a: Parameters<typeof write>) {
    printed = true;
    return write.apply(process.stdout, a);
  } as typeof write;
  try {
    const code = await runLine(argv, seen);
    if (!printed) io.out(jsonLine(commandOf(argv), code, code === EXIT.done ? {} : { error: last || `${PRODUCT} ${commandOf(argv)} exited ${code}` }));
    return code;
  } catch (e) {
    if (!printed) io.out(jsonLine(commandOf(argv), EXIT.failed, { error: (e as Error).message }));
    throw e;
  } finally {
    process.stdout.write = write;
  }
}

async function runLine(argv: string[], io: Io): Promise<number> {
  const table = EXIT;
  const json = argv.includes("--json");
  // The aliases see --json, since `audit record --json` is an older line that reads; last, so the command comes first.
  const older = rewriteProductArgv([...argv.filter((a) => a !== "--json"), ...(json ? ["--json"] : [])], OLDER_NAMES);
  const notices = older.notices;
  let args = older.argv.filter((a) => a !== "--json");
  for (const n of notices) io.err(`${PRODUCT}: ${n}`);
  const verb = args[0];
  const emit: Emit = (command, code, fields, text, toErr = false) => {
    if (json) io.out(jsonLine(command, code, fields));
    else (toErr ? io.err : io.out)(text);
  };

  if (verb === undefined || verb === "--help" || verb === "-h" || verb === "help") {
    // Asked for, the help is the answer. With no command nothing was asked, and a script that lost its arguments must not pass.
    const code = verb === undefined ? productDefault<number>("exit.no arguments", PRODUCT)! : table.done;
    emit("help", code, { verbs: VERBS }, helpText());
    return code;
  }
  if (verb === "--version" || verb === "-v") {
    emit("version", table.done, { version: VERSION, exitCodes: "chant" }, VERSION);
    return table.done;
  }
  const stageIo: StageIo = { out: io.out, err: io.err, cwd: process.cwd(), env: process.env };
  // plywood.yml's telemetry as chant's OTEL_* variables, before the first call into chant (plywood#20).
  if (verb !== "config" && verb !== "init" && verb !== "import" && verb !== "tips" && verb !== "upgrade" && verb !== "view") await applyTelemetry(stageIo.cwd, stageIo.env);
  const above = configAbove(args, stageIo.cwd);
  if (above !== undefined) {
    io.err(above.notice);
    // The files plywood reads and writes are beside plywood.yml, so its own commands run there.
    if (!passed(args)) {
      args = pathsFrom(above.dir, stageIo.cwd, args);
      process.chdir(above.dir);
      stageIo.cwd = above.dir;
    }
  }
  if (verb === "audit") return audit(args.slice(1), json, table, stageIo);
  if (verb === "config" && args[1] === "identities") return configIdentities(args.slice(2), json, table, stageIo);
  if (verb === "config") return config(args.slice(1), table, emit);
  if (verb === "forge") return forgeCheck(args.slice(1), json, table, stageIo);
  if (verb === "estate") return estate(args.slice(1), json, table, stageIo);
  if (verb === "notify") return notify(args.slice(1), json, table, stageIo);
  if (verb === "control") return control(args.slice(1), json, table, stageIo);
  if (verb === "init" || verb === "import") {
    const interactive = !json && !args.includes("--yes") && !args.includes("-y") && process.stdin.isTTY === true && process.stderr.isTTY === true;
    const initIo: InitIo = interactive ? { ...stageIo, ask: askOnTerminal } : stageIo;
    return (verb === "import" ? importSettings : init)(args.slice(1), json, table, initIo);
  }
  if (verb === "view") return viewCommand(args.slice(1), stageIo.cwd, io.err);
  if (verb === "upgrade") return upgrade(args.slice(1), json, table, stageIo);
  if (verb === "check") return check(args.slice(1), json, table, stageIo);
  if (verb === "preview") return preview(args.slice(1), json, table, stageIo);
  if (verb === "up") return up(args.slice(1), json, table, stageIo);
  // plywood#156: `plywood resume <env>` is chant's stage resume; without an environment it starts the cleared wave jobs.
  if (verb === "resume" && args[1] !== undefined && !args[1].startsWith("-")) return stageCommand("resume", args.slice(1), json, table, stageIo);
  if (verb === "resume") return resume(args.slice(1), json, table, stageIo);
  if (verb === "pause") return stageCommand("pause", args.slice(1), json, table, stageIo);
  if (verb === "approve") return approve(args.slice(1), json, table, stageIo);
  if (verb === "override") return override(args.slice(1), json, table, stageIo);
  if (verb === "state") return stackState(args.slice(1), json, table, stageIo);
  if (verb === "move") return moveStack(args.slice(1), json, table, stageIo);
  if (verb === "rollback") return rollbackStack(args.slice(1), json, table, stageIo);
  if (verb === "promote") return promoteRelease(args.slice(1), json, table, stageIo);
  if (verb === "action") return action(args.slice(1), json, table, stageIo);
  if (verb === "drift") return drift(args.slice(1), json, table, stageIo);
  if (verb === "mcp") return mcp(args.slice(1), json, table, stageIo);
  if (verb === "guard") return guard(args.slice(1), json, table, stageIo);
  // `plywood ci` writes the workflow; `plywood ci <sub>` is chant's `ci <sub>`, as a generated job runs it.
  if (verb === "ci") {
    const sub = args[1];
    return sub === undefined || sub.startsWith("-") ? ci(args.slice(1), json, table, stageIo) : passthrough(argv, table, stageIo);
  }
  if (verb === "release") return release([...args, ...(json ? ["--json"] : [])], table, stageIo);
  if (verb === "packages") return packages(args.slice(1), json, table, stageIo);
  if (verb === "templates") return templates(args.slice(1), json, table, stageIo);
  if (verb === "request") return request(args.slice(1), json, table, stageIo);
  if (verb === "rollout") return rollout(args.slice(1), json, table, stageIo);
  if (verb === "query") return query(args.slice(1), json, table, stageIo);
  if ((CHANT_PASSTHROUGH as readonly string[]).includes(verb)) return passthrough(argv, table, stageIo);
  if (verb === "tips") return tips(args[1], table, emit);
  const known = VERBS.find((v) => v.verb === verb);
  if (!known) {
    // A usage error is chant's `failed`, 1 (chant#4553 ruling C).
    const message = `unknown command '${verb}'. Run '${PRODUCT} --help' for the commands.`;
    emit(verb, table.failed, { error: message }, `${PRODUCT}: ${message}`, true);
    return table.failed;
  }
  return notBuilt(known.verb, table.failed, emit);
}

/** A question on the terminal, answered by name or by number; Enter takes the fallback. */
async function askOnTerminal(question: string, choices: readonly string[], fallback: string): Promise<string> {
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    for (;;) {
      const answer = (await rl.question(`${question} (${choices.map((c, i) => `${i + 1}. ${c}`).join(", ")}) [${fallback}]: `)).trim();
      if (answer === "") return fallback;
      const byNumber = choices[Number(answer) - 1];
      if (byNumber) return byNumber;
      if (choices.includes(answer)) return answer;
    }
  } finally {
    rl.close();
  }
}

function notBuilt(
  verb: Verb,
  code: number,
  emit: Emit,
): number {
  const message = `${PRODUCT} ${verb} is not built yet.`;
  emit(verb, code, { error: message }, `${PRODUCT}: ${message}`, true);
  return code;
}

/** `plywood tips [<id>]`: every tip, or the one named. */
function tips(id: string | undefined, table: ExitTable, emit: Emit): number {
  const chosen = id === undefined ? TIPS : [tipById(id)].filter((t) => t !== undefined);
  if (chosen.length === 0) {
    const message = `no tip '${id}'. The tips are ${TIPS.map((t) => t.id).join(", ")}.`;
    emit("tips", table.failed, { error: message }, `${PRODUCT}: ${message}`, true);
    return table.failed;
  }
  emit("tips", table.done, { tips: chosen }, tipLines(chosen).join("\n"));
  return table.done;
}

type Emit = (command: string, code: number, fields: object, text: string, toErr?: boolean) => void;

/** `plywood config check [--config <path>]`. A config with an error exits with chant's `failed`. */
async function config(args: string[], table: ExitTable, emit: Emit): Promise<number> {
  const [sub, ...rest] = args;
  const command = `config ${sub ?? ""}`.trim();
  const fileAt = rest.indexOf("--config");
  const file = fileAt >= 0 ? rest[fileAt + 1] : undefined;
  if (sub !== "check" || (fileAt >= 0 && !file)) {
    const message = sub !== "check" ? `unknown config command '${sub ?? ""}'. Run '${PRODUCT} config check' or '${PRODUCT} config identities'.` : "--config takes a path";
    emit(command, table.failed, { error: message }, `${PRODUCT}: ${message}`, true);
    return table.failed;
  }
  const r = await withUpTrust(configCheck(process.cwd(), file, await checkoutReads(process.cwd(), file)), process.env);
  const code = r.ok ? table.done : table.failed;
  emit(command, code, r.envelope, r.lines.join("\n"), !r.ok);
  return code;
}
