/**
 * The release catalog and `packages.require` (plywood#32, plywood#33): a
 * catalog in a file:// directory, a bare repository as origin, a key made
 * here, and chant's fake of the signing authorities.
 */
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import { describe, expect, it } from "vitest";
import { FAKE_FULCIO_URL, FAKE_GITHUB_ISSUER, FAKE_TSA_URL, githubClaims, sigstoreFake } from "@intentius/chant/workspace/trust/keyless-fixture";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { requireRefusals } from "../src/package-trust";
import { CONSUMERS_FILE, packages } from "../src/packages";
import { check } from "../src/stages";
import { DIGEST, ENV, io, KEY, pair, PROJECT, publisher, repo } from "./package-fixtures";

/** A repository that uses the package and trusts the publisher by `trust`. */
function consumer(url: string, trust: string, files: Record<string, string>, version = "1.2.0") {
  return repo({ "plywood.yml": `packages:\n  require: attested\n  trusted:\n    - registry: ${url}\n${trust}`, "shop/Pulumi.yaml": PROJECT(version), ...files });
}

describe("the release catalog", () => {
  it("lists each version with its template, its names and a signature that carries no key", async () => {
    const { secret } = pair();
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: secret });
    await p.write();
    const c = p.read().components[0]!;
    expect(c.fields.pulumi).toEqual({ address: "github.com/acme/bucket", names: ["github.com/acme/bucket", "@acme/bucket"] });
    const v = c.versions[0]!;
    expect([v.version, v.digest, v.attestation.state]).toEqual(["1.2.0", DIGEST, "signed"]);
    expect(v.fields.pulumi).toMatchObject({ type: "bucket:index:Bucket", template: { kind: "app" } });
    expect(readFileSync(join(p.store, "catalog/index.json"), "utf8")).not.toContain(secret.split("\n")[1]);
  }, 60_000);

  it("writes nothing when the signing key is not there, and does not print one it cannot read", async () => {
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: undefined });
    await expect(p.write()).rejects.toThrow(/PACKAGE_KEY, and it is not set/);
    expect(existsSync(join(p.store, "catalog/index.json"))).toBe(false);
    const bad = await publisher(KEY, { ...ENV, PACKAGE_KEY: "s3cret-not-a-key" });
    const said = await bad.write().then(() => "", (e: Error) => e.message);
    expect(said).toMatch(/PACKAGE_KEY is not/);
    expect(said).not.toContain("s3cret");
  }, 60_000);

  it("yanks, deprecates and restores a version, and lists them", async () => {
    const { secret } = pair();
    const env = { ...ENV, PACKAGE_KEY: secret };
    const p = await publisher(KEY, env, ["1.2.0", "1.3.0"]);
    await p.write();
    const run = async (...args: string[]) => {
      const s = io(p.dir, env);
      return { code: await packages(args, true, EXIT, s), json: JSON.parse(s.said.out[0] ?? "{}") as Record<string, any>, err: s.said.err.join("\n") };
    };
    const yank = await run("yank", "bucket", "1.2.0", "--reason", "wrong region", "--use", "1.3.0");
    expect(yank.code, yank.err).toBe(EXIT.done);
    expect((await run()).json.packages[0].versions).toMatchObject([{ version: "1.3.0", status: "active" }, { version: "1.2.0", status: "yanked", reason: "wrong region", use: "1.3.0", attestation: "signed" }]);
    expect((await run("restore", "bucket", "1.2.0")).code).toBe(EXIT.done);
    expect((await run("deprecate", "bucket", "1.2.0", "--reason", "old")).code).toBe(EXIT.done);
    expect((await run()).json.packages[0].versions[1]).toMatchObject({ status: "deprecated", reason: "old" });
    expect((await run("yank", "bucket", "1.2.0")).code).toBe(EXIT.failed);
    expect((await run("yank", "bucket", "9.9.9", "--reason", "x")).code).toBe(EXIT.failed);
  }, 60_000);
});

