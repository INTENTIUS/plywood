/**
 * `identity.up_trust`: the trust the up jobs' own token needs, which `init`,
 * `ci`, `upgrade` and `config check` print and `forge check` fails on until
 * plywood.yml says it is in place. Then the review stacks' up identity, which
 * no other stack may share, and the gate of an update before a merge.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkConfig, parseConfig } from "../src/config/index";
import { INIT, repository, ROOT_PROJECT, TWO_PROJECTS } from "./repository";

const ORIGIN = "https://github.com/acme/infra.git";
const ROLE = "arn:aws:iam::111111111111:role";
const identity = (more = ""): string => `identity:\n  preview: { aws: "${ROLE}/preview" }\n  up: { aws: "${ROLE}/up" }\n${more}`;
const YML = `forge: github\nstacks: { shop/dev: {}, shop/prod: {} }\napply: { when: merge }\n${identity()}`;
const CONFIRMED = `${YML}  up_trust: separate\n`;
const SUBJECT = "repo:<owner>/<repo>:environment:plywood-apply";

afterEach(() => vi.unstubAllGlobals());

describe("the trust the up jobs need", () => {
  it.each([["init", INIT], ["ci", ["ci"]], ["config check", ["config", "check"]]] as const)("is printed by %s with the exact policy, until up_trust is separate", async (_name, argv) => {
    const r = repository({ ...ROOT_PROJECT, "plywood.yml": YML }, ORIGIN);
    expect((await r.run(INIT)).code).toBe(0);
    const ran = await r.run([...argv]);
    expect(ran.code, ran.err).toBe(0);
    const said = [...ran.out, ran.err].join("\n");
    expect(said).toContain("set identity.up_trust to \"separate\"");
    expect(said).toContain(SUBJECT);
    expect(said).toContain(`${ROLE}/up`);
    r.write("plywood.yml", CONFIRMED);
    const quiet = await r.run([...argv]);
    expect(quiet.code, quiet.err).toBe(0);
    expect([...quiet.out, quiet.err].join("\n")).not.toContain("set identity.up_trust to \"separate\"");
  }, 60_000);

  it("is in the notices of ci's JSON object, said once", async () => {
    const r = repository({ ...ROOT_PROJECT, "plywood.yml": YML }, ORIGIN);
    expect((await r.run(INIT)).code).toBe(0);
    const ran = await r.run(["ci", "--json"]);
    const { notices } = JSON.parse(ran.out.at(-1)!) as { notices: string[] };
    expect(notices.filter((n) => n.includes("set identity.up_trust to \"separate\""))).toHaveLength(1);
    expect(notices.every((n) => ran.err.includes(n))).toBe(true);
  }, 60_000);

  it.each([
    ["github", "fly", "FLY_API_TOKEN", "Create the GitHub environment plywood-apply"],
    ["gitlab", "fly", "FLY_API_TOKEN", "Scope it to the environment plywood-apply"],
    ["forgejo", "fly", "FLY_API_TOKEN", "Forgejo keeps it as a repository secret"],
    ["github", "k8s, secrets: [KUBECONFIG]", "KUBECONFIG", "Create the GitHub environment plywood-apply"],
  ])("names the secret that starts a machine and its place, on %s with %s", async (forge, on, name, place) => {
    for (const [id, when] of [["", "merge"], [identity(), "pull-request"]]) {
      const r = repository({ ...ROOT_PROJECT, "plywood.yml": `forge: ${forge}\nstacks: { shop/dev: {}, shop/prod: {} }\napply: { when: ${when}, runtime: { on: ${on} } }\n${id}` }, ORIGIN);
      const ran = await r.run(["config", "check"]);
      const said = [...ran.out, ran.err].join("\n");
      expect(said).toContain(`${name} starts the machine that applies. ${place}`);
    }
  }, 60_000);

  it("is not asked for where no up job takes a cloud identity", async () => {
    const r = repository({ ...ROOT_PROJECT, "plywood.yml": "forge: github\napply: { when: merge }\n" }, ORIGIN);
    expect((await r.run(["config", "check"])).out.join("\n")).not.toContain("up_trust");
  });

  it("fails forge check until it is confirmed, and refuses another word", async () => {
    vi.stubGlobal("fetch", async (url: string | URL | Request) => {
      const path = new URL(typeof url === "object" && "url" in url ? url.url : url).pathname;
      const body = path === "/repos/acme/infra" ? { id: 1, full_name: "acme/infra", default_branch: "main", owner: { id: 2 } } : undefined;
      return new Response(JSON.stringify(body ?? { message: "Not Found" }), { status: body ? 200 : 404, headers: { "content-type": "application/json" } });
    });
    const row = async (yml: string) => {
      const ran = await repository({ ...ROOT_PROJECT, "plywood.yml": yml }, ORIGIN).run(["forge", "check", "--repo", "acme/infra", "--json"]);
      const said = JSON.parse(ran.out[0]!) as { schema: number; results: { schema: string }; rows: Array<{ check: string; status: string }> };
      // The envelope's own number, and the name of the rows' shape beside it.
      expect([said.schema, said.results.schema]).toEqual([1, "plywood.forge-check/v1"]);
      return { code: ran.code, status: said.rows.find((r) => r.check === "apply-trust")?.status };
    };
    const before = await row(YML);
    expect(before.status).toBe("mismatch");
    expect(before.code).not.toBe(0);
    expect((await row(CONFIRMED)).status).not.toBe("mismatch");
    expect(checkConfig(parseConfig(`${YML}  up_trust: yes-please\n`)).filter((p) => p.severity === "error").map((p) => p.key)).toEqual(["identity.up_trust"]);
  }, 60_000);
});

describe("the review stacks' up identity", () => {
  const errors = (rule: string) => checkConfig(parseConfig(`forge: github\nstacks: { shop/dev: {}, shop/prod: {} }\n${identity(`  stacks:\n    "**": ${rule}\n`)}review_stacks: { template: shop/dev }\n`)).filter((p) => p.severity === "error").map((p) => p.key);
  it("is theirs alone, over their environments alone", () => {
    expect(errors(`{ preview: { aws: "${ROLE}/pr-preview" }, up: { aws: "${ROLE}/pr-up" }, environments: ["pr-*"] }`)).toEqual([]);
    expect(errors(`{ preview: { aws: "${ROLE}/pr-preview" }, up: { aws: "${ROLE}/up" }, environments: ["pr-*"] }`)).toEqual(["identity.stacks.**.up.aws"]);
    expect(errors(`{ preview: { aws: "${ROLE}/pr-preview" }, up: { aws: "${ROLE}/pr-up" }, environments: ["pr-*", production] }`)).toEqual(["identity.stacks.**.environments"]);
  });
});

describe("gate with an update before a merge", () => {
  const warned = (yml: string) => checkConfig(parseConfig(yml)).filter((p) => p.message.startsWith("is for the waves")).map((p) => [p.key, p.severity]);
  it("is always, and config check says that another value is unused", () => {
    expect(warned("gate: on-destructive\nstacks: { shop/prod: { gate: never } }\napply: { when: pull-request }\n")).toEqual([["gate", "warning"], ["stacks.shop/prod.gate", "warning"]]);
    expect(warned("gate: always\napply: { when: pull-request }\n")).toEqual([]);
    expect(warned("gate: on-destructive\napply: { when: merge }\n")).toEqual([]);
  });
});

describe("the status a branch rule requires", () => {
  it.each([[ROOT_PROJECT, "plywood/preview/shop"], [TWO_PROJECTS, "plywood/preview"]])("has the project's name where the project is at the root", async (files, status) => {
    const r = repository({ ...files, "plywood.yml": "forge: github\napply: { when: merge }\n" }, ORIGIN);
    const made = await r.run(INIT);
    expect(made.code, made.err).toBe(0);
    expect(made.out.join("\n")).toContain(`Make ${status} a required status`);
    expect((await r.run(["config", "check"])).out.join("\n")).toMatch(new RegExp(`required +${status} on the default branch`));
  }, 60_000);
});
