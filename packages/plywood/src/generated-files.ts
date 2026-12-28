/**
 * What plywood puts at the top of a file it generates: two lines for the
 * reader, the same in every file. A workflow has chant's marker line above
 * them, which chant and plywood read to know the file again, so that one
 * stays first.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GENERATED_MARKER } from "@intentius/chant/discovery/files";
import { PRODUCT } from "./words";

/** The two lines. `things` is what the file holds, and `command` writes it again. */
export function readerLines(comment: "#" | "//", things: "jobs" | "Ops" | "components" = "jobs", command: "ci" | "init" = "ci"): [string, string] {
  return [
    `${comment} This file is yours, generated from plywood.yml.`,
    `${comment} The next \`${PRODUCT} ${command}\` rewrites the generated ${things}, so change plywood.yml and keep ${things} of your own in a file beside this one.`,
  ];
}

/** The whole header of a workflow plywood writes itself, chant's marker first. */
export const workflowHeader = (): string[] => [`# ${GENERATED_MARKER}. Regenerate with: ${PRODUCT} ci`, ...readerLines("#")];

/** `yaml` under the header: below the marker line chant's generator wrote, else below plywood's own. */
export function withWorkflowHeader(yaml: string): string {
  const [first = "", ...rest] = yaml.split("\n");
  const lines = readerLines("#");
  if (!first.startsWith("#") || !(first.includes(GENERATED_MARKER) || first.includes(" --spec "))) return [...workflowHeader(), yaml].join("\n");
  if (rest[0] === lines[0] && rest[1] === lines[1]) return yaml;
  return [first, ...lines, ...rest].join("\n");
}

/** The files under `dir` chant's generator wrote for `specFile`: those whose first line names `--spec <specFile>`. */
export function generatedFor(dir: string, specFile: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => join(dir, f))
    .filter((p) => (readFileSync(p, "utf8").split("\n", 1)[0] ?? "").includes(`--spec ${specFile}`));
}

/** {@link generatedFor}, each file with the two lines under chant's marker. */
export function headedFor(dir: string, specFile: string): string[] {
  const files = generatedFor(dir, specFile);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const headed = withWorkflowHeader(text);
    if (headed !== text) writeFileSync(file, headed);
  }
  return files;
}
