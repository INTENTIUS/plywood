/**
 * The one JSON object a command prints under `--json`: chant's envelope
 * (`@intentius/chant/product/envelope`), the shape every CI product on chant
 * prints. `results` holds the command's own fields, or null when it could
 * not run and says only why, in `error`.
 *
 * plywood printed those fields beside `command`, `ok` and `exitCode` before
 * it had `results`. They stay there too, so a script that reads them there
 * still works. A command that had a `status` or a `results` of its own there
 * keeps it: `ci`, the stack operations, `control put`, `retire` and
 * `dispatch` a `status`, and `control import` its list of `results`.
 *
 * `status` is otherwise chant's name for the exit code. A command that
 * worked writes none, since the contract leaves the word for 0 open
 * (`json.status of 0`); `ok` and `exitCode` say it.
 */
import { envelope, type EnvelopeNames } from "@intentius/chant/product/envelope";
import { EXIT } from "./exit-codes";

const NAMES: EnvelopeNames = { schema: true, status: "done", exit: "exitCode", ok: true, results: "nested" };

/** The envelope's fields a command may have had for itself. */
const OWN = new Set(["status", "results"]);

/** `command`'s object. `code` is its exit code and `fields` what it reports, with `error` when it failed. */
export function jsonObject(command: string, code: number, fields: object = {}): Record<string, unknown> {
  const { error, ...results } = fields as { error?: string } & Record<string, unknown>;
  const ran = error === undefined || Object.keys(results).length > 0;
  const { status, ...rest } = envelope(command, code, ran ? results : null, { names: NAMES, ...(error !== undefined ? { error } : {}) });
  const taken = Object.keys(results).filter((k) => k in rest && !OWN.has(k));
  if (taken.length > 0) throw new Error(`${command}'s result holds ${taken.join(", ")}, which the envelope sets itself`);
  return { ...rest, ...(status !== undefined && code !== EXIT.done ? { status } : {}), ...results };
}

/** {@link jsonObject} as one line. */
export const jsonLine = (command: string, code: number, fields: object = {}): string => JSON.stringify(jsonObject(command, code, fields));
