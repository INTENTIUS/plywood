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
 * trust a key of its own. A pull request may turn it on.
 */
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { buildProvenanceStatement } from "@intentius/chant/components/verbs/sign";
import { parseReleaseCatalog, type CatalogComponent, type CatalogVersion, type ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import { CATALOG_PATH, readReleaseCatalog, type CatalogFetch } from "@intentius/chant/lifecycle/release-catalog-read";
import type { ReleasedVersion } from "@intentius/chant/lifecycle/release-catalog-write";
import { parseReportUrl, reportGet } from "@intentius/chant/pr-report-url";
import { commitFiles, type TreeFiles } from "@intentius/chant/template-request";
import { IN_TOTO_PAYLOAD_TYPE, loadRunnerKey, pae, signEnvelope, sshFromKeyObject, verifyEnvelope, type DsseEnvelope, type TrustedSigner } from "@intentius/chant/workspace/trust/dsse";
import { DEFAULT_FULCIO_URL, DEFAULT_SIGNING_AUDIENCE, DEFAULT_TIMESTAMP_URL, keylessSignature, keylessVerifier, parseTrustedRoot, requestCertificate, signingToken, type KeylessCertificate } from "@intentius/chant/workspace/trust/keyless";
import { namesPackage, packageConsumers, type PackageConsumer } from "@intentius/chant-lexicon-pulumi/pin";
import { findConfig, loadConfig, parseConfig, type RawConfig } from "./config/index";
import { packagesOf, type AttestSettings, type PackageSettings, type TrustedPublisher } from "./config/packages";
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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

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

/** Why a version's statement does not verify, or undefined when it does. `used` is the name a project uses the package by. */
export function untrusted(component: CatalogComponent, version: CatalogVersion, signer: TrustedSigner, used?: (names: readonly string[]) => boolean): string | undefined {
  const envelope = version.fields[ENGINE]?.attestation;
  if (envelope === undefined) return "it is not signed";
  const verdict = verifyEnvelope(envelope, [signer]);
  if (!verdict.ok) return verdict.reason;
  let doc: unknown;
  try {
    doc = JSON.parse(verdict.payload.toString("utf8"));
  } catch {
    return "its signed statement is not JSON";
  }
  const definition = isRecord(doc) && isRecord(doc.predicate) && isRecord(doc.predicate.buildDefinition) ? doc.predicate.buildDefinition : {};
  const said = isRecord(definition.externalParameters) ? definition.externalParameters : {};
  const built = isRecord(definition.internalParameters) ? definition.internalParameters : {};
  if (verdict.payloadType !== IN_TOTO_PAYLOAD_TYPE || definition.buildType !== BUILD_TYPE) return "its signed statement is not a package release's";
  if (said.package !== component.name || said.version !== version.version) return `its signed statement is for ${String(said.package)} ${String(said.version)}`;
  if (built.artifactDigest !== version.digest || said.sourceRef !== version.commit) return "its signed statement names another release";
  if (used && !(Array.isArray(said.names) && used(said.names.filter((n): n is string => typeof n === "string")))) return "its signed statement does not name the package the project uses";
  return undefined;
}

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

interface Governing {
  doc: RawConfig;
  read(path: string): string | undefined;
}

/** The config whose `packages.require` holds: the base's when it sets it, else the checkout's. */
function governing(file: string, base: string | undefined): Governing {
  const dir = dirname(file);
  const own: Governing = { doc: loadConfig(file).doc, read: (p) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), "utf8") : undefined) };
  const root = repoRoot(dir);
  // Outside a repository there is no base to hold the setting, and chant's own stage says so.
  if (!base || !existsSync(join(root, ".git"))) return own;
  const at = (p: string): string => posix.join(posixRel(root, dir) || ".", p);
  const tree: TreeFiles = commitFiles(root, base);
  if (tree.list(".").length === 0) throw new PackageTrustError(`packages.require is read at the base commit, and this checkout has no commit ${base}`);
  const text = tree.read(at(file.split(/[\\/]/).at(-1)!));
  const doc = text === undefined ? undefined : parseConfig(text).doc;
  return doc && packagesOf(doc).require ? { doc, read: (p) => tree.read(at(p)) } : own;
}

export interface RequireInput {
  cwd: string;
  file?: string | undefined;
  base?: string | undefined;
  env: NodeJS.ProcessEnv;
  fetch?: CatalogFetch | undefined;
}

const plain = (v: string | null): string => (v ?? "").replace(/^v/, "");

/** The package pins `packages.require` refuses, one line each; empty when it is unset or every pin verifies. */
export async function requiredRefusals(o: RequireInput): Promise<string[]> {
  const file = o.file ?? findConfig(o.cwd);
  if (!file) return [];
  const { doc, read } = governing(file, o.base);
  const settings = packagesOf(doc);
  if (settings.require !== "attested") return [];
  const root = dirname(file);
  const pins = packageConsumers(root, findPulumiProjects(root).map((p) => p.dir));
  const out: string[] = [];
  for (const t of settings.trusted) {
    const signer = trustedSigner(t, read);
    const catalog = await readCatalog(t.registry, { env: o.env, tokenEnv: t.tokenEnv, fetch: o.fetch });
    if (!catalog) throw new PackageTrustError(`${t.registry} has no release catalog, so packages.require cannot check its packages`);
    for (const pin of pins) {
      const component = catalog.components.find((c) => componentNames(c).some((n) => namesPackage(pin.kind, pin, n)));
      if (component) out.push(...refusalOf(pin, component, signer));
    }
  }
  return out;
}

/** The names a catalog's component is used by. */
export function componentNames(c: CatalogComponent): string[] {
  const f = c.fields[ENGINE] ?? {};
  return [...(typeof f.address === "string" ? [f.address] : []), ...(Array.isArray(f.names) ? f.names.filter((n): n is string => typeof n === "string") : [])];
}

function refusalOf(pin: PackageConsumer, component: CatalogComponent, signer: TrustedSigner): string[] {
  const say = (why: string): string[] => [`${pin.file}: ${pin.pkg}${pin.version ? ` ${pin.version}` : ""}: ${why}; packages.require: attested takes a signed release at an exact version`];
  if (pin.version === null) return say(pin.unpinned ?? "it names no version");
  const version = component.versions.find((v) => plain(v.version) === plain(pin.version));
  if (!version) return say("the publisher's catalog lists no such version");
  if (version.status.state === "yanked") return say(`the version is yanked${version.status.reason ? ` (${version.status.reason})` : ""}`);
  const why = untrusted(component, version, signer, (names) => names.some((n) => namesPackage(pin.kind, pin, n)));
  return why ? say(why) : [];
}

/** {@link requiredRefusals} for `check` and `preview`: prints the refusals under `command`, and says whether there were any. */
export async function requireRefuses(o: RequireInput, command: string, err: (line: string) => void): Promise<boolean> {
  let refusals: string[];
  try {
    refusals = await requiredRefusals(o);
  } catch (e) {
    refusals = [`packages.require could not be checked: ${(e as Error).message}`];
  }
  for (const r of refusals) err(`${PRODUCT} ${command}: ${r}`);
  return refusals.length > 0;
}
