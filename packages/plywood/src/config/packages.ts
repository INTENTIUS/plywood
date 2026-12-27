/**
 * `packages`, `templates` and `rollouts`: the Pulumi packages a repository
 * publishes, the templates it makes apps from, and how a version moves
 * across its projects.
 *
 *   packages.publish   where `plywood release publish` writes the release
 *                      catalog: s3://, gs://, az:// or file://
 *   packages.list      the packages in this repository, by name: `path`,
 *                      `source` (the address Pulumi.yaml names it by),
 *                      `names` (its npm, PyPI or Go names) and `type` (the
 *                      component a template request makes)
 *   packages.attest    how each release is signed: { key_secret }, the
 *                      variable holding a private key, or { identity: oidc },
 *                      the publish job's own identity
 *   packages.registry  the catalog this repository reads, a URL
 *   packages.token_env the variable holding the token that catalog wants
 *   packages.trusted   the publishers whose packages `require` checks, each a
 *                      registry with a public key or a signing identity
 *   packages.require   attested: a project that uses a trusted publisher's
 *                      package pins a release whose signature verifies
 *
 *   templates.registry the catalog that lists the templates (default
 *                      packages.registry)
 *   templates.apps     where a requested app goes (default apps/{name})
 *   templates.require  signed (default) or any
 *   templates.token_env  the secret whose token the request job opens pull
 *                      requests with, in place of the job's own
 *
 *   rollouts.schedule  the cron the rollout job continues on
 *   rollouts.token_env  the secret whose token that job uses
 *   rollouts.watch     the packages a newer release of which starts a rollout
 *   rollouts.soak      how long a wave stays updated before the next opens
 *   rollouts.repositories  the other repositories a rollout moves projects in
 *   rollouts.canary    the ones of them whose projects go in the first wave
 *
 * chant reads and writes the catalog, and opens every pull request
 * (src/packages.ts, src/package-trust.ts, src/app-templates.ts, src/rollout.ts).
 */
import { soakDurationMs, type Soak, type SoakCheck } from "@intentius/chant/pipeline/soak";
import { REPORT_SCHEMES } from "./observe";
import { error, isObject, oneOf, onlyKeys, stringList, type ConfigGroup, type ConfigProblem, type JsonSchema, type RawConfig } from "./types";

export interface PackageSettings {
  name: string;
  path: string;
  source?: string;
  names: string[];
  type?: string;
}

export type AttestSettings = { keySecret: string } | { identity: "oidc"; audience?: string; fulcio?: string; timestamp?: string };

export type TrustedPublisher = { registry: string; tokenEnv?: string } & ({ key: string } | { issuer: string; subject: string; trustedRoot: string });

export interface PackagesSettings {
  publish?: string;
  list: PackageSettings[];
  attest?: AttestSettings;
  registry?: string;
  tokenEnv?: string;
  trusted: TrustedPublisher[];
  require?: "attested";
}

export interface TemplatesSettings {
  registry?: string;
  /** The catalog's token: `packages.token_env`. */
  tokenEnv?: string;
  /** The request job's token: `templates.token_env`. */
  forgeTokenEnv?: string;
  apps: string;
  require: "signed" | "any";
}

export interface WatchRule {
  package: string;
  follow?: ("patch" | "minor" | "major")[];
  minAgeMs?: number;
}

export interface RolloutsSettings {
  schedule?: string;
  /** The rollout job's token: `rollouts.token_env`. */
  forgeTokenEnv?: string;
  watch: WatchRule[];
  repositories: string[];
  canary: string[];
  soak?: Soak;
}

export const DEFAULT_APPS = "apps/{name}";
export const DEFAULT_TRUSTED_ROOT = ".chant/trusted_root.json";
/** The soak checks a rollout can read. */
export const ROLLOUT_SOAK_CHECKS = ["drift", "apply"] as const;

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const TYPE = /^[A-Za-z0-9][A-Za-z0-9_.-]*:(?:[A-Za-z0-9_./-]*:)?[A-Za-z_][A-Za-z0-9_]*$/;
const APPS = /^(?!\/)(?!.*\.\.)[^{}\s]*\{name\}[^{}\s]*$/;
const REGISTRY = new RegExp(`^(?:https?|${REPORT_SCHEMES.join("|")})://\\S+$`);
const STORE = new RegExp(`^(?:${REPORT_SCHEMES.join("|")})://\\S+$`);
const REPOSITORY = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$/;
const CRON = /^\s*[0-9A-Za-z*,/-]+(?:\s+[0-9A-Za-z*,/-]+){4}\s*$/;
const FORGE_TOKEN = "names the secret holding the token; the token itself never goes in plywood.yml";
const BUMPS = ["patch", "minor", "major"] as const;

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const opt = <K extends string>(key: K, v: unknown): Partial<Record<K, string>> => (typeof v === "string" ? ({ [key]: v } as Record<K, string>) : {});

