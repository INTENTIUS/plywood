/** A branch rule that requires the check `apply` of an earlier plywood waits on a check the pull request no longer reports. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";
const BEFORE = { ...TWO_PROJECTS, "plywood.yml": "forge: github\napply: { when: pull-request }\n" };
/** The part of an earlier plywood's workflow that updates before merge. */
const EARLIER = "name: plywood\njobs:\n  plan:\n    steps:\n      - run: npx --no-install plywood components pr-plan --gate up\n  apply:\n    steps:\n      - run: npx --no-install plywood components pr-apply --before-merge --gate up\n";
const FILE = ".github/workflows/plywood.yml";

afterEach(() => vi.unstubAllGlobals());

/** GitHub's API for a repository whose branch rule requires `contexts`. */
function forge(contexts: string[]): void {
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    const path = new URL(typeof url === "object" && "url" in url ? url.url : url).pathname;
    const body = path.endsWith("/rules/branches/main")
      ? [{ type: "required_status_checks", parameters: { required_status_checks: contexts.map((context) => ({ context })) } }]
      : path.endsWith("/branches/main")
        ? { name: "main", protected: true, commit: { sha: "a".repeat(40) } }
        : path === "/repos/acme/infra"
          ? { id: 1, full_name: "acme/infra", default_branch: "main", owner: { id: 2 } }
          : undefined;
    return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: body ? 200 : 404, headers: { "content-type": "application/json" } });
  });
}

describe("the check a branch rule requires", () => {
  it("config check names the status, and the rule to change while the earlier workflow is committed", async () => {
    const r = repository({ ...BEFORE, [FILE]: EARLIER }, ORIGIN);
    const ran = await r.run(["config", "check"]);
    expect(ran.code, ran.err).toBe(0);
    const said = ran.out.join("\n");
    expect(said).toMatch(/required +plywood\/preview on the default branch; where a branch rule requires the check apply, require plywood\/preview in its place/);
    expect(said).toContain("the committed workflow updates before merge in one job named apply");
    // Written again, the workflow has the five jobs, and the settings line still names the rule.
    expect((await r.run(INIT)).code).toBe(0);
    const ci = await r.run(["ci"]);
    expect(ci.code, ci.err).toBe(0);
    const after = (await r.run(["config", "check"])).out.join("\n");
    expect(after).not.toContain("the committed workflow updates before merge in one job");
    expect(after).toContain("where a branch rule requires the check apply, require plywood/preview in its place");
  }, 60_000);

  it("ci says it before the earlier workflow is replaced, and evidence names the ref gate's status", async () => {
    const r = repository({ ...BEFORE, [FILE]: EARLIER }, ORIGIN);
    expect((await r.run(["ci"])).err).toContain("where a branch rule requires the check apply, require plywood/preview in its place");
    const e = repository({ ...BEFORE, "plywood.yml": `${BEFORE["plywood.yml"]}evidence: { identity: oidc }\n`, [FILE]: EARLIER }, ORIGIN);
    expect((await e.run(["config", "check"])).out.join("\n")).toContain("require chant/ref-gate in its place");
  }, 60_000);

  it("is the preview's status alone for an update on merge", async () => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": "forge: github\napply: { when: merge }\n" }, ORIGIN);
    expect((await r.run(["config", "check"])).out.join("\n")).toMatch(/required +plywood\/preview on the default branch\n/);
  });

  it("forge check reads the live rule, and names it when it requires apply", async () => {
    const r = repository(BEFORE, ORIGIN);
    forge(["build", "apply"]);
    const ran = await r.run(["forge", "check", "--repo", "acme/infra"]);
    expect(ran.err).toContain("the branch rule on main requires the check apply, which an update before merge no longer reports on a pull request; require plywood/preview in its place");
    const json = JSON.parse((await r.run(["forge", "check", "--repo", "acme/infra", "--json"])).out[0]!) as Record<string, unknown>;
    expect(json.requiredStatus).toEqual({ branch: "main", from: "apply", to: "plywood/preview" });
    forge(["build", "plywood/preview"]);
    expect((await r.run(["forge", "check", "--repo", "acme/infra"])).err).not.toContain("requires the check apply");
  }, 30_000);
});
