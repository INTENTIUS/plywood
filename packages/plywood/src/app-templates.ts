/**
 * Apps from templates (plywood#40, plywood#41).
 *
 *   plywood templates [<template>] [--registry <url>]
 *   plywood templates apps [--template <t>] [--registry <url>]
 *   plywood request <template> --name <app> [--version <v>] [--input <k>=<v>]... [--dry-run]
 *   plywood request <template> --name <add-on> --app <app> ...
 *
 * A template is a published package whose release holds a template.yml; the
 * catalog carries it. chant reads the catalog, checks the request and opens
 * the pull request (`@intentius/chant/template-request`), and its pulumi
 * lexicon writes the project. src/request-files.ts adds the files that have
 * the pipeline preview it. The command and the MCP tool run one function,
 * {@link requestApp}. Nothing here previews, approves, updates or merges.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { actorOf } from "@intentius/chant/actor";
import type { ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import type { CatalogFetch } from "@intentius/chant/lifecycle/release-catalog-read";
import type { ForgeFetch } from "@intentius/chant/pr-forge";
import {
  checkoutFiles,
  findTemplate,
  findTemplateApps,
  listTemplates,
  onTemplate,
  requestFromTemplate,
  templateAppRows,
  type RequestFromTemplateResult,
  type TemplateAppRow,
  type TemplateRow,
} from "@intentius/chant/template-request";
import { pulumiTemplates } from "@intentius/chant-lexicon-pulumi/template";
import { chantProduct } from "./chant-product";
import { checkConfig, findConfig, loadConfig, type RawConfig } from "./config/index";
import { packagesOf, templatesOf } from "./config/packages";
import { promotionOf } from "./config/promotion";
import { stacksOf } from "./config/stacks";
import { jsonLine } from "./envelope";
import type { ExitTable } from "./exit-codes";
import { DECLARATION_FILE } from "./init";
import { repository } from "./mcp-propose";
import { ENGINE, readCatalog, trustedSigner, untrusted } from "./package-trust";
import { failed, readConfig } from "./packages";
import { takeFlag, usage, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS } from "./words";

/** The stacks a new app gets: the environments of `promotion`, else the names the listed stacks have. */
export function appStacks(doc: RawConfig): string[] {
  const named = promotionOf(doc) ?? [...new Set(Object.keys(stacksOf(doc)).map((k) => k.split("/").at(-1)!))];
  return named.length ? named : ["dev"];
}

export interface TemplatesContext {
  root: string;
  doc: RawConfig;
  env: NodeJS.ProcessEnv;
  /** Another catalog than plywood.yml's. */
  registry?: string | undefined;
  /** For tests: the catalog's fetch and the forge's. */
  catalogFetch?: CatalogFetch | undefined;
  fetch?: ForgeFetch | undefined;
}

/** The repository above `cwd` for a tool, which answers a broken plywood.yml with an error. */
export function templatesContext(cwd: string, io: Pick<TemplatesContext, "catalogFetch" | "fetch"> & { env?: NodeJS.ProcessEnv | undefined } = {}): TemplatesContext {
  const file = findConfig(cwd);
  if (!file) throw new Error(`no plywood.yml in ${cwd} or above it`);
  const config = loadConfig(file);
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) throw new Error(errors.map((p) => `plywood.yml: ${p.key} ${p.message}`).join("\n"));
  return { root: dirname(file), doc: config.doc, env: io.env ?? process.env, catalogFetch: io.catalogFetch, fetch: io.fetch };
}

/**
 * The catalog the templates are in. A version of a publisher in
 * `packages.trusted` counts as signed only when its statement verifies; for
 * any other catalog the catalog's own word stands.
 */
export async function templatesCatalog(c: TemplatesContext): Promise<ReleaseCatalog> {
  const settings = templatesOf(c.doc);
  const at = c.registry ?? settings.registry;
  if (!at) throw new Error("templates are read from the release catalog at templates.registry or packages.registry, and neither is set; or name one with --registry <url>");
  const trusted = packagesOf(c.doc).trusted.find((t) => t.registry === at);
  const tokenEnv = trusted?.tokenEnv ?? (at === settings.registry ? settings.tokenEnv : undefined);
  const catalog = await readCatalog(at, { env: c.env, tokenEnv, fetch: c.catalogFetch });
  if (!catalog) throw new Error(`${at} has no release catalog`);
  if (!trusted) return catalog;
  const files = checkoutFiles(c.root);
  const signer = trustedSigner(trusted, (p) => files.read(p));
  return {
    ...catalog,
    components: catalog.components.map((component) => ({
      ...component,
      versions: component.versions.map((v) => ({ ...v, attestation: { ...v.attestation, state: untrusted(component, v, signer) === undefined ? ("verified" as const) : ("unsigned" as const) } })),
    })),
  };
}