describe("packages.require: attested", () => {
  it("passes the version the publisher signed, and refuses a range, an unlisted and a yanked one", async () => {
    const { secret, pub } = pair();
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: secret });
    await p.write();
    const refusals = async (version: string) => {
      const c = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pub }, version);
      return requireRefusals({ cwd: c.dir, base: c.git("rev-parse", "HEAD"), env: {} });
    };
    expect(await refusals("1.2.0")).toEqual([]);
    expect((await refusals('">=1.0.0"'))[0]).toContain("takes a signed release at an exact version");
    expect((await refusals("9.0.0"))[0]).toContain("lists no such version");
    const doc = p.read();
    doc.components[0]!.versions[0]!.status = { ...doc.components[0]!.versions[0]!.status, state: "yanked", reason: "wrong region" };
    p.save(doc);
    expect((await refusals("1.2.0"))[0]).toContain("yanked (wrong region)");
  }, 60_000);

  it("refuses another key's signature, no signature, and one moved to another version or digest", async () => {
    const { secret, pub } = pair();
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: secret });
    await p.write();
    const c = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pub });
    const refusals = () => requireRefusals({ cwd: c.dir, base: c.git("rev-parse", "HEAD"), env: {} });
    const signed = p.read();
    const edit = async (change: (v: ReleaseCatalog["components"][number]["versions"][number]) => void) => {
      const doc = structuredClone(signed);
      change(doc.components[0]!.versions[0]!);
      p.save(doc);
      return refusals();
    };
    // The catalog says signed in each of these: its word is not enough.
    expect((await edit((v) => delete v.fields.pulumi!.attestation))[0]).toContain("not signed");
    expect((await edit((v) => (v.digest = `sha256:${"b".repeat(64)}`)))[0]).toContain("names another release");
    c.write({ "shop/Pulumi.yaml": PROJECT("1.4.0") });
    expect((await edit((v) => (v.version = "1.4.0")))[0]).toContain("is for bucket 1.2.0");
    p.save(signed);
    const other = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pair().pub });
    expect(await requireRefusals({ cwd: other.dir, base: other.git("rev-parse", "HEAD"), env: {} })).toHaveLength(1);
  }, 60_000);

  it("holds the base commit's setting and key against the pull request's", async () => {
    const { secret, pub } = pair();
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: secret });
    await p.write();
    const c = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pair().pub });
    const base = c.git("rev-parse", "HEAD");
    c.write({ "keys/acme.pub": pub });
    c.commit("trust another key");
    expect(await requireRefusals({ cwd: c.dir, base, env: {} })).toHaveLength(1);
    c.write({ "plywood.yml": "{}\n" });
    c.commit("no check");
    expect(await requireRefusals({ cwd: c.dir, base, env: {} })).toHaveLength(1);
    // plywood check stops there, before any hook runs.
    const s = io(c.dir);
    expect(await check(["--base", base], false, EXIT, s)).toBe(EXIT.failed);
    expect(s.said.err.join("\n")).toContain("packages.require: attested");
  }, 60_000);

  it("holds the base commit's setting when the pull request renames, moves, deletes or shadows the file", async () => {
    const { secret } = pair();
    const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: secret });
    await p.write();
    const off = "stacks: { shop/dev: {} }\n";
    const cases: Record<string, { change: (c: ReturnType<typeof consumer>) => void; from?: string; file?: string }> = {
      renamed: { change: (c) => (c.git("mv", "plywood.yml", "plywood.yaml"), c.write({ "plywood.yaml": off })) },
      deleted: { change: (c) => void c.git("mv", "plywood.yml", "old.txt") },
      "moved into the project's directory": { change: (c) => (c.git("mv", "plywood.yml", "shop/plywood.yml"), c.write({ "shop/plywood.yml": off })), from: "shop" },
      "shadowed by a file nearer the command": { change: (c) => c.write({ "shop/plywood.yml": off }), from: "shop" },
      "shadowed by one that --file names": { change: (c) => c.write({ "ci/plywood.yml": off }), file: "ci/plywood.yml" },
    };
    for (const [name, { change, from, file }] of Object.entries(cases)) {
      const c = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pair().pub });
      const base = c.git("rev-parse", "HEAD");
      change(c);
      c.commit(name);
      const refused = await requireRefusals({ cwd: join(c.dir, from ?? "."), ...(file ? { file: join(c.dir, file) } : {}), base, env: {} });
      expect(refused, name).toHaveLength(1);
      expect(refused[0], name).toContain("packages.require: attested");
    }
    // A pull request may turn the check on.
    const c = consumer(p.url, "      key: keys/acme.pub\n", { "keys/acme.pub": pair().pub });
    const on = readFileSync(join(c.dir, "plywood.yml"), "utf8");
    c.write({ "plywood.yml": off });
    const base = c.commit("off");
    expect(await requireRefusals({ cwd: c.dir, base, env: {} })).toEqual([]);
    c.write({ "plywood.yml": on });
    expect(await requireRefusals({ cwd: c.dir, base, env: {} })).toHaveLength(1);
  }, 60_000);

  it("signs with the job's identity and checks who that was", async () => {
    const fake = sigstoreFake();
    const claims = githubClaims("acme/bucket", "chant-release.yml","refs/heads/main");
    const attest = `  attest: { identity: oidc, fulcio: ${FAKE_FULCIO_URL}, timestamp: ${FAKE_TSA_URL} }\n`;
    const p = await publisher(attest, { ...ENV, ...fake.jobEnv(claims) }, ["1.2.0"], fake.fetch);
    await p.write();
    const refusals = (subject: string) => {
      const c = consumer(p.url, `      issuer: ${FAKE_GITHUB_ISSUER}\n      subject: "${subject}"\n`, { ".chant/trusted_root.json": fake.trustedRoot });
      return requireRefusals({ cwd: c.dir, base: c.git("rev-parse", "HEAD"), env: {} });
    };
    const signer = "https://github.com/acme/bucket/.github/workflows/chant-release.yml@refs/heads/main";
    expect(await refusals(signer)).toEqual([]);
    expect(await refusals(signer.replace("acme/bucket", "mallory/bucket"))).toHaveLength(1);
  }, 60_000);

  it("refuses when the publisher's catalog cannot be read", async () => {
    const c = consumer(pathToFileURL(join(tmpdir(), "plywood-no-such-catalog")).href, "      key: k.pub\n", { "k.pub": pair().pub });
    const s = io(c.dir);
    expect(await check(["--base", c.git("rev-parse", "HEAD")], false, EXIT, s)).toBe(EXIT.failed);
    expect(s.said.err.join("\n")).toContain("could not be checked");
  }, 60_000);
});

