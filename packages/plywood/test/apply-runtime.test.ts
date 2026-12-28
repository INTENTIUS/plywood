/**
 * `apply.runtime`: a merge's updates on a machine of a chant op runtime. The
 * jobs `plywood init` writes on each forge, the waves spec, the trust
 * `config identities` prints and `forge check` compares, and a wave of that
 * spec started on chant's in-memory machine host. No cloud is called.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobBlocks } from "@intentius/chant/ci-own-jobs";
import { memoryGateLedgerPort } from "@intentius/chant/op/gate";
import { fakeRunMachineHost, memoryRunLedger } from "@intentius/chant/op/host/fake";
import { createMachinePerRunRuntime } from "@intentius/chant/op/host/machine-runtime";
import type { OpWavesSpec } from "@intentius/chant/op";
import { runOpWave, type OpWaveExec } from "@intentius/chant/op/op-waves-run";
import { afterEach, describe, expect, it } from "vitest";
import { setChantProductForTests } from "../src/chant-product";
import { applyRuntimeOf } from "../src/config/apply";
import { checkConfig, parseConfig } from "../src/config/index";
import { EXIT } from "../src/exit-codes";
import { chantForgeCheck, configIdentities, forgeCheck, setChantForgeCheckForTests } from "../src/identities";
import { runInit } from "../src/init";
import { readWavesSpec, type StageIo } from "../src/stages";
import { withoutStartGuard } from "./start-guard";

afterEach(() => {
  setChantProductForTests("reset");
  setChantForgeCheckForTests("reset");
});

const FORGES = ["github", "forgejo", "gitlab"] as const;
type Forge = (typeof FORGES)[number];
const ROLE = "arn:aws:iam::111111111111:role";
const YML = `stacks: { shop/dev: {}, shop/prod: {} }\nidentity:\n  preview: { aws: "${ROLE}/preview" }\n  up: { aws: "${ROLE}/up" }\n`;
const FLY = "apply: { runtime: { on: fly, profile: prod } }\n";
/** dev updates with an identity of its own. */
const TWO = `${YML}  stacks:\n    shop/dev:\n      preview: { aws: "${ROLE}/dev-preview" }\n      up: { aws: "${ROLE}/dev-up" }\n`;
/** A merge updates dev on the runtime and cuts the release a promote carries into prod. */
const PROMOTED = `${YML}promotion: [dev, prod]\napply: { when: merge, runtime: { on: fly, profile: prod } }\n`;
const problems = (yml: string, severity = "error") => checkConfig(parseConfig(yml)).filter((p) => p.severity === severity && p.key.startsWith("apply.runtime"));

/** The key as chant.config.ts holds a runtime's profile. */
const chantConfig = (block: string): string => `export default { lexicons: ["pulumi"], ${block} };\n`;
const FLY_CONFIG = chantConfig(`fly: { profiles: { prod: { app: "acme-ops", region: "fra", identity: { aws: { roleArn: "${ROLE}/machine" } } } } }`);

