/**
 * `.chant/trust.json` for plywood.yml's `evidence` key, as `plywood init`
 * writes it. chant reads the file at base; plywood only fills in what
 * plywood.yml and the repository say:
 *
 *   keyless   with `evidence.identity: oidc`, the waves workflow's identity on
 *             the default branch, from chant's `ciRunnerIdentity` and
 *             `withRunnerIdentity` (chant#4869), its principal in roles.runner
 *   local     with `evidence.local: true`, the check hooks by name under
 *             `local.checks` (chant#4868); absent, no check takes local evidence
 *
 * chant plans the file and the ref gate's pieces beside it (the `refs` rule
 * for the default branch, the `pre-push` hook and the runner key hint) with
 * `trustPlan` in `@intentius/chant/product/trust-plan`. A file already there
 * is merged into: an identity or a local check it has is kept as it is.
 * plywood names the rule's checks ({@link refGateChecks}) and words the notes
 * ({@link trustTodo}). Without `evidence` init writes no trust file.
 */
import type { RefGateInitCheck } from "@intentius/chant/ref-gate-init";
import type { TrustNote, TrustPlanInput } from "@intentius/chant/product/trust-plan";
import { TRUST_CONFIG_PATH } from "@intentius/chant/workspace/trust/policy";
import { memberEvidenceCheck, type PipelineEvidence } from "@intentius/chant/ci-evidence-jobs";
import type { ForgeKind } from "../chant-product";
import { WAVES_OUTPUT_DIR } from "../waves-workflow";
import { OP_NAME, PRODUCT } from "../words";

export const TRUST_FILE = TRUST_CONFIG_PATH;

/** The command that produces each check the ref gate names, as its refusal prints it. */
export const CHECK_COMMAND = `${PRODUCT} check`;
export const PREVIEW_COMMAND = `/${PRODUCT} preview on the pull request`;

/**
 * The checks the ref gate's rule for the default branch needs evidence for:
 * the check hooks, then `plan` and `policy` as the pull request's note job
 * signs them: `plan:<member>` and `policy:<member>` for the workspace member
 * at the repository's root (`memberEvidenceCheck`, chant#4964). A check
 * local evidence stands in for has no runner evidence after CI skips it, so
 * with `local` the rule names no hook.
 */
export function refGateChecks(hooks: readonly string[], local: boolean, member?: string): RefGateInitCheck[] {
  return [
    ...(local ? [] : hooks).map((check) => ({ check, command: CHECK_COMMAND })),
    { check: memberEvidenceCheck("plan", member), command: PREVIEW_COMMAND },
    { check: memberEvidenceCheck("policy", member), command: PREVIEW_COMMAND },
  ];
}

export interface TrustInput {
  forge: ForgeKind;
  /** `owner/repo`, or a GitLab project path, from the origin remote. */
  repository?: string;
  /** A self-hosted forge's base URL. */
  server?: string;
  /** The default branch, which the waves run on. */
  branch: string;
  evidence: { chant: PipelineEvidence; local: boolean };
  /** The check hooks by name, as `chant ci check` signs them. */
  hooks: string[];
  /** The workspace member at the repository's root, whose pull request pipeline signs `plan:<member>` and `policy:<member>`. */
  member?: string;
}

/** The workflow file the waves' signing jobs run in, as the forge's certificate names it. */
export function signingWorkflow(forge: ForgeKind): string {
  return forge === "gitlab" ? ".gitlab-ci.yml" : `${WAVES_OUTPUT_DIR[forge]}/${OP_NAME}.yml`;
}

/**
 * chant's trust plan input for plywood: the waves workflow signs, the gate's
 * rule goes in after the identity and the local checks, and the trust file is
 * still planned when the gate cannot be.
 */
export function trustPlanInput(input: TrustInput): TrustPlanInput {
  const { evidence, member, ...rest } = input;
  return {
    ...rest,
    workflow: signingWorkflow(input.forge),
    workflowName: "waves",
    config: "plywood.yml",
    evidence: evidence.chant,
    local: evidence.local,
    checks: refGateChecks(input.hooks, evidence.local, member),
    chant: "npx chant",
    gate: "last",
    withoutGate: "trust-file",
    reformat: true,
  };
}

/** chant's notes as init's list for the person. The one that says local evidence has no hook to stand in for is left out. */
export function trustTodo(notes: readonly TrustNote[]): string[] {
  return notes.filter((n) => n.kind !== "no-hooks").map((n) => (n.kind === "gate" ? n.text : n.text[0]!.toUpperCase() + n.text.slice(1)));
}