describe("plywood packages consumers", () => {
  it("writes the versions the projects pin, and --check fails when the file is behind", async () => {
    const r = repo({ "plywood.yml": "{}\n", "shop/Pulumi.yaml": PROJECT("1.2.0") });
    expect(await packages(["consumers", "--check"], false, EXIT, io(r.dir))).toBe(EXIT.failed);
    expect(await packages(["consumers"], false, EXIT, io(r.dir))).toBe(EXIT.done);
    expect(JSON.parse(readFileSync(join(r.dir, CONSUMERS_FILE), "utf8"))).toMatchObject({ pins: [{ package: "github.com/acme/bucket", version: "1.2.0", project: "shop" }] });
    expect(await packages(["consumers", "--check"], false, EXIT, io(r.dir))).toBe(EXIT.done);
    r.write({ "shop/Pulumi.yaml": PROJECT("1.3.0") });
    expect(await packages(["consumers", "--check"], false, EXIT, io(r.dir))).toBe(EXIT.failed);
  });
});

describe("the packages, templates and rollouts keys", () => {
  const problems = (text: string) => checkConfig(parseConfig(text)).map((p) => `${p.severity} ${p.key}`);
  it("takes them all with no warning", () => {
    expect(problems(`packages:
  publish: s3://acme/registry
  list: { bucket: { path: ., source: github.com/acme/bucket } }
  attest: { identity: oidc }
  require: attested
  trusted: [{ registry: "https://registry.acme.dev", key: keys/acme.pub }]
templates: { registry: "https://registry.acme.dev", apps: "apps/{name}", require: signed, token_env: PLYWOOD_BOT_TOKEN }
rollouts:
  schedule: "0 * * * *"
  token_env: PLYWOOD_BOT_TOKEN
  watch: [{ package: acme/bucket, follow: [patch], min_age: 24h }]
  soak: { duration: 24h, checks: [drift, apply], overrides: { "acme/*": 1h } }
  repositories: [acme/orders]
  canary: [acme/orders]
`)).toEqual([]);
  });
  it("refuses a key in the file, a check nobody signs for, and a canary off the list", () => {
    expect(problems("packages: { publish: 's3://a/b', list: { b: { names: [b] } }, attest: { key_secret: '-----BEGIN' } }\n")).toEqual(["error packages.attest.key_secret"]);
    expect(problems("packages: { require: attested }\n")).toEqual(["error packages.require"]);
    expect(problems("rollouts: { canary: [acme/x], schedule: '0 * * *', token_env: 'ghp-x' }\n")).toEqual(["error rollouts.schedule", "error rollouts.token_env", "error rollouts.canary"]);
    expect(problems("templates: { token_env: 'ghp-x' }\n")).toEqual(["error templates.token_env"]);
  });
});
