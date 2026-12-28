/**
 * chant's defaults that moved for a setting a repository's plywood.yml leaves
 * out. `config check` prints them, and `init`, `ci` and `upgrade` print them
 * on stderr before they write a file the new value changes. This is the one
 * call to chant's `movedProductDefaults`.
 */
import { resolveProductWords } from "@intentius/chant/ci-product-words";
import { movedProductDefaults, type MovedDefault } from "@intentius/chant/product/defaults";
import type { ForgeKind } from "./chant-product";
import type { PlywoodConfig } from "./config/index";
import type { RawConfig } from "./config/types";
import { PRODUCT_WORDS } from "./words";

export type { MovedDefault };

/** The defaults that moved for `config`, each with the line that names the value now, the one before and the key that keeps it. */
export function movedDefaults(config: PlywoodConfig, forge?: ForgeKind): MovedDefault[] {
  return movedProductDefaults(vocabularyView(config), { words: resolveProductWords(PRODUCT_WORDS), ...(forge ? { forge } : {}) });
}

/** {@link movedDefaults}, printed. */
export function sayMovedDefaults(config: PlywoodConfig, forge: ForgeKind | undefined, err: (line: string) => void): MovedDefault[] {
  const moved = movedDefaults(config, forge);
  for (const m of moved) err(m.notice);
  return moved;
}

/** plywood.yml in the vocabulary's spelling, which chant reads the settings a file leaves out by: `ephemeral` for the block's earlier name. */
function vocabularyView(config: PlywoodConfig): RawConfig {
  const { review_stacks, ...rest } = config.written ?? config.doc;
  return review_stacks === undefined ? rest : { ephemeral: review_stacks, ...rest };
}