export const templateRows = (catalog: ReleaseCatalog, doc: RawConfig): TemplateRow[] => listTemplates(catalog, ENGINE, templatesOf(doc).require);

/** The apps made from templates, with the upgrade each has. */
export async function appRows(c: TemplatesContext, catalog: ReleaseCatalog, template?: string): Promise<TemplateAppRow[]> {
  const settings = templatesOf(c.doc);
  const engine = pulumiTemplates({ stacks: appStacks(c.doc) });
  const apps = await findTemplateApps(checkoutFiles(c.root), settings.apps, engine);
  return templateAppRows(apps, engine, catalog, settings.require).filter((r) => !template || onTemplate(r, template));
}

export interface AppRequest {
  template: string;
  name: string;
  app?: string | undefined;
  version?: string | undefined;
  inputs?: Record<string, unknown> | undefined;
  rawInputs?: Record<string, string> | undefined;
  via: "form" | "mcp" | "cli";
  requestedBy: string;
  claimedBy?: string | undefined;
  dryRun?: boolean | undefined;
  footer?: string | undefined;
  log(line: string): void;
}

/** Turn a request into one pull request, or into the list of its files. A refusal pushes nothing. */
export async function requestApp(c: TemplatesContext, r: AppRequest): Promise<RequestFromTemplateResult> {
  const settings = templatesOf(c.doc);
  // The pipeline previews the projects the workspace lists, so a new app in a repository plywood set up brings those files too.
  const listed = r.app === undefined && existsSync(join(c.root, DECLARATION_FILE));
  return requestFromTemplate({
    repo: c.root,
    engine: pulumiTemplates({ stacks: appStacks(c.doc) }),
    catalog: await templatesCatalog(c),
    apps: settings.apps,
    require: settings.require,
    template: r.template,
    name: r.name,
    ...(r.app !== undefined ? { app: r.app } : {}),
    ...(r.version !== undefined ? { version: r.version } : {}),
    ...(r.inputs ? { inputs: r.inputs } : {}),
    ...(r.rawInputs ? { rawInputs: r.rawInputs } : {}),
    via: r.via,
    requestedBy: r.requestedBy,
    ...(r.claimedBy ? { claimedBy: r.claimedBy } : {}),
    dryRun: r.dryRun === true,
    forge: () => repository({ cwd: c.root, env: c.env, ...(c.fetch ? { fetch: c.fetch } : {}) }).forge,
    ...(listed ? { repositoryFiles: async ({ root, tree }) => (await import("./request-files")).initFilesFor(c.root, root, tree, c.env) } : {}),
    ...(r.footer ? { footer: r.footer } : {}),
    words: (await chantProduct()).assertProductWords(PRODUCT_WORDS),
    env: c.env,
    log: r.log,
  });
}

