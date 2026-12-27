/**
 * The two jobs of app requests and rollouts, for `plywood ci` (plywood#40,
 * plywood#34). chant's `components/delivery-jobs` generators write them for
 * each forge; plywood gives its commands and settings.
 *
 *   templates            plywood-request: started by hand or by a form, it
 *                        runs `plywood request` and opens the pull request
 *   rollouts.schedule    plywood-rollout: on the cron it runs
 *                        `plywood rollout --continue --apply`, and started
 *                        with a package, `plywood rollout <package> --apply`
 *
 *   templates.token_env, rollouts.token_env
 *                        the secret whose token pushes and opens the pull
 *                        request, in place of the job's own
 *
 * Neither job logs in to a cloud or runs pulumi, so neither installs it. The
 * forge token and the tokens of the release catalogs reach plywood's command
 * alone.
 */
import { join } from "node:path";
import type { RequestJobSettings, RolloutJobSettings } from "@intentius/chant/ci-delivery-jobs";
import { GENERATED_MARKER } from "@intentius/chant/discovery/files";
import { OP_OUTPUT_DIR, stageRunner, writeIfChanged } from "./agent-jobs";
import { toChantSettings } from "./chant-config";
import type { ForgeKind } from "./chant-product";
import type { RawConfig } from "./config/index";
import { packagesOf, rolloutsOf, templatesOf } from "./config/packages";
import type { StageIo } from "./stages";
import { BIN, PRODUCT } from "./words";

/** The settings of each job plywood.yml asks for. */
export function deliveryJobSettings(doc: RawConfig): { request?: RequestJobSettings; rollout?: RolloutJobSettings } {
  const { pipeline } = toChantSettings({ doc });
  const { image } = pipeline;
  const runner = stageRunner(pipeline.runner, "preview");
  const packages = packagesOf(doc);
  const catalogs = [...new Set([packages.tokenEnv, ...packages.trusted.map((t) => t.tokenEnv)].filter((v): v is string => v !== undefined))];
  const shared = (tokenEnv: string | undefined) => {
    const secrets = catalogs.filter((v) => v !== tokenEnv);
    return {
      product: PRODUCT,
      ...(tokenEnv !== undefined ? { tokenEnv } : {}),
      ...(secrets.length ? { secrets } : {}),
      ...(image ? { image } : {}),
      // chant's runner spec for one job is the generators' own.
      ...(runner !== undefined ? { runner: runner as NonNullable<RequestJobSettings["runner"]> } : {}),
    };
  };
  const command = (...words: string[]): string[] => [...BIN.split(" "), ...words];
  const templates = templatesOf(doc);
  const rollouts = rolloutsOf(doc);
  return {
    ...(doc.templates !== undefined && templates.registry !== undefined ? { request: { ...shared(templates.forgeTokenEnv), command: command("request") } } : {}),
    ...(rollouts.schedule !== undefined
      ? {
          rollout: {
            ...shared(rollouts.forgeTokenEnv),
            schedule: rollouts.schedule,
            continue: command("rollout", "--continue", "--apply"),
            start: command("rollout", "--apply"),
            ...(rollouts.soak?.checks?.some((c) => c.kind === "drift") ? { driftSoak: true } : {}),
          },
        }
      : {}),
  };
}

/** Each job's file on `forge`, by its name. */
export async function deliveryJobFiles(forge: ForgeKind, doc: RawConfig): Promise<{ job: "request" | "rollout"; name: string; yaml: string }[]> {
  const { request, rollout } = deliveryJobSettings(doc);
  if (!request && !rollout) return [];
  const { onRequest, onRollout } = await generators(forge);
  return [...(request ? [{ job: "request" as const, ...marked(onRequest(request)) }] : []), ...(rollout ? [{ job: "rollout" as const, ...marked(onRollout(rollout)) }] : [])];
}

/** The file with the line that says it is generated, which GitLab's root file needs to admit its pipelines (src/init/workflow.ts `includedGitlabFiles`). */
function marked(f: { name: string; yaml: string }): { name: string; yaml: string } {
  return (f.yaml.split("\n", 1)[0] ?? "").includes(GENERATED_MARKER) ? f : { ...f, yaml: `# ${GENERATED_MARKER}. Regenerate with: ${PRODUCT} ci\n${f.yaml}` };
}

interface Generators {
  onRequest(s: RequestJobSettings): { name: string; yaml: string };
  onRollout(s: RolloutJobSettings): { name: string; yaml: string };
}

async function generators(forge: ForgeKind): Promise<Generators> {
  switch (forge) {
    case "github": {
      const g = await import("@intentius/chant-lexicon-github/components/delivery-jobs");
      return { onRequest: g.generateGithubRequest, onRollout: g.generateGithubRollout };
    }
    case "forgejo": {
      const g = await import("@intentius/chant-lexicon-forgejo/components/delivery-jobs");
      return { onRequest: (s) => g.generateForgejoRequest(s), onRollout: (s) => g.generateForgejoRollout(s) };
    }
    case "gitlab": {
      const g = await import("@intentius/chant-lexicon-gitlab/components/delivery-jobs");
      return { onRequest: g.generateGitlabRequest, onRollout: g.generateGitlabRollout };
    }
  }
}

/** Writes the jobs' files, and says which token each one needs. */
export async function writeDeliveryJobs(forge: ForgeKind, doc: RawConfig, io: StageIo): Promise<void> {
  const settings = deliveryJobSettings(doc);
  for (const { job, name, yaml } of await deliveryJobFiles(forge, doc)) {
    const file = join(OP_OUTPUT_DIR[forge], name);
    if (writeIfChanged(io.cwd, file, yaml)) io.err(`${PRODUCT} ci: wrote ${file}`);
    const token = settings[job]!.tokenEnv;
    const key = job === "request" ? "templates.token_env" : "rollouts.token_env";
    if (forge === "gitlab") io.err(`${PRODUCT} ci: the ${job} job reads its token from ${token ?? "GITLAB_TOKEN"}, a project access token with the api and write_repository scopes; scope the variable to the environment ${PRODUCT}-${job}`);
    else if (token === undefined) io.err(`${PRODUCT} ci: the ${job} job opens pull requests with the job token, which starts no workflow, so they get no preview; set ${key} to a secret holding a user's or app's token`);
    if (job === "rollout" && token === undefined && forge !== "gitlab" && rolloutsOf(doc).repositories.length > 0) io.err(`${PRODUCT} ci: the job token reaches this repository alone, so rollouts.repositories needs rollouts.token_env`);
  }
}
