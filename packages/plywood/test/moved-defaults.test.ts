/**
 * The defaults that moved to the ones chant holds for every CI product, and
 * the line `plywood config check` prints for each where plywood.yml leaves
 * the setting out. A file that sets the value plywood had before is quiet
 * and keeps it; the tests of locks, waves and review stacks render it.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toChantSettings } from "../src/chant-config";
import { configCheck } from "../src/config-check";
import { mergeApprovalOf } from "../src/config/apply";
import { parseConfig } from "../src/config/index";

function check(yml: string) {
  const dir = mkdtempSync(join(tmpdir(), "plywood-moved-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "plywood.yml"), yml);
  const r = configCheck(dir);
  expect(r.ok, r.lines.join("\n")).toBe(true);
  return { notices: r.lines.filter((l) => l.startsWith("plywood: ")), moved: (r.envelope.moved ?? []) as Array<{ id: string; from: unknown; to: unknown }> };
}

const LOCKS = "plywood: locks are taken at up, so an open pull request holds none; they were taken at preview; set locks.when: preview to keep it";
const APPROVAL = "plywood: each wave a merge applies waits for an approval of its own plan (per-wave); one approval of the pull request covered every wave (pull-request); set apply.approval: pull-request to keep it";
const IDENTITY =
  "plywood: a pull request's environment is planned with the plan identity, and a job takes the apply identity only once a person approved that head commit with that plan (plan-then-apply); one job held it throughout (apply). An approval of the plan's digest alone no longer counts, and an empty plan starts no apply. Write the CI files again, and give the plan identity the pull request environments' state to read; set ephemeral.identity: apply to keep it";
const TTL = "plywood: a pull request's environment is taken down 24h after its last update; it stood for 72h; set ephemeral.ttl: 72h to keep it";
const PROMOTION = "plywood: with promotion set, each environment is applied from a release, and a merge applies nothing; a merge applied the first environment. Write the CI files again to take it; set apply.when: merge to keep it";
const BARE = "plywood: with no arguments the help is printed and the exit code is 1; it was 0; a script that wants the help calls --help, which exits 0";

describe("the defaults that moved", () => {
  it("are named by config check, one line each, for a file that sets none of them", () => {
    const r = check("forge: github\nephemeral: { template: shop/dev }\n");
    expect([...r.notices].sort()).toEqual([LOCKS, APPROVAL, IDENTITY, TTL, BARE].sort());
    expect(Object.fromEntries(r.moved.map((m) => [m.id, [m.from, m.to]]))).toEqual({
      "config.locks.when": ["plan", "apply"],
      "stage.merge approval coverage": ["pull-request", "per-wave"],
      "credential.ephemeral": ["apply", "plan-then-apply"],
      "config.ephemeral.ttl": ["72h", "24h"],
      "exit.no arguments": [0, 1],
    });
  });

  it("say that audit record writes to a repository with a reports bucket, in either spelling", () => {
    const RECORD = "plywood: audit record builds the audit record and stores it in the reports bucket; it printed the stored one; read the stored record with query audit. A line with --since, --file or --json still reads";
    for (const key of ["bucket", "url"]) expect(check(`forge: gitlab\nreports: { ${key}: s3://acme/plywood }\n`).notices, key).toContain(RECORD);
    expect(check("forge: gitlab\n").notices).not.toContain(RECORD);
  });

  it("name only what the repository uses", () => {
    // GitLab took no locks at the preview, and a release's waves read promote.approval.
    expect(check("forge: gitlab\npromotion: [dev, prod]\n").notices).toEqual([PROMOTION, BARE]);
    expect(check("forge: gitlab\n").notices).toEqual([APPROVAL, BARE]);
    expect(check("forge: github\napply: { when: pull-request }\n").notices).toEqual([LOCKS, BARE]);
    expect(check("forge: gitlab\nidentity: { preview: { aws: 'arn:aws:iam::111111111111:role/p' }, up: { aws: 'arn:aws:iam::111111111111:role/u' } }\napply: { when: pull-request }\n").notices).toEqual([expect.stringContaining("the plan of an apply before merge"), BARE]);
    // The block's earlier name counts as the block.
    expect(check("forge: github\nreview_stacks: { template: shop/dev, ttl: 72h }\n").notices).toEqual([LOCKS, IDENTITY, APPROVAL, BARE]);
  });

  it("are quiet for a file that sets the value it had before, which stays in force", () => {
    const yml = "forge: github\nlocks: { when: preview }\napply: { when: merge, approval: pull-request }\nephemeral: { template: shop/dev, ttl: 72h, identity: apply }\n";
    expect(check(yml).notices).toEqual([BARE]);
    const config = parseConfig(yml);
    expect(toChantSettings(config).ci).toMatchObject({ locks: "plan", prEnvironment: { ttl: "72h", identity: "apply" } });
    expect(mergeApprovalOf(config.doc)).toBe("pull-request");
  });
});
