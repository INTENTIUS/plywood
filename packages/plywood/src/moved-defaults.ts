/**
 * chant's defaults that moved for a setting a repository's plywood.yml leaves
 * out. `config check` prints them, and `init`, `ci` and `upgrade` print them
 * on stderr before they write a file the new value changes
 * (chant's `noticesBeforeWriting`). Their JSON object has the same lines in
 * `notices`, and each default's fields in `moved`.
 */
import { resolveProductWords } from "@intentius/chant/ci-product-words";
import { movedProductDefaults, noticesBeforeWriting, type MovedDefault } from "@intentius/chant/product/defaults";
import type { ForgeKind } from "./chant-product";
import type { PlywoodConfig } from "./config/index";
import type { RawConfig } from "./config/types";
import { sayUpTrust } from "./up-trust";
import { PRODUCT_WORDS } from "./words";

export type { MovedDefault };

/** The defaults that moved for `config`, each with the line that names the value now, the one before and the key that keeps it. */
export function movedDefaults(config: PlywoodConfig, forge?: ForgeKind): MovedDefault[] {
  return movedProductDefaults(vocabularyView(config), optionsFor(forge));
}

/** What a command says before its first write: the notices, and each default behind them. */
export interface SaidBeforeWriting {
  moved: MovedDefault[];
  notices: string[];
}

/** The notices, printed: the defaults that moved, then the trust the up jobs' tokens need (src/up-trust.ts). A config with no file before this run had no default to move, so `kept: false` leaves those out. */
export async function sayBeforeWriting(config: PlywoodConfig, at: { root: string; forge: ForgeKind; env: NodeJS.ProcessEnv; kept?: boolean }, err: (line: string) => void): Promise<SaidBeforeWriting> {
  const kept = at.kept !== false;
  const notices = kept ? noticesBeforeWriting(vocabularyView(config), optionsFor(at.forge)) : [];
  for (const line of notices) err(line);
  notices.push(...(await sayUpTrust(config, at.root, at.forge, at.env, err)));
  return { moved: kept ? movedDefaults(config, at.forge) : [], notices };
}

const optionsFor = (forge: ForgeKind | undefined): Parameters<typeof noticesBeforeWriting>[1] => ({ words: resolveProductWords(PRODUCT_WORDS), ...(forge ? { forge } : {}) });

/** plywood.yml in the vocabulary's spelling, which chant reads the settings a file leaves out by: `ephemeral` for the block's earlier name. */
function vocabularyView(config: PlywoodConfig): RawConfig {
  const { review_stacks, ...rest } = config.written ?? config.doc;
  return review_stacks === undefined ? rest : { ephemeral: review_stacks, ...rest };
}
