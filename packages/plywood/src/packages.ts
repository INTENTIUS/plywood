/**
 * The packages this repository publishes and uses (plywood#32).
 *
 *   plywood release publish <release> [--yes]
 *       chant's publish. With `packages.publish` set, a publish that sent
 *       the release then records it for each package on chant/lifecycle and
 *       writes the release catalog, signing each version when
 *       `packages.attest` is set. Run again, it does only what is left.
 *   plywood packages [--registry <url>]
 *   plywood packages deprecate|yank <package> <version> --reason <text> [--use <version>]
 *   plywood packages restore <package> <version>
 *   plywood packages consumers [--check]
 *       the versions this repository's projects pin, written to
 *       {@link CONSUMERS_FILE}; --check fails when the file is behind
 *
 * The ledger, the catalog and its site are chant's
 * (`@intentius/chant/lifecycle/release-catalog-write`). plywood says which
 * packages there are and what Pulumi knows of each.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { actorOf } from "@intentius/chant/actor";
import { pushLifecycleRebasing } from "@intentius/chant/lifecycle/git";
import { parseReleaseCatalog, type CatalogVersion } from "@intentius/chant/lifecycle/release-catalog";
import { readComponentLedger, setComponentStatus, writeReleaseCatalog, type CatalogStore, type WriteReleaseCatalogResult } from "@intentius/chant/lifecycle/release-catalog-write";
import { appendReleaseRecord, resolveCiRun } from "@intentius/chant/lifecycle/release-ledger";
import { preparePublish } from "@intentius/chant/lifecycle/release-publish";
import { parseReportUrl, reportGet, reportPut } from "@intentius/chant/pr-report-url";
import { parseTemplateSpec } from "@intentius/chant/template-request";
import type { DsseEnvelope } from "@intentius/chant/workspace/trust/dsse";
import { packageConsumers } from "@intentius/chant-lexicon-pulumi/pin";
import { checkConfig, findConfig, loadConfig, type RawConfig } from "./config/index";
import { packagesOf, type PackagesSettings } from "./config/packages";
import { jsonLine } from "./envelope";
import type { ExitTable } from "./exit-codes";
import { findPulumiProjects } from "./init/detect";
import { ENGINE, packageNames, readCatalog, signerOf, signRelease } from "./package-trust";
import { positionals, takeFlag, usage, withChant, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS } from "./words";

/** The ledger directory the package releases are recorded in. */
export const PACKAGES_ENV = "packages";
/** The file `packages consumers` writes, which the publisher reads. */
export const CONSUMERS_FILE = ".chant/packages.json";
/** The file beside a package's code that makes its versions templates. */
export const TEMPLATE_FILE = "template.yml";

/** The checked plywood.yml above `cwd`, or the exit code of what is wrong with it. */
export function readConfig(table: ExitTable, io: StageIo): { root: string; doc: RawConfig } | number {
  const path = findConfig(io.cwd);
  if (!path) return usage(`no plywood.yml in ${io.cwd} or above it; run '${PRODUCT} init' first`, table, io);
  const config = loadConfig(path);
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  for (const p of errors) io.err(`${path}: ${p.key} ${p.message}`);
  return errors.length ? table.failed : { root: dirname(path), doc: config.doc };
}

/** Prints a command's failure and gives chant's `failed`. */
export function failed(command: string, e: unknown, json: boolean, table: ExitTable, io: StageIo): number {
  const message = e instanceof Error ? e.message : String(e);
  if (json) io.out(jsonLine(command, table.failed, { error: message }));
  io.err(`${PRODUCT} ${command}: ${message}`);
  return table.failed;
}

function storeAt(url: string): CatalogStore {
  const target = parseReportUrl(url, "packages.publish");
  if ("error" in target) throw new Error(target.error);
  const get = reportGet(target);
  const put = reportPut(target);
  return { put: (key, body, type) => put(key, body, type), read: async (key) => {
    const body = await get(key);
    return body === null ? {} : { body };
  } };
}

