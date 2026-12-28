/**
 * The forge plywood writes workflows for: `--forge`, then plywood.yml's
 * `forge`, then the workflow files `plywood init` wrote here, then the
 * `origin` remote. A repository keeps one forge's files: writing for a forge
 * with none here, beside another's, is refused.
 */
import type { ForgeKind } from "./chant-product";
import { FORGES } from "./config/routing";
import type { RawConfig } from "./config/types";
import { forgeOfRemote, originUrl, repoRoot } from "./init/detect";
import { workflowFileOf } from "./init/workflow";
import { PRODUCT } from "./words";

/** A forge, and the words that say where it was read. */
export interface PickedForge {
  kind: ForgeKind;
  because: string;
}

const isForge = (v: unknown): v is ForgeKind => (FORGES as readonly unknown[]).includes(v);

/** The forges whose pull request workflow is in `root`, each with its file. */
export function writtenForges(root: string): Array<{ kind: ForgeKind; file: string }> {
  return FORGES.flatMap((kind) => {
    const file = workflowFileOf(root, kind);
    return file === undefined ? [] : [{ kind, file }];
  });
}

/** The forge of the workflow files in `root`; undefined with none, and with two forges' files. */
export function forgeOfFiles(root: string): PickedForge | undefined {
  const [first, ...more] = writtenForges(root);
  return first && more.length === 0 ? { kind: first.kind, because: `the repository has ${first.file}` } : undefined;
}

/** The forge for the repository at `root`, or an error that names `--forge`. */
export function pickForge(root: string, doc: RawConfig, flag?: string): PickedForge | { error: string } {
  if (flag !== undefined) return isForge(flag) ? { kind: flag, because: "--forge" } : { error: `--forge ${flag} is not one of ${FORGES.join(", ")}` };
  const configured = (doc.forge as { kind?: unknown } | undefined)?.kind;
  if (isForge(configured)) return { kind: configured, because: "plywood.yml says forge" };
  const files = forgeOfFiles(root);
  if (files) return files;
  const url = originUrl(repoRoot(root));
  const remote = url ? forgeOfRemote(url) : undefined;
  if (remote) return { kind: remote.kind, because: remote.because };
  return { error: "plywood.yml, the workflow files and the origin remote name no forge; pass --forge github, gitlab or forgejo, or set forge in plywood.yml" };
}

/** Why `kind`'s files cannot go in `root`: it has none here, and another forge has. */
export function otherForgeRefused(root: string, kind: ForgeKind): string | undefined {
  const written = writtenForges(root);
  if (written.length === 0 || written.some((w) => w.kind === kind)) return undefined;
  const files = written.map((w) => w.file).join(" and ");
  return `the forge is ${kind}, and this repository has ${files} for ${written.map((w) => w.kind).join(" and ")}. To move to ${kind}, remove the ${PRODUCT} files of the other forge first; else set forge in plywood.yml to the forge in use`;
}