/** plywood.yml's `packages`, with its defaults. */
export function packagesOf(doc: RawConfig): PackagesSettings {
  const p = isObject(doc.packages) ? doc.packages : {};
  const a = isObject(p.attest) ? p.attest : undefined;
  const attest: AttestSettings | undefined = !a
    ? undefined
    : a.identity === "oidc"
      ? { identity: "oidc", ...opt("audience", a.audience), ...opt("fulcio", a.fulcio), ...opt("timestamp", a.timestamp) }
      : { keySecret: String(a.key_secret) };
  return {
    ...opt("publish", p.publish),
    list: Object.entries(isObject(p.list) ? p.list : {}).map(([name, v]) => {
      const e = isObject(v) ? v : {};
      return { name, path: str(e.path) ?? ".", ...opt("source", e.source), names: Array.isArray(e.names) ? (e.names as string[]) : [], ...opt("type", e.type) };
    }),
    ...(attest ? { attest } : {}),
    ...opt("registry", p.registry ?? p.publish),
    ...opt("tokenEnv", p.token_env),
    trusted: (Array.isArray(p.trusted) ? p.trusted : []).filter(isObject).map((t): TrustedPublisher => ({
      registry: String(t.registry),
      ...opt("tokenEnv", t.token_env),
      ...(typeof t.key === "string" ? { key: t.key } : { issuer: String(t.issuer), subject: String(t.subject), trustedRoot: str(t.trusted_root) ?? DEFAULT_TRUSTED_ROOT }),
    })),
    ...(p.require === "attested" ? { require: "attested" as const } : {}),
  };
}

/** plywood.yml's `templates`, with its defaults. */
export function templatesOf(doc: RawConfig): TemplatesSettings {
  const t = isObject(doc.templates) ? doc.templates : {};
  const p = packagesOf(doc);
  return { ...opt("registry", t.registry ?? p.registry), ...opt("tokenEnv", p.tokenEnv), ...opt("forgeTokenEnv", t.token_env), apps: str(t.apps) ?? DEFAULT_APPS, require: t.require === "any" ? "any" : "signed" };
}

/** plywood.yml's `rollouts`. */
export function rolloutsOf(doc: RawConfig): RolloutsSettings {
  const r = isObject(doc.rollouts) ? doc.rollouts : {};
  const checks = (v: unknown): SoakCheck[] | undefined => (Array.isArray(v) ? v.map((kind) => ({ kind }) as SoakCheck) : undefined);
  const soak: Soak | undefined =
    typeof r.soak === "string"
      ? { duration: r.soak }
      : isObject(r.soak)
        ? {
            duration: String(r.soak.duration),
            ...(checks(r.soak.checks) ? { checks: checks(r.soak.checks)! } : {}),
            ...(isObject(r.soak.overrides) ? { overrides: Object.entries(r.soak.overrides).map(([glob, d]) => ({ members: [glob], duration: String(d) })) } : {}),
          }
        : undefined;
  return {
    ...opt("schedule", typeof r.schedule === "string" ? r.schedule.trim().split(/\s+/).join(" ") : undefined),
    ...opt("forgeTokenEnv", r.token_env),
    watch: (Array.isArray(r.watch) ? r.watch : []).filter(isObject).map((w) => ({
      package: String(w.package),
      ...(Array.isArray(w.follow) ? { follow: w.follow as WatchRule["follow"] } : {}),
      ...(typeof w.min_age === "string" ? { minAgeMs: soakDurationMs(w.min_age)! } : {}),
    })),
    repositories: Array.isArray(r.repositories) ? (r.repositories as string[]) : [],
    canary: Array.isArray(r.canary) ? (r.canary as string[]) : [],
    ...(soak ? { soak } : {}),
  };
}

const text = (v: unknown, at: string, pattern: RegExp, say: string): ConfigProblem[] => (v === undefined || (typeof v === "string" && pattern.test(v)) ? [] : [error(at, say)]);
const duration = (v: unknown, at: string): ConfigProblem[] => (typeof v === "string" && soakDurationMs(v) !== undefined ? [] : [error(at, "is a duration such as 30m, 24h or 7d")]);

