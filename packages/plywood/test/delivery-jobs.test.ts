/** The request and rollout jobs `plywood ci` writes (plywood#40, plywood#34): what each may do, and which step holds a token. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseYAML } from "@intentius/chant/yaml";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/index";
import { deliveryJobFiles } from "../src/delivery-jobs";
import { EXIT } from "../src/exit-codes";
import { runInit } from "../src/init";
import { ci } from "../src/stages";

const YML = `identity:
  preview: { aws: "arn:aws:iam::111111111111:role/preview" }
  up: { aws: "arn:aws:iam::111111111111:role/up" }
packages: { registry: "https://registry.acme.dev", token_env: CATALOG_TOKEN }
templates: { apps: "apps/{name}" }
rollouts: { schedule: "0 * * * *", soak: { duration: 24h, checks: [drift, apply] } }
`;
const OWN = YML.replace("apps/{name}\"", "apps/{name}\", token_env: BOT_TOKEN").replace("rollouts: {", "rollouts: { token_env: BOT_TOKEN,");

const files = async (forge: "github" | "forgejo" | "gitlab", yml: string) => Object.fromEntries((await deliveryJobFiles(forge, parseConfig(yml).doc)).map((f) => [f.job, { name: f.name, text: f.yaml, doc: parseYAML(f.yaml) as Record<string, any> }]));
/** The steps of a job that name a secret or a token. */
const holders = (job: { steps: Record<string, unknown>[] }) => job.steps.flatMap((s, i) => (/secrets\.|github\.token/.test(JSON.stringify(s)) ? [i] : []));

describe("the request and rollout jobs", () => {
  it("are written when templates and rollouts.schedule are set", async () => {
    expect(Object.keys(await files("github", "packages: { registry: 'https://registry.acme.dev' }\nrollouts: { watch: [{ package: acme/bucket }] }\n"))).toEqual([]);
    expect(Object.keys(await files("github", "templates: { registry: 'https://registry.acme.dev' }\n"))).toEqual(["request"]);
    expect(Object.keys(await files("github", "rollouts: { schedule: '0 * * * *' }\n"))).toEqual(["rollout"]);
  });

  it.each(["github", "forgejo"] as const)("on %s, log in to no cloud and give the tokens to the last step alone", async (forge) => {
    for (const [yml, own] of [[YML, false], [OWN, true]] as const) {
      const { request, rollout } = await files(forge, yml);
      expect([request!.name, rollout!.name]).toEqual(["plywood-request.yml", "plywood-rollout.yml"]);
      if (forge === "github") {
        expect(request!.doc.permissions).toEqual(own ? { contents: "read" } : { contents: "write", "pull-requests": "write" });
        expect(rollout!.doc.permissions).toEqual(own ? { contents: "read" } : { contents: "write", "pull-requests": "write", checks: "read", statuses: "read", issues: "read" });
      }
      for (const { text, doc } of [request!, rollout!]) {
        expect(text).not.toMatch(/id-token|:role\/|CHANT_CLOUD_TRADE/);
        const job = Object.values<any>(doc.jobs)[0]!;
        expect(holders(job)).toEqual([job.steps.length - 1]);
        const { env } = job.steps.at(-1);
        expect(env.CATALOG_TOKEN).toBe("${{ secrets.CATALOG_TOKEN }}");
        expect(env.GITHUB_TOKEN).toBe(own ? "${{ secrets.BOT_TOKEN }}" : "${{ github.token }}");
        expect(job.steps[0].with["persist-credentials"]).toBe(false);
      }
      const last = (f: typeof request) => Object.values<any>(f!.doc.jobs)[0]!.steps.at(-1).run as string;
      expect(last(request)).toContain('npx --no-install plywood request "$@"');
      expect(last(rollout)).toContain("npx --no-install plywood rollout --continue --apply || code=$?");
      expect(last(rollout)).toContain('npx --no-install plywood rollout --apply "$@" || code=$?');
      expect(rollout!.doc.on.schedule).toEqual([{ cron: "0 * * * *" }]);
    }
  });

  it("on gitlab, log in to no cloud, keep the token from the install lines and run in environments of their own", async () => {
    for (const [yml, token] of [[YML, "GITLAB_TOKEN"], [OWN, "BOT_TOKEN"]] as const) {
      const { request, rollout } = await files("gitlab", yml);
      for (const [name, f] of [["request", request!], ["rollout", rollout!]] as const) {
        expect(f.name).toBe(`plywood-${name}.gitlab-ci.yml`);
        const job = f.doc[name];
        expect(job).not.toHaveProperty("id_tokens");
        expect(f.text).not.toMatch(/:role\//);
        expect(job.environment.name).toBe(`plywood-${name}`);
        expect(job.script.slice(0, 2).join("\n")).toContain(`unset ${token}`);
        expect(job.script.slice(0, 2).join("\n")).toContain("unset CATALOG_TOKEN");
        expect(job.script.at(-1)).toContain(`export ${token}=`);
      }
    }
  });

  it.each(["github", "forgejo", "gitlab"] as const)("on %s, plywood ci writes both files, and GitLab's root admits their pipelines", async (forge) => {
    const dir = mkdtempSync(join(tmpdir(), "plywood-delivery-"));
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, "Pulumi.yaml"), "name: shop\nruntime: yaml\n");
    for (const stack of ["dev", "prod"]) writeFileSync(join(dir, `Pulumi.${stack}.yaml`), "config: {}\n");
    writeFileSync(join(dir, "plywood.yml"), `forge: ${forge}\n${YML}`);
    const err: string[] = [];
    const io = { cwd: dir, env: {}, out: () => {}, err: (l: string) => void err.push(l) };
    const was = process.cwd();
    process.chdir(dir);
    try {
      expect(await runInit({ bucketCheck: false, dryRun: false, yes: true }, EXIT, io), err.join("\n")).toMatchObject({ ok: true });
      expect(await ci([], false, EXIT, io), err.join("\n")).toBe(EXIT.done);
    } finally {
      process.chdir(was);
    }
    const out = join(dir, { github: ".github/workflows", forgejo: ".forgejo/workflows", gitlab: "." }[forge]);
    const suffix = forge === "gitlab" ? ".gitlab-ci.yml" : ".yml";
    expect(readdirSync(out)).toEqual(expect.arrayContaining([`plywood-request${suffix}`, `plywood-rollout${suffix}`]));
    if (forge !== "gitlab") return;
    const root = parseYAML(readFileSync(join(dir, ".gitlab/plywood.yml"), "utf8")) as { stages: string[]; workflow: { rules: { if: string }[] } };
    expect(root.stages).toEqual(expect.arrayContaining(["request", "rollout"]));
    const rules = root.workflow.rules.map((r) => r.if).join("\n");
    for (const v of ["$CHANT_REQUEST_TEMPLATE", "$CHANT_ROLLOUT_PACKAGE", '$CHANT_SCHEDULED_OP == "plywood-rollout"']) expect(rules).toContain(v);
  }, 60_000);
});
