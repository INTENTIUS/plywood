/**
 * `plywood view [--export <dir>] [--port <n>] [--no-open]`: the repository's
 * stacks as one graph in behold (INTENTIUS/behold), read from the workspace
 * ledger and the snapshots under `refs/chant/snapshots`.
 *
 * behold is not a dependency of the package. plywood holds the version it
 * runs and is tested with in BEHOLD_PIN and starts it with `npx`, so a
 * repository that never runs `view` never fetches behold and the bundle stays
 * as it is. behold carries the pulumi lexicon that reads the stacks; the pin
 * names the same range behold depends on, so npx installs one copy.
 *
 * Read-only: the command writes nothing to the repository. `--export` writes
 * the static view to the directory it is given.
 *
 * chant's viewer (`@intentius/chant/product/viewer`) starts behold, waits
 * until it answers, opens the browser and says why it stopped. The process
 * is injectable (ViewerDeps), so tests run no npx.
 */
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { explainViewer, launchViewer, nodeViewerDeps, viewerArgv, type ViewerArgs, type ViewerDeps, type ViewerPin, type ViewerWords } from "@intentius/chant/product/viewer";
import { PRODUCT } from "./words";

/** The behold `plywood view` runs, and the pulumi lexicon it reads stacks with. Tested together; move them together. */
export const BEHOLD_PIN = {
  behold: "@intentius/behold@0.34.3",
  lexicon: "@intentius/chant-lexicon-pulumi@^0.124.103",
} as const;

const PIN: ViewerPin = { behold: BEHOLD_PIN.behold, readers: [BEHOLD_PIN.lexicon] };
const words = (root: string): ViewerWords => ({ product: PRODUCT, command: `${PRODUCT} view`, reader: "the pulumi reader", start: ` on ${root}` });

export interface ViewOptions {
  /** The checkout behold draws. */
  root: string;
  port?: number;
  /** Open the browser once behold answers. Default true. */
  open?: boolean;
  /** Export a static view to this directory instead of serving. */
  export?: string;
}

const viewerArgs = ({ export: dir, ...o }: ViewOptions): ViewerArgs => ({ ...o, ...(dir !== undefined ? { export: { dir } } : {}) });

/** npx's arguments for behold: serve, or export with `--export`. */
export const beholdArgv = (o: ViewOptions): string[] => viewerArgv(viewerArgs(o), PIN);

/** The one line that says why behold stopped, from what it printed, or undefined when nothing in it is recognized. */
export const explainBehold = (text: string, o: Pick<ViewOptions, "port">): string | undefined => explainViewer(text, { pin: PIN, words: words("."), ...o });

/** Run behold: serve and open the browser until Ctrl-C, or export. Returns the exit code. */
export const view = (o: ViewOptions, deps: ViewerDeps): Promise<number> => launchViewer(viewerArgs(o), { pin: PIN, words: words(o.root) }, deps);

/** The checkout's top directory: the nearest parent with a `.git`, or `cwd` outside a checkout. */
export function repoRoot(cwd: string): string {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return resolve(cwd);
  }
}

/** `plywood view` for the command line: flags in, exit code out. */
export async function viewCommand(args: string[], cwd: string, warn: (line: string) => void, deps: ViewerDeps = nodeViewerDeps()): Promise<number> {
  const usage = "plywood view [--export <dir>] [--port <n>] [--no-open]";
  let out: string | undefined;
  let port: number | undefined;
  let open = true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--no-open") open = false;
    else if (a === "--export" || a === "--port") {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) {
        warn(`plywood view: ${a} takes a value: ${usage}`);
        return 1;
      }
      if (a === "--export") out = v;
      else port = Number(v);
    } else {
      warn(`plywood view: unknown argument '${a}': ${usage}`);
      return 1;
    }
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    warn("plywood view: --port takes a port number");
    return 1;
  }
  if (port !== undefined && out !== undefined) {
    warn("plywood view: --port is for serving; --export writes files and serves nothing");
    return 1;
  }
  return view({ root: repoRoot(cwd), open, ...(port !== undefined ? { port } : {}), ...(out !== undefined ? { export: resolve(cwd, out) } : {}) }, deps);
}
