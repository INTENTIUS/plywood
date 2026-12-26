/**
 * The one JSON object a command prints under `--json`: chant's envelope
 * (`@intentius/chant/product/envelope`) in plywood's spelling, which is
 * `command`, `ok` and `exitCode` with the command's own fields beside them.
 */
import { envelope, type EnvelopeNames } from "@intentius/chant/product/envelope";

const NAMES: EnvelopeNames = { schema: false, status: false, exit: "exitCode", ok: true, results: "flat" };

/** `command`'s object as one line. `code` is its exit code and `fields` what it reports. */
export const jsonLine = (command: string, code: number, fields: object = {}): string => JSON.stringify(envelope(command, code, fields, { names: NAMES }));
