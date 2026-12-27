/** The package guide's release workflow: the registry's token reaches the publish alone. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parseYAML } from "@intentius/chant/yaml";
import { main } from "../src/cli";
import { EXIT } from "../src/exit-codes";

const FILES = { github: ".github/workflows/chant-release.yml", forgejo: ".forgejo/workflows/chant-release.yml", gitlab: ".gitlab/chant-release.yml" } as const;

async function workflow(forge: keyof typeof FILES): Promise<Record<string, any>> {
  const dir = mkdtempSync(join(tmpdir(), "plywood-package-token-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, "package.json"), '{"name":"acme-bucket","private":true,"type":"module"}\n');
  const value = forge === "gitlab" ? "$ACME_PYPI_TOKEN" : "${{ secrets.ACME_PYPI_TOKEN }}";
  writeFileSync(
    join(dir, "chant.config.ts"),
    `export default ${JSON.stringify({
      release: {
        green: "forge-checks",
        artifacts: [{ name: "python", build: "python -m build", outputs: ["dist/*"] }],
        check: ["python -m pytest"],
        publish: [{ type: "pypi", files: ["artifact:python"], uploadUrl: "https://pypi.acme.dev/legacy/", simpleUrl: "https://pypi.acme.dev/simple/", tokenEnv: "ACME_PYPI_TOKEN" }],
        workflow: { trigger: "dispatch", chant: "npx --no-install plywood", publishEnv: { ACME_PYPI_TOKEN: value } },
      },
    })};\n`,
  );
  const was = process.cwd();
  process.chdir(dir);
  const said: string[] = [];
  try {
    expect(await main(["release", "workflow", "--forge", forge], { out: (s) => said.push(s), err: (s) => said.push(s) }), said.join("\n")).toBe(EXIT.done);
  } finally {
    process.chdir(was);
  }
  return parseYAML(readFileSync(join(dir, FILES[forge]), "utf8")) as Record<string, any>;
}

describe("the release workflow of a package", () => {
  test.each(["github", "forgejo"] as const)("on %s, the publish step alone has the registry's token", async (forge) => {
    const { jobs } = await workflow(forge);
    const holders: string[] = [];
    for (const [name, job] of Object.entries<any>(jobs)) {
      for (const step of job.steps) if (JSON.stringify(step).includes("secrets.ACME_PYPI_TOKEN")) holders.push(`${name}: ${/release publish/.test(step.run ?? "") ? "publish" : step.name}`);
      expect(JSON.stringify(job.env ?? {})).not.toContain("secrets.ACME_PYPI_TOKEN");
    }
    expect(holders).toEqual(["publish: publish"]);
  });

  test("on gitlab, the publish job alone has the token, and the others unset it", async () => {
    const doc = await workflow("gitlab");
    // GitLab gives a project's variable to every job, so each job but the publish drops it before it installs or builds.
    const jobs = Object.entries(doc).filter(([, v]) => typeof v === "object" && v !== null && "script" in v);
    const keeps = jobs.filter(([, j]) => !j.script.slice(0, j.script.indexOf("npm ci")).includes("unset ACME_PYPI_TOKEN")).map(([n]) => n);
    expect(keeps).toEqual(["chant-release-publish"]);
    expect(jobs.length).toBeGreaterThan(1);
  });
});
