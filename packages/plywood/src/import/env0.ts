/**
 * `plywood init --from env0`: env0's files in the repository.
 *
 *   env0.workflow.yml   a workflow's environments and their `needs`: each
 *                       environment whose name, or `templateName`, matches a
 *                       stack (its `project/stack`, stack or project name)
 *                       is that stack, and `needs` becomes waves.after
 *   env0.yml            custom flow hooks (`deploy.steps.<step>.before` and
 *                       `after`, `deploy.onSuccess`, the same under
 *                       `destroy`): listed as not carried, each by name
 *
 * chant reads both files (`@intentius/chant/product/import/env0`).
 * Templates, environment variables and approval policies live in env0
 * itself, so they are not here to read.
 */
import { ENV0_FLOW_FILES, ENV0_WORKFLOW_FILES, env0FilesOf, readEnv0 } from "@intentius/chant/product/import/env0";
import type { RawConfig } from "../config/types";
import type { Detected } from "../init/detect";
import { unreadFiles, type Importer, type Unsupported } from "./types";

/** The stack an env0 environment names, if exactly one matches. */
function stackFor(detected: Detected, names: readonly string[]): string | undefined {
  for (const n of names) {
    const hits = detected.stacks.filter((s) => s.key === n || s.stack === n || (detected.stacks.filter((x) => x.project === s.project).length === 1 && s.project === n));
    if (hits.length === 1) return hits[0]!.key;
  }
  return undefined;
}

export const importEnv0: Importer = (root, detected, named) => {
  const keys: RawConfig = {};
  const unsupported: Unsupported[] = [];
  const notes: string[] = [];
  const given = env0FilesOf(named);
  for (const f of [...(given.discovery ? [given.discovery] : []), ...given.other]) {
    unsupported.push({ file: f, setting: "(file)", why: `is neither the ${ENV0_WORKFLOW_FILES[0]} nor the ${ENV0_FLOW_FILES[0]} plywood reads` });
  }
  const read = readEnv0(root, {
    discovery: false,
    ...(named.length ? { workflow: given.workflow ?? (false as const), flows: given.flow ? [given.flow] : [] } : { flows: "root" as const }),
    resources: false,
  });
  unsupported.push(...unreadFiles(read.problems));

  if (read.workflow) {
    const { file, doc } = read.workflow;
    const stackOf = new Map<string, string>();
    for (const { names, workflow } of read.environments) {
      const { key: id, entry } = workflow!;
      const key = stackFor(detected, names);
      if (key) stackOf.set(id, key);
      else unsupported.push({ file, setting: `environments.${id}`, why: `names no stack of this repository (${names.join(", ")}); list it under stacks and waves.after by hand` });
      for (const k of Object.keys(entry).filter((x) => !["name", "templateName", "needs"].includes(x))) {
        unsupported.push({ file, setting: `environments.${id}.${k}`, why: "plywood has no setting for it" });
      }
    }
    const after: Record<string, string[]> = {};
    for (const { from, on } of read.needs) {
      const reader = stackOf.get(from);
      if (!reader) continue;
      const up = stackOf.get(on);
      if (up) (after[reader] ??= []).push(up);
      else unsupported.push({ file, setting: `environments.${from}.needs`, why: `${on} names no stack of this repository` });
    }
    if (Object.keys(after).length) keys.waves = { after };
    for (const k of Object.keys(doc).filter((x) => x !== "environments")) {
      unsupported.push({ file, setting: k, why: "plywood has no setting for it" });
    }
  }

  for (const { file, key } of read.hooks) {
    unsupported.push({ file, setting: key, why: "plywood runs no hook around chant's stages; put the commands in the job's image or the stack's program" });
  }
  for (const { file, doc } of read.flows) {
    for (const k of Object.keys(doc).filter((x) => !["version", "deploy", "destroy"].includes(x))) {
      unsupported.push({ file, setting: k, why: "plywood has no setting for it" });
    }
  }
  if (!read.files.length) notes.push(`no ${ENV0_WORKFLOW_FILES[0]} or ${ENV0_FLOW_FILES[0]} in the repository`);
  else notes.push("templates, variables and approval policies are env0 settings outside the repository; set stacks, gate and approval_rules in plywood.yml");
  return { source: "env0", files: read.files, keys, unsupported, notes };
};
