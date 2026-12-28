/**
 * `plywood config check`: reads the nearest plywood.yml (or `--config`),
 * prints each problem, and for a clean config the settings in force: the
 * engine plywood.yml names, when an update runs, the gate, the approval mode,
 * and when locks are taken at which grain, and whether the next `plywood ci`
 * changes how the repository delivers (src/delivery.ts), and one line for
 * each default that moved for a setting the file leaves out. `--json` prints
 * the chant settings plywood would hand chant as well.
 */
import { dirname } from "node:path";
import { resolveProductWords } from "@intentius/chant/ci-product-words";
import { movedProductDefaults } from "@intentius/chant/product/defaults";
import { toChantSettings } from "./chant-config";
import { applyWhenOf } from "./config/apply";
import { deliveryChange } from "./delivery";
import { approvalOf, gateOf } from "./config/approval";
import { engineOf } from "./config/engine";
import { checkConfig, ConfigError, findConfig, loadConfig, type PlywoodConfig } from "./config/index";
import { LATER_KEYS } from "./config/later";
import { LOCK_GRAIN_OF, CI_LOCKS_OF, lockGrainFor, locksOf, previewLocksRefused } from "./config/locks";
import { LOCK_GRAIN_WORDS } from "./words";
import { chantPolicyOf, policyPacksOf } from "./config/policy";
import { isObject, type RawConfig } from "./config/types";
import { pickForge } from "./forge";
import { detectForge, repoRoot } from "./init/detect";
import type { ForgeKind } from "./chant-product";
import { crossEnvironmentReads, sharedIdentities, sharedRunner } from "./sharing";
import type { StackEdge } from "./stack-order";
import { PRODUCT, PRODUCT_WORDS } from "./words";

export interface ConfigCheckResult {
  ok: boolean;
  /** The text lines to print; problems go to stderr when not ok. */
  lines: string[];
  envelope: Record<string, unknown>;
}

/** Runs the check from `cwd`, or on `file` when given. `reads` are the stacks that read one another (src/sharing.ts `checkoutReads`). */
export function configCheck(cwd: string, file?: string, reads: readonly StackEdge[] = []): ConfigCheckResult {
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
  const problems = [...checkConfig(config), ...(refused ? [refused] : [])];
  const errors = problems.filter((p) => p.severity === "error");
  if (!errors.length) problems.push(...sharedIdentities(config.doc), ...sharedRunner(config.doc, forge), ...crossEnvironmentReads(config.doc, reads));
  const lines = problems.map((p) => `${path}: ${p.key} ${p.message}${p.severity === "warning" ? " (warning)" : ""}`);
  if (errors.length) return { ok: false, lines, envelope: { file: path, problems } };

  const doc = config.doc;
  const engine = engineOf(doc);
  const locks = locksOf(doc);
  const later = Object.keys(doc).filter((k) => k in LATER_KEYS);
  const settings = {
    engine: engine?.engine ?? null,
    applyWhen: applyWhenOf(doc),
    gate: gateOf(doc),
    approval: approvalOf(doc),
    locksWhen: locks.when,
    lockGrain: lockGrainFor(doc, engine?.engine),
  };
  // plywood#192: the workflows `plywood ci` writes next would deliver otherwise than the committed ones.
  const change = deliveryChange(dirname(path), doc);
  // chant's defaults that moved for a setting this file leaves out.
  const moved = movedProductDefaults(vocabularyView(config), { words: resolveProductWords(PRODUCT_WORDS), ...(forge ? { forge } : {}) });
  lines.push(
    `${path}: ok`,
    `  engine       ${engine ? `${engine.engine} (${engine.because})` : "not set here; chant reads PULUMI_BACKEND_URL, then Pulumi.yaml"}`,
    `  apply.when   ${settings.applyWhen}${whyWhen(doc)}`,
    `  gate         ${settings.gate}`,
    `  approval     ${settings.approval}`,
    `  locks.when   ${locks.when} (ci.locks ${CI_LOCKS_OF[locks.when]})`,
    `  locks.grain  ${locks.grain ? `${locks.grain} (ci.lockGrain ${LOCK_GRAIN_OF[locks.grain]})` : LOCK_GRAIN_WORDS.perEngine(engine?.engine)}`,
    `  policy       ${policyLine(doc)}`,
    ...(later.length ? [`  read as written, not yet passed to chant: ${later.join(", ")}`] : []),
    ...(change ? [`the next '${PRODUCT} ci' changes how this repository delivers`, ...change.lines] : []),
    ...moved.map((m) => m.notice),
  );
  return { ok: true, lines, envelope: { file: path, problems, settings, ...(change ? { delivery: change } : {}), ...(moved.length ? { moved } : {}), chant: toChantSettings(config) } };
}

/** plywood.yml in the vocabulary's spelling, which chant reads the settings a file leaves out by: `ephemeral` for the block's earlier name. */
function vocabularyView(config: PlywoodConfig): RawConfig {
  const { review_stacks, ...rest } = config.written ?? config.doc;
  return review_stacks === undefined ? rest : { ephemeral: review_stacks, ...rest };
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
