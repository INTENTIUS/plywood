/**
 * Signed package releases (plywood#33). `plywood release publish` signs one
 * statement per package and version, and the catalog carries it; a project
 * that uses a package of a publisher in `packages.trusted` is refused by
 * `plywood check` and `plywood preview` unless the version it pins has a
 * statement that verifies.
 *
 * The statement is chant's SLSA provenance (`buildProvenanceStatement`) in a
 * DSSE envelope chant signs and verifies, with a key or keyless with the
 * job's OIDC identity. It names the package, its version, every name a
 * project may use it by, the release's digest and its commit, so a catalog
 * that lists another package or version beside the signature is refused.
 *
 * The setting, the keys and the trusted root are read at the base commit when
 * it sets `packages.require`, so a pull request cannot turn the check off or
 * trust a key of its own, nor by moving the file. A pull request may turn it
 * on. chant's `lifecycle/release-require` reads and decides.
 */
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { buildProvenanceStatement } from "@intentius/chant/components/verbs/sign";
import { parseReleaseCatalog, type CatalogComponent, type CatalogVersion, type ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import { CATALOG_PATH, readReleaseCatalog, type CatalogFetch } from "@intentius/chant/lifecycle/release-catalog-read";
import type { ReleasedVersion } from "@intentius/chant/lifecycle/release-catalog-write";
import { parseReportUrl, reportGet } from "@intentius/chant/pr-report-url";
import { catalogPublisher, describeRefusal, governingRequire, releaseStatementProblem, requireReleases, type PackageUse } from "@intentius/chant/lifecycle/release-require";
import { IN_TOTO_PAYLOAD_TYPE, loadRunnerKey, pae, signEnvelope, sshFromKeyObject, type DsseEnvelope, type TrustedSigner } from "@intentius/chant/workspace/trust/dsse";
import { DEFAULT_FULCIO_URL, DEFAULT_SIGNING_AUDIENCE, DEFAULT_TIMESTAMP_URL, keylessSignature, keylessVerifier, parseTrustedRoot, requestCertificate, signingToken, type KeylessCertificate } from "@intentius/chant/workspace/trust/keyless";
import { namesPackage, packageConsumers, type PackageConsumer } from "@intentius/chant-lexicon-pulumi/pin";
import { CONFIG_NAMES, parseConfig } from "./config/index";
import { packagesOf, type AttestSettings, type PackageSettings, type PackagesSettings, type TrustedPublisher } from "./config/packages";
import { findPulumiProjects, posixRel, repoRoot } from "./init/detect";
import { PRODUCT } from "./words";

/** The key plywood's facts sit under in a catalog. */
export const ENGINE = "pulumi";
/** The build type a package release's statement names. */
export const BUILD_TYPE = "https://intentius.io/plywood/package-release/v1";

export class PackageTrustError extends Error {
  override readonly name = "PackageTrustError";
}

/** Every name a project may use the package by, its address first. */
export const packageNames = (p: Pick<PackageSettings, "source" | "names">): string[] => [...new Set([...(p.source ? [p.source] : []), ...p.names])];

// ── signing ──────────────────────────────────────────────────────────────────

export type Signer = (payload: Buffer) => Promise<DsseEnvelope>;

/** The signer `packages.attest` asks for, from the publish job's environment. */
export function signerOf(attest: AttestSettings, env: NodeJS.ProcessEnv, fetchFn: typeof fetch = fetch): Signer {
  if ("keySecret" in attest) {
    const pem = env[attest.keySecret];
    if (!pem) throw new PackageTrustError(`packages.attest signs with the key in ${attest.keySecret}, and it is not set; give it to the publish through publishEnv`);
    let key: ReturnType<typeof loadRunnerKey>;
    try {
      key = loadRunnerKey(pem);
    } catch {
      // The reader's message may quote the text it was given.
      throw new PackageTrustError(`${attest.keySecret} is not an Ed25519 or ECDSA P-256 private key in PEM`);
    }
    return async (payload) => signEnvelope(IN_TOTO_PAYLOAD_TYPE, payload, key.key, key.publicKey);
  }
  let cert: Promise<KeylessCertificate> | undefined;
  return async (payload) => {
    cert ??= signingToken(env, attest.audience ?? DEFAULT_SIGNING_AUDIENCE, fetchFn).then((token) => requestCertificate(token, attest.fulcio ?? DEFAULT_FULCIO_URL, fetchFn));
    const signature = await keylessSignature(pae(IN_TOTO_PAYLOAD_TYPE, payload), await cert, attest.timestamp ?? DEFAULT_TIMESTAMP_URL, fetchFn);
    return { payloadType: IN_TOTO_PAYLOAD_TYPE, payload: payload.toString("base64"), signatures: [signature] };
  };
}

/** The signed statement of one package's version. */
export function signRelease(sign: Signer, pkg: PackageSettings, v: ReleasedVersion): Promise<DsseEnvelope> {
  const statement = buildProvenanceStatement({
    imageRef: `${pkg.name}@${v.digest}`,
    provenance: { sourceRef: v.commit, artifactDigest: v.digest },
    builderId: "https://intentius.io/plywood/release-publish",
    buildType: BUILD_TYPE,
    externalParameters: { package: pkg.name, version: v.version, names: packageNames(pkg), ...(pkg.type ? { type: pkg.type } : {}) },
  });
  return sign(Buffer.from(JSON.stringify(statement)));
}

// ── verifying ────────────────────────────────────────────────────────────────

/** Who may sign a publisher's releases; `read` gives a file of this repository. */
export function trustedSigner(t: TrustedPublisher, read: (path: string) => string | undefined): TrustedSigner {
  const file = "key" in t ? t.key : t.trustedRoot;
  const text = read(file);
  if (text === undefined) throw new PackageTrustError(`packages.trusted names ${file} for ${t.registry}, and the repository has no such file`);
  try {
    if ("key" in t) return { principal: t.registry, key: /^(ssh-|ecdsa-)/.test(text.trim()) ? text.trim() : sshFromKeyObject(createPublicKey(text)).line };
    const identity = { principal: t.registry, issuer: t.issuer, subject: t.subject, roots: parseTrustedRoot(text) };
    const verify = keylessVerifier(identity);
    return { principal: t.registry, issuer: t.issuer, verifyKeyless: verify };
  } catch (e) {
    throw new PackageTrustError(`${file}, which packages.trusted names for ${t.registry}, cannot be read: ${(e as Error).message}`);
  }
}

/** Why a version's statement does not verify, or undefined when it does. */
export const untrusted = (component: CatalogComponent, version: CatalogVersion, signer: TrustedSigner): string | undefined =>
  releaseStatementProblem(version.fields[ENGINE]?.attestation, component, version, { signers: [signer], buildType: BUILD_TYPE });

// ── reading a catalog ────────────────────────────────────────────────────────

export interface CatalogRead {
  env: NodeJS.ProcessEnv;
  tokenEnv?: string | undefined;
  fetch?: CatalogFetch | undefined;
}

/** A registry's catalog: over HTTP, or from the storage it was published to. Null when there is none. */
export async function readCatalog(registry: string, o: CatalogRead): Promise<ReleaseCatalog | null> {
  if (/^https?:/.test(registry)) {
    const token = o.tokenEnv ? o.env[o.tokenEnv] : undefined;
    return readReleaseCatalog(registry, { ...(token ? { token } : {}), ...(o.fetch ? { fetch: o.fetch } : {}) });
  }
  const target = parseReportUrl(registry, "the registry");
  if ("error" in target) throw new PackageTrustError(target.error);
  const text = await reportGet(target)(CATALOG_PATH);
  return text === null ? null : parseReleaseCatalog(text);
}

// ── packages.require ─────────────────────────────────────────────────────────

/**
 * Every path plywood would find its config at from `start`, as `lookupConfig`
 * looks: both names, in each directory up to the repository's root. A pull
 * request that renames, moves or deletes the file leaves the base's at one
 * of them.
 */
function configPaths(repo: string, start: string, file: string | undefined): string[] {
  const out = file ? [posixRel(repo, file)] : [];
  let dir = posixRel(repo, start);
  for (;;) {
    out.push(...CONFIG_NAMES.map((name) => posix.join(dir, name)));
    if (dir === "." || dir.startsWith("..")) return [...new Set(out)];
    dir = posix.dirname(dir);
  }
}

export interface RequireInput {
  cwd: string;
  file?: string | undefined;
  base?: string | undefined;
  env: NodeJS.ProcessEnv;
  fetch?: CatalogFetch | undefined;
}

/** The package pins `packages.require` refuses, one line each; empty when it is unset or every pin verifies. chant's `lifecycle/release-require` decides. */
export async function requireRefusals(o: RequireInput): Promise<string[]> {
  const start = o.file ? dirname(o.file) : o.cwd;
  const repo = repoRoot(start);
  // Outside a repository there is no base to hold the setting, and chant's own stage says so.
  const base = existsSync(join(repo, ".git")) ? o.base : undefined;
  const governing = governingRequire<{ settings: PackagesSettings; dir: string }>({
    repo,
    ...(base ? { base } : {}),
    configs: configPaths(repo, start, o.file),
    parse: (text, path) => ({ settings: packagesOf(parseConfig(text, path).doc), dir: posix.dirname(path) }),
    requires: (c) => c.settings.require === "attested",
  });
  if (!governing.required || !governing.config) return [];
  const { settings, dir } = governing.config;
  const publishers = settings.trusted.map((t) =>
    catalogPublisher<PackageUse & PackageConsumer>({
      name: t.registry,
      engine: ENGINE,
      catalog: () => readCatalog(t.registry, { env: o.env, tokenEnv: t.tokenEnv, fetch: o.fetch }),
      signers: [trustedSigner(t, (p) => governing.read(posix.join(dir, p)))],
      buildType: BUILD_TYPE,
      matches: (use, names) => names.some((n) => namesPackage(use.kind, use, n)),
    }),
  );
  const root = join(repo, dir);
  const uses = packageConsumers(root, findPulumiProjects(root).map((p) => p.dir)).map((c) => ({ ...c, package: c.pkg }));
  return (await requireReleases(uses, publishers)).refused.map((r) => describeRefusal(r, "packages.require: attested"));
}

/** {@link requireRefusals} for `check` and `preview`: prints the refusals under `command`, and says whether there were any. */
export async function requireRefuses(o: RequireInput, command: string, err: (line: string) => void): Promise<boolean> {
  let refusals: string[];
  try {
    refusals = await requireRefusals(o);
  } catch (e) {
    refusals = [`packages.require could not be checked: ${(e as Error).message}`];
  }
  for (const r of refusals) err(`${PRODUCT} ${command}: ${r}`);
  return refusals.length > 0;
}
