#!/usr/bin/env node
/**
 * plywood and terragucci pin the same chant. This compares the
 * `@intentius/chant` pin, and every chant lexicon pin both repositories have,
 * with terragucci's manifests:
 *
 *   node scripts/same-chant.mjs                 terragucci's main branch on GitHub
 *   node scripts/same-chant.mjs --peer <dir>    a terragucci checkout
 *
 * Exit 0: the pins match. 1: they differ. 2: a manifest could not be read.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const OWN_MANIFESTS = ["package.json", "packages/plywood/package.json"];
export const PEER_MANIFESTS = ["package.json", "packages/terragucci/package.json"];
export const PEER_MAIN = "https://raw.githubusercontent.com/INTENTIUS/terragucci/main/";

const CHANT = "@intentius/chant";
const isChant = (name) => name === CHANT || name.startsWith(`${CHANT}-lexicon-`);

/** Each chant package's pinned versions, and the manifests that name each version. */
export function chantPins(manifests) {
  const pins = new Map();
  for (const { path, json } of manifests) {
    for (const [name, version] of Object.entries({ ...json.dependencies, ...json.devDependencies })) {
      if (!isChant(name)) continue;
      if (!pins.has(name)) pins.set(name, new Map());
      const versions = pins.get(name);
      versions.set(version, [...(versions.get(version) ?? []), path]);
    }
  }
  return pins;
}

const said = (versions) => [...versions].map(([version, paths]) => `${version} (${paths.join(", ")})`).join(" and ");

/** The packages both sides pin, and one line for each way the two sides differ. */
export function comparePins(own, peer) {
  const ours = chantPins(own);
  const theirs = chantPins(peer);
  const problems = [];
  for (const [side, pins] of [["plywood", ours], ["terragucci", theirs]]) {
    if (!pins.has(CHANT)) problems.push(`${side} pins no ${CHANT}`);
  }
  const shared = [...ours.keys()].filter((name) => theirs.has(name)).sort();
  for (const name of shared) {
    const a = ours.get(name);
    const b = theirs.get(name);
    if (a.size === 1 && b.size === 1 && [...a.keys()][0] === [...b.keys()][0]) continue;
    problems.push(`${name}: plywood pins ${said(a)}, terragucci pins ${said(b)}`);
  }
  return { shared, problems };
}

async function manifestsAt(paths, read) {
  return Promise.all(
    paths.map(async (path) => {
      try {
        return { path, json: JSON.parse(await read(path)) };
      } catch (e) {
        throw new Error(`${path}: ${e.message}`);
      }
    }),
  );
}

const fromDir = (dir) => async (path) => readFileSync(join(dir, path), "utf8");

const fromMain = async (path) => {
  const url = new URL(path, PEER_MAIN);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.text();
};

export async function main(argv, { root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), out = console.log, err = console.error } = {}) {
  const usage = "node scripts/same-chant.mjs [--peer <terragucci checkout>]";
  if (argv.length !== 0 && !(argv.length === 2 && argv[0] === "--peer")) {
    err(`same-chant: ${usage}`);
    return 2;
  }
  const where = argv.length ? argv[1] : "terragucci's main branch";
  let own;
  let peer;
  try {
    own = await manifestsAt(OWN_MANIFESTS, fromDir(root));
    peer = await manifestsAt(PEER_MANIFESTS, argv.length ? fromDir(resolve(argv[1])) : fromMain);
  } catch (e) {
    err(`same-chant: could not read a manifest: ${e.message}`);
    return 2;
  }
  const { shared, problems } = comparePins(own, peer);
  if (problems.length) {
    for (const p of problems) err(`same-chant: ${p}`);
    return 1;
  }
  out(`same-chant: ${shared.length} chant pins match ${where}: ${shared.join(", ")}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