function checkPackages(p: unknown): ConfigProblem[] {
  if (!isObject(p)) return [error("packages", "must be a mapping")];
  const out = [
    ...onlyKeys(p, ["publish", "list", "attest", "registry", "token_env", "trusted", "require"], "packages"),
    ...text(p.publish, "packages.publish", STORE, `is a ${REPORT_SCHEMES.map((s) => `${s}://`).join(", ")} URL`),
    ...text(p.registry, "packages.registry", REGISTRY, "is the URL the release catalog is read at"),
    ...text(p.token_env, "packages.token_env", VARIABLE, "names an environment variable; the token itself never goes in plywood.yml"),
    ...oneOf(p.require, ["attested"], "packages.require"),
  ];
  if (p.publish !== undefined && (!isObject(p.list) || Object.keys(p.list).length === 0)) out.push(error("packages.list", "names the packages packages.publish lists, each with its path"));
  if (p.list !== undefined && !isObject(p.list)) out.push(error("packages.list", "is a mapping of a package's name to its settings"));
  for (const [name, e] of Object.entries(isObject(p.list) ? p.list : {})) {
    const at = `packages.list.${name}`;
    if (!NAME.test(name)) out.push(error(at, "is not a package name of letters, digits, _ and -"));
    if (!isObject(e)) {
      out.push(error(at, "is a mapping of path, source, names and type"));
      continue;
    }
    out.push(
      ...onlyKeys(e, ["path", "source", "names", "type"], at),
      ...text(e.path, `${at}.path`, /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))\S+$/, "is the package's directory, from the repository's root"),
      ...text(e.source, `${at}.source`, /^[^\s"]+$/, "is the address Pulumi.yaml names the package by, such as github.com/acme/bucket"),
      ...stringList(e.names, `${at}.names`),
      ...text(e.type, `${at}.type`, TYPE, "is a component's type token, such as bucket:index:Bucket"),
    );
    if (e.source === undefined && !(Array.isArray(e.names) && e.names.length > 0)) out.push(error(at, "needs source or names: the name a project uses the package by"));
  }
  if (p.attest !== undefined) {
    if (!isObject(p.attest)) out.push(error("packages.attest", "is { key_secret } or { identity: oidc }"));
    else if (p.attest.identity !== undefined) {
      out.push(...onlyKeys(p.attest, ["identity", "audience", "fulcio", "timestamp"], "packages.attest"), ...oneOf(p.attest.identity, ["oidc"], "packages.attest.identity"));
      for (const k of ["fulcio", "timestamp"] as const) out.push(...text(p.attest[k], `packages.attest.${k}`, /^https:\/\/\S+$/, "is an https URL"));
    } else {
      out.push(...onlyKeys(p.attest, ["key_secret"], "packages.attest"));
      if (typeof p.attest.key_secret !== "string" || !VARIABLE.test(p.attest.key_secret)) out.push(error("packages.attest.key_secret", "names the variable holding the private key; the key itself never goes in plywood.yml"));
    }
    if (p.publish === undefined) out.push(error("packages.attest", "needs packages.publish: the signature is kept in the catalog"));
  }
  if (p.trusted !== undefined && !Array.isArray(p.trusted)) out.push(error("packages.trusted", "is a list of publishers"));
  for (const [i, t] of (Array.isArray(p.trusted) ? p.trusted : []).entries()) {
    const at = `packages.trusted[${i}]`;
    if (!isObject(t)) {
      out.push(error(at, "is a mapping of registry and key, or registry, issuer and subject"));
      continue;
    }
    out.push(...onlyKeys(t, ["registry", "token_env", "key", "issuer", "subject", "trusted_root"], at), ...text(t.token_env, `${at}.token_env`, VARIABLE, "names an environment variable"));
    if (typeof t.registry !== "string" || !REGISTRY.test(t.registry)) out.push(error(`${at}.registry`, "is the URL the publisher's catalog is read at"));
    const keyless = t.issuer !== undefined || t.subject !== undefined || t.trusted_root !== undefined;
    if (keyless === (t.key !== undefined)) out.push(error(at, "takes key, the publisher's public key file, or issuer and subject, the identity its releases are signed with"));
    else if (keyless && (typeof t.issuer !== "string" || typeof t.subject !== "string")) out.push(error(at, "needs both issuer and subject"));
    else if (!keyless && typeof t.key !== "string") out.push(error(`${at}.key`, "is the path of a public key file in this repository"));
  }
  if (p.require !== undefined && !(Array.isArray(p.trusted) && p.trusted.length > 0)) out.push(error("packages.require", "needs packages.trusted: the publishers whose signatures it checks"));
  return out;
}

function checkRollouts(r: unknown): ConfigProblem[] {
  if (!isObject(r)) return [error("rollouts", "must be a mapping")];
  const out = [
    ...onlyKeys(r, ["schedule", "token_env", "watch", "soak", "repositories", "canary"], "rollouts"),
    ...text(r.schedule, "rollouts.schedule", CRON, "is a five-field cron, such as '0 * * * *'"),
    ...text(r.token_env, "rollouts.token_env", VARIABLE, FORGE_TOKEN),
...stringList(r.repositories, "rollouts.repositories"),
    ...stringList(r.canary, "rollouts.canary"),
  ];
  if (Array.isArray(r.repositories)) for (const x of r.repositories) out.push(...text(x, "rollouts.repositories", REPOSITORY, `takes a repository's path on this forge, such as acme/orders, and got ${String(x)}`));
  if (Array.isArray(r.canary)) for (const c of r.canary) if (!(Array.isArray(r.repositories) && r.repositories.includes(c))) out.push(error("rollouts.canary", `names ${String(c)}, which rollouts.repositories does not list`));
  if (r.watch !== undefined && !Array.isArray(r.watch)) out.push(error("rollouts.watch", "is a list of rules"));
  for (const [i, w] of (Array.isArray(r.watch) ? r.watch : []).entries()) {
    const at = `rollouts.watch[${i}]`;
    if (!isObject(w) || typeof w.package !== "string" || w.package === "") {
      out.push(error(at, "is a mapping that names a package"));
      continue;
    }
    out.push(...onlyKeys(w, ["package", "follow", "min_age"], at), ...stringList(w.follow, `${at}.follow`));
    if (Array.isArray(w.follow)) for (const f of w.follow) out.push(...oneOf(f, BUMPS, `${at}.follow`));
    if (w.min_age !== undefined) out.push(...duration(w.min_age, `${at}.min_age`));
  }
  if (typeof r.soak === "string") out.push(...duration(r.soak, "rollouts.soak"));
  else if (isObject(r.soak)) {
    out.push(...onlyKeys(r.soak, ["duration", "checks", "overrides"], "rollouts.soak"), ...duration(r.soak.duration, "rollouts.soak.duration"), ...stringList(r.soak.checks, "rollouts.soak.checks"));
    if (Array.isArray(r.soak.checks)) for (const c of r.soak.checks) out.push(...oneOf(c, ROLLOUT_SOAK_CHECKS, "rollouts.soak.checks"));
    if (r.soak.overrides !== undefined && !isObject(r.soak.overrides)) out.push(error("rollouts.soak.overrides", "is a mapping of a package glob to a duration"));
    for (const [glob, d] of Object.entries(isObject(r.soak.overrides) ? r.soak.overrides : {})) out.push(...duration(d, `rollouts.soak.overrides.${glob}`));
  } else if (r.soak !== undefined) out.push(error("rollouts.soak", "is a duration, or a mapping of duration, checks and overrides"));
  return out;
}

const s = (description: string, more: JsonSchema = {}): JsonSchema => ({ type: "string", description, ...more });
const map = (description: string, properties: Record<string, JsonSchema>, more: JsonSchema = {}): JsonSchema => ({ type: "object", additionalProperties: false, description, properties, ...more });

export const packages: ConfigGroup = {
  name: "packages, templates and rollouts",
  keys: ["packages", "templates", "rollouts"],
  schema: {
    packages: map("The Pulumi packages this repository publishes, and the publishers it trusts.", {
      publish: s("Where plywood release publish writes the release catalog: s3://, gs://, az:// or file://."),
      list: {
        type: "object",
        description: "The packages in this repository, by name.",
        propertyNames: { pattern: NAME.source },
        additionalProperties: map("One package.", {
          path: s("The package's directory, from the repository's root."),
          source: s("The address Pulumi.yaml names it by, such as github.com/acme/bucket."),
          names: { type: "array", items: { type: "string" }, description: "Its names in npm, PyPI or Go." },
          type: s("The component a template request makes, such as bucket:index:Bucket.", { pattern: TYPE.source }),
        }),
      },
      attest: map("How each release is signed. The signature is kept in the catalog.", {
        key_secret: s("The variable holding an Ed25519 or ECDSA P-256 private key in PEM.", { pattern: VARIABLE.source }),
        identity: s("oidc signs with the publish job's own identity.", { enum: ["oidc"] }),
        audience: s("The audience of the job's token. Default: sigstore."),
        fulcio: s("The certificate authority's URL."),
        timestamp: s("The timestamp authority's URL."),
      }),
      registry: s("The URL the release catalog is read at. Default: publish."),
      token_env: s("The variable holding the token the catalog's host wants.", { pattern: VARIABLE.source }),
      trusted: {
        type: "array",
        description: "The publishers whose packages require checks.",
        items: map("One publisher.", {
          registry: s("The URL the publisher's catalog is read at."),
          token_env: s("The variable holding the token that host wants.", { pattern: VARIABLE.source }),
          key: s("The publisher's public key, a file in this repository."),
          issuer: s("The OIDC issuer of the identity its releases are signed with."),
          subject: s("The subject of that identity; * matches within a segment, ** across them."),
          trusted_root: s("The sigstore trusted root the certificates chain to, a file in this repository.", { default: DEFAULT_TRUSTED_ROOT }),
        }, { required: ["registry"] }),
      },
      require: s("attested refuses a project that uses a trusted publisher's package at a release whose signature does not verify.", { enum: ["attested"] }),
    }),
    templates: map("The templates this repository makes apps from.", {
      registry: s("The URL of the catalog that lists the templates. Default: packages.registry."),
      apps: s("Where a requested app goes, a path with {name} in it.", { default: DEFAULT_APPS }),
      require: s("The least attestation a version needs before a request or an upgrade names it.", { enum: ["signed", "any"], default: "signed" }),
      token_env: s("The secret whose token the request job opens pull requests with. Default: the job's own token, or GITLAB_TOKEN on GitLab.", { pattern: VARIABLE.source }),
    }),
    rollouts: map("How a package's version moves across the projects.", {
      schedule: s("The five-field cron the rollout job continues each rollout on. The job is written when this is set.", { pattern: CRON.source }),
      token_env: s("The secret whose token the rollout job opens pull requests with. Default: the job's own token, or GITLAB_TOKEN on GitLab.", { pattern: VARIABLE.source }),
      repositories: { type: "array", items: { type: "string", pattern: REPOSITORY.source }, description: "The other repositories on this forge a rollout moves projects in, such as acme/orders." },
      canary: { type: "array", items: { type: "string" }, description: "The repositories of that list whose projects go in the first wave." },
      watch: {
        type: "array",
        description: "The packages a newer release of which starts a rollout.",
        items: map("One rule.", {
          package: s("The package, as the catalog or a project names it."),
          follow: { type: "array", items: { type: "string", enum: [...BUMPS] }, description: "The bumps to follow. Default: patch and minor." },
          min_age: s("The least age of a release, such as 24h."),
        }, { required: ["package"] }),
      },
      soak: {
        description: "How long a wave stays updated before the next one opens.",
        oneOf: [
          { type: "string" },
          map("The duration, with checks and overrides.", {
            duration: s("Such as 30m, 24h or 7d."),
            checks: { type: "array", items: { type: "string", enum: [...ROLLOUT_SOAK_CHECKS] }, description: "drift: no open drift issue names the wave's projects. apply: none of their updates failed." },
            overrides: { type: "object", additionalProperties: { type: "string" }, description: "A package glob to its own duration." },
          }, { required: ["duration"] }),
        ],
      },
    }),
  },
  check(doc) {
    const out: ConfigProblem[] = [];
    if (doc.packages !== undefined) out.push(...checkPackages(doc.packages));
    if (doc.templates !== undefined) {
      const t = doc.templates;
      if (!isObject(t)) out.push(error("templates", "must be a mapping"));
      else {
        out.push(
          ...onlyKeys(t, ["registry", "apps", "require", "token_env"], "templates"),
          ...text(t.token_env, "templates.token_env", VARIABLE, FORGE_TOKEN),
          ...text(t.registry, "templates.registry", REGISTRY, "is the URL the release catalog is read at"),
          ...text(t.apps, "templates.apps", APPS, "is a path from the repository's root with one {name} in it, such as apps/{name}"),
          ...oneOf(t.require, ["signed", "any"], "templates.require"),
        );
      }
    }
    if (doc.rollouts !== undefined) out.push(...checkRollouts(doc.rollouts));
    return out;
  },
  // The commands read these keys themselves; no setting of chant's pipeline holds them.
  translate() {},
};
