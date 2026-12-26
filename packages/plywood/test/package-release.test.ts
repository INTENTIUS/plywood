/**
 * A Pulumi component package released with `plywood release` (plywood#32):
 * chant's release commands through plywood's bin, in a repository that holds
 * a Python component package. The cut runs the package's tests first, and a
 * failing test refuses it; the publish uploads the files the cut recorded to
 * a package index; and a yank is recorded on the ledger.
 *
 * The index is a server on 127.0.0.1 that takes PyPI's upload API, and the
 * origin is a bare repository, so nothing leaves the machine.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import type { ReleaseCatalog } from "@intentius/chant/lifecycle/release-catalog";
import { afterEach, describe, expect, it } from "vitest";
import { EXIT } from "../src/exit-codes";
import { pair } from "./package-fixtures";

const TOKEN = "pypi-test-0123456789abcdef";
const HERE = process.cwd();

let server: Server | undefined;
afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));

/** A package index: the simple API over what was uploaded, and the uploads with their authorization. */
async function index() {
  const uploads: { name: string; auth: string | undefined; body: string }[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.method === "POST") {
        const body = Buffer.concat(chunks).toString("latin1");
        uploads.push({ name: /filename="([^"]+)"/.exec(body)?.[1] ?? "", auth: req.headers.authorization, body });
        res.writeHead(200).end();
        return;
      }
      if (uploads.length === 0) return void res.writeHead(404).end();
      const files = uploads.map((u) => ({ filename: u.name, url: `/files/${u.name}`, hashes: { sha256: /name="sha256_digest"\r\n\r\n([0-9a-f]{64})/.exec(u.body)?.[1] } }));
      res.writeHead(200, { "content-type": "application/vnd.pypi.simple.v1+json" }).end(JSON.stringify({ meta: { "api-version": "1.0" }, name: "acme-bucket", files }));
    });
  });
  await new Promise<void>((up) => server!.listen(0, "127.0.0.1", up));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, uploads };
}

/** The package's repository, whose release checks run `sh test.sh`, on a commit whose checks passed. */
function packageRepo(indexUrl: string, more: { files?: Record<string, string>; env?: NodeJS.ProcessEnv } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plywood-package-"));
  const dir = join(root, "repo");
  mkdirSync(join(dir, "acme_bucket"), { recursive: true });
  const files: Record<string, string> = {
    "PulumiPlugin.yaml": "runtime: python\n",
    "acme_bucket/__init__.py": "VERSION = 'dev'\n",
    // Stands for the package's build: an sdist whose version is the release's label.
    "build.sh": [
      "set -e",
      'name="acme_bucket-$CHANT_RELEASE_LABEL"',
      'mkdir -p dist "build/$name"',
      'cp -R PulumiPlugin.yaml acme_bucket "build/$name/"',
      'printf "Metadata-Version: 2.1\\nName: acme-bucket\\nVersion: %s\\n" "$CHANT_RELEASE_LABEL" > "build/$name/PKG-INFO"',
      'tar -czf "dist/$name.tar.gz" -C build "$name"',
      "",
    ].join("\n"),
    "test.sh": 'grep -q "runtime: python" PulumiPlugin.yaml\n',
    "chant.config.ts": `export default {
  release: {
    green: "chant",
    artifacts: [{ name: "python", build: "sh build.sh", outputs: ["dist/*.tar.gz"] }],
    check: ["sh test.sh"],
    publish: [{ type: "pypi", files: ["artifact:python"], uploadUrl: "${indexUrl}/legacy/", simpleUrl: "${indexUrl}/simple/", tokenEnv: "ACME_PYPI_TOKEN" }],
  },
};
`,
    ".gitignore": "node_modules/\ndist/\nbuild/\n",
    ...more.files,
  };
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ACME_PYPI_TOKEN: TOKEN,
    ...more.env,
    GIT_AUTHOR_NAME: "ana", GIT_AUTHOR_EMAIL: "ana@example.com", GIT_COMMITTER_NAME: "ana", GIT_COMMITTER_EMAIL: "ana@example.com",
  };
  for (const k of ["GIT_DIR", "CHANT_ENV", "CI", "GITHUB_ACTIONS", "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"]) delete env[k];
  const git = (...args: string[]): string => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  spawnSync("git", ["init", "-q", "--bare", join(root, "origin.git")]);
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", join(root, "origin.git"));
  const merge = (message: string): void => {
    git("add", "-A");
    git("commit", "-qm", message);
    git("push", "-q", "origin", "main");
    git("tag", "-a", `ci/green/${git("rev-parse", "HEAD")}`, "-m", "green");
  };
  /** One command as a process of its own. It is not spawnSync, since the index answers from this process. */
  const plywood = (...args: string[]) =>
    new Promise<{ code: number; text: string }>((done) => {
      const p = spawn(process.execPath, [join(HERE, "node_modules", "tsx", "dist", "cli.mjs"), join(HERE, "packages", "plywood", "src", "bin.ts"), ...args], { cwd: dir, env });
      let text = "";
      p.stdout.on("data", (d) => (text += d));
      p.stderr.on("data", (d) => (text += d));
      p.on("close", (code) => done({ code: code ?? 1, text: stripVTControlCharacters(text) }));
    });
  merge("feat: a bucket component");
  return { dir, git, merge, plywood };
}