/** Write the catalog of the packages from the ledger to `packages.publish`. */
export async function writeCatalog(root: string, settings: PackagesSettings, env: NodeJS.ProcessEnv, fetchFn?: typeof fetch): Promise<WriteReleaseCatalogResult> {
  const store = storeAt(settings.publish!);
  const signed = new Set<string>();
  const key = (component: string, version: string | null): string => `${component}\0${version ?? ""}`;
  const held = (await store.read("catalog/index.json")).body;
  if (held) {
    for (const c of parseReleaseCatalog(held).components) for (const v of c.versions) if (v.fields[ENGINE]?.attestation) signed.add(key(c.name, v.version));
  }
  const byName = new Map(settings.list.map((p) => [p.name, p]));
  let sign: ReturnType<typeof signerOf> | undefined;
  return writeReleaseCatalog({
    repo: root,
    env: PACKAGES_ENV,
    store,
    engine: ENGINE,
    components: settings.list.map((p) => ({ name: p.name, path: p.path })),
    title: "Packages",
    componentFields: (c) => {
      const p = byName.get(c.name)!;
      return { ...(p.source ? { address: p.source } : {}), names: packageNames(p) };
    },
    async describe(dir, c, v) {
      const p = byName.get(c.name)!;
      const file = join(dir, TEMPLATE_FILE);
      const notes: string[] = [];
      let template: ReturnType<typeof parseTemplateSpec> | undefined;
      try {
        if (existsSync(file)) template = parseTemplateSpec(readFileSync(file, "utf8"));
      } catch (e) {
        // The release is cut, so its file stays as it is: the version is listed, and as no template.
        notes.push(`it is listed as a package alone: ${(e as Error).message}`);
      }
      if (template && !(p.type && p.source)) {
        // A request writes both into the app's Pulumi.yaml.
        notes.push(`it is listed as a package alone: a template needs type and source under packages.list.${p.name}`);
        template = undefined;
      }
      let attestation: DsseEnvelope | undefined;
      if (settings.attest) {
        // Without the key this throws before anything is written, so no release is listed unsigned by mistake.
        sign ??= signerOf(settings.attest, env, fetchFn);
        attestation = await signRelease(sign, p, v);
        signed.add(key(v.component, v.version));
      }
      return {
        fields: { ...(p.type ? { type: p.type } : {}), ...(template ? { template } : {}), ...(attestation ? { attestation } : {}) },
        ...(notes.length ? { notes } : {}),
      };
    },
    attestation: (v) => (signed.has(key(v.component, v.version)) ? { state: "signed" } : undefined),
  });
}

/** Record `release` for each package that has no record of it yet, and push the records. */
async function recordRelease(root: string, settings: PackagesSettings, release: { label: string; digest: string; commit: string }, env: NodeJS.ProcessEnv): Promise<string[]> {
  const { records } = await readComponentLedger(root, PACKAGES_ENV);
  const due = settings.list.filter((p) => !records.some((r) => r.component === p.name && r.releaseVersion === release.label));
  const run = resolveCiRun(env) ?? { runId: "local", runOrigin: { forge: "local" as const } };
  for (const p of due) {
    await appendReleaseRecord(
      { component: p.name, env: PACKAGES_ENV, digest: release.digest, gitSha: release.commit, ...run, timestamp: new Date().toISOString(), actor: actorOf({ env, repo: root }), releaseVersion: release.label },
      { cwd: root },
    );
  }
  // Pushed on every run, so records an earlier run could not push land now.
  await pushLifecycleRebasing({ cwd: root, requireLanded: true });
  return due.map((p) => p.name);
}

/** `plywood release ...`: chant's, and after a publish that sent the release, the catalog. */
export async function release(argv: string[], table: ExitTable, io: StageIo): Promise<number> {
  const code = await withChant(`${PRODUCT} release`, table, io, (chant) => chant.runChantInProcess(argv, PRODUCT_WORDS));
  const args = argv.slice(1);
  if (code !== table.done || args[0] !== "publish" || !args.includes("--yes") || args.includes("--dry-run")) return code;
  const path = findConfig(io.cwd);
  if (!path) return code;
  const settings = packagesOf(loadConfig(path).doc);
  if (!settings.publish) return code;
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  try {
    // chant published this release a moment ago, so it is found by the same name, the first argument.
    const ref = args[1];
    if (ref === undefined || ref.startsWith("-")) throw new Error("name the release first: release publish <release> --yes");
    const plan = await preparePublish({ cwd: io.cwd, ref, env: io.env, allowUnsigned: args.includes("--allow-unsigned") });
    if ("refusal" in plan) throw new Error(plan.refusal.message);
    if (!plan.label) throw new Error("the release has no label, and a package's version is its release's label");
    const recorded = await recordRelease(config.root, settings, { label: plan.label, digest: plan.release.releaseDigest, commit: plan.release.commit }, io.env);
    const written = await writeCatalog(config.root, settings, io.env);
    // stdout is chant's, which may be one JSON object.
    io.err(`${PRODUCT} release publish: ${recorded.length ? `recorded ${recorded.join(", ")} ${plan.label}; ` : ""}${written.detail}`);
    return code;
  } catch (e) {
    io.err(`${PRODUCT} release publish: the release is published, and its catalog is not written: ${(e as Error).message}. Run the publish again to write it.`);
    return table.failed;
  }
}

const VERBS = { deprecate: "deprecated", yank: "yanked", restore: "active" } as const;

