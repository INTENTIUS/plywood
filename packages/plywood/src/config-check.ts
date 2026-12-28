/**
 * `plywood config check`: reads the nearest plywood.yml (or `--config`),
 * prints each problem, and for a clean config the settings in force: the
 * engine plywood.yml names, when an update runs, the gate, the approval mode,
 * and when locks are taken at which grain, and whether the next `plywood ci`
 * changes how the repository delivers (src/delivery.ts), and one line for
 * each default that moved for a setting the file leaves out. `--json` prints
 * the chant settings plywood would hand chant as well. The command adds the
 * trust the up identities need ({@link withUpTrust}).
 */
import { dirname } from "node:path";
import { toChantSettings } from "./chant-config";
import { applyWhenOf } from "./config/apply";
import { deliveryChange } from "./delivery";
import { movedDefaults } from "./moved-defaults";
import { sealedGateProblem } from "./sealed-gate";
import { approvalOf, gateOf } from "./config/approval";
import { engineOf } from "./config/engine";
import { checkConfig, ConfigError, findConfig, loadConfig, type PlywoodConfig } from "./config/index";
import { LATER_KEYS } from "./config/later";
import { LOCK_GRAIN_OF, CI_LOCKS_OF, lockGrainFor, locksOf, previewLocksRefused } from "./config/locks";
import { LOCK_GRAIN_WORDS } from "./words";
import { reviewExposure } from "./config/review-stacks";
import { chantPolicyOf, policyPacksOf } from "./config/policy";
import { isObject, type RawConfig } from "./config/types";
import { pickForge } from "./forge";
import { detectForge, repoRoot } from "./init/detect";
import { committedWorkflow } from "./init/workflow";
import { requiredLine, requiredStatus, rootMember, ruleChange } from "./required-check";
import type { ForgeKind } from "./chant-product";
import { listedRuntimeStacks } from "./runtime-stacks";
import { crossEnvironmentReads, sharedIdentities, sharedRunner } from "./sharing";
import type { StackEdge } from "./stack-order";
import { upTrustNotice } from "./up-trust";
import { PRODUCT } from "./words";

export interface ConfigCheckResult {
  ok: boolean;
  /** The text lines to print; problems go to stderr when not ok. */
  lines: string[];
  envelope: Record<string, unknown>;
}

