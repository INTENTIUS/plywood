/**
 * The exit codes plywood leaves with. plywood owns no table: every code is
 * chant's (INTENTIUS/chant#4553), passed through unchanged.
 */
import { CHANT_EXIT } from "@intentius/chant/exit-codes";

export type ExitName = keyof typeof CHANT_EXIT;

export type ExitTable = Readonly<Record<ExitName, number>>;

/** chant's exit-code table. */
export const EXIT: ExitTable = CHANT_EXIT;

/** What each of chant's codes says about a plywood run. A name chant adds fails the build here until it has a line. */
const MEANINGS: Readonly<Record<ExitName, string>> = {
  done: "the command finished, or had nothing to do",
  failed: "something broke; usage and config errors too",
  drift: "a drift check found drift",
  waiting: "a gate, a review or an earlier wave waits for a person",
  moved: "the approved preview or saved plan no longer matches the update, so nothing applied",
  held: "another run or pull request holds a lock this change needs",
  superseded: "a newer push applies in its place",
  denied: "policy denied the preview and no override counts",
  declined: "a decision point got an answer the gate does not pass on",
  misplaced: "an update job ran where its spec does not allow it to run",
};

/** A line per code of chant's table, for the help. */
export function exitLines(): string[] {
  const names = Object.keys(EXIT) as ExitName[];
  const width = Math.max(...names.map((n) => n.length));
  return names.map((n) => `  ${EXIT[n]}  ${n.padEnd(width)}  ${MEANINGS[n]}`);
}
