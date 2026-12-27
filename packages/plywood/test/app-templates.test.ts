/**
 * Apps from templates (plywood#40, plywood#41): the command and the MCP tool,
 * against a catalog in a file:// directory, a bare origin and a fake GitHub.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { plywoodMcpHook, plywoodMcpTools, plywoodProposeTools } from "../src/agents";
import { requestApp, templates, templatesContext, request } from "../src/app-templates";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ENV, fakeGitHub, FORGE_ENV, io, KEY, pair, PROJECT, publisher, repo } from "./package-fixtures";

let url = "";
beforeAll(async () => {
  const env = { ...ENV, PACKAGE_KEY: pair().secret };
  const p = await publisher(KEY, env, ["1.2.0", "1.3.0"]);
  await p.write();
  const { packages } = await import("../src/packages");
  expect(await packages(["yank", "bucket", "1.2.0", "--reason", "wrong region"], false, EXIT, io(p.dir, env))).toBe(EXIT.done);
  url = p.url;
}, 60_000);

const shop = (files: Record<string, string> = {}) => repo({ "plywood.yml": `forge: github\ntemplates: { registry: "${url}" }\nstacks: { shop/dev: { dir: shop } }\n`, "shop/Pulumi.yaml": "name: shop\nruntime: yaml\n", ...files });

/** What `plywood request acme/bucket --name orders ... --json` printed, and its exit code. */
async function dry(dir: string, ...more: string[]) {
  const s = io(dir);
  const code = await request(["acme/bucket", "--name", "orders", "--dry-run", ...more], true, EXIT, s);
  return { code, json: JSON.parse(s.said.out[0]!) as Record<string, any>, err: s.said.err.join("\n") };
}

const ORDERS = `# The app orders, from the template acme/bucket. Written by chant from a template request; a rollout moves the version.
# Its secrets are set per stack: pulumi config set --secret <key>, for app_apiKey.
name: "orders"
runtime: yaml
packages:
  bucket:
    source: "github.com/acme/bucket"
    version: "1.3.0"
config:
  app_apiKey:
    secret: true
resources:
  app:
    type: "bucket:index:Bucket"
    properties:
      bucketName: "orders-data"
      apiKey: \${app_apiKey}
`;

