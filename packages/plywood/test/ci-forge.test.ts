/** The forge `plywood ci` writes for: the flag, plywood.yml, the files `plywood init` wrote, then the remote. */
import { describe, expect, it } from "vitest";
import { INIT, repository, TWO_PROJECTS } from "./repository";

const REMOTES = { github: "https://github.com/acme/infra.git", gitlab: "https://gitlab.com/acme/infra.git", forgejo: "https://codeberg.org/acme/infra.git" } as const;
const FILES = { github: ".github/workflows/plywood.yml", gitlab: ".gitlab/plywood.yml", forgejo: ".forgejo/workflows/plywood.yml" } as const;
const YML = "stacks: { shop/dev: {}, net/dev: {} }\n";

describe("the forge plywood ci writes for", () => {
  it.each(["gitlab", "forgejo"] as const)("is the one init wrote for in a %s repository", async (forge) => {
    const r = repository(TWO_PROJECTS, REMOTES[forge]);
    expect((await r.run([...INIT, "--preset", "merge"])).code).toBe(0);
    const before = Object.keys(r.files());
    const ran = await r.run(["ci"]);
    expect(ran.code, ran.err).toBe(0);
    expect(r.has(".github")).toBe(false);
    expect(Object.keys(r.files())).toEqual(before);
    expect(ran.err).toContain(`plywood ci: forge ${forge} (the repository has ${FILES[forge]})`);
  }, 60_000);

  it("comes from --forge, then plywood.yml, then the files, then the remote", async () => {
    const pick = async (yml: string, files: Record<string, string>, remote: string | undefined, ...flags: string[]) => {
      const ran = await repository({ ...TWO_PROJECTS, "plywood.yml": yml, ...files }, remote).run(["ci", "--dry-run", "--json", ...flags]);
      expect(ran.code, ran.err).toBe(0);
      return [(JSON.parse(ran.out[0]!) as { forge: string }).forge, /forge \S+ \((.*)\)/.exec(ran.err)?.[1]];
    };
    expect(await pick(`forge: gitlab\n${YML}`, {}, REMOTES.gitlab, "--forge", "forgejo")).toEqual(["forgejo", "--forge"]);
    expect(await pick(`forge: gitlab\n${YML}`, {}, REMOTES.github)).toEqual(["gitlab", "plywood.yml says forge"]);
    expect(await pick(YML, { [FILES.forgejo]: "jobs: {}\n" }, REMOTES.github)).toEqual(["forgejo", `the repository has ${FILES.forgejo}`]);
    // A .gitlab-ci.yml of the team's own is no file of init's; one with plywood's jobs is.
    expect(await pick(YML, { ".gitlab-ci.yml": "unit: { script: [make] }\n" }, REMOTES.github)).toEqual(["github", "origin is on github.com"]);
    expect(await pick(YML, { ".gitlab-ci.yml": "plan: { script: [npx --no-install plywood preview] }\n" }, REMOTES.github)).toEqual(["gitlab", "the repository has .gitlab-ci.yml"]);
    // Files of two forges decide nothing, so the remote does.
    expect(await pick(YML, { [FILES.github]: "jobs: {}\n", [FILES.gitlab]: "a: {}\n" }, REMOTES.gitlab)).toEqual(["gitlab", "origin is on gitlab.com"]);
  }, 60_000);

  it("asks for --forge when nothing names one, and writes nothing", async () => {
    for (const remote of [undefined, "https://git.example.org/acme/infra.git"]) {
      const r = repository({ ...TWO_PROJECTS, "plywood.yml": YML }, remote);
      const before = r.files();
      const ran = await r.run(["ci"]);
      expect(ran.code).toBe(1);
      expect(ran.err).toMatch(/--forge github, gitlab or forgejo/);
      expect(r.files()).toEqual(before);
    }
  });

  it.each(["ci", "init"])("refuses in %s to write beside another forge's files", async (verb) => {
    const r = repository({ ...TWO_PROJECTS, "plywood.yml": YML, [FILES.gitlab]: "plan: { script: [npx --no-install plywood preview] }\n" }, REMOTES.gitlab);
    const before = r.files();
    const ran = await r.run([...(verb === "ci" ? ["ci"] : INIT), "--forge", "github"]);
    expect(ran.code).toBe(1);
    expect(ran.err).toMatch(/\.gitlab\/plywood\.yml.*remove/);
    expect(r.files()).toEqual(before);
  });
});