describe("a Pulumi component package released with plywood release", () => {
  it("tests the package, uploads the files the cut recorded once, and records a yank", async () => {
    const { url, uploads } = await index();
    const r = packageRepo(url);

    const cut = await r.plywood("release", "cut", "1.2.0", "--yes");
    expect(cut.code, cut.text).toBe(EXIT.done);
    expect(r.git("tag", "--list", "release/*")).toBe("release/1.2.0");
    expect(uploads).toEqual([]);

    const publish = await r.plywood("release", "publish", "1.2.0", "--yes");
    expect(publish.code, publish.text).toBe(EXIT.done);
    expect(uploads.map((u) => u.name)).toEqual(["acme_bucket-1.2.0.tar.gz"]);
    expect(uploads[0]!.auth).toBe(`Basic ${Buffer.from(`__token__:${TOKEN}`).toString("base64")}`);
    expect(publish.text).not.toContain(TOKEN);

    // A second publish of the same release sends nothing.
    const again = await r.plywood("release", "publish", "1.2.0", "--yes");
    expect(again.code, again.text).toBe(EXIT.done);
    expect(uploads).toHaveLength(1);

    const yank = await r.plywood("release", "yank", "1.2.0", "--reason", "wrong default region", "--yes");
    expect(yank.code, yank.text).toBe(EXIT.done);
    // The ledger holds the status. PyPI's API has no yank, so the index still serves the file, and the output says so.
    expect(yank.text).toContain("can't deprecate, yank or restore a version");
    expect((await r.plywood("release", "list")).text).toMatch(/1\.2\.0.*yanked/s);
  }, 120_000);

  it("writes the signed release catalog after the publish, and once for a release published twice", async () => {
    const { url } = await index();
    const store = join(mkdtempSync(join(tmpdir(), "plywood-catalog-")), "store");
    const { secret } = pair();
    const r = packageRepo(url, {
      files: { "plywood.yml": `packages:\n  publish: ${pathToFileURL(store).href}\n  list: { acme-bucket: { path: ., names: [acme-bucket] } }\n  attest: { key_secret: PACKAGE_KEY }\n` },
      env: { PACKAGE_KEY: secret },
    });
    const file = join(store, "catalog/index.json");
    expect((await r.plywood("release", "cut", "1.2.0", "--yes")).code).toBe(EXIT.done);
    // A publish with no --yes is a dry run, and writes no catalog.
    await r.plywood("release", "publish", "1.2.0");
    expect(existsSync(file)).toBe(false);
    for (let i = 0; i < 2; i++) {
      const publish = await r.plywood("release", "publish", "1.2.0", "--yes");
      expect(publish.code, publish.text).toBe(EXIT.done);
      expect(publish.text).not.toContain(secret.split("\n")[1]);
      const [component] = (JSON.parse(readFileSync(file, "utf8")) as ReleaseCatalog).components;
      expect(component!.versions.map((v) => [v.version, v.attestation.state, v.commit])).toEqual([["1.2.0", "signed", r.git("rev-parse", "release/1.2.0^{commit}")]]);
    }
  }, 120_000);

  it("refuses the release when the package's tests fail, and records and uploads nothing", async () => {
    const { url, uploads } = await index();
    const r = packageRepo(url);
    writeFileSync(join(r.dir, "PulumiPlugin.yaml"), readFileSync(join(r.dir, "PulumiPlugin.yaml"), "utf8").replace("python", "nodejs"));
    r.merge("fix: the wrong runtime");

    const cut = await r.plywood("release", "cut", "1.2.0", "--yes");
    expect(cut.code).toBe(EXIT.failed);
    expect(cut.text).toContain("release-check-failed");
    expect(r.git("tag", "--list", "release/*")).toBe("");
    expect(uploads).toEqual([]);
  }, 120_000);
});