/** Runs the check from `cwd`, or on `file` when given. `reads` are the stacks that read one another (src/sharing.ts `checkoutReads`); without them the waves are not checked against `apply.runtime.stacks`. */
export function configCheck(cwd: string, file?: string, reads?: readonly StackEdge[]): ConfigCheckResult {
  const path = file ?? findConfig(cwd);
  if (!path) {
    const message = `no plywood.yml in ${cwd} or above it up to the repository root; run '${PRODUCT} init', or give the file's path`;
    return { ok: false, lines: [message], envelope: { error: message } };
  }
  let config: PlywoodConfig;
  try {
    config = loadConfig(path);
  } catch (e) {
    const message = e instanceof ConfigError ? e.message : `${path}: ${(e as Error).message}`;
    return { ok: false, lines: [message], envelope: { file: path, error: message } };
  }
  const forge = forgeOf(config.doc, dirname(path));
  const refused = previewLocksRefused(config.doc, forge);
  const unsealed = sealedGateProblem(dirname(path), config.doc);
  const problems = [...checkConfig(config), ...(refused ? [refused] : []), ...(unsealed ? [unsealed] : [])];
  // The waves are only worked out for a config whose keys read well, and with the stacks' reads, which cut them.
  if (reads && !problems.some((p) => p.severity === "error")) problems.push(...listedRuntimeStacks(config.doc, reads));
  const errors = problems.filter((p) => p.severity === "error");
  if (!errors.length) problems.push(...sharedIdentities(config.doc), ...sharedRunner(config.doc, forge), ...crossEnvironmentReads(config.doc, reads ?? []));
  const lines = problems.map((p) => `${path}: ${p.key} ${p.message}${p.severity === "warning" ? " (warning)" : ""}`);
  if (errors.length) return { ok: false, lines, envelope: { file: path, problems } };

  const doc = config.doc;
  const engine = engineOf(doc);
  const locks = locksOf(doc);
  const member = rootMember(dirname(path));
  const later = Object.keys(doc).filter((k) => k in LATER_KEYS);
  const settings = {
    engine: engine?.engine ?? null,
    applyWhen: applyWhenOf(doc),
    gate: gateOf(doc),
    approval: approvalOf(doc),
    requiredStatus: requiredStatus(doc, member),
    locksWhen: locks.when,
    lockGrain: lockGrainFor(doc, engine?.engine),
  };
  // plywood#192: the workflows `plywood ci` writes next would deliver otherwise than the committed ones.
  const change = deliveryChange(dirname(path), doc);
  const rule = forge === undefined ? undefined : ruleChange(committedWorkflow(dirname(path), forge), doc, member);
  const exposed = forge === undefined ? undefined : reviewExposure(doc, forge);
  // chant's defaults that moved for a setting this file leaves out.
  const moved = movedDefaults(config, forge);
  lines.push(
    `${path}: ok`,
    `  engine       ${engine ? `${engine.engine} (${engine.because})` : "not set here; chant reads PULUMI_BACKEND_URL, then Pulumi.yaml"}`,
    `  apply.when   ${settings.applyWhen}${whyWhen(doc)}`,
    `  gate         ${settings.gate}`,
    `  approval     ${settings.approval}`,
    requiredLine(doc, member),
    `  locks.when   ${locks.when} (ci.locks ${CI_LOCKS_OF[locks.when]})`,
    `  locks.grain  ${locks.grain ? `${locks.grain} (ci.lockGrain ${LOCK_GRAIN_OF[locks.grain]})` : LOCK_GRAIN_WORDS.perEngine(engine?.engine)}`,
    `  policy       ${policyLine(doc)}`,
    ...(later.length ? [`  read as written, not yet passed to chant: ${later.join(", ")}`] : []),
    ...(change ? [`the next '${PRODUCT} ci' changes how this repository delivers`, ...change.lines] : []),
    ...(rule ? [rule] : []),
    ...(exposed ? [exposed] : []),
    ...moved.map((m) => m.notice),
  );
  return { ok: true, lines, envelope: { file: path, problems, settings, ...(change ? { delivery: change } : {}), ...(moved.length ? { moved } : {}), chant: toChantSettings(config) } };
}

/** {@link configCheck}'s result with chant's notice of the up identities' trust, until `identity.up_trust` confirms it (src/up-trust.ts). */
export async function withUpTrust(r: ConfigCheckResult, env: NodeJS.ProcessEnv): Promise<ConfigCheckResult> {
  const file = r.envelope.file;
  if (!r.ok || typeof file !== "string") return r;
  const config = loadConfig(file);
  const notice = await upTrustNotice(config, dirname(file), forgeOf(config.doc, dirname(file)), env);
  return notice ? { ...r, lines: [...r.lines, notice.text], envelope: { ...r.envelope, notices: [notice.text] } } : r;
}

/** Why `apply.when` has its value where plywood.yml leaves it out. */
function whyWhen(doc: RawConfig): string {
  if (isObject(doc.apply) && doc.apply.when !== undefined) return "";
  return doc.promotion === undefined ? " (the default without promotion)" : " (the default with promotion)";
}

/** The forge `plywood ci` picks, else the one the repository's own CI files name. */
function forgeOf(doc: RawConfig, dir: string): ForgeKind | undefined {
  const picked = pickForge(dir, doc);
  return "error" in picked ? detectForge(repoRoot(dir))?.kind : picked.kind;
}

/** What plywood.yml's policy key switches on, for the settings line. */
function policyLine(doc: RawConfig): string {
  const rego = chantPolicyOf(doc);
  const packs = policyPacksOf(doc);
  const src = rego?.source;
  const regoDir = src ? `${src.path ?? "policy"} of ${src.repo}@${src.ref}` : (rego?.path ?? "policy");
  const hasRego = rego !== undefined && (src !== undefined || rego.path !== undefined || rego.command !== undefined || rego.engine !== undefined || rego.namespace !== undefined);
  const parts = [
    ...(hasRego ? [`Rego in ${regoDir} (${rego!.engine ?? "conftest"}), read at ${src ? "the ref the base names" : "base"}`] : []),
    ...(packs.length ? [`CrossGuard ${packs.map((p) => p.dir).join(", ")}${src ? ` from ${src.repo}@${src.ref}` : ""} in each preview${rego?.packs ? ", read at base (ci.policy.packs)" : ""}`] : []),
  ];
  return parts.length ? parts.join("; ") : "none";
}