describe("plywood request", () => {
  it("lists the branch and the files on a dry run, and pushes nothing", async () => {
    const r = shop();
    const { code, json } = await dry(r.dir, "--input", "bucketName=orders-data");
    expect(code).toBe(EXIT.done);
    expect(json).toMatchObject({ branch: "request/bucket/orders", files: ["apps/orders/Pulumi.yaml", "apps/orders/Pulumi.dev.yaml"] });
    expect(r.branches()).toEqual(["main"]);
  }, 30_000);

  it("opens one pull request whose project pins the version, and leaves the secret to a person", async () => {
    const r = shop();
    const forge = fakeGitHub();
    const c = templatesContext(r.dir, { env: FORGE_ENV, fetch: forge.fetch });
    const ask = () => requestApp(c, { template: "acme/bucket", name: "orders", rawInputs: { bucketName: "orders-data" }, via: "cli", requestedBy: "ana", log: () => {} });
    expect(await ask()).toMatchObject({ ok: true, existing: false, branch: "request/bucket/orders" });
    expect(r.at("request/bucket/orders", "apps/orders/Pulumi.yaml")).toBe(ORDERS);
    expect(r.changed("request/bucket/orders")).toEqual(["apps/orders/Pulumi.dev.yaml", "apps/orders/Pulumi.yaml"]);
    expect(await ask()).toMatchObject({ ok: true, existing: true });
    expect(forge.pulls).toHaveLength(1);
  }, 30_000);

  it.each([["merge", "", []], ["release", "promotion: [dev, prod]\n", [".chant/pipeline.ts"]]] as const)("in a repository plywood set up for %s, brings the files that have the pipeline preview the app", async (_mode, promotion, more) => {
    const r = repo({ "plywood.yml": `forge: github\ntemplates: { registry: "${url}" }\n${promotion}`, "package.json": '{"name":"shop","private":true}\n', "shop/Pulumi.yaml": "name: shop\nruntime: yaml\n", "shop/Pulumi.dev.yaml": "config: {}\n", "shop/Pulumi.prod.yaml": "config: {}\n", ".gitignore": "node_modules\n" });
    symlinkSync(join(import.meta.dirname, "../../../node_modules"), join(r.dir, "node_modules"));
    const init = async () => {
      const was = process.cwd();
      process.chdir(r.dir);
      try {
        expect(await runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, { ...io(r.dir), env: {} })).toMatchObject({ ok: true });
      } finally {
        process.chdir(was);
      }
    };
    await init();
    r.git("add", ".");
    r.git("commit", "-qm", "ci: plywood");
    r.git("push", "-q", "origin", "main");

    const forge = fakeGitHub();
    const c = templatesContext(r.dir, { env: FORGE_ENV, fetch: forge.fetch });
    expect(await requestApp(c, { template: "acme/bucket", name: "orders", rawInputs: { bucketName: "orders-data" }, via: "form", requestedBy: "ana", log: () => {} })).toMatchObject({ ok: true });
    const branch = "request/bucket/orders";
    expect(r.changed(branch).filter((f) => !f.startsWith("apps/orders/"))).toEqual([".chant/op-waves/pulumi-up.spec.json", ...more, "chant.workspace.json", "ops/pulumi-up.op.ts", "plywood.component.ts"]);
    expect(r.at(branch, "chant.workspace.json")).toContain("apps/orders");
    // The branch is as `plywood init` leaves it, so a person has nothing left to write.
    r.git("fetch", "-q", "origin", branch);
    r.git("checkout", "-q", "FETCH_HEAD");
    await init();
    expect(r.git("status", "--porcelain")).toBe("");
  }, 60_000);

  it.runIf(spawnSync("pulumi", ["version"]).status === 0)("writes a project pulumi reads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-app-"));
    writeFileSync(join(dir, "Pulumi.yaml"), ORDERS);
    const env = { ...ENV, PULUMI_BACKEND_URL: `file://${dir}`, PULUMI_CONFIG_PASSPHRASE: "x", PULUMI_SKIP_UPDATE_CHECK: "true" };
    const r = spawnSync("pulumi", ["stack", "init", "dev", "--cwd", dir, "--non-interactive"], { env, encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
  }, 60_000);

  it("refuses a yanked version, an unknown input, a taken name and a secret, and pushes nothing", async () => {
    const r = shop({ "apps/orders/Pulumi.yaml": PROJECT("1.3.0", "orders") });
    const codes = async (...more: string[]) => {
      const { code, json } = await dry(r.dir, ...more);
      expect(code).toBe(EXIT.failed);
      return json.refusals.map((x: { code: string }) => x.code) as string[];
    };
    const other = shop();
    const refused = async (...more: string[]) => {
      const { code, json, err } = await dry(other.dir, ...more);
      expect(code).toBe(EXIT.failed);
      return { codes: json.refusals.map((x: { code: string }) => x.code) as string[], text: JSON.stringify(json) + err };
    };
    expect((await refused("--version", "1.2.0", "--input", "bucketName=x")).codes).toEqual(["not-active"]);
    expect((await refused("--input", "bucketName=x", "--input", "colour=red")).codes).toEqual(["unknown-input"]);
    const secret = await refused("--input", "bucketName=x", "--input", "apiKey=hunter2-secret");
    expect(secret.codes).toEqual(["sensitive-input"]);
    expect(secret.text).not.toContain("hunter2");
    expect(await codes("--input", "bucketName=x")).toEqual(["app-exists"]);
    expect([...r.branches(), ...other.branches()]).toEqual(["main", "main"]);
  }, 30_000);
});