/** `plywood packages`. */
export async function packages(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const sub = args[0];
  if (sub === "consumers") return consumers(args.slice(1), json, table, io);
  if (sub !== undefined && sub in VERBS) return setStatus(sub as keyof typeof VERBS, args.slice(1), json, table, io);
  const registry = takeFlag(args, "--registry");
  if (registry.missing) return usage("--registry takes a URL", table, io);
  if (registry.rest.length) return usage(`packages does not take ${registry.rest.join(" ")}`, table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  const settings = packagesOf(config.doc);
  const at = registry.value ?? settings.registry;
  if (!at) return usage("packages reads the release catalog at packages.registry or packages.publish, and neither is set; or name one with --registry <url>", table, io);
  try {
    // A token goes only to the host plywood.yml pairs it with.
    const catalog = await readCatalog(at, { env: io.env, tokenEnv: registry.value === undefined || registry.value === settings.registry ? settings.tokenEnv : undefined });
    const rows = (catalog?.components ?? []).map((c) => ({
      package: c.name,
      latest: c.latest,
      versions: c.versions.map((v) => ({ version: v.version, status: v.status.state, ...(v.status.reason ? { reason: v.status.reason } : {}), ...(v.status.replacement ? { use: v.status.replacement } : {}), attestation: v.attestation.state, time: v.time, commit: v.commit })),
    }));
    if (json) io.out(jsonLine("packages", table.done, { registry: at, packages: rows }));
    else if (rows.length === 0) io.out(`${at} lists no package`);
    else for (const c of catalog!.components) io.out([`${c.name}  latest ${c.latest ?? "none"}`, ...c.versions.map(versionLine)].join("\n"));
    return table.done;
  } catch (e) {
    return failed("packages", e, json, table, io);
  }
}

const versionLine = (v: CatalogVersion): string =>
  `  ${v.version ?? v.digest}  ${v.status.state}${v.status.reason ? ` (${v.status.reason})` : ""}${v.status.replacement ? `, use ${v.status.replacement}` : ""}  ${v.attestation.state}  ${v.time.slice(0, 10)}`;

async function setStatus(verb: keyof typeof VERBS, args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const reason = takeFlag(args, "--reason");
  const use = takeFlag(reason.rest, "--use");
  if (reason.missing || use.missing) return usage(`${reason.missing ? "--reason" : "--use"} takes a value`, table, io);
  const [name, version, ...extra] = use.rest;
  if (!name || !version || extra.length || positionals(use.rest).length !== 2) return usage(`packages ${verb} <package> <version>${verb === "restore" ? "" : " --reason <text> [--use <version>]"}`, table, io);
  if (verb === "restore" && use.value !== undefined) return usage("packages restore takes no --use", table, io);
  if (verb !== "restore" && !reason.value) return usage(`packages ${verb} says why: --reason <text>`, table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  const settings = packagesOf(config.doc);
  if (!settings.publish) return usage(`packages ${verb} writes the catalog at packages.publish, and it is not set`, table, io);
  try {
    const { pushed } = await setComponentStatus({
      repo: config.root,
      env: PACKAGES_ENV,
      component: name,
      version,
      status: VERBS[verb],
      ...(reason.value ? { reason: reason.value } : {}),
      ...(use.value ? { replacement: use.value } : {}),
      actor: actorOf({ env: io.env, repo: config.root }),
    });
    const catalog = await writeCatalog(config.root, settings, io.env);
    if (json) io.out(jsonLine(`packages ${verb}`, table.done, { package: name, version, state: VERBS[verb], pushed, written: catalog.written }));
    else io.out(`${name} ${version} is ${VERBS[verb]}; ${catalog.detail}`);
    return table.done;
  } catch (e) {
    return failed(`packages ${verb}`, e, json, table, io);
  }
}

/** The versions the projects under `root` pin, as {@link CONSUMERS_FILE} holds them. */
export function consumersText(root: string): string {
  const pins = packageConsumers(root, findPulumiProjects(root).map((p) => p.dir));
  const rows = pins.map((p) => ({ package: p.pkg, version: p.version, kind: p.kind, project: p.project })).sort((a, b) => (`${a.package}\0${a.project}` < `${b.package}\0${b.project}` ? -1 : 1));
  return `${JSON.stringify({ schema: "plywood.packages/v1", pins: rows }, null, 2)}\n`;
}

async function consumers(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const extra = args.filter((a) => a !== "--check");
  if (extra.length) return usage(`packages consumers does not take ${extra.join(" ")}`, table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  try {
    const text = consumersText(config.root);
    const file = join(config.root, CONSUMERS_FILE);
    const current = existsSync(file) && readFileSync(file, "utf8") === text;
    const check = args.includes("--check");
    if (!check && !current) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    const code = check && !current ? table.failed : table.done;
    if (json) io.out(jsonLine("packages consumers", code, { file: CONSUMERS_FILE, current: current || !check, pins: (JSON.parse(text) as { pins: unknown[] }).pins }));
    else if (code === table.failed) io.err(`${PRODUCT} packages consumers: ${CONSUMERS_FILE} is behind the projects; run '${PRODUCT} packages consumers' and commit it`);
    else io.out(`${CONSUMERS_FILE} ${current ? "is current" : "written"}`);
    return code;
  } catch (e) {
    return failed("packages consumers", e, json, table, io);
  }
}
