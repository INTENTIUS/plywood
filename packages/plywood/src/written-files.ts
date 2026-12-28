/**
 * The files `plywood ci` writes, as they were before a run. The generators
 * run one after another and each may refuse, so a run that fails puts every
 * file back: a repository never holds half of a change.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

/** The directories every generated workflow, spec and Op file is in, from the repository's root. */
const DIRECTORIES = [".github/workflows", ".forgejo/workflows", ".gitlab", "ops", ".chant/ops", ".chant/op-waves"] as const;
/** The files at the root and beside the specs: `.gitignore`, GitLab's files and the pipeline's source. */
const SINGLE = [".gitignore", ".chant/pipeline.ts"] as const;

/** The files there now: every generated one, and each of `more`. */
function filesAt(root: string, more: readonly string[]): string[] {
  const inside = (dir: string): string[] => (existsSync(join(root, dir)) ? readdirSync(join(root, dir), { withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(root, dir, e.name)) : []);
  const rootCi = inside(".").filter((f) => f.endsWith(".gitlab-ci.yml"));
  const single = [...SINGLE, ...more].map((f) => (isAbsolute(f) ? f : join(root, f))).filter((f) => existsSync(f));
  return [...new Set([...DIRECTORIES.flatMap(inside), ...rootCi, ...single])];
}

/** Remembers the generated files under `root` and `more`, and gives back the function that restores them. It returns whether any had changed. */
export function rememberFiles(root: string, more: readonly string[] = []): () => boolean {
  const before = new Map(filesAt(root, more).map((f) => [f, readFileSync(f)]));
  return () => {
    let changed = false;
    for (const f of filesAt(root, more)) {
      if (before.has(f)) continue;
      unlinkSync(f);
      changed = true;
    }
    for (const [f, bytes] of before) {
      if (existsSync(f) && readFileSync(f).equals(bytes)) continue;
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, bytes);
      changed = true;
    }
    return changed;
  };
}