/** A repository `plywood init` set up for `yml`. */
async function repo(forge: Forge, yml: string, config?: string): Promise<{ dir: string; notes: string[]; init: () => Promise<string[]> }> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-runtime-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: nodejs\n");
  for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
  writeFileSync(join(dir, "package.json"), '{"name":"shop","private":true}\n');
  writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${yml}`);
  if (config) writeFileSync(join(dir, "chant.config.ts"), config);
  const init = async (): Promise<string[]> => {
    const was = process.cwd();
    process.chdir(dir);
    const r = await runInit({ bucketCheck: false, dryRun: false, yes: true, forge }, EXIT, { cwd: dir, env: {}, out: () => {}, err: () => {} }).finally(() => process.chdir(was));
    expect(r.ok, JSON.stringify([r.notes, r.files])).toBe(true);
    return r.notes;
  };
  return { dir, notes: await init(), init };
}

const WORKFLOW: Record<Forge, string> = { github: ".github/workflows/pulumi-up.yml", forgejo: ".forgejo/workflows/pulumi-up.yml", gitlab: "pulumi-up.gitlab-ci.yml" };
const blocks = (forge: Forge, dir: string): Map<string, string> => new Map(jobBlocks(readFileSync(join(dir, WORKFLOW[forge]), "utf8"), forge));

function io(cwd: string, env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const stageIo: StageIo = { out: (s) => out.push(s), err: (s) => err.push(s), cwd, env };
  return { stageIo, out, err };
}

describe("the key", () => {
  it("is read for the updates a merge runs, and is off when absent", () => {
    expect(problems(YML + FLY)).toEqual([]);
    expect(applyRuntimeOf(parseConfig(YML + FLY).doc)).toEqual({ on: "fly", profile: "prod" });
    expect(applyRuntimeOf(parseConfig(YML).doc)).toBeUndefined();
    expect(applyRuntimeOf(parseConfig(`${YML}apply: { runtime: { on: k8s } }\n`).doc)).toEqual({ on: "k8s" });
  });

  it("is taken by an update before the merge and by delivery by release, the default with promotion, and refuses a runtime or profile chant cannot take", () => {
    const early = `${YML}apply: { when: pull-request, runtime: { on: fly } }\n`;
    expect(problems(early)).toEqual([]);
    expect(applyRuntimeOf(parseConfig(early).doc)).toEqual({ on: "fly" });
    for (const when of ["", "when: release, "]) {
      const yml = `${YML}promotion: [dev, prod]\napply: { ${when}runtime: { on: fly } }\n`;
      expect(problems(yml), when).toEqual([]);
      expect(applyRuntimeOf(parseConfig(yml).doc), when).toEqual({ on: "fly" });
    }
    expect(problems(PROMOTED)).toEqual([]);
    expect(applyRuntimeOf(parseConfig(PROMOTED).doc)).toEqual({ on: "fly", profile: "prod" });
    expect(problems(`${YML}apply: { runtime: { on: local } }\n`)[0]!.message).toContain("fly, k8s, aws");
    expect(problems(`${YML}apply: { runtime: { profile: prod } }\n`).map((p) => p.key)).toContain("apply.runtime.on");
    expect(problems(`${YML}apply: { runtime: { on: fly, profile: "a b" } }\n`)[0]!.key).toBe("apply.runtime.profile");
    expect(problems(`${YML}apply: { runtime: { on: fly, app: x } }\n`)[0]!.key).toBe("apply.runtime.app");
  });

  it("takes the start secrets, the machine's issuer and the role that starts a build", () => {
    const of = (settings: string, more = "") => `${YML}${more}apply: { runtime: { ${settings} } }\n`;
    const fly = of("on: fly, secrets: [FLY_START], issuer: https://oidc.fly.io/acme");
    expect(problems(fly)).toEqual([]);
    expect(applyRuntimeOf(parseConfig(fly).doc)).toEqual({ on: "fly", secrets: ["FLY_START"], issuer: "https://oidc.fly.io/acme" });
    // An issuer is compared exactly, a trailing slash included.
    expect(applyRuntimeOf(parseConfig(of("on: k8s, issuer: https://cluster.example.com/")).doc)!.issuer).toBe("https://cluster.example.com/");
    expect(problems(of(`on: aws, role: "${ROLE}/start"`))).toEqual([]);
    for (const [settings, key, why] of [
      ["on: fly, secrets: []", "secrets", "lists the names"],
      ["on: fly, secrets: [A, A]", "secrets", "twice"],
      ["on: fly, issuer: https://example.com", "issuer", "https://oidc.fly.io/<organization>"],
      ["on: k8s, issuer: http://example.com", "issuer", "an https URL"],
      ["on: aws, issuer: https://example.com", "issuer", "drop issuer"],
      ["on: aws, role: start", "role", "AWS role ARN"],
      [`on: fly, role: "${ROLE}/start"`, "role", "drop role"],
      ["on: fly, secrets: [GITHUB_TOKEN]", "secrets", "use another secret"],
    ] as const) expect(problems(of(settings)), settings).toEqual([expect.objectContaining({ key: `apply.runtime.${key}`, message: expect.stringContaining(why) })]);
    expect(problems(of("on: fly, secrets: [FLY_START]", "pass: { TOKEN: FLY_START }\n"))[0]!.message).toContain("name it in one place");
  });

  it("refuses the variable that turns run records off, since the machine reads the decision's", () => {
    for (const [key, settings] of [["env", "env: { CHANT_NO_RECORD: 1 }"], ["pass", "pass: [CHANT_NO_RECORD]"]] as const) {
      const wrong = (yml: string) => checkConfig(parseConfig(yml)).filter((p) => p.severity === "error").map((p) => p.key);
      expect(wrong(`${YML}${settings}\n${FLY}`)).toEqual([`${key}.CHANT_NO_RECORD`]);
      expect(wrong(`${YML}${settings}\n`)).toEqual([]);
    }
  });

  it("asks for a profile per up identity, since a machine holds one", () => {
    const PROFILES = "runtime: { on: fly, profile: { shop/dev: dev, '*': prod } }";
    // Within one merge, and across the environments of a promotion.
    for (const more of ["", "promotion: [dev, prod]\n"]) {
      const shared = problems(`${TWO}${more}${FLY}`);
      expect(shared.map((p) => p.key), more).toEqual(["apply.runtime.profile"]);
      expect(shared[0]!.message).toMatch(/profile prod would update shop\/(dev|prod) and shop\/(dev|prod) with one identity/);
      expect(problems(`${TWO}${more}apply: { ${PROFILES} }\n`), more).toEqual([]);
    }
    expect(problems(`${TWO}      environments: ["pr-*"]\n${FLY}`)).toEqual([]);
    expect(problems(`${YML}apply: { runtime: { on: fly, profile: {} } }\n`)[0]!.message).toContain("names none");
    expect(problems(`${YML}apply: { runtime: { on: fly, profile: { shop/dev: "a b" } } }\n`)[0]!.key).toBe("apply.runtime.profile.shop/dev");
  });
});

describe("the merge's jobs", () => {
  it.each(FORGES)("on %s, decide with the preview identity and start the machine with none", async (forge) => {
    const { dir, notes } = await repo(forge, YML + FLY);
    const jobs = blocks(forge, dir);
    for (const wave of ["wave-1-dev", "wave-2-prod"]) {
      const decide = jobs.get(`${wave}-decide`)!;
      expect(decide).toContain(`${ROLE}/preview`);
      expect(withoutStartGuard(decide)).not.toContain("FLY_API_TOKEN");
      const start = jobs.get(`${wave}-share-1`)!;
      expect(start).toContain("--on fly --profile prod --share 1");
      expect(start).not.toMatch(/:role\/|^\s+(id_tokens|id-token|enable-openid-connect|CHANT_CLOUD_TRADE):/m);
      // GitLab puts each CI/CD variable in its jobs, so the job names what starts the machine and leaves its git token out.
      if (forge === "gitlab") {
        expect(start).toMatch(/FLY_API_TOKEN: '?\$FLY_API_TOKEN'?\n/);
        expect(start).not.toContain("CHANT_GIT_TOKEN");
      }
      else expect(start).toMatch(/FLY_API_TOKEN: '\$\{\{ secrets\.FLY_API_TOKEN \}\}'\n\s+CHANT_GIT_TOKEN: '\$\{\{ github\.token \}\}'/);
    }
    expect([...jobs.values()].join("\n")).not.toContain(`${ROLE}/up`);
    expect(notes.join("\n")).toContain('install @intentius/chant-lexicon-fly in the project, and in chant.config.ts add "fly" to lexicons');
  }, 60_000);

  it.each(FORGES)("on %s under promotion, start a machine for each environment and cut the release on the forge's job", async (forge) => {
    const { dir } = await repo(forge, PROMOTED, FLY_CONFIG);
    const file = (name: string) => readFileSync(join(dir, WORKFLOW[forge].replace("pulumi-up", name)), "utf8");
    const jobs = new Map(jobBlocks(file("plywood-dev"), forge));
    expect(jobs.get("wave-1-dev-share-1")).toContain("--on fly --profile prod --share 1");
    expect([...jobs.values()].join("\n")).not.toContain(`${ROLE}/up`);
    const spec = JSON.parse(readFileSync(join(dir, ".chant/op-waves/plywood-dev.spec.json"), "utf8")) as OpWavesSpec;
    expect(spec.waves.at(-1)!.hooks!.after!.apply!.find((h) => h.name === "release-cut")).toMatchObject({ runsOn: "forge" });
    // prod's promote starts a machine too, and no job of either workflow holds the up identity.
    const promote = file("plywood-promote");
    expect(promote).not.toContain(`${ROLE}/up`);
    expect(promote).toContain("--on fly --profile prod --share 1 --promotion");
    expect(readFileSync(join(dir, ".chant/pipeline.ts"), "utf8").match(/"?runtime"?:/g)).toHaveLength(2);

    const t = io(dir, { FLY_ORG: "acme" });
    const identities = async (env: string) => {
      t.out.length = 0;
      expect(await configIdentities(["--forge", forge, "--repo", "acme/infra", "--env", env], true, EXIT, t.stageIo), t.err.join("\n")).toBe(0);
      return JSON.parse(t.out[0]!) as { runtime?: { updates: Array<{ job: string; machine: string }> }; trust: { aws: Array<{ role: string }> } };
    };
    const dev = await identities("dev");
    expect(dev.runtime!.updates.map((u) => u.job)).toEqual(["wave-1-dev-share-1"]);
    expect(dev.runtime!.updates[0]!.machine).toContain("plywood-dev");
    expect(dev.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/machine`]);
    const prod = await identities("prod");
    expect(prod.runtime!.updates.map((u) => u.job)).toEqual(["promote-prod-wave-1-dev-share-1"]);
    expect(prod.runtime!.updates[0]!.machine).toContain("plywood-prod");
    expect(prod.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/machine`]);
  }, 60_000);

  it.each(FORGES)("on %s delivered by release, decide with the preview identity and start each environment's machine with none", async (forge) => {
    const release = `${YML}promotion: [dev, prod]\n${FLY}`;
    const { dir } = await repo(forge, release, FLY_CONFIG);
    const jobs = new Map(jobBlocks(readFileSync(join(dir, WORKFLOW[forge].replace("pulumi-up", "plywood-promote")), "utf8"), forge));
    expect([...jobs.keys()]).toEqual(["dev", "prod"].flatMap((env) => [`promote-${env}`, `promote-${env}-wave-1-dev-decide`, `promote-${env}-wave-1-dev-share-1`, `promote-${env}-finish`]));
    for (const env of ["dev", "prod"]) {
      for (const deciding of [`promote-${env}`, `promote-${env}-wave-1-dev-decide`]) {
        expect(jobs.get(deciding)).toContain(`${ROLE}/preview`);
        expect(jobs.get(deciding)).toContain("--decide");
        expect(withoutStartGuard(jobs.get(deciding)!)).not.toContain("FLY_API_TOKEN");
      }
      for (const credentialless of [`promote-${env}-wave-1-dev-share-1`, `promote-${env}-finish`]) expect(jobs.get(credentialless)).not.toMatch(/:role\/|^\s+(id_tokens|id-token|CHANT_CLOUD_TRADE):/m);
      expect(jobs.get(`promote-${env}-wave-1-dev-share-1`)).toMatch(/--on fly --profile prod --share 1 --promotion \S+\/promotion\.json/);
      expect(withoutStartGuard(jobs.get(`promote-${env}-finish`)!)).not.toContain("FLY_API_TOKEN");
    }
    expect([...jobs.values()].join("\n")).not.toContain(`${ROLE}/up`);

    const t = io(dir, { FLY_ORG: "acme" });
    expect(await configIdentities(["--forge", forge, "--repo", "acme/infra", "--env", "dev"], true, EXIT, t.stageIo), t.err.join("\n")).toBe(0);
    const p = JSON.parse(t.out[0]!) as { runtime: { updates: Array<{ job: string; machine: string }> }; trust: { aws: Array<{ role: string }> } };
    expect(p.runtime.updates).toMatchObject([{ job: "promote-dev-wave-1-dev-share-1", machine: expect.stringContaining("plywood-dev") }]);
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/machine`]);
  }, 60_000);

  it("give stacks with different up identities a job group and a profile each", async () => {
    const PROFILES = "runtime: { on: fly, profile: { shop/dev: dev, '*': Prod.eu } }";
    const config = chantConfig(`fly: { profiles: { dev: { app: "dev-ops", identity: { aws: { roleArn: "${ROLE}/dev-machine" } } }, "Prod.eu": { app: "acme-ops", identity: { aws: { roleArn: "${ROLE}/machine" } } } } }`);
    const one = await repo("github", `${TWO}waves: [[shop/dev, shop/prod]]\napply: { ${PROFILES} }\n`, config);
    const wave = readWavesSpec(one.dir)!.waves[0]!;
    expect(wave.runtime!.profile).toBeUndefined();
    expect(wave.jobs).toEqual([{ name: "dev", runs: ["shop/dev"], profile: "dev" }, { name: "prod-eu", runs: ["shop/prod"], profile: "Prod.eu" }]);
    expect(blocks("github", one.dir).get("wave-1-wave-1-prod-eu")).toContain("--on fly --profile Prod.eu --group prod-eu");
    const t = io(one.dir, { FLY_ORG: "acme" });
    expect(await configIdentities(["--forge", "github", "--repo", "acme/infra"], true, EXIT, t.stageIo)).toBe(0);
    const p = JSON.parse(t.out[0]!) as { runtime: { updates: Array<{ stacks: string[]; token: { subject: string } }> }; trust: { aws: Array<{ role: string; policy: string }> } };
    expect(p.runtime.updates.map((u) => [u.stacks, u.token.subject.split(":")[1]])).toEqual([[["shop/dev"], "dev-ops"], [["shop/prod"], "acme-ops"]]);
    // Each role trusts its own profile's machine and no other.
    expect(p.trust.aws.find((a) => a.role === `${ROLE}/dev-machine`)!.policy).not.toContain("acme-ops");
    expect(p.trust.aws.map((a) => a.role)).not.toContain(`${ROLE}/up`);

    // A wave whose stacks take one profile has one job, under that profile, and each environment of a promotion takes its own.
    const staged = await repo("github", `${TWO}promotion: [dev, prod]\napply: { ${PROFILES} }\n`, config);
    const promote = new Map(jobBlocks(readFileSync(join(staged.dir, ".github/workflows/plywood-promote.yml"), "utf8"), "github"));
    expect(promote.get("promote-dev-wave-1-dev-share-1")).toContain("--on fly --profile dev --share 1");
    expect(promote.get("promote-prod-wave-1-dev-share-1")).toContain("--on fly --profile Prod.eu --share 1");
    expect(promote.get("promote-dev-wave-1-dev-decide")).toContain(`${ROLE}/dev-preview`);

    // Without the key the job groups of the profiles go.
    writeFileSync(join(one.dir, "plywood.yml"), `forge: github\n${YML}waves: [[shop/dev, shop/prod]]\n`);
    await one.init();
    expect(readWavesSpec(one.dir)!.waves[0]!).not.toHaveProperty("jobs");
  }, 60_000);

  it("ask at each deciding and applying job of a stage whose environment has a protection rule", async () => {
    const { dir } = await repo("github", `${YML}promotion: [dev, prod]\nenvironments: { dev: { gate: never }, prod: { forge_environment: production } }\n${FLY}`, FLY_CONFIG);
    const jobs = new Map(jobBlocks(readFileSync(join(dir, ".github/workflows/plywood-promote.yml"), "utf8"), "github"));
    const held = [...jobs].filter(([, block]) => /environment:\s+(name: )?production/.test(block)).map(([name]) => name);
    expect(held).toEqual(["promote-prod", "promote-prod-wave-1-dev-decide", "promote-prod-wave-1-dev-share-1"]);
  }, 60_000);

  it("keep each stack's forge environment, a job group each, and no group holds an identity", async () => {
    const { dir } = await repo("github", `${YML}forge_environments: { shop/dev: development, shop/prod: production }\nwaves: [[shop/dev, shop/prod]]\n${FLY}`);
    const jobs = blocks("github", dir);
    expect(jobs.get("wave-1-wave-1-development")).toMatch(/name: development[\s\S]*--on fly --profile prod --group development/);
    expect(jobs.get("wave-1-wave-1-production")).toMatch(/name: production[\s\S]*--on fly --profile prod --group production/);
    expect(readWavesSpec(dir)!.waves[0]!.jobs!.every((g) => g.cloud === undefined && g.idTokens === undefined)).toBe(true);
  }, 60_000);

  it("go back to the forge's runner and the up identity when the key goes", async () => {
    const { dir, init } = await repo("github", YML);
    const plain = readFileSync(join(dir, WORKFLOW.github), "utf8");
    writeFileSync(join(dir, "plywood.yml"), `forge: github\n${YML}${FLY}`);
    await init();
    expect(readFileSync(join(dir, WORKFLOW.github), "utf8")).not.toBe(plain);
    writeFileSync(join(dir, "plywood.yml"), `forge: github\n${YML}`);
    await init();
    expect(readFileSync(join(dir, WORKFLOW.github), "utf8")).toBe(plain);
  }, 60_000);

  it("start a Kubernetes or AWS runtime with the runner's own access, and CodeBuild with its stored git token", async () => {
    const k8s = await repo("github", `${YML}apply: { runtime: { on: k8s } }\n`);
    expect(readWavesSpec(k8s.dir)!.waves[0]!.runtime).toEqual({ name: "k8s", variables: { CHANT_GIT_TOKEN: "${{ github.token }}" } });
    const aws = await repo("github", `${YML}apply: { runtime: { on: aws } }\n`);
    expect(readWavesSpec(aws.dir)!.waves[0]!.runtime).toEqual({ name: "aws" });
  }, 60_000);

  it.each(FORGES)("on %s, take apply.runtime's role and secrets in the starting job alone", async (forge) => {
    const aws = blocks(forge, (await repo(forge, `${YML}apply: { runtime: { on: aws, role: "${ROLE}/start", secrets: [START_KEY] } }\n`)).dir);
    expect(aws.get("wave-1-dev-share-1")).toContain(`${ROLE}/start`);
    if (forge === "gitlab") expect(aws.get("wave-1-dev-share-1")).toMatch(/START_KEY: '?\$START_KEY'?\n/);
    else expect(aws.get("wave-1-dev-share-1")).toContain("START_KEY: '${{ secrets.START_KEY }}'");
    for (const [name, block] of aws) if (!name.endsWith("-share-1")) expect(withoutStartGuard(block), name).not.toMatch(/role\/start|START_KEY/);
    const fly = await repo("github", `${YML}apply: { runtime: { on: fly, secrets: [FLY_START, CHANT_GIT_TOKEN] } }\n`);
    expect(readWavesSpec(fly.dir)!.waves[0]!.runtime!.variables).toEqual({ FLY_START: "${{ secrets.FLY_START }}", CHANT_GIT_TOKEN: "${{ secrets.CHANT_GIT_TOKEN }}" });
  }, 60_000);
});

