/** A scratch repository on disk, and plywood's command line run in it with chant's real generators. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { main } from "../src/cli";

/** What one command printed, and its exit code. */
export interface Ran {
  code: number;
  out: string[];
  err: string;
}

export interface Repository {
  dir: string;
  write: (file: string, text: string) => void;
  read: (file: string) => string;
  has: (file: string) => boolean;
  /** Every file's text by path, `.git` left out. */
  files: () => Record<string, string>;
  /** One command line, run in `at`, a directory of the repository. */
  run: (argv: string[], at?: string) => Promise<Ran>;
}

/** A repository whose `origin` is `remote` when given, with `files` in it. */
export function repository(files: Record<string, string>, remote?: string): Repository {
  const dir = join(mkdtempSync(join(tmpdir(), "plywood-repository-")), "infra");
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  write(".git/HEAD", "ref: refs/heads/main\n");
  if (remote) write(".git/config", `[remote "origin"]\n\turl = ${remote}\n`);
  for (const [file, text] of Object.entries(files)) write(file, text);
  const tree = (at: string): [string, string][] =>
    readdirSync(at).flatMap((f): [string, string][] => {
      const p = join(at, f);
      if (f === ".git") return [];
      return statSync(p).isDirectory() ? tree(p) : [[relative(dir, p), readFileSync(p, "utf8")]];
    });
  return {
    dir,
    write,
    read: (file) => readFileSync(join(dir, file), "utf8"),
    has: (file) => existsSync(join(dir, file)),
    files: () => Object.fromEntries(tree(dir).sort(([a], [b]) => a.localeCompare(b))),
    run: async (argv, at = ".") => {
      const out: string[] = [];
      const err: string[] = [];
      const was = process.cwd();
      process.chdir(join(dir, at));
      try {
        const code = await main(argv, { out: (s) => out.push(s), err: (s) => err.push(s) });
        return { code, out, err: err.join("\n") };
      } finally {
        process.chdir(was);
      }
    },
  };
}

/** Two Pulumi projects in directories of their own, each with the stacks `dev` and `prod`. */
export const TWO_PROJECTS: Record<string, string> = Object.fromEntries(
  ["shop", "net"].flatMap((p) => [
    [`${p}/Pulumi.yaml`, `name: ${p}\nruntime: yaml\n`],
    ...["dev", "prod"].map((s): [string, string] => [`${p}/Pulumi.${s}.yaml`, "config: {}\n"]),
  ]),
);

/** One Pulumi project at the repository's root, with the stacks `dev` and `prod`. */
export const ROOT_PROJECT: Record<string, string> = { "Pulumi.yaml": "name: shop\nruntime: yaml\n", "Pulumi.dev.yaml": "config: {}\n", "Pulumi.prod.yaml": "config: {}\n" };

export const INIT = ["init", "--yes", "--no-bucket-check"];
