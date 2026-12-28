/** `approval` and `approval_rules` where an approval of the pull request decides: in force at the gate, or refused with both keys named. */
import { execFileSync } from "node:child_process";
import { evaluateGate, gitGateLedgerPort, memoryGateLedgerPort } from "@intentius/chant/op";
import { describe, expect, it } from "vitest";
import { INIT, repository, ROOT_PROJECT, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";
const RULES = 'approval_rules: { "*": { count: 2 } }\n';
const DIGEST = `sha256:${"a".repeat(64)}`;

describe("a setting the pull request's approval cannot keep", () => {
  it.each([
    ["approval: pr-review", "approval: pr-review\napply: { when: pull-request }\n", /approval .*apply\.when: pull-request/],
    ["approval_rules", `${RULES}apply: { when: pull-request }\n`, /approval_rules .*apply\.when: pull-request/],
    ["approval: sealed on merge", "approval: sealed\napply: { when: merge, approval: pull-request }\n", /approval .*sealed.*apply\.approval: pull-request/],
    ["approval: pr-review on merge", "approval: pr-review\napply: { when: merge, approval: pull-request }\n", /approval .*pr-review.*apply\.approval: pull-request/],
    ["rules with no approval on merge", `${RULES}apply: { when: merge, approval: pull-request }\n`, /approval_rules .*apply\.approval: pull-request.*approval: ledger/],
  ])("%s is refused by config check, init and ci, which write nothing", async (_name, yml, message) => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": yml }, ORIGIN);
    const before = r.files();
    for (const argv of [["config", "check"], INIT, ["ci"]]) {
      const ran = await r.run(argv);
      expect(ran.code, argv.join(" ")).toBe(1);
      expect(ran.err, argv.join(" ")).toMatch(message);
    }
    expect(r.files()).toEqual(before);
  });

  it("is kept where it is judged: rules beside approval: ledger, and sealed with a wave's own approval", async () => {
    for (const yml of [`approval: ledger\n${RULES}apply: { when: merge, approval: pull-request }\n`, "approval: sealed\napply: { when: merge }\n"]) {
      const ran = await repository({ ...TWO_PROJECTS, "plywood.yml": yml }, ORIGIN).run(["config", "check"]);
      expect(ran.code, ran.err).toBe(0);
    }
  });
});

describe("approval: sealed with an update before merge", () => {
  /** Whether an unsigned approval passes the pull request's gate, by the rule chant reads at the committed base. */
  async function unsignedPasses(yml: string): Promise<boolean> {
    const r = repository({ ...ROOT_PROJECT, "plywood.yml": yml }, ORIGIN);
    const init = await r.run(INIT);
    expect(init.code, init.err).toBe(0);
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args], { cwd: r.dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-qm", "init");
    const memory = memoryGateLedgerPort();
    const port = { ...memory, approvalRule: gitGateLedgerPort({ cwd: r.dir }).approvalRule! };
    const input = { op: "infra", gate: "up", planDigest: DIGEST };
    expect((await evaluateGate(port, { ...input, now: "2026-01-01T00:00:00Z" })).satisfied).toBe(false);
    await memory.appendResolution!({ op: "infra", gate: "up", planDigest: DIGEST, resolvedBy: "github:ana", timestamp: "2026-01-01T00:01:00Z" } as never);
    return (await evaluateGate(port, { ...input, now: "2026-01-01T00:02:00Z" })).satisfied;
  }

  it("counts a signed approval alone at the gate, from the declaration init writes", async () => {
    expect(await unsignedPasses("apply: { when: pull-request }\n")).toBe(true);
    expect(await unsignedPasses("approval: sealed\napply: { when: pull-request }\n")).toBe(false);
  }, 60_000);

  it("is refused by ci and config check until init has written the declaration, and warned about once approval is ledger", async () => {
    const r = repository({ ...ROOT_PROJECT, "plywood.yml": "apply: { when: pull-request }\n" }, ORIGIN);
    expect((await r.run(INIT)).code).toBe(0);
    r.write("plywood.yml", "approval: sealed\napply: { when: pull-request }\n");
    const before = r.files();
    for (const argv of [["ci"], ["config", "check"]]) {
      const ran = await r.run(argv);
      expect(ran.code, argv.join(" ")).toBe(1);
      expect(ran.err).toMatch(/approval .*sealed.*identity\.gates\.up.*plywood init/);
    }
    expect(r.files()).toEqual(before);
    expect((await r.run(INIT)).code).toBe(0);
    for (const argv of [["ci"], ["config", "check"]]) expect((await r.run(argv)).code, argv.join(" ")).toBe(0);
    r.write("plywood.yml", "apply: { when: pull-request }\n");
    const ledger = await r.run(["config", "check"]);
    expect(ledger.code).toBe(0);
    expect(ledger.out.join("\n")).toMatch(/identity\.gates\.up.*signed/);
  }, 60_000);
});
