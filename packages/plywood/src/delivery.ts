/**
 * Whether the workflows a repository has committed deliver as its plywood.yml
 * now asks (plywood#192): updates on merge, or updates from a release.
 * `apply.when` defaults to `release` under `promotion`, so a repository that
 * leaves it out may have workflows that update on merge until `plywood ci`
 * writes them again. `plywood ci`, `plywood init` and `plywood config check`
 * print the lines here, which name the key that keeps the committed mode.
 *
 * The committed mode is read from `.chant/pipeline.ts`, else from a waves
 * workflow, which updates every stack on merge. A repository with neither
 * has none, so nothing changes for it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { foldPipelineSource } from "@intentius/chant/pipeline";
import { applyWhenOf } from "./config/apply";
import { promotionOf } from "./config/promotion";
import { isObject, type RawConfig } from "./config/types";
import { generatedFor } from "./generated-files";
import { WAVES_OUTPUT_DIR } from "./waves-workflow";
import { OP_NAME, PRODUCT } from "./words";

/** The page that says how an existing repository moves to releases. */
export const MOVE_GUIDE = "https://intentius.io/plywood/guides/deliver-by-release/#move-an-existing-repository-to-releases";

export interface DeliveryChange {
  from: "merge" | "release";
  to: "merge" | "release";
  /** The lines to print, the first one naming the change. */
  lines: string[];
}

/** How the committed workflows deliver, and the stacks a merge updates there. */
function committed(root: string): { when: "merge" | "release"; updates: string } | undefined {
  const file = join(root, ".chant", "pipeline.ts");
  if (existsSync(file)) {
    const fold = foldPipelineSource(readFileSync(file, "utf8"));
    if (!("spec" in fold)) return undefined;
    return { when: fold.spec.promote?.first === true ? "release" : "merge", updates: fold.spec.stages[0]!.name };
  }
  const waves = Object.values(WAVES_OUTPUT_DIR).some((dir) => generatedFor(join(root, dir), `.chant/op-waves/${OP_NAME}.spec.json`).length > 0);
  return waves ? { when: "merge", updates: "the stacks" } : undefined;
}

/** The change the next workflows make to how `root` delivers, or undefined when they keep it. An update before merge is its own workflow and no part of this. */
export function deliveryChange(root: string, doc: RawConfig): DeliveryChange | undefined {
  const to = applyWhenOf(doc);
  const now = committed(root);
  if (!now || to === "pull-request" || now.when === to) return undefined;
  const first = promotionOf(doc)?.[0];
  const unset = !isObject(doc.apply) || doc.apply.when === undefined;
  if (to === "release") {
    return {
      from: now.when,
      to,
      lines: [
        `delivery changes from merge to release: the committed workflows update ${now.updates} on merge, and plywood.yml now updates each environment from a release`,
        `  a merge then cuts a release and updates nothing, and '${PRODUCT} promote --to ${first} --release <version>' updates ${first}`,
        `  ${unset ? "apply.when is not set, and with promotion it is release; to" : "to"} keep updates on merge, set apply: { when: merge } in plywood.yml`,
        `  let the running waves finish before you merge the new workflows: ${MOVE_GUIDE}`,
      ],
    };
  }
  return {
    from: now.when,
    to,
    lines: [
      `delivery changes from release to merge: the committed workflows update each environment from a release, and plywood.yml now updates ${first ?? "the stacks"} on merge`,
      `  to keep updates from a release, ${first === undefined ? "list the environments in order under promotion" : "set apply: { when: release }"} in plywood.yml`,
    ],
  };
}
