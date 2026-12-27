/** `plywood config identities` where a runtime's profile keeps machines: any of them may take a wave, so each is a subject the cloud trusts. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { EXIT } from "../src/exit-codes";
import { configIdentities } from "../src/identities";
import { runInit } from "../src/init";

const asked: Array<{ name: string; profile?: string }> = [];
vi.mock("@intentius/chant/cli/handlers/wave-host", async (original) => ({
  ...(await original<typeof import("@intentius/chant/cli/handlers/wave-host")>()),
  opWaveKeptMachines: async () => (runtime: { name: string; profile?: string }) => {
    asked.push(runtime);
    return ["updates-1", "updates-2"];
  },
}));

it("prints a subject for each machine the profile keeps", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plywood-kept-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
  writeFileSync(join(dir, "Pulumi.dev.yaml"), "config: {}\n");
  writeFileSync(join(dir, "chant.config.ts"), 'export default { lexicons: ["pulumi"], fly: { profiles: { prod: { app: "acme-ops", region: "fra", identity: { aws: { roleArn: "arn:aws:iam::111111111111:role/machine" } } } } } };\n');
  writeFileSync(join(dir, "plywood.yml"), "forge: github\nstacks: { shop/dev: {} }\napply: { runtime: { on: fly, profile: prod, issuer: https://oidc.fly.io/acme } }\n");
  const out: string[] = [];
  const io = { cwd: dir, env: {}, out: (s: string) => void out.push(s), err: () => {} };
  expect((await runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, { ...io, out: () => {} })).ok).toBe(true);
  expect(await configIdentities(["--forge", "github", "--repo", "acme/infra"], true, EXIT, io)).toBe(EXIT.done);
  const printed = JSON.parse(out[0]!) as { runtime: { updates: Array<{ token: { subject: string } }> }; trust: { aws: Array<{ role: string; policy: string }> } };
  const subjects = ["acme:acme-ops:updates-1", "acme:acme-ops:updates-2"];
  expect(asked[0]).toMatchObject({ name: "fly", profile: "prod" });
  expect(printed.runtime.updates.map((u) => u.token.subject)).toEqual(subjects);
  // plywood.yml sets no identity, and the machine's role is printed with each machine that may take it.
  expect(printed.trust.aws.map((a) => a.role)).toEqual(["arn:aws:iam::111111111111:role/machine"]);
  for (const s of subjects) expect(printed.trust.aws[0]!.policy).toContain(s);
}, 60_000);