/** `plywood templates`. */
export async function templates(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const registry = takeFlag(args, "--registry");
  const only = takeFlag(registry.rest, "--template");
  if (registry.missing || only.missing) return usage(`${registry.missing ? "--registry" : "--template"} takes a value`, table, io);
  const apps = only.rest[0] === "apps";
  const rest = apps ? only.rest.slice(1) : only.rest;
  if ((!apps && only.value !== undefined) || rest.length > (apps ? 0 : 1) || rest[0]?.startsWith("-")) return usage("templates [<template>] [--registry <url>], or templates apps [--template <template>] [--registry <url>]", table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  const command = apps ? "templates apps" : "templates";
  try {
    const c = { ...config, env: io.env, registry: registry.value };
    const catalog = await templatesCatalog(c);
    if (apps) {
      const rows = await appRows(c, catalog, only.value);
      if (json) io.out(jsonLine(command, table.done, { apps: rows }));
      else io.out(rows.map(appLine).join("\n") || "no app under templates.apps is made from a template");
      return table.done;
    }
    const rows = templateRows(catalog, config.doc);
    const one = rest[0] === undefined ? undefined : findTemplate(rows, rest[0]);
    if (rest[0] !== undefined && !one) throw new Error(`the catalog lists no template ${rest[0]} with a version a request may name`);
    if (json) io.out(jsonLine(command, table.done, { templates: one ? [one] : rows }));
    else io.out(one ? templateText(one) : rows.map((r) => `${r.template}  ${r.kind}  latest ${r.latest}  ${r.description}`).join("\n") || "the catalog lists no template with a version a request may name");
    return table.done;
  } catch (e) {
    return failed(command, e, json, table, io);
  }
}

const use = (u: { template: string; version: string | null; upgrade: string | null; yanked: boolean }): string => `${u.template} ${u.version ?? "(no version)"}${u.yanked ? " (yanked)" : ""}${u.upgrade ? `, upgrade to ${u.upgrade}` : ""}`;
const appLine = (r: TemplateAppRow): string => [`${r.app}  ${r.root}  ${use(r)}`, ...r.addons.map((a) => `  + ${a.name}  ${use(a)}`)].join("\n");

function templateText(r: TemplateRow): string {
  return [
    `${r.template}, ${r.kind}: ${r.description}`,
    `  versions: ${r.versions.map((v) => v.version).join(", ")}`,
    "  inputs:",
    ...r.fields.map((f) => `    ${f.name}  ${f.of ? `${f.kind} of ${f.of}` : f.kind}  ${f.sensitive ? "secret, set with pulumi config set --secret" : f.required ? "required" : `default ${JSON.stringify(f.default ?? null)}`}`),
  ].join("\n");
}

/** `plywood request`. */
export async function request(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  const flags: Record<string, string | undefined> = {};
  const raw: Record<string, string> = {};
  let rest = args.filter((a) => a !== "--dry-run");
  for (;;) {
    const f = takeFlag(rest, "--input");
    if (f.missing) return usage("--input takes <name>=<value>", table, io);
    if (f.value === undefined) break;
    const eq = f.value.indexOf("=");
    if (eq < 1) return usage(`--input takes <name>=<value>, and ${f.value.slice(0, 40)} has no name`, table, io);
    raw[f.value.slice(0, eq)] = f.value.slice(eq + 1);
    rest = f.rest;
  }
  for (const flag of ["--name", "--app", "--version", "--inputs-file", "--registry", "--via", "--requested-by", "--claimed-by"]) {
    const f = takeFlag(rest, flag);
    if (f.missing) return usage(`${flag} takes a value`, table, io);
    flags[flag] = f.value;
    rest = f.rest;
  }
  const via = flags["--via"] ?? "cli";
  if (rest.length !== 1 || rest[0]!.startsWith("-") || !flags["--name"]) return usage("request <template> --name <app> [--app <existing app>] [--version <v>] [--input <name>=<value>]... [--inputs-file <file>] [--dry-run]", table, io);
  if (via !== "cli" && via !== "form") return usage("--via takes cli or form", table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  try {
    let inputs: Record<string, unknown> | undefined;
    if (flags["--inputs-file"]) {
      const doc: unknown = JSON.parse(readFileSync(resolve(io.cwd,flags["--inputs-file"]), "utf8"));
      if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new Error("--inputs-file holds one JSON object of inputs by name");
      inputs = doc as Record<string, unknown>;
    }
    const r = await requestApp(
      { ...config, env: io.env, registry: flags["--registry"] },
      {
        template: rest[0]!,
        name: flags["--name"],
        app: flags["--app"],
        version: flags["--version"],
        inputs,
        rawInputs: raw,
        via,
        requestedBy: flags["--requested-by"] ?? actorOf({ env: io.env, repo: config.root }),
        claimedBy: flags["--claimed-by"],
        dryRun: args.includes("--dry-run"),
        log: (line) => io.err(`${PRODUCT} request: ${line}`),
      },
    );
    if (!r.ok) {
      if (json) io.out(jsonLine("request", table.failed, { code: r.code, refusals: r.refusals }));
      for (const x of r.refusals) io.err(`${PRODUCT} request: ${x.code}: ${x.reason}`);
      return table.failed;
    }
    const said = r.dryRun ? { branch: r.branch, files: r.files } : { branch: r.branch, files: r.files, pull_request: r.pullRequest, url: r.url, existing: r.existing };
    if (json) io.out(jsonLine("request", table.done, said));
    else io.out([r.dryRun ? `would open a pull request from ${r.branch}` : `${r.existing ? "already open" : "opened"}: ${r.url || r.pullRequest}`, ...r.files.map((f) => `  ${f}`)].join("\n"));
    return table.done;
  } catch (e) {
    return failed("request", e, json, table, io);
  }
}