describe("the machine's identity", () => {
  const args = ["--forge", "github", "--repo", "acme/infra"];
  type Printed = { trust: { aws: Array<{ role: string; jobs: string[]; policy: string }>; placeholders: string[] }; runtime: { updates: Array<{ job: string; stacks: string[]; machine?: string; token?: { issuer: string; subject: string }; project?: string; placeholders: string[] }> } };
  const printed = async (dir: string, env: Record<string, string> = {}): Promise<Printed> => {
    const t = io(dir, env);
    expect(await configIdentities(args, true, EXIT, t.stageIo), t.err.join("\n")).toBe(0);
    return JSON.parse(t.out[0]!);
  };

  it("on Fly is the machine's subject, which takes the place of the default branch in the trust", async () => {
    const { dir } = await repo("github", YML + FLY, FLY_CONFIG);
    const p = await printed(dir, { FLY_ORG: "acme" });
    expect(p.runtime.updates.map((u) => [u.job, u.stacks])).toEqual([["wave-1-dev-share-1", ["shop/dev"]], ["wave-2-prod-share-1", ["shop/prod"]]]);
    const subjects = p.runtime.updates.map((u) => u.token!.subject);
    expect(subjects[0]).toMatch(/^acme:acme-ops:chant-pulumi-up-wave-1-share-1-[0-9a-f]{8}$/);
    // The profile names the role, and no job takes identity.up.
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/machine`]);
    const statements = JSON.parse(p.trust.aws[1]!.policy).Statement as Array<{ Condition: { StringEquals: Record<string, string> } }>;
    expect(statements.map((s) => s.Condition.StringEquals)).toEqual(subjects.map((sub) => ({ "oidc.fly.io/acme:aud": "sts.amazonaws.com", "oidc.fly.io/acme:sub": sub })));
    const text = io(dir);
    expect(await configIdentities(args, false, EXIT, text.stageIo)).toBe(0);
    expect(text.out.join("\n")).toMatch(/Updates run on fly, profile prod[\s\S]*issuer https:\/\/oidc\.fly\.io\/<org>, subject <org>:acme-ops:chant-pulumi-up-wave-1-share-1-/);
  }, 60_000);

  it("falls back to identity.up with placeholders where chant.config.ts has no profile", async () => {
    const { dir } = await repo("github", YML + FLY);
    const t = io(dir);
    expect(await configIdentities(args, true, EXIT, t.stageIo)).toBe(0);
    expect(t.err.join("\n")).toContain("no profile prod under fly.profiles");
    const p = JSON.parse(t.out[0]!) as Printed;
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/up`]);
    expect(p.runtime.updates[0]!.placeholders).toEqual(["org", "app"]);
  }, 60_000);

  it("on Kubernetes is the service account, and on AWS the CodeBuild project's role", async () => {
    const k8s = await repo("github", `${YML}apply: { runtime: { on: k8s } }\n`, chantConfig('k8s: { defaultProfile: "prod", profiles: { prod: { context: "prod", run: { namespace: "chant-runs", serviceAccount: "prod-up", image: "node:22" } } } }'));
    expect((await printed(k8s.dir)).runtime.updates[0]!.token).toEqual({ issuer: "https://<cluster-issuer>", subject: "system:serviceaccount:chant-runs:prod-up" });
    const aws = await repo("github", `${YML}apply: { runtime: { on: aws, profile: prod } }\n`, chantConfig('aws: { profiles: { prod: { project: "acme-up" } } }'));
    const p = await printed(aws.dir);
    expect(p.runtime.updates[0]).toMatchObject({ project: "acme-up", placeholders: [] });
    // CodeBuild assumes its role itself, so no forge token is trusted for an update.
    expect(p.trust.aws.map((a) => a.role)).toEqual([`${ROLE}/preview`]);
    // With a role that starts the build, the forge's token is trusted for that role alone.
    const start = await repo("github", `${YML}apply: { runtime: { on: aws, profile: prod, role: "${ROLE}/start" } }\n`, chantConfig('aws: { profiles: { prod: { project: "acme-up" } } }'));
    const trust = (await printed(start.dir)).trust.aws;
    expect(trust.map((a) => a.role)).toEqual([`${ROLE}/preview`, `${ROLE}/start`]);
    expect(trust[1]!.policy).toContain("repo:acme/infra:environment:plywood-apply");
  }, 60_000);

  it("on AWS prints the trust of apply.runtime.role with no identity in plywood.yml, and forge check compares it", async () => {
    const { dir } = await repo("github", `stacks: { shop/dev: {}, shop/prod: {} }\napply: { runtime: { on: aws, profile: prod, role: "${ROLE}/start" } }\n`, chantConfig('aws: { profiles: { prod: { project: "acme-up" } } }'));
    const p = await printed(dir);
    expect(p.trust.aws).toEqual([expect.objectContaining({ role: `${ROLE}/start`, policy: expect.stringContaining("repo:acme/infra:environment:plywood-apply") })]);
    const text = io(dir);
    expect(await configIdentities(args, false, EXIT, text.stageIo)).toBe(0);
    expect(text.out.join("\n")).toMatch(/the jobs that start a build take [\s\S]*role\/start[\s\S]*trust policy/);
    const real = await chantForgeCheck();
    const roles: string[] = [];
    setChantForgeCheckForTests({
      ...real,
      forgeCheck: async (input) => {
        const contract = typeof input.contract === "function" ? input.contract({ path: "acme/infra", defaultBranch: "main" } as never) : input.contract;
        roles.push(...contract.jobs.flatMap((j) => j.aws?.roles ?? []));
        return { rows: [], counts: { ok: 0, mismatch: 0, "not-checked": 0 }, ok: true } as never;
      },
      describeForgeCheck: () => "",
    });
    const checked = io(dir);
    await forgeCheck(["check", ...args], false, EXIT, checked.stageIo).finally(() => setChantForgeCheckForTests("reset"));
    expect(roles.length).toBeGreaterThan(0);
    expect(new Set(roles)).toEqual(new Set([`${ROLE}/start`]));
    expect(checked.err.join("\n")).not.toContain("sets no identity");
    // With no role either there is nothing to trust.
    const none = await repo("github", "stacks: { shop/dev: {} }\napply: { runtime: { on: aws, profile: prod } }\n", chantConfig('aws: { profiles: { prod: { project: "acme-up" } } }'));
    expect((await printed(none.dir)).trust).toBeNull();
  }, 60_000);

  it("takes its issuer from apply.runtime.issuer, a cluster's or a Fly organization's", async () => {
    const k8s = await repo("github", `${YML}apply: { runtime: { on: k8s, issuer: "https://oidc.eks.eu-west-1.amazonaws.com/id/ABC" } }\n`, chantConfig('k8s: { defaultProfile: "prod", profiles: { prod: { context: "prod", run: { namespace: "chant-runs", serviceAccount: "prod-up", image: "node:22" } } } }'));
    const p = await printed(k8s.dir);
    expect(p.runtime.updates[0]).toMatchObject({ token: { issuer: "https://oidc.eks.eu-west-1.amazonaws.com/id/ABC", subject: "system:serviceaccount:chant-runs:prod-up" }, placeholders: [] });
    expect(p.trust.aws.find((a) => a.role === `${ROLE}/up`)!.policy).toContain('"oidc.eks.eu-west-1.amazonaws.com/id/ABC:sub"');
    const fly = await repo("github", `${YML}apply: { runtime: { on: fly, profile: prod, issuer: "https://oidc.fly.io/acme" } }\n`, FLY_CONFIG);
    expect((await printed(fly.dir)).runtime.updates[0]!.token!.subject).toMatch(/^acme:acme-ops:/);
  }, 60_000);

  it("on Kubernetes is compared by forge check once its issuer is named", async () => {
    const real = await chantForgeCheck();
    const roles: string[][] = [];
    setChantForgeCheckForTests({
      ...real,
      forgeCheck: async (input) => {
        const contract = (input.contract as (live: object) => { jobs: Array<{ aws?: { roles: string[] } }> })({ defaultBranch: "main", path: "acme/infra" });
        roles.push(contract.jobs.flatMap((j) => j.aws?.roles ?? []));
        return { schema: "plywood.forge-check/v1", forge: "github", repository: { host: "github.com", path: "acme/infra", defaultBranch: "main" }, rows: [], counts: { match: 0, mismatch: 0, unknown: 0, "not-checked": 0 }, ok: true };
      },
    });
    const rows = async (issuer: string) => {
      const { dir } = await repo("github", `${YML}apply: { runtime: { on: k8s${issuer} } }\n`, chantConfig('k8s: { defaultProfile: "prod", profiles: { prod: { context: "prod", run: { namespace: "chant-runs", serviceAccount: "prod-up", image: "node:22" } } } }'));
      const t = io(dir, { GITHUB_TOKEN: "t" });
      await forgeCheck(["check", ...args], true, EXIT, t.stageIo);
      return (JSON.parse(t.out[0]!) as { rows: Array<{ subject: string; status: string; found: string }> }).rows;
    };
    expect(await rows(', issuer: "https://cluster.example.com"')).toEqual([]);
    expect(roles[0]).toContain(`${ROLE}/up`);
    const unknown = await rows("");
    expect(unknown.map((r) => r.status)).toContain("not-checked");
    expect(unknown[0]!.found).toContain("set apply.runtime.issuer to the cluster's issuer");
    expect(roles[1]).not.toContain(`${ROLE}/up`);
  }, 60_000);

  it("keeps the up jobs' environment on the up role for the day-2 action job", async () => {
    const yml = YML.replace("shop/dev: {}", 'shop/dev: { actions: [{ name: rotate, urn: "urn:pulumi:dev::shop::command:local:Command::rotate" }] }');
    const { dir } = await repo("github", yml + FLY, FLY_CONFIG);
    const up = (await printed(dir, { FLY_ORG: "acme" })).trust.aws.find((a) => a.role === `${ROLE}/up`)!;
    expect(up.policy).toContain("repo:acme/infra:environment:plywood-apply");
    expect(up.policy).not.toContain("oidc.fly.io");
  }, 60_000);

  it("is compared by forge check once the organization is known, and is a not-checked row before", async () => {
    const { dir } = await repo("github", YML + FLY, FLY_CONFIG);
    const real = await chantForgeCheck();
    const contracts: Array<{ jobs: Array<{ name: string; aws?: { roles: string[] }; token: { subject: string } }> }> = [];
    setChantForgeCheckForTests({
      ...real,
      forgeCheck: async (input) => {
        contracts.push((input.contract as (live: object) => never)({ defaultBranch: "main", path: "acme/infra" }));
        return { schema: "plywood.forge-check/v1", forge: "github", repository: { host: "github.com", path: "acme/infra", defaultBranch: "main" }, rows: [], counts: { match: 0, mismatch: 0, unknown: 0, "not-checked": 0 }, ok: true };
      },
    });
    const check = async (env: Record<string, string>, ...more: string[]) => {
      const t = io(dir, { GITHUB_TOKEN: "t", ...env });
      const code = await forgeCheck(["check", ...args, ...more], true, EXIT, t.stageIo);
      return { code, result: JSON.parse(t.out[0]!) as { rows: Array<{ subject: string; status: string; found: string }>; counts: Record<string, number> } };
    };
    const known = await check({ FLY_ORG: "acme" }, "--require-clouds");
    expect(known).toMatchObject({ code: 0, result: { rows: [] } });
    const machines = contracts[0]!.jobs.filter((j) => j.aws?.roles.includes(`${ROLE}/machine`));
    expect(machines.map((j) => j.name)).toEqual(["shop/dev up on fly", "shop/prod up on fly"]);
    expect(machines[0]!.token.subject).toMatch(/^acme:acme-ops:chant-/);

    const unknown = await check({});
    expect(unknown.code).toBe(0);
    expect(unknown.result.rows.map((r) => [r.subject, r.status])).toEqual([[`${ROLE}/machine`, "not-checked"], [`${ROLE}/machine`, "not-checked"]]);
    expect(unknown.result.rows[0]!.found).toContain("set apply.runtime.issuer to https://oidc.fly.io/<organization>, or FLY_ORG to its slug");
    expect(contracts[1]!.jobs.some((j) => j.aws?.roles.includes(`${ROLE}/machine`))).toBe(false);
    expect((await check({}, "--require-clouds")).code).toBe(EXIT.failed);
  }, 60_000);
});