describe("plywood templates", () => {
  const said = async (dir: string, ...args: string[]) => {
    const s = io(dir);
    expect(await templates(args, true, EXIT, s), s.said.err.join("\n")).toBe(EXIT.done);
    return JSON.parse(s.said.out[0]!) as Record<string, any>;
  };
  it("lists the templates, and the apps with their version, add-ons and upgrade", async () => {
    const r = shop({ "apps/orders/Pulumi.yaml": PROJECT("1.2.0", "orders") });
    const list = await said(r.dir);
    expect(list.templates).toMatchObject([{ template: "acme/bucket", kind: "app", latest: "1.3.0" }]);
    expect(list.templates[0].versions.map((v: { version: string }) => v.version)).toEqual(["1.3.0"]);
    expect((await said(r.dir, "acme/bucket")).templates[0].fields.map((f: { name: string }) => f.name)).toEqual(["bucketName", "apiKey"]);
    expect((await said(r.dir, "apps")).apps).toMatchObject([{ app: "orders", root: "apps/orders", template: "acme/bucket", version: "1.2.0", yanked: true, upgrade: "1.3.0", addons: [] }]);
    expect((await said(r.dir, "apps", "--template", "acme/queue")).apps).toEqual([]);
  }, 30_000);

  it("takes a trusted publisher's version only when its statement verifies", async () => {
    const r = repo({ "plywood.yml": `packages: { trusted: [{ registry: "${url}", key: k.pub }] }\ntemplates: { registry: "${url}" }\n`, "k.pub": pair().pub });
    // The catalog calls it signed; the key this repository trusts did not sign it.
    expect((await said(r.dir)).templates).toEqual([]);
  }, 30_000);
});

describe("the template tools over MCP", () => {
  it("lists templates on both servers and request_from_template with --propose only", () => {
    const names = (propose: boolean) => plywoodMcpHook(undefined, propose).tools({ cwd: ".", propose } as never).map((t) => t.name);
    expect(names(false)).toContain("templates");
    expect(names(false)).not.toContain("request_from_template");
    expect(names(true)).toEqual(expect.arrayContaining(["templates", "request_from_template"]));
  });

  it("opens one pull request, says it came over mcp, and returns the open one the second time", async () => {
    const r = shop();
    const forge = fakeGitHub();
    const ctx = { cwd: r.dir, env: FORGE_ENV, fetch: forge.fetch };
    const tool = plywoodProposeTools(ctx).find((t) => t.name === "request_from_template")!;
    const args = { template: "acme/bucket", name: "orders", inputs: { bucketName: "orders-data" } };
    expect(await tool.handler(args)).toMatchObject({ branch: "request/bucket/orders", pull_request: 1, existing: false });
    expect(await tool.handler(args)).toMatchObject({ pull_request: 1, existing: true });
    expect(forge.pulls).toHaveLength(1);
    expect(forge.pulls[0]!.body).toMatch(/\bmcp\b/);
    expect(await plywoodMcpTools(ctx).find((t) => t.name === "templates")!.handler({})).toMatchObject({ templates: [{ template: "acme/bucket" }], apps: [] });
  }, 30_000);

  it("refuses a sensitive input and pushes nothing", async () => {
    const r = shop();
    const forge = fakeGitHub();
    const tool = plywoodProposeTools({ cwd: r.dir, env: FORGE_ENV, fetch: forge.fetch }).find((t) => t.name === "request_from_template")!;
    const said = await (tool.handler({ template: "acme/bucket", name: "orders", inputs: { bucketName: "x", apiKey: "hunter2-secret" } }) as Promise<unknown>).then(() => "", (e: Error) => e.message);
    expect(said).toContain("sensitive-input");
    expect(said).not.toContain("hunter2");
    expect([r.branches(), forge.pulls]).toEqual([["main"], []]);
  }, 30_000);
});
