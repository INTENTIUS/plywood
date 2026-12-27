import { describe, expect, it } from "vitest";
import { toChantSettings } from "../src/chant-config";
import { checkConfig, parseConfig } from "../src/config/index";
import { productConfigWord } from "@intentius/chant/ci-product-words";
import { readVocabulary } from "../src/config/vocabulary";

const check = (text: string) => checkConfig(parseConfig(text));
const errors = (text: string) => check(text).filter((p) => p.severity === "error");
const warnings = (text: string) => check(text).filter((p) => p.severity === "warning");

const KEYS = `
forge: gitlab
forge_url: https://gitlab.acme.internal
ephemeral: { template: shop/dev, ttl: 48h }
runner: [self-hosted]
forge_environments: { "shop/prod-*": prod }
pass: { secrets: [TOKEN] }
policy: { path: policy }
approval_rules: { "shop/prod-*": { roles: [platform], count: 2 } }
respond: { drift: off, wave-refused: off, apply-failed: off }
reports: { bucket: s3://reports/plywood }
telemetry: { endpoint: https://otel.acme.internal, headers_secret: OTEL_HEADERS }
notify: { slack: SLACK_URL, teams: TEAMS_URL, webhook: HOOK_URL, webhook_key: HOOK_KEY, events: [waiting, failed], relay_key: RELAY }
review: { agent: true, key_secret: MODEL_KEY }
agent: { key_secret: MODEL_KEY }
control: { repo: github.com/acme/infra-control, token_env: CONTROL_TOKEN, read_token_env: CONTROL_READ }
`;

const EARLIER = `
forge: { kind: gitlab, url: https://gitlab.acme.internal }
review_stacks: { template: shop/dev, ttl: 48h }
runners: [self-hosted]
environments: { "shop/prod-*": prod }
pass: [TOKEN]
policy: { rego: policy }
approval_rules: { "shop/prod-*": { role: platform, quorum: 2 } }
respond: { drift: none, wave_refused: off, apply_failed: off }
reports: { url: s3://reports/plywood }
telemetry: { endpoint: https://otel.acme.internal, headers_env: OTEL_HEADERS }
notify: { slack: { webhook: SLACK_URL }, teams: { webhook: TEAMS_URL }, webhook: { url: HOOK_URL, key: HOOK_KEY }, on: [wave-waiting, up-failed], relay: RELAY }
review: { agent: true, key_env: MODEL_KEY }
agent: { key_env: MODEL_KEY }
control: { repo: github.com/acme/infra-control, token_secret: CONTROL_TOKEN, read_token_secret: CONTROL_READ }
`;

