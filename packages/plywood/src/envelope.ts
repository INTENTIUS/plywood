/**
 * The one JSON object a command prints under `--json`: chant's envelope
 * (`@intentius/chant/product/envelope`), the shape every CI product on chant
 * prints. `results` holds the command's own fields, or null when it could
 * not run and says only why, in `error`.
 *
 * plywood printed those fields beside `command`, `ok` and `exitCode` before
 * it had `results`. They stay there too (`results: "both"`), so a script that
 * reads them there still works. A command that has a `status` or a `results`
 * of its own there keeps it, and the envelope's goes under `run`: `ci`, the
 * stack operations, `control put`, `retire` and `dispatch` have a `status`,
 * and `control import` its list of `results`.
 */
import { envelope, PRODUCT_ENVELOPE_NAMES, type EnvelopeNames } from "@intentius/chant/product/envelope";

const NAMES: EnvelopeNames = { ...PRODUCT_ENVELOPE_NAMES, results: "both" };

/** `command`'s object. `code` is its exit code and `fields` what it reports, with `error` when it failed. */
export function jsonObject(command: string, code: number, fields: object = {}): Record<string, unknown> {
  const { error, ...results } = fields as { error?: string } & Record<string, unknown>;
  const ran = error === undefined || Object.keys(results).length > 0;
  return envelope(command, code, ran ? results : null, { names: NAMES, ...(error !== undefined ? { error } : {}) });
}

/** {@link jsonObject} as one line. */
export const jsonLine = (command: string, code: number, fields: object = {}): string => JSON.stringify(jsonObject(command, code, fields));
