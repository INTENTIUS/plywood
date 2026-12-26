import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configCheck } from "../src/config-check";
import { parseConfig } from "../src/config/index";
import { checkoutReads, sharedIdentities, sharedRunner, stackEnvironments } from "../src/sharing";

const doc = (yml: string) => parseConfig(yml).doc;
const STACKS = "stacks: { shop/dev: {}, shop/prod: {} }\n";
const role = (n: string) => `arn:aws:iam::111111111111:role/${n}`;
const PAIR = `identity:\n  preview: { aws: "${role("preview")}" }\n  up: { aws: "${role("up")}" }\n`;
const PROD = `  stacks:\n    "shop/prod*":\n      preview: { aws: "${role("prod-preview")}" }\n      up: { aws: "${role("prod-up")}" }\n`;

describe("what two environments share (plywood#194)", () => {
  it("warns on each identity two environments' stacks take, and stops once each has its own", () => {
    const said = sharedIdentities(doc(STACKS + PAIR));
    expect(said.map((p) => p.severity)).toEqual(["warning", "warning"]);
    expect(said[1]!.message).toContain(`gives the stacks of dev and prod one AWS up identity, ${role("up")}`);
    expect(sharedIdentities(doc(STACKS + PAIR + PROD))).toEqual([]);
    expect(sharedIdentities(doc(`stacks: { shop/dev: {}, web/dev: {} }\n${PAIR}`))).toEqual([]);
  });

  it("reads an identity rule's environments against the promotion's stages", () => {
    const scoped = `stacks: { shop/dev: {}, shop/live: {} }\npromotion: [dev, prod]\nenvironments: { prod: { targets: { shop: shop/live } } }\n${PAIR}${PROD.replace('"shop/prod*":', '"shop/*":\n      environments: [prod]')}`;
    expect(Object.fromEntries(stackEnvironments(doc(scoped)))).toEqual({ "shop/dev": "dev", "shop/live": "prod" });
    expect(sharedIdentities(doc(scoped))).toEqual([]);
  });

  it("warns on a self-hosted runner that takes previews and updates, and not on a hosted one", () => {
    const at = (runners: string, forge: "github" | "gitlab" | "forgejo") => sharedRunner(doc(`runners: ${runners}\n`), forge).length;
    expect(at("self-hosted", "github")).toBe(1);
    expect(at("{ default: [self-hosted], up: [self-hosted, deploy] }", "github")).toBe(1);
    expect(at("{ preview: [self-hosted, plan], up: [self-hosted, deploy] }", "github")).toBe(0);
    expect(at("{ preview: { group: a }, up: { group: b } }", "github")).toBe(0);
    expect(at("ubuntu-latest", "github")).toBe(0);
    expect(at("saas-linux-small-amd64", "gitlab")).toBe(0);
    expect(at("docker", "forgejo")).toBe(1);
  });

  it("warns in config check on a stack that reads another environment's, and passes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-sharing-"));
    mkdirSync(join(dir, ".git"));
    cpSync(join(import.meta.dirname, "fixtures/stack-references"), dir, { recursive: true });
    writeFileSync(join(dir, "plywood.yml"), "stacks:\n  app/dev: { dir: app }\n  network/prod: { dir: network }\nwaves: { after: { app/dev: [network/prod] } }\n");
    const r = configCheck(dir, undefined, await checkoutReads(dir));
    expect(r.ok).toBe(true);
    expect(r.lines[0]).toContain("stacks.app/dev (dev) updates after network/prod (prod), so the identities that preview and update it read the state of another environment (warning)");
    writeFileSync(join(dir, "plywood.yml"), "stacks:\n  app/dev: { dir: app }\n  network/prod: { dir: network }\n");
    expect(configCheck(dir, undefined, await checkoutReads(dir)).lines[0]).toContain("stacks.app/dev (dev) reads network/prod (prod)");
  });
});
