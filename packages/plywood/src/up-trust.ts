/**
 * The trust each cloud needs for the up jobs, said until plywood.yml carries
 * `identity.up_trust: separate`. An up job presents a token of its own
 * (chant's `applyStage`), so the up identity's trust has to ask for that
 * token once. `init`, `ci` and `upgrade` print chant's notice on stderr
 * before they write, `config check` prints it, and `forge check` fails until
 * the key is set. The contract is the one `forge check` reads
 * (src/identities.ts), over each environment of `promotion`.
 */
import { APPLY_TRUST_CONFIRMED, applyTrustNotice, type ApplyTrustNotice, type ForgeCheckContract } from "@intentius/chant/forge-check";
import type { ForgeKind } from "./chant-product";
import type { PlywoodConfig } from "./config/index";
import { planEnvironment, promotionOf } from "./config/promotion";
import { isObject, type RawConfig } from "./config/types";

/** chant's `identity.applyTrust`, as plywood.yml spells it. */
export const UP_TRUST_KEY = "identity.up_trust";

/** What plywood.yml says of the new trust, or null when it says nothing. */
export function upTrustOf(doc: RawConfig): string | null {
  const v = isObject(doc.identity) ? doc.identity.up_trust : undefined;
  return typeof v === "string" ? v : null;
}

/** chant's notice for plywood.yml at `root`, or undefined when no up job takes a cloud identity or starts a machine with a secret, or the config confirmed the trust. Each contract names every start secret. */
export async function upTrustNotice(config: PlywoodConfig, root: string, forge: ForgeKind | undefined, env: NodeJS.ProcessEnv): Promise<ApplyTrustNotice | undefined> {
  const { doc } = config;
  if (upTrustOf(doc) === APPLY_TRUST_CONFIRMED) return undefined;
  const { trustContract } = await import("./identities");
  const contracts = (await Promise.all((promotionOf(doc) ?? [planEnvironment(doc)]).map((e) => trustContract(config, root, e, forge, env)))).filter((c): c is ForgeCheckContract => c !== undefined);
  if (contracts.length === 0) return undefined;
  const seen = new Set<string>();
  const jobs = contracts.flatMap((c) => c.jobs).filter((j) => !seen.has(JSON.stringify(j)) && seen.add(JSON.stringify(j)));
  return applyTrustNotice({ ...contracts[0]!, jobs }, { applyTrust: upTrustOf(doc), key: UP_TRUST_KEY });
}

/** {@link upTrustNotice}'s text, printed, as the list of notices a command's JSON object carries. */
export async function sayUpTrust(config: PlywoodConfig, root: string, forge: ForgeKind | undefined, env: NodeJS.ProcessEnv, err: (line: string) => void): Promise<string[]> {
  const notice = await upTrustNotice(config, root, forge, env);
  if (!notice) return [];
  err(notice.text);
  return [notice.text];
}
