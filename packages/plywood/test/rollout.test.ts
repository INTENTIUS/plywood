/**
 * `plywood rollout` (plywood#34, plywood#42): three apps on one package, a
 * bare origin, a fake GitHub and a package manager that is a function.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { driftIssueMarker } from "@intentius/chant/drift-issue";
import { spawnPinExec, type PinExec } from "@intentius/chant-lexicon-pulumi/pin";
import { EXIT } from "../src/exit-codes";
import { pinEnvironment, PIN_VARIABLES, rollout, type RolloutDeps } from "../src/rollout";
import { ENV, fakeGitHub, FORGE_ENV, io, KEY, pair, PROJECT, publisher, repo } from "./package-fixtures";

let url = "";
beforeAll(async () => {
  const p = await publisher(KEY, { ...ENV, PACKAGE_KEY: pair().secret }, ["1.2.0", "1.3.0"]);
  await p.write();
  url = p.url;
}, 60_000);

const APPS = Object.fromEntries(["orders", "billing", "search"].map((a) => [`apps/${a}/Pulumi.yaml`, PROJECT("1.2.0", a)]));
const STACKS = `stacks:
  orders/dev: { dir: apps/orders }
  billing/dev: { dir: apps/billing }
  search/dev: { dir: apps/search }
waves:
  canary: [orders/dev]
`;
const infra = (more = "", files: Record<string, string> = {}) => repo({ "plywood.yml": `forge: github\ntemplates: { registry: "${url}" }\n${STACKS}${more}`, ...APPS, ...files });

const NOW = Date.parse("2026-12-21T00:00:00Z");
async function run(dir: string, args: string[], deps: RolloutDeps) {
  const s = io(dir, FORGE_ENV);
  const code = await rollout(args, true, EXIT, s, { now: () => NOW, ...deps });
  return { code, json: JSON.parse(s.said.out[0] ?? "{}") as Record<string, any>, err: s.said.err.join("\n") };
}
const roots = (r: Record<string, any>) => r.waves.map((w: { parts: { roots: string[] }[] }) => w.parts.flatMap((p) => p.roots));

describe("a template's upgrade", () => {
  it("plans the canary app first on a dry run, and opens nothing", async () => {
    const r = infra();
    const forge = fakeGitHub();
    const { code, json, err } = await run(r.dir, ["acme/bucket", "1.3.0"], forge);
    expect(code, err).toBe(EXIT.done);
    expect(json.status).toBe("would-open");
    expect(roots(json)).toEqual([["apps/orders"], ["apps/billing", "apps/search"]]);
    expect([forge.pulls, r.branches()]).toEqual([[], ["main"]]);
  }, 60_000);

  it("opens wave 1 with the changelog, then wave 2 once wave 1 is updated", async () => {
    const r = infra();
    const forge = fakeGitHub();
    const step = () => run(r.dir, ["bucket", "1.3.0", "--apply"], forge);
    const first = await step();
    expect(first.json.status, first.err).toBe("opened");
    const branch = "plywood/rollout/acme-bucket-1.3.0/wave-1";
    expect(forge.pulls[0]!.head.ref).toBe(branch);
    expect(forge.pulls[0]!.title).toBe("Upgrade bucket to 1.3.0: orders (wave 1 of 2)");
    expect(forge.pulls[0]!.body.replace(/\([0-9a-f]{7}\)/g, "(<sha>)").split("\n<!--")[0]).toMatchInlineSnapshot(`
      "<!-- plywood-rollout {"kind":"package","name":"acme/bucket","from":"1.2.0","to":"1.3.0","wave":1,"waves":2,"roots":["apps/orders"]} -->
      Wave 1 of 2 (canaries): upgrade the apps made from acme/bucket to 1.3.0.

      This pull request moves the template's pin in these projects:

      - \`apps/orders\` from 1.2.0

      Changes in 1.3.0:

      - bucket: what 1.3.0 adds, thanks to @​bo (<sha>)

      Wave 2 opens on a later run, once every pull request of this wave has merged and its roots have applied."
    `);
    expect(r.changed(branch)).toEqual(["apps/orders/Pulumi.yaml"]);
    expect(r.at(branch, "apps/orders/Pulumi.yaml")).toBe(PROJECT("1.3.0", "orders"));

    // The wave is open: another step opens nothing.
    await step();
    expect(forge.pulls).toHaveLength(1);
    r.git("fetch", "-q", "origin");
    r.git("merge", "-q", "--no-edit", `origin/${branch}`);
    r.git("push", "-q", "origin", "main");
    forge.merge(1);
    expect((await step()).json.status).toBe("opened");
    expect(forge.pulls[1]!.title).toBe("Upgrade bucket to 1.3.0: billing, search (wave 2 of 2)");
  }, 60_000);

  it("stops at a wave whose update failed, and names its project", async () => {
    const r = infra();
    const forge = fakeGitHub();
    await run(r.dir, ["acme/bucket", "1.3.0", "--apply"], forge);
    r.git("fetch", "-q", "origin");
    r.git("merge", "-q", "--no-edit", "origin/plywood/rollout/acme-bucket-1.3.0/wave-1");
    r.git("push", "-q", "origin", "main");
    forge.merge(1, "failure");
    const { code, json } = await run(r.dir, ["acme/bucket", "1.3.0", "--apply"], forge);
    expect(code).toBe(EXIT.failed);
    expect(json.stop).toContain("apps/orders");
    expect(forge.pulls).toHaveLength(1);
  }, 60_000);

  it("refuses a version the catalog does not list", async () => {
    const { code, json } = await run(infra().dir, ["acme/bucket", "9.0.0"], fakeGitHub());
    expect([code, json.error]).toEqual([EXIT.failed, "the catalog lists no version 9.0.0 of acme/bucket"]);
  }, 60_000);
});

describe("rollouts.watch and rollouts.soak", () => {
  it("starts a rollout for a newer release, and continues it", async () => {
    const r = infra("rollouts: { watch: [{ package: acme/bucket, follow: [minor] }] }\n");
    const forge = fakeGitHub();
    const first = await run(r.dir, ["--continue", "--apply"], forge);
    expect(first.code, first.err).toBe(EXIT.done);
    expect(first.json.rollouts).toEqual([]);
    expect(forge.pulls.map((p) => p.title)).toEqual(["Upgrade bucket to 1.3.0: orders (wave 1 of 2)"]);
    const second = await run(r.dir, ["--continue", "--apply"], forge);
    expect(second.json.rollouts).toHaveLength(1);
    expect(forge.pulls).toHaveLength(1);
  }, 60_000);

  it("leaves a release alone that is younger than min_age or a bump it does not follow", async () => {
    for (const rule of ["follow: [patch]", "min_age: 60d"]) {
      const forge = fakeGitHub();
      expect((await run(infra(`rollouts: { watch: [{ package: acme/bucket, ${rule} }] }\n`).dir, ["--continue", "--apply"], forge)).code).toBe(EXIT.done);
      expect(forge.pulls).toEqual([]);
    }
  }, 60_000);

  it("holds wave 2 until the soak is up", async () => {
    const r = infra("rollouts: { soak: { duration: 2d, checks: [drift, apply] } }\n");
    const forge = fakeGitHub();
    const step = (now: number) => run(r.dir, ["acme/bucket", "1.3.0", "--apply"], { ...forge, now: () => now });
    await step(NOW);
    r.git("fetch", "-q", "origin");
    r.git("merge", "-q", "--no-edit", "origin/plywood/rollout/acme-bucket-1.3.0/wave-1");
    r.git("push", "-q", "origin", "main");
    forge.merge(1);
    expect((await step(NOW)).json.status).toBe("soaking");
    expect(forge.pulls).toHaveLength(1);
    // The time is up, and the canary's stack has a drift issue open.
    forge.issues.push({ number: 9, html_url: "https://github.com/acme/shop/issues/9", title: "drift", body: driftIssueMarker("plywood", "orders/dev"), state: "open", user: { login: "github-actions[bot]" } });
    const drifted = await step(NOW + 2 * 86_400_000);
    expect(drifted.json.status).toBe("soaking");
    expect(JSON.stringify(drifted.json)).toContain("names apps/orders");
    forge.issues.pop();
    expect((await step(NOW + 2 * 86_400_000)).json.status).toBe("opened");
  }, 60_000);

  it("counts the soak from the time the wave's pull request merged", async () => {
    const r = infra("rollouts: { soak: 2d }\n");
    const forge = fakeGitHub();
    const step = (now: number) => run(r.dir, ["acme/bucket", "1.3.0", "--apply"], { ...forge, now: () => now });
    await step(NOW);
    r.git("fetch", "-q", "origin");
    r.git("merge", "-q", "--no-edit", "origin/plywood/rollout/acme-bucket-1.3.0/wave-1");
    r.git("push", "-q", "origin", "main");
    // The pull request waits three days for its merge.
    const merged = NOW + 3 * 86_400_000;
    forge.merge(1, "success", new Date(merged).toISOString());
    expect((await step(merged + 86_400_000)).json.status).toBe("soaking");
    expect((await step(merged + 2 * 86_400_000)).json.status).toBe("opened");
  }, 60_000);
});

describe("a package in several repositories", () => {
  it("opens one pull request per repository, the canary repository first, with its lock file", async () => {
    const pkg = (version: string) => `${JSON.stringify({ name: "x", private: true, dependencies: { "@acme/queue": version } }, null, 2)}\n`;
    const lock = (version: string) => `${JSON.stringify({ name: "x", lockfileVersion: 3, requires: true, packages: { "": { dependencies: { "@acme/queue": version } }, "node_modules/@acme/queue": { version } } }, null, 2)}\n`;
    const files = { "Pulumi.yaml": "name: x\nruntime: nodejs\n", "package.json": pkg("2.0.0"), "package-lock.json": lock("2.0.0") };
    const [own, orders, search] = [repo({ "plywood.yml": "forge: github\nrollouts: { repositories: [acme/orders, acme/search], canary: [acme/orders] }\n" }), repo(files), repo(files)];
    const ran: string[] = [];
    const exec: PinExec = (argv, cwd) => {
      ran.push(argv.join(" "));
      writeFileSync(join(cwd, "package-lock.json"), lock("2.1.0"));
      return { status: 0, output: "" };
    };
    const forge = fakeGitHub();
    const deps = { ...forge, exec, cloneUrl: (name: string) => (name === "acme/orders" ? orders : search).origin };
    const { code, json, err } = await run(own.dir, ["@acme/queue", "2.1.0", "--apply"], deps);
    expect(code, err).toBe(EXIT.done);
    expect(json.waves.map((w: { parts: { project: string }[] }) => w.parts.map((p) => p.project))).toEqual([["acme/orders"], ["acme/search"]]);
    expect(forge.pulls.map((p) => p.base.repo.full_name)).toEqual(["acme/orders"]);
    expect(orders.changed("plywood/rollout/acme-queue-2.1.0/wave-1")).toEqual(["package-lock.json", "package.json"]);
    expect(ran[0]).toContain("npm");
    expect(search.branches()).toEqual(["main"]);
  }, 60_000);
});

describe("the package manager's environment", () => {
  it("holds no token, role or key of the job's", () => {
    const secrets = ["CHANT_GITHUB_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "CI_JOB_TOKEN", "FORGEJO_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_ROLE_ARN", "GOOGLE_APPLICATION_CREDENTIALS", "ARM_CLIENT_SECRET", "PULUMI_ACCESS_TOKEN", "PULUMI_CONFIG_PASSPHRASE", "ACTIONS_ID_TOKEN_REQUEST_TOKEN", "NPM_TOKEN", "SSH_AUTH_SOCK"];
    const env = pinEnvironment({ PATH: "/bin", HOME: "/home/ana", ...Object.fromEntries(secrets.map((s) => [s, "secret"])) });
    expect(env).toEqual({ PATH: "/bin", HOME: "/home/ana" });
    // What the child process itself sees.
    const child = spawnPinExec(pinEnvironment({ ...process.env, ...Object.fromEntries(secrets.map((s) => [s, "secret"])) }))([process.execPath, "-p", "Object.keys(process.env).join()"], process.cwd());
    expect(child.status).toBe(0);
    expect(child.output.trim().split(",").filter((k) => secrets.includes(k))).toEqual([]);
    expect(PIN_VARIABLES.filter((v) => /TOKEN|SECRET|PASSWORD|PASSPHRASE|CREDENTIAL|_KEY|ROLE/.test(v))).toEqual([]);
  });
});
