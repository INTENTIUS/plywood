/**
 * `approval: sealed` for an update before merge. chant decides that update at
 * the pull request's gate by the declaration's `identity.gates` entry for the
 * gate, read at base: with one, a signed approval alone counts. `plywood init`
 * writes the entry (src/init/render.ts `workspaceDeclaration`), and
 * `plywood ci` and `plywood config check` refuse `sealed` without it, since
 * the gate would then count any approval.
 */
import { readDeclarationText } from "@intentius/chant/components/product-hooks";
import { parseDeclaration } from "@intentius/chant/workspace/declaration";
import { applyWhenOf } from "./config/apply";
import { approvalOf } from "./config/approval";
import { error, type ConfigProblem, type RawConfig } from "./config/types";
import { PR_GATE, PRODUCT } from "./words";

/** The gate that takes a signed approval alone: the pull request's, for a sealed update before merge. */
export function sealedGateOf(doc: RawConfig): string | undefined {
  return applyWhenOf(doc) === "pull-request" && approvalOf(doc) === "sealed" ? PR_GATE : undefined;
}

/** Whether the declaration at `root` has a gate count signed approvals alone; undefined when chant cannot read it. */
function sealedAt(root: string, gate: string): boolean | undefined {
  const text = readDeclarationText(root);
  if (!text) return false;
  try {
    return parseDeclaration(text.text, text.file).identity?.gates[gate] !== undefined;
  } catch {
    return undefined;
  }
}

/**
 * The problem of a plywood.yml at `root` whose `approval` for an update
 * before merge is not the one the gate keeps: an error for `sealed` with no
 * entry, a warning for an entry that still seals another `approval`.
 */
export function sealedGateProblem(root: string, doc: RawConfig): ConfigProblem | undefined {
  if (applyWhenOf(doc) !== "pull-request") return undefined;
  const sealed = sealedAt(root, PR_GATE);
  if (sealed === undefined || sealed === (sealedGateOf(doc) !== undefined)) return undefined;
  const entry = `identity.gates.${PR_GATE}`;
  if (!sealed) {
    return error("approval", `is sealed with apply.when: pull-request, and chant.workspace.json has no ${entry}, the entry that makes the pull request's gate count signed approvals alone. Run '${PRODUCT} init' to write it (in a chant.workspace.jsonc, add "identity": { "gates": { "${PR_GATE}": {} } })`);
  }
  return { key: "approval", severity: "warning", message: `is ${approvalOf(doc)}, and ${entry} in chant.workspace.json has the pull request's gate count signed approvals alone; remove the entry to count the others` };
}
