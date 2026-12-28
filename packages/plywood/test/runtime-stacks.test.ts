/**
 * `apply.runtime.stacks`: production updates on a machine and the other
 * stacks on the forge's runner, in the jobs `plywood init` and `plywood ci`
 * write on each forge and in the identities `config identities`, `forge
 * check` and `config check` name. No cloud is called.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobBlocks } from "@intentius/chant/ci-own-jobs";
import { afterEach, describe, expect, it } from "vitest";
import { configCheck, withUpTrust } from "../src/config-check";
import { applyRuntimeOf } from "../src/config/apply";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { chantForgeCheck, configIdentities, forgeCheck, setChantForgeCheckForTests } from "../src/identities";
import { runInit } from "../src/init";
import { ci, readWavesSpec, type StageIo } from "../src/stages";
import { withoutStartGuard } from "./start-guard";

afterEach(() => setChantForgeCheckForTests("reset"));

const FORGES = ["github", "forgejo", "gitlab"] as const;
type Forge = (typeof FORGES)[number];
const ROLE = "arn:aws:iam::111111111111:role";
const IDENTITY = [
  "identity:",
  `  preview: { aws: "${ROLE}/preview" }`,
  `  up: { aws: "${ROLE}/up" }`,
  "  stacks:",
  `    "*/prod": { preview: { aws: "${ROLE}/prod-preview" }, up: { aws: "${ROLE}/prod-up" } }`,
  "",
].join("\n");
const STACKS = "stacks: { shop/dev: {}, shop/prod: {} }\n";
const PROD = 'runtime: { on: fly, stacks: ["*/prod"], profile: prod }';
const CONFIG = `export default { lexicons: ["pulumi"], fly: { profiles: { prod: { app: "acme-ops", region: "fra", identity: { aws: { roleArn: "${ROLE}/machine" } } } } } };\n`;
/** Two projects, of which the runtime covers one in prod. */
const TWO_PROJECTS = `stacks: { net/dev: { dir: net }, net/prod: { dir: net }, shop/dev: {}, shop/prod: {} }\n${IDENTITY}`;
const SHOP_PROD = "runtime: { on: fly, stacks: [shop/prod], profile: prod }";

const problems = (yml: string) => checkConfig(parseConfig(yml)).filter((p) => p.severity === "error").map((p) => [p.key, p.message]);