describe("a wave on chant's in-memory machine host", () => {
  it("starts the machine config identities names, with plywood's own command, and a lost machine fails the job", async () => {
    const { dir } = await repo("github", YML + FLY, FLY_CONFIG);
    // The spec plywood wrote, with a stand-in for the engine and no forge to read the pull request from, which the deciding job does.
    const { step: _engine, hooks: _hooks, approvals: _approvals, ...rest } = readWavesSpec(dir)!;
    const spec = { ...rest, plan: ["tool", "plan", "{target}", "--out", "{plan}"], apply: ["tool", "apply", "{target}", "--plan", "{plan}"], waves: rest.waves.map((w) => ({ ...w, gate: "never" as const, approval: "ledger" as const, runs: w.runs!.map(({ target }) => ({ target })) })) };
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const applied: string[] = [];
    const exec: OpWaveExec = (argv, cwd) => {
      if (argv[1] === "plan") writeFileSync(join(cwd, argv[4]!), JSON.stringify({ planDigest: `sha256:${"1".repeat(64)}` }));
      else applied.push(argv.join(" "));
      return 0;
    };
    const git: Record<string, string> = { "remote get-url origin": "https://github.com/acme/infra", "rev-parse HEAD": commit, "rev-parse --show-prefix": "", "status --porcelain --untracked-files=no": "" };
    const host = fakeRunMachineHost({ onStart: (m) => m.end({ kind: "lost", reason: "host failure" }) });
    const provider = createMachinePerRunRuntime({ name: "fly", config: {} as never, env: {}, git: async (a) => git[a.join(" ")], ledger: memoryRunLedger(), stderr: () => {}, outputDrainMs: 50, resolve: () => ({ host }) });
    const log: string[] = [];
    const records: Array<{ wave?: { job?: string; decision?: string } }> = [];
    const common = { spec, specFile: ".chant/op-waves/pulumi-up.spec.json", wave: 1, head: commit, cwd: dir, exec, gates: memoryGateLedgerPort(), show: () => ({ sha: "b".repeat(40), text: JSON.stringify(spec) }), runs: { append: async (r: object) => void records.push(r) }, log: (l: string) => void log.push(l) };
    expect(await runOpWave({ ...common, decide: true }), log.join("\n")).toMatchObject({ exitCode: 0 });
    // The machine holds the decision against this record, and exits 3 without one.
    expect(records.map((r) => r.wave)).toEqual([expect.objectContaining({ job: "decide", decision: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) })]);
    expect(await runOpWave({ ...common, share: 1, host: { provider, profile: "prod", bin: "npx --no-install plywood" } })).toMatchObject({ exitCode: 1, applied: [], failed: ["shop/dev"] });
    expect(applied).toEqual([]);
    expect(log.join("\n")).toContain("machine-lost");
    const started = host.started[0]!.spec;
    // The machine checks the decision with the target branch's plywood, then runs the same line for the update.
    const line = "plywood run wave --spec .chant/op-waves/pulumi-up.spec.json --wave 1";
    const [check, update] = [started.command[2]!.indexOf("CHANT_HOSTED_CHECK="), started.command[2]!.lastIndexOf(line)];
    expect(check).toBeGreaterThan(-1);
    expect(started.command[2]!.indexOf(line)).toBeGreaterThan(check);
    expect(update).toBeGreaterThan(started.command[2]!.indexOf(line));
    expect(execFileSync("bash", ["-n", "-c", started.command[2]!]).toString()).toBe("");
    const t = io(dir);
    await configIdentities(["--forge", "github", "--repo", "acme/infra"], true, EXIT, t.stageIo);
    expect(JSON.parse(t.out[0]!).runtime.updates[0].machine).toBe(started.name);
  }, 60_000);
});