describe("chant's product vocabulary in plywood.yml", () => {
  it("reads the keys without an error and without a warning", () => {
    expect(errors(KEYS).map((p) => `${p.key} ${p.message}`)).toEqual([]);
    expect(warnings(KEYS).map((p) => p.key)).not.toContain("forge_url");
    expect(check(KEYS).filter((p) => /vocabulary/.test(p.message))).toEqual([]);
  });

  it("reads each key as the earlier spelling it replaces", () => {
    const a = parseConfig(KEYS).doc;
    const b = parseConfig(EARLIER).doc;
    for (const k of ["forge", "review_stacks", "runners", "forge_environments", "pass", "policy", "respond", "reports", "telemetry", "review", "agent", "control"]) expect(a[k]).toEqual(b[k]);
    // roles: [platform] and role: platform are the same rule; toChantSettings below compares them.
    expect(a.approval_rules).toEqual({ "shop/prod-*": { roles: ["platform"], quorum: 2 } });
    expect(a.notify).toMatchObject({ slack: { webhook: "SLACK_URL" }, teams: { webhook: "TEAMS_URL" }, webhook: { url: "HOOK_URL", key: "HOOK_KEY" }, on: ["wave-waiting", "up-failed"], relay: "RELAY" });
    expect(toChantSettings(parseConfig(KEYS))).toEqual(toChantSettings(parseConfig(EARLIER)));
  });

  it("keeps reading the earlier spellings, with a warning for each that names the key", () => {
    expect(errors(EARLIER).map((p) => `${p.key} ${p.message}`)).toEqual([]);
    const named = warnings(EARLIER).map((p) => p.key);
    for (const k of ["review_stacks", "runners", "policy.rego", "respond.wave_refused", "reports.url", "telemetry.headers_env", "notify.on", "review.key_env", "control.token_secret"]) expect(named).toContain(k);
    expect(warnings(EARLIER).find((p) => p.key === "runners")?.message).toContain("runner");
  });

  it("names the key in every finding, whichever spelling the file has", () => {
    const wrong: Array<[string, string]> = [
      ["runner: { apply: x }", "runner.apply"],
      ["runners: { apply: x }", "runner.apply"],
      ["policy: { path: ../shared }", "policy.path"],
      ["ephemeral: { template: dev }", "ephemeral.template"],
      ["forge: { kind: bitbucket }", "forge"],
      ["forge_url: nowhere", "forge_url"],
      ["review: { key_secret: 'not a name' }", "review.key_secret"],
      ["approval_rules: { 'shop/prod-*': { role: sre, count: 0 } }", "approval_rules.shop/prod-*.count"],
      ["notify: { slack: S, events: [deployed] }", "notify.events"],
      ["reports: { bucket: https://x }", "reports.bucket"],
    ];
    for (const [text, key] of wrong) expect(errors(`stacks: { shop/dev: {} }\n${text}\n`).map((p) => p.key), text).toContain(key);
    const message = (text: string, key: string) => errors(text).find((p) => p.key === key)?.message;
    expect(message("respond: { drift: maybe }\n", "respond.drift")).toBe('is "maybe"; give one of issue, pull-request, up, off');
    expect(message("agent: { keyenv: X }\n", "agent.keyenv")).toMatch(/its keys are .*key_secret/);
    expect(message("agent: { keyenv: X }\n", "agent.keyenv")).not.toContain("key_env");
    expect(message("runer: x\n", "runer")).not.toMatch(/runners|review_stacks|image_base/);
  });

  it("reads the control repo's read token by control.read_token_env, and by its earlier spelling with a warning", () => {
    const control = (key: string) => `control: { repo: github.com/acme/infra-control, ${key}: CONTROL_READ }\n`;
    expect(parseConfig(control("read_token_env")).doc.control).toEqual(parseConfig(control("read_token_secret")).doc.control);
    expect(check(control("read_token_env")).filter((p) => p.key.startsWith("control"))).toEqual([]);
    expect(errors(control("read_token_secret"))).toEqual([]);
    expect(warnings(control("read_token_secret")).find((p) => p.key === "control.read_token_secret")?.message).toContain("control.read_token_env");
    expect(errors("control: { repo: github.com/acme/infra-control, read_token_env: A, read_token_secret: B }\n").map((p) => p.key)).toContain("control.read_token_secret");
  });

  it("checks templates and rollouts with chant's vocabulary", () => {
    const text = "templates: { registry: 's3://acme/packages', apps: 'apps/{name}', require: signed }\nrollouts: { watch: [{ package: acme/bucket, follow: [patch] }], soak: 24h, schedule: '0 * * * *' }\n";
    expect(check(text).filter((p) => /vocabulary/.test(p.message) || /^(templates|rollouts)/.test(p.key)).map((p) => `${p.key} ${p.message}`)).toEqual([]);
  });

  it("refuses an earlier spelling set beside its key", () => {
    const text = "runners: [a]\nrunner: [b]\n";
    expect(errors(text).some((p) => p.key === "runners" && /both set/.test(p.message))).toBe(true);
    expect(errors('approval_rules:\n  "*": { quorum: 2, count: 2 }\n').map((p) => `${p.key} ${p.message}`)).toEqual(["approval_rules.*.quorum and approval_rules.*.count are both set; set approval_rules.*.count alone (approval_rules.<rule>.count)"]);
  });

  it("takes release mode's keys, which chant's words list for plywood", () => {
    expect(productConfigWord("apply.when")?.values).toContain("release");
    expect(productConfigWord("release.first")?.products).toContain("plywood");
    expect(check("stacks:\n  shop/dev: {}\n  shop/prod: {}\npromotion: [dev, prod]\napply: { when: release }\nrelease: { first: 1.0.0 }\npromote: { approval: promotion }\n")).toEqual([]);
  });

  it("leaves a config with no vocabulary key as it was", () => {
    const doc = { gate: "always", stacks: { "shop/dev": { dir: "." } } };
    expect(readVocabulary(doc)).toEqual(doc);
  });

  it("reads a glob's name or { name, url } under environments as forge_environments, and leaves any other mapping there", () => {
    const read = readVocabulary({
      forge_environments: { "shop/prod-*": "prod" },
      environments: { "shop/dev": { name: "dev", url: "https://dev.example.com" }, "shop/prod-*": "other", prod: { targets: { shop: "live" } } },
    });
    expect(read.forge_environments).toEqual({ "shop/prod-*": "prod", "shop/dev": { name: "dev", url: "https://dev.example.com" } });
    expect(read.environments).toEqual({ prod: { targets: { shop: "live" } } });
    expect(readVocabulary({ environments: { "*": "production" } })).toEqual({ forge_environments: { "*": "production" } });
  });
});