function files(forge: Forge, yml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "plywood-runtime-stacks-"));
  mkdirSync(join(dir, ".git"));
  for (const [project, at] of [["shop", "."], ...(yml.includes("net/") ? [["net", "net"]] : [])] as Array<[string, string]>) {
    mkdirSync(join(dir, at), { recursive: true });
    writeFileSync(join(dir, at, "Pulumi.yaml"), `name: ${project}\nruntime: yaml\n`);
    for (const stack of ["dev", "prod"]) writeFileSync(join(dir, at, `Pulumi.${stack}.yaml`), "config: {}\n");
  }
  writeFileSync(join(dir, "chant.config.ts"), CONFIG);
  writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${yml}`);
  return dir;
}

function io(cwd: string, env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const stageIo: StageIo = { out: (s) => out.push(s), err: (s) => err.push(s), cwd, env };
  return { stageIo, out, err };
}

async function init(forge: Forge, dir: string): Promise<{ ok: boolean; notes: string[] }> {
  const was = process.cwd();
  process.chdir(dir);
  const { ok, notes, files: written } = await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, io(dir).stageIo).finally(() => process.chdir(was));
  return { ok, notes: [...notes, ...written.flatMap((f) => (f.status === "failed" ? [`${f.file}: ${f.note}`] : []))] };
}

async function repo(forge: Forge, yml: string): Promise<string> {
  const dir = files(forge, yml);
  const r = await init(forge, dir);
  expect(r.ok, r.notes.join("\n")).toBe(true);
  return dir;
}

const jobs = (forge: Forge, dir: string, name = "pulumi-up"): Map<string, string> => {
  const at = { github: `.github/workflows/${name}.yml`, forgejo: `.forgejo/workflows/${name}.yml`, gitlab: `${name}.gitlab-ci.yml` }[forge];
  return new Map(jobBlocks(readFileSync(join(dir, at), "utf8"), forge));
};

interface Printed {
  runtime?: { updates: Array<{ job: string; stacks: string[] }>; onRunner?: string[] };
  trust: { aws: Array<{ role: string; jobs: string[]; policy: string }> };
}
async function identities(forge: Forge, dir: string, env?: string): Promise<Printed> {
  const t = io(dir, { FLY_ORG: "acme" });
  expect(await configIdentities(["--forge", forge, "--repo", "acme/infra", ...(env ? ["--env", env] : [])], true, EXIT, t.stageIo), t.err.join("\n")).toBe(0);
  return JSON.parse(t.out[0]!) as Printed;
}
const roles = (p: Printed): string[] => p.trust.aws.map((a) => a.role.split("/").pop()!).sort();

describe("the key", () => {
  it("lists stack globs, and covers every stack when absent", () => {
    const yml = `${STACKS}apply: { ${PROD} }\n`;
    expect(problems(yml)).toEqual([]);
    expect(applyRuntimeOf(parseConfig(yml).doc)).toEqual({ on: "fly", stacks: ["*/prod"], profile: "prod" });
    expect(applyRuntimeOf(parseConfig(`${STACKS}apply: { runtime: { on: fly } }\n`).doc)).toEqual({ on: "fly" });
  });

  it("refuses a glob that matches no stack, an empty list, and an update before the merge", () => {
    const of = (stacks: string, when = "") => problems(`${STACKS}apply: { ${when}runtime: { on: fly, stacks: ${stacks} } }\n`);
    expect(of("[shop/prod, shop/live]")).toEqual([["apply.runtime.stacks", "shop/live matches no stack; the stacks are shop/dev, shop/prod"]]);
    for (const wrong of ["[]", "shop/prod", "[1]"]) expect(of(wrong), wrong).toEqual([["apply.runtime.stacks", expect.stringContaining("lists the stacks the runtime covers")]]);
    expect(of("[shop/prod]", "when: pull-request, ")).toEqual([["apply.runtime.stacks", expect.stringContaining("an update before merge is one job for every stack")]]);
  });

  it("asks for a profile per up identity among the stacks it covers alone", () => {
    expect(problems(`${STACKS}${IDENTITY}apply: { runtime: { on: fly, profile: prod } }\n`).map(([key]) => key)).toEqual(["apply.runtime.profile"]);
    expect(problems(`${STACKS}${IDENTITY}apply: { ${PROD} }\n`)).toEqual([]);
  });

  it("finds a glob that matches no stack in the repository where plywood.yml lists none", async () => {
    const dir = files("github", "apply: { runtime: { on: fly, stacks: [shop/live] } }\n");
    const r = await init("github", dir);
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toContain("apply.runtime.stacks shop/live matches no stack; the stacks are shop/dev, shop/prod");
    const t = io(dir);
    expect(await ci([], false, EXIT, t.stageIo)).toBe(EXIT.failed);
    expect(t.err.join("\n")).toContain("shop/live matches no stack");
  }, 60_000);
});

describe("a wave with stacks of both kinds", () => {
  const MIXED = `${STACKS}waves: [[shop/dev, shop/prod]]\napply: { ${PROD} }\n`;
  const message = /covers shop\/prod and not shop\/dev, and wave wave-1 updates them together; .*waves of their own under waves/;

  it("is refused by config check, init and ci, which name the wave and the stacks", async () => {
    const dir = files("github", MIXED);
    const checked = configCheck(dir, undefined, []);
    expect(checked.ok).toBe(false);
    expect(checked.lines.join("\n")).toMatch(message);
    const r = await init("github", dir);
    expect(r.ok).toBe(false);
    expect(r.notes.join("\n")).toMatch(message);

    // The committed waves hold both stacks when stacks is set after init.
    const later = await repo("github", MIXED.replace('stacks: ["*/prod"], ', ""));
    writeFileSync(join(later, "plywood.yml"), `forge: github\n${MIXED}`);
    const t = io(later);
    expect(await ci([], false, EXIT, t.stageIo)).toBe(EXIT.failed);
    expect(t.err.join("\n")).toMatch(message);
  }, 60_000);

  it("is found in a later environment of promotion, and is well once each project has a wave", async () => {
    const promoted = (waves: string) => files("github", `${TWO_PROJECTS}promotion: [dev, prod]\n${waves}apply: { ${SHOP_PROD} }\n`);
    const dir = promoted("");
    expect(configCheck(dir, undefined, []).lines.join("\n")).toMatch(/covers shop\/prod and not net\/prod, and wave dev of prod updates them together/);
    expect((await init("github", dir)).notes.join("\n")).toContain("wave dev of prod updates them together");
    expect(configCheck(promoted("waves: [[net/dev], [shop/dev]]\n"), undefined, []).ok).toBe(true);
    // An order between them cuts the wave too.
    expect(configCheck(promoted(""), undefined, [{ reader: "shop/dev", upstream: "net/dev", because: "stack-reference" }]).ok).toBe(true);
  }, 60_000);
});

describe.each(FORGES)("on %s", (forge) => {
  it("a merge starts a machine for prod and updates dev on the runner as without a runtime", async () => {
    const dir = await repo(forge, `${STACKS}${IDENTITY}apply: { ${PROD} }\n`);
    const mine = jobs(forge, dir);
    const plain = jobs(forge, await repo(forge, `${STACKS}${IDENTITY}`));
    expect([...mine.keys()].filter((n) => n.startsWith("wave-"))).toEqual(["wave-1-dev", "wave-2-prod-decide", "wave-2-prod-share-1"]);
    expect(withoutStartGuard(mine.get("wave-1-dev")!)).toBe(plain.get("wave-1-dev"));
    expect(mine.get("wave-1-dev")).toContain(`${ROLE}/up`);
    const start = mine.get("wave-2-prod-share-1")!;
    expect(start).toContain("--on fly --profile prod --share 1");
    expect(start).not.toMatch(/:role\/|^\s+(id_tokens|id-token|enable-openid-connect|CHANT_CLOUD_TRADE):/m);
    expect(mine.get("wave-2-prod-decide")).toContain(`${ROLE}/prod-preview`);
    // No job of the forge holds prod's up identity, and the start token goes to the job that starts the machine alone.
    expect([...mine.values()].join("\n")).not.toContain(`${ROLE}/prod-up`);
    for (const [name, block] of mine) if (name !== "wave-2-prod-share-1") expect(withoutStartGuard(block), name).not.toContain("FLY_API_TOKEN");

    // plywood ci writes the same waves, and leaving stacks out covers dev as well.
    const before = JSON.stringify(readWavesSpec(dir));
    const t = io(dir);
    expect(await ci([], false, EXIT, t.stageIo), t.err.join("\n")).toBe(0);
    expect(JSON.stringify(readWavesSpec(dir))).toBe(before);
    expect(jobs(forge, dir)).toEqual(mine);

    const p = await identities(forge, dir);
    expect(p.runtime!.updates).toMatchObject([{ job: "wave-2-prod-share-1", stacks: ["shop/prod"] }]);
    expect(p.runtime!.onRunner).toEqual(["shop/dev"]);
    expect(roles(p)).toEqual(["machine", "preview", "prod-preview", "up"]);
    expect(p.trust.aws.find((a) => a.role === `${ROLE}/machine`)!.policy).toContain("acme:acme-ops:chant-pulumi-up-wave-2");
    const up = p.trust.aws.find((a) => a.role === `${ROLE}/up`)!;
    expect(up.jobs).toEqual(["shop/dev up"]);
    expect(up.policy).not.toContain("oidc.fly.io");
  }, 60_000);

  it.each(["merge", "release"])("under promotion with when: %s, only prod's promote starts a machine", async (when) => {
    const dir = await repo(forge, `${STACKS}${IDENTITY}promotion: [dev, prod]\napply: { when: ${when}, ${PROD} }\n`);
    const promote = jobs(forge, dir, "plywood-promote");
    const dev = when === "merge" ? jobs(forge, dir, "plywood-dev").get("wave-1-dev")! : promote.get("promote-dev")!;
    expect(dev).toContain(`${ROLE}/up`);
    expect(withoutStartGuard(dev)).not.toMatch(/--on |--decide|FLY_API_TOKEN/);
    expect([...promote.keys()].filter((n) => n.startsWith("promote-prod"))).toEqual(["promote-prod", "promote-prod-wave-1-dev-decide", "promote-prod-wave-1-dev-share-1", "promote-prod-finish"]);
    expect(promote.get("promote-prod-wave-1-dev-share-1")).toContain("--on fly --profile prod --share 1");
    expect([...promote.values()].join("\n")).not.toContain(`${ROLE}/prod-up`);

    const inDev = await identities(forge, dir, "dev");
    expect(inDev.runtime).toBeUndefined();
    expect(roles(inDev)).toContain("up");
    expect(roles(inDev)).not.toContain("machine");
    const inProd = await identities(forge, dir, "prod");
    expect(inProd.runtime!.updates.map((u) => u.job)).toEqual(["promote-prod-wave-1-dev-share-1"]);
    expect(inProd.runtime!.onRunner).toBeUndefined();
    expect(roles(inProd)).toContain("machine");
    expect(roles(inProd)).not.toContain("prod-up");
  }, 60_000);

  it("a promote with waves of both kinds gives each job its own identity", async () => {
    const dir = await repo(forge, `${TWO_PROJECTS}promotion: [dev, prod]\nwaves: [[net/dev], [shop/dev]]\napply: { ${SHOP_PROD} }\n`);
    const promote = jobs(forge, dir, "plywood-promote");
    // dev is one job on the runner; prod's net updates there too, and its shop on a machine.
    expect([...promote.keys()].filter((n) => n.startsWith("promote-dev"))).toEqual(["promote-dev"]);
    expect([...promote].filter(([, block]) => block.includes(`${ROLE}/prod-up`)).map(([name]) => name)).toEqual(["promote-prod-wave-1-wave-1"]);
    expect(promote.get("promote-prod")).toContain(`${ROLE}/prod-preview`);
    expect(withoutStartGuard(promote.get("promote-prod-wave-1-wave-1")!)).not.toMatch(/--on |FLY_API_TOKEN/);
    expect(promote.get("promote-prod-wave-2-wave-2-share-1")).toContain("--on fly --profile prod --share 1");
    expect(promote.get("promote-prod-wave-2-wave-2-share-1")).not.toContain(":role/");

    const p = await identities(forge, dir, "prod");
    expect(p.runtime).toMatchObject({ updates: [{ stacks: ["shop/prod"] }], onRunner: ["net/prod"] });
    expect(p.trust.aws.find((a) => a.role === `${ROLE}/prod-up`)!.jobs).toEqual(["net/prod up"]);
  }, 60_000);
});

describe("the identities", () => {
  const YML = `${STACKS}${IDENTITY}forge_environments: { shop/dev: development, shop/prod: production }\napply: { ${PROD} }\n`;

  it("are the machine's for prod and the job's, in its forge environment, for dev", async () => {
    const dir = await repo("github", YML);
    const text = io(dir, { FLY_ORG: "acme" });
    expect(await configIdentities(["--forge", "github", "--repo", "acme/infra"], false, EXIT, text.stageIo)).toBe(0);
    expect(text.out.join("\n")).toMatch(/Updates of shop\/prod run on fly, profile prod[\s\S]*Updates of shop\/dev run on the forge's runner/);
    const up = (await identities("github", dir)).trust.aws.find((a) => a.role === `${ROLE}/up`)!;
    expect(up.policy).toContain("repo:acme/infra:environment:development");

    const real = await chantForgeCheck();
    const seen: Array<{ name: string; identity: string; roles: string[] }> = [];
    setChantForgeCheckForTests({
      ...real,
      forgeCheck: async (input) => {
        const contract = (input.contract as (live: object) => { jobs: Array<{ name: string; identity: string; aws?: { roles: string[] } }> })({ defaultBranch: "main", path: "acme/infra" });
        seen.push(...contract.jobs.map((j) => ({ name: j.name, identity: j.identity, roles: j.aws?.roles ?? [] })));
        return { schema: "plywood.forge-check/v1", forge: "github", repository: { host: "github.com", path: "acme/infra", defaultBranch: "main" }, rows: [], counts: { match: 0, mismatch: 0, unknown: 0, "not-checked": 0 }, ok: true };
      },
    });
    await forgeCheck(["check", "--forge", "github", "--repo", "acme/infra"], true, EXIT, io(dir, { GITHUB_TOKEN: "t", FLY_ORG: "acme" }).stageIo);
    expect(seen.filter((j) => j.identity === "apply")).toEqual([
      { name: "shop/prod up on fly", identity: "apply", roles: [`${ROLE}/machine`] },
      { name: "shop/dev up", identity: "apply", roles: [`${ROLE}/up`] },
    ]);
  }, 60_000);

  it("are read from plywood.yml before the waves are written again", async () => {
    // The committed waves start a machine for each stack, and then stacks names one.
    const dir = await repo("github", `${STACKS}apply: { runtime: { on: fly, profile: prod } }\n`);
    writeFileSync(join(dir, "plywood.yml"), `forge: github\n${YML}`);
    expect((await identities("github", dir)).runtime).toMatchObject({ updates: [{ job: "wave-2-prod-share-1", stacks: ["shop/prod"] }], onRunner: ["shop/dev"] });
    // And the other way round, where no machine has a name yet.
    const plain = await repo("github", `${STACKS}${IDENTITY}`);
    writeFileSync(join(plain, "plywood.yml"), `forge: github\n${YML}`);
    expect((await identities("github", plain)).runtime).toMatchObject({ updates: [{ job: "up", stacks: ["shop/prod"] }], onRunner: ["shop/dev"] });
  }, 60_000);

  it("in config check's notice name the runner's up identity and no covered stack's", async () => {
    const dir = await repo("github", YML);
    const notice = (await withUpTrust(configCheck(dir, undefined, []), {})).envelope.notices as string[];
    expect(notice.join("\n")).toContain(`${ROLE}/up`);
    expect(notice.join("\n")).not.toContain(`${ROLE}/prod-up`);
    const alone = await repo("github", `${STACKS}${IDENTITY}apply: { runtime: { on: fly, profile: { "*/prod": prod, "*": dev } } }\n`);
    expect(JSON.stringify((await withUpTrust(configCheck(alone, undefined, []), {})).envelope.notices ?? [])).not.toContain(`${ROLE}/prod-up`);
  }, 60_000);
});
