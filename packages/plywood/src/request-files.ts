/**
 * The files outside a requested app's directory that put its stacks in the
 * pipeline (plywood#40): the declaration, the components, the waves spec and
 * the rest of what `plywood init` writes for a new project.
 *
 * chant gives the tree the pull request commits, which may differ from the
 * checkout, so init runs in a temporary copy of it: once without the app and
 * once with it. The files the second run wrote otherwise are the app's, and
 * a file that is merely behind the installed plywood stays as it is. Init
 * gets no environment, so no token reaches it.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { TreeFiles } from "@intentius/chant/template-request";
import { EXIT } from "./exit-codes";
import { runInit } from "./init";
import { defaultBranch, originUrl } from "./init/detect";

const SKIP = new Set([".git", "node_modules"]);

/** Every file of the tree, by path. */
function* pathsOf(tree: TreeFiles, dir = "."): Generator<string> {
  for (const name of tree.list(dir)) {
    const bare = name.replace(/\/$/, "");
    if (SKIP.has(bare)) continue;
    const path = dir === "." ? bare : `${dir}/${bare}`;
    if (name.endsWith("/")) yield* pathsOf(tree, path);
    else yield path;
  }
}

/** Every file on disk under `root`, by path; a link, such as node_modules, is left out. */
function snapshot(root: string, dir = root): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) for (const [f, text] of snapshot(root, path)) out.set(f, text);
    else if (e.isFile()) out.set(relative(root, path).split("\\").join("/"), readFileSync(path, "utf8"));
  }
  return out;
}

/** The files `plywood init` writes for the project at `app`, outside its directory. `root` is the repository's checkout. */
export async function initFilesFor(root: string, app: string, tree: TreeFiles, env: NodeJS.ProcessEnv): Promise<{ path: string; text: string }[]> {
  const copy = mkdtempSync(join(tmpdir(), "plywood-request-"));
  try {
    // What init reads of the git directory: the origin and the default branch.
    mkdirSync(join(copy, ".git"));
    const origin = originUrl(root);
    if (origin) writeFileSync(join(copy, ".git/config"), `[remote "origin"]\n\turl = ${origin}\n`);
    writeFileSync(join(copy, ".git/HEAD"), `ref: refs/heads/${env.CI_DEFAULT_BRANCH || defaultBranch(root)}\n`);
    // chant.config.ts and the Op files import chant from the project's packages.
    if (existsSync(join(root, "node_modules"))) symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
    const write = (path: string): void => {
      const text = tree.read(path);
      if (text === undefined) return;
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      writeFileSync(join(copy, path), text);
    };
    const inApp = (path: string): boolean => path.startsWith(`${app}/`);
    const paths = [...pathsOf(tree)];
    // chant's generators read the process's directory, so it is the copy while init runs.
    const init = async () => {
      const was = process.cwd();
      process.chdir(copy);
      try {
        return await runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, { cwd: copy, env: {}, out: () => {}, err: () => {} });
      } finally {
        process.chdir(was);
      }
    };

    for (const path of paths) if (!inApp(path)) write(path);
    await init();
    const without = snapshot(copy);
    for (const path of paths) if (inApp(path)) write(path);
    const done = await init();
    if (!done.ok) {
      const why = [...done.files.filter((f) => f.status === "failed").map((f) => `${f.file}: ${f.note ?? "not written"}`), ...done.notes.slice(-1)];
      throw new Error(`plywood init cannot add ${app} to the pipeline: ${why.join("; ")}`);
    }
    return [...snapshot(copy)].filter(([path, text]) => !inApp(path) && without.get(path) !== text).map(([path, text]) => ({ path, text }));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
