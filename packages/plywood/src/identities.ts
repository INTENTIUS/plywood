/**
 * `plywood config identities [--config <plywood.yml>] [--env <env>]` and
 * `plywood forge check`.
 *
 * `config identities` reads plywood.yml as chant will: the `ci.identity`
 * block it renders (src/config/identity.ts), and for each stack plywood.yml
 * lists, the preview and up identity each cloud gives it, first match wins,
 * with chant's own target glob (`targetGlobMatch`, @intentius/chant/ci-identity).
 * It then prints the trust each cloud must hold for the jobs that log in
 * (`contractTrust`, @intentius/chant/product/trust-policy, chant#5715), from
 * the contract `forge check` reads. It reads nothing from a forge or a cloud.
 *
 * `forge check` holds the identities next to the forge's environments,
 * protected branches, required statuses and each cloud's trust policy,
 * Pulumi Cloud's OIDC issuer among them. The read is chant's
 * (`@intentius/chant/forge-check`, chant#4608), shared with terragucci:
 * plywood renders `ci.identity` from plywood.yml, chant's
 * `resolveCloudIdentity` gives each workspace member's trades, and
 * `pipelineContract` turns them into the jobs plywood's pipeline runs, named
 * in plywood's words.
 * Every request is a read. plywood keeps no copy of the check.
 */
import type { JobSettings } from "./config/jobs";
import { environmentFor } from "./jobs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveCloudIdentity, targetGlobMatch, type CloudIdentityDeclaration } from "@intentius/chant/ci-identity";
import type { ForgeCheckContract, ForgeCheckRepository } from "@intentius/chant/forge-check";
import { forgeOfCheckout } from "@intentius/chant/forge-remote";
import { isOneRunner, toChantSettings, type ChantRunner } from "./chant-config";
import { chantIdentityOf, IDENTITY_CLOUDS, identityClouds, pulumiCloudOf, stackIdentities, type IdentityCloud } from "./config/identity";
import { checkConfig, ConfigError, findConfig, loadConfig, type PlywoodConfig } from "./config/index";
import { stacksOf } from "./config/stacks";
import type { ExitTable } from "./exit-codes";
import { takeFlag, usage, type StageIo } from "./stages";
import { CLOUD_NAMES, NO_IDENTITY, PRODUCT, PRODUCT_WORDS } from "./words";
import type { ContractPipeline, ContractTrust, ForgeCheckModule, ForgeCheckResult, ForgeTarget } from "@intentius/chant/product/api";
import type { ForgeKind } from "./chant-product";
import { identityJobs, withStackJobs, type IdentityJobsInput, type JobTokens } from "./identity-jobs";
import { jsonLine, jsonObject } from "./envelope";
import { applyWhenOf } from "./config/apply";
import { EARLIER_CHECK, requiredStatus, rootMember, ruleRequiringEarlier } from "./required-check";
import { protectedSecrets } from "./merge-request-jobs";
import { startSecretPlaces } from "./start-environments";
import { loadRuntimeIdentity,runtimeLines, type RuntimeIdentity } from "./runtime-identity";
import { UP_TRUST_KEY, upTrustOf } from "./up-trust";

export interface StackIdentityRow {
  stack: string;
  cloud: IdentityCloud;
  preview: string;
  up: string;
  rule: string;
}

/** Each listed stack's identities for `env`, one row per cloud that names one. */
export function identityRows(config: PlywoodConfig, env: string): StackIdentityRow[] {
  const doc = config.doc;
  const out: StackIdentityRow[] = [];
  for (const stack of Object.keys(stacksOf(doc))) {
    const ids = stackIdentities(doc, stack, env, targetGlobMatch);
    for (const cloud of IDENTITY_CLOUDS) {
      const id = ids[cloud];
      if (id) out.push({ stack, cloud, preview: id.preview, up: id.up, rule: id.rule });
    }
  }
  return out;
}

/** The text lines for `rows`. */
export function identityLines(config: PlywoodConfig, env: string, rows: readonly StackIdentityRow[]): string[] {
  const doc = config.doc;
  const block = chantIdentityOf(doc);
  if (!block) return [`${config.file ?? "plywood.yml"}: no identity; every job runs as ${NO_IDENTITY}`];
  const lines = [`${config.file ?? "plywood.yml"}: identities in environment ${env}`];
  const clouds = Object.keys(block.cloud) as IdentityCloud[];
  lines.push(`  clouds  ${clouds.map((c) => CLOUD_NAMES[c]).join(", ")}`);
  if (clouds.includes("pulumi")) {
    const p = pulumiCloudOf(doc);
    lines.push(`  Pulumi Cloud  ${p.org}${p.apiUrl ? ` at ${p.apiUrl}` : ""}; ESC environments open with each job's own token`);
  }
  const stacks = Object.keys(stacksOf(doc));
  if (stacks.length === 0) lines.push("  plywood.yml lists no stacks; the rules apply to each stack plywood init finds");
  for (const stack of stacks) {
    lines.push(`  ${stack}`);
    for (const cloud of clouds) {
      const r = rows.find((x) => x.stack === stack && x.cloud === cloud);
      lines.push(r ? `    ${CLOUD_NAMES[cloud].padEnd(12)} preview ${r.preview}, up ${r.up} (${r.rule})` : `    ${CLOUD_NAMES[cloud].padEnd(12)} ${NO_IDENTITY}`);
    }
  }
  lines.push("  The preview job trades its OIDC token before checkout, and no later step holds a forge token.");
  return lines;
}

/** The repository whose jobs a printed trust admits, and that trust. */
export interface PrintedTrust extends ContractTrust {
  forge: ForgeKind;
  repository: ForgeCheckRepository;
}

const PUBLIC_HOSTS: Record<ForgeKind, string> = { github: "github.com", gitlab: "gitlab.com", forgejo: "<host>" };

/** The forge and repository a printed identity is for. */
export type PrintedTarget = Pick<PrintedTrust, "forge" | "repository">;

/** Read offline: the repository is `--repo`'s or the origin remote's, the default branch `--default-branch`'s or main. Undefined with no forge named anywhere. */
function printedTarget(config: PlywoodConfig, root: string, flags: { forge?: ForgeKind; repo?: string; branch?: string }): PrintedTarget | undefined {
  const named = flags.forge ?? (toChantSettings(config).pipeline.forge?.kind as ForgeKind | undefined);
  const origin = forgeOfCheckout(root, named ? { kind: named } : {});
  const forge = named ?? FORGES.find((f) => f === origin?.kind);
  if (!forge) return undefined;
  return { forge, repository: { host: origin?.host ?? PUBLIC_HOSTS[forge], path: flags.repo ?? origin?.repo ?? "<owner>/<repo>", defaultBranch: flags.branch ?? "main" } };
}

const contractFor = async (config: PlywoodConfig, root: string, env: string, { forge, repository }: PrintedTarget, runtime?: RuntimeIdentity): Promise<ForgeCheckContract> =>
  identityContract(await chantForgeCheck(), await import("@intentius/chant/forge-check"), { config, root, env, forge, repository, ...(runtime ? { runtime } : {}) });

/** The contract for plywood.yml at `root` in one environment, for src/up-trust.ts; undefined with neither an `identity` nor a secret that starts a machine, or no forge to name a token of. */
export async function trustContract(config: PlywoodConfig, root: string, environment: string, forge: ForgeKind | undefined, env: NodeJS.ProcessEnv): Promise<ForgeCheckContract | undefined> {
  const target = printedTarget(config, root, forge ? { forge } : {});
  if (!target || (identityClouds(config.doc).length === 0 && startSecretPlaces(config.doc, target.forge).length === 0)) return undefined;
  const runtime = (await loadRuntimeIdentity(config.doc, root, env, environment))?.(target.repository, target.forge);
  return contractFor(config, root, environment, target, runtime);
}

/**
 * The trust each cloud must hold for the jobs that log in, from the contract
 * `forge check` compares the live clouds with, for `target`
 * ({@link printedTarget}). Undefined without a target, and where neither
 * `identity` nor `apply.runtime` names an identity to trust.
 */
export async function identityTrust(config: PlywoodConfig, root: string, env: string, target: PrintedTarget | undefined, runtime?: RuntimeIdentity): Promise<PrintedTrust | undefined> {
  const identity = toChantSettings(config).ci.identity;
  if (!target || (!identity && !runtime)) return undefined;
  const { forge, repository } = target;
  const contract = await contractFor(config, root, env, target, runtime);
  const { contractTrust } = await import("@intentius/chant/product/trust-policy");
  const trust = contractTrust(contract);
  if (!identity && [trust.aws, trust.gcp, trust.azure, trust.pulumi].every((t) => t.length === 0)) return undefined;
  return { forge, repository, ...trust, placeholders: [...(repository.host.includes("<") ? ["host"] : []), ...trust.placeholders] };
}

/** On github.com, the other form a subject has. The trust is printed offline with the repository's name, and `forge check` reads which form it has. */
function numberedSubject({ forge, repository: { host, path } }: PrintedTarget): string | undefined {
  if (forge !== "github" || host.toLowerCase() !== "github.com") return undefined;
  const [owner, name] = path.split("/");
  return `the trust names repo:${path}. A repository created, renamed or transferred after 2026-07-15 has repo:${owner}@<owner-id>/${name}@<repo-id> in its tokens, so write that in its place. 'gh api repos/${path}/actions/oidc/customization/sub --jq .sub_claim_prefix' prints the form this repository has`;
}

/** The text lines for a trust: per identity, the jobs it admits and the policy, condition, credentials or grants to set. */
export function trustLines(t: PrintedTrust): string[] {
  const lines = [`  Trust for ${t.forge} ${t.repository.host}/${t.repository.path}, default branch ${t.repository.defaultBranch}`];
  const entry = (cloud: IdentityCloud, id: string, jobs: readonly string[], body: readonly string[]): void => {
    lines.push(`    ${CLOUD_NAMES[cloud]} ${id}`, `      jobs  ${jobs.join(", ")}`, ...body.map((l) => `      ${l}`));
  };
  for (const a of t.aws) entry("aws", a.role, a.jobs, ["trust policy", ...JSON.stringify(JSON.parse(a.policy), null, 2).split("\n")]);
  for (const g of t.gcp) entry("gcp", g.provider, g.jobs, [`audience  ${g.audiences.join(", ")}`, ...Object.entries(g.mapping).map(([k, v]) => `attribute mapping  ${k} = ${v}`), `attribute condition  ${g.condition}`, ...g.bindings.map((b) => `${b.serviceAccount}  roles/iam.workloadIdentityUser to ${b.members.join(", ")} alone`)]);
  for (const z of t.azure) {
    entry("azure", z.clientId, z.jobs, z.credentials.map((c) => `federated credential  issuer ${c.issuer}, ${c.subject === null ? `expression ${c.expression}` : `subject ${c.subject}`}, audience ${c.audiences.join(", ")}`));
  }
  for (const p of t.pulumi) entry("pulumi", `${p.organization} ${p.token}`, p.jobs, p.allow.map((a) => `allow  issuer ${a.issuer}, sub ${a.sub}, aud ${a.aud}`));
  if (t.placeholders.length) lines.push(`    placeholders to fill in  ${t.placeholders.map((p) => `<${p}>`).join(", ")}`);
  return lines;
}

/** `plywood config identities [--config <path>] [--env <env>] [--forge <kind>] [--repo <owner/name>] [--default-branch <b>]`. */
export async function configIdentities(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  let rest = args;
  const flags: Record<string, string | undefined> = {};
  for (const flag of ["--config", "--env", "--forge", "--repo", "--default-branch"]) {
    const f = takeFlag(rest, flag);
    if (f.missing) return usage(`${flag} takes a value`, table, io);
    flags[flag] = f.value;
    rest = f.rest;
  }
  if (rest.length) return usage(`config identities does not take ${rest.join(" ")}`, table, io);
  const forgeFlag = flags["--forge"];
  if (forgeFlag !== undefined && !(FORGES as readonly string[]).includes(forgeFlag)) return usage(`--forge is ${forgeFlag}; give github, gitlab or forgejo`, table, io);
  const path = flags["--config"] ?? findConfig(io.cwd);
  if (!path) return usage(`no plywood.yml in ${io.cwd} or above it; run '${PRODUCT} init', or pass --config`, table, io);
  let config: PlywoodConfig;
  try {
    config = loadConfig(path);
  } catch (e) {
    return usage(e instanceof ConfigError ? e.message : `${path}: ${(e as Error).message}`, table, io);
  }
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) {
    for (const p of errors) io.err(`${path}: ${p.key} ${p.message}`);
    if (json) io.out(jsonLine("config identities", table.failed, { file: path, problems: errors }));
    return table.failed;
  }
  const environment = flags["--env"] ?? "production";
  const rows = identityRows(config, environment);
  const identity = toChantSettings(config).ci.identity ?? null;
  const target = printedTarget(config, dirname(path), {
    ...(forgeFlag ? { forge: forgeFlag as ForgeKind } : {}),
    ...(flags["--repo"] ? { repo: flags["--repo"] } : {}),
    ...(flags["--default-branch"] ? { branch: flags["--default-branch"] } : {}),
  });
  const runtimeOf = await loadRuntimeIdentity(config.doc, dirname(path), io.env, environment);
  const runtime = target ? runtimeOf?.(target.repository, target.forge) : undefined;
  const trust = await identityTrust(config, dirname(path), environment, target, runtime);
  if (json) io.out(jsonLine("config identities", table.done, { file: path, env: environment, identity, stacks: rows, trust: trust ?? null, ...(runtime ? { runtime } : {}) }));
  else for (const line of [...identityLines(config, environment, rows), ...(runtime ? runtimeLines(runtime) : []), ...(trust ? trustLines(trust) : [])]) io.out(line);
  if (runtime?.problem) io.err(`${PRODUCT} config identities: ${runtime.problem}, so parts of the machine's identity are placeholders`);
  const numbered = trust && numberedSubject(trust);
  if (numbered) io.err(`${PRODUCT} config identities: ${numbered}`);
  if ((identity || runtimeOf) && !target) io.err(`${PRODUCT} config identities: cannot tell the forge, so no trust is printed; pass --forge github|gitlab|forgejo`);
  if (trust && Object.keys(stacksOf(config.doc)).length === 0 && toChantSettings(config).pipeline.jobs?.environments.length) {
    io.err(`${PRODUCT} config identities: ${path} lists no stacks, so the trust names no job in a forge environment`);
  }
  return table.done;
}

/** The forges plywood's jobs run on. */
const FORGES: readonly ForgeKind[] = ["github", "gitlab", "forgejo"];

export type { ContractPipeline as ChantContractPipeline, ForgeCheckModule as ChantForgeCheck, ForgeCheckResult as ChantForgeCheckResult, ForgeTarget as ChantForgeTarget, LiveRepository as ChantLiveRepository } from "@intentius/chant/product/api";

let forgeCheckModule: Promise<ForgeCheckModule> | undefined;

/** chant's forge check (`@intentius/chant/forge-check`) with ci-identity's `resolveCloudIdentity`, loaded on first use. */
export function chantForgeCheck(): Promise<ForgeCheckModule> {
  forgeCheckModule ??= (async () => {
    const fc = await import("@intentius/chant/forge-check");
    const { resolveCloudIdentity } = await import("@intentius/chant/ci-identity");
    return { ...fc, resolveCloudIdentity };
  })();
  return forgeCheckModule;
}

/** Tests stand in a fake chant forge check. `reset` goes back to the real import. */
export function setChantForgeCheckForTests(fake: ForgeCheckModule | "reset"): void {
  forgeCheckModule = fake === "reset" ? undefined : Promise.resolve(fake);
}

/** The workspace members `plywood init` wrote to chant.workspace.json beside plywood.yml, in order. */
export function workspaceMembers(root: string): string[] {
  const file = join(root, "chant.workspace.json");
  if (!existsSync(file)) return [];
  try {
    const doc = JSON.parse(readFileSync(file, "utf8")) as { members?: Array<{ name?: unknown }> };
    return (doc.members ?? []).map((m) => m.name).filter((n): n is string => typeof n === "string");
  } catch {
    return [];
  }
}

/** The up jobs' runner as chant's contract names it, from plywood.yml's `runner`. */
export function upRunner(runner: ChantRunner | undefined): { labels: string[]; group?: string } | undefined {
  if (runner === undefined) return undefined;
  const spec = isOneRunner(runner) ? runner : (runner.up ?? runner.default);
  if (spec === undefined) return undefined;
  if (typeof spec === "string") return { labels: [spec] };
  return "group" in spec ? { labels: [...(spec.labels ?? [])], group: spec.group } : { labels: [...spec] };
}

/** One pipeline per workspace member that some rule covers in `env`, as chant's generated pipelines name them. */
export function contractPipelines(
  fc: Pick<ForgeCheckModule, "resolveCloudIdentity">,
  cloud: CloudIdentityDeclaration | undefined,
  env: string,
  members: readonly string[],
  runner?: ChantRunner,
  jobs?: Pick<JobSettings, "environments">,
): ContractPipeline[] {
  const applyRunner = upRunner(runner);
  const list: (string | undefined)[] = members.length ? [...members] : [undefined];
  return list.flatMap((member) => {
    const identity = fc.resolveCloudIdentity(cloud, env, member);
    const name = member ? `${member}/${env}` : env;
    // plywood#29: the up job's forge environment, from plywood.yml's environments, matched on <member>/<env>.
    const forgeEnvironment = jobs ? environmentFor(name, jobs)?.name : undefined;
    return identity ? [{ name, identity, ...(member ? { member } : {}), ...(applyRunner ? { applyRunner } : {}), ...(forgeEnvironment ? { forgeEnvironment } : {}) }] : [];
  });
}

/** The jobs of plywood.yml's pipeline that log in, with the token each presents, as `forge check` and `config identities` both read them. */
function identityContract(
  fc: ForgeCheckModule,
  tokens: JobTokens,
  i: { config: PlywoodConfig; root: string; env: string; forge: ForgeTarget["kind"]; repository: ForgeCheckRepository; refGateStatus?: string; runtime?: RuntimeIdentity },
): ForgeCheckContract {
  const settings = toChantSettings(i.config);
  const cloud = settings.ci.identity?.cloud;
  const runner = upRunner(settings.pipeline.runner);
  const input: IdentityJobsInput = {
    doc: i.config.doc,
    cloud,
    env: i.env,
    forge: i.forge,
    repository: i.repository,
    ...(settings.pipeline.jobs ? { jobs: settings.pipeline.jobs } : {}),
    ...(runner ? { runner } : {}),
    ...(i.runtime ? { runtime: i.runtime } : {}),
  };
  const own = identityJobs(input, tokens);
  const pipelines = contractPipelines(fc, cloud, i.env, workspaceMembers(i.root), settings.pipeline.runner, settings.pipeline.jobs);
  const contract = fc.pipelineContract({
    forge: i.forge,
    repository: i.repository,
    pipelines,
    // chant would name a status per pipeline, and the pull request jobs post one, of the root's member or of none. Without identity there is no pipeline, and an update before merge has the branch rule read all the same (src/required-check.ts).
    requiredStatuses: (pipelines.length > 0 || applyWhenOf(i.config.doc) === "pull-request") && !i.refGateStatus ? [requiredStatus(i.config.doc, rootMember(i.root))] : [],
    jobs: own,
    words: PRODUCT_WORDS,
    // The secrets that start a machine, each for the applying job's environment alone.
    startSecrets: startSecretPlaces(i.config.doc, i.forge),
    // Each secret plywood.yml names, compared with the project's CI/CD variables: protected, and scoped to an environment.
    ...(i.forge === "gitlab" ? { gitlabSecrets: protectedSecrets(i.config.doc) } : {}),
    ...(i.refGateStatus ? { refGateStatus: i.refGateStatus } : {}),
  });
  return withStackJobs(contract, input, own);
}

/**
 * The contract without the cloud identities of a machine whose subject has a
 * part plywood cannot name, such as a Fly organization with no `FLY_ORG`: a
 * comparison with a placeholder would report a trust that is right as wrong.
 * Each is a `not-checked` row instead, which `--require-clouds` fails.
 */
function withoutUnknownMachines(contract: ForgeCheckContract, runtime: RuntimeIdentity): { contract: ForgeCheckContract; rows: ForgeCheckResult["rows"] } {
  const rows: ForgeCheckResult["rows"] = [];
  const machines = new Set(runtime.updates.filter((u) => u.token && u.placeholders.length).map((u) => u.token!.subject));
  const jobs = contract.jobs.map((job) => {
    if (!machines.has(job.token.subject)) return job;
    const { aws, gcp, azure, ...rest } = job;
    const missing = job.token.placeholders.map((p) => `<${p}>`).join(", ");
    const hint = job.token.placeholders.includes("org") ? "; set apply.runtime.issuer to https://oidc.fly.io/<organization>, or FLY_ORG to its slug" : job.token.placeholders.includes("cluster-issuer") ? "; set apply.runtime.issuer to the cluster's issuer" : "";
    const row = (where: "aws" | "gcp" | "azure", subject: string): number =>
      rows.push({ where, check: "trust", subject, expected: `issuer ${job.token.issuer}, subject ${job.token.subject}`, found: `not checked: plywood cannot name ${missing}${hint}`, status: "not-checked" });
    for (const role of aws?.roles ?? []) row("aws", role);
    if (gcp) row("gcp", gcp.provider);
    for (const id of azure?.clientIds ?? []) row("azure", id);
    return rest;
  });
  return { contract: { ...contract, jobs }, rows };
}

/**
 * `plywood forge check [--config <path>] [--env <env>] [--forge <kind>]
 * [--repo <owner/name>] [--default-branch <b>] [--require-clouds]`: chant's
 * forge check over plywood.yml's identities. Exits chant's `failed` on a
 * mismatch (or, with --require-clouds, on a cloud left unchecked), `done`
 * otherwise.
 */
export async function forgeCheck(args: string[], json: boolean, table: ExitTable, io: StageIo): Promise<number> {
  if (args[0] !== "check") return usage(`unknown forge command '${args[0] ?? ""}'. Run '${PRODUCT} forge check'.`, table, io);
  const fc = await chantForgeCheck();
  const requireClouds = args.includes("--require-clouds");
  let rest = args.slice(1).filter((a) => a !== "--require-clouds");
  const flags: Record<string, string | undefined> = {};
  for (const flag of ["--config", "--env", "--forge", "--repo", "--default-branch"]) {
    const f = takeFlag(rest, flag);
    if (f.missing) return usage(`${flag} takes a value`, table, io);
    flags[flag] = f.value;
    rest = f.rest;
  }
  if (rest.length) return usage(`forge check does not take ${rest.join(" ")}`, table, io);
  const forgeFlag = flags["--forge"];
  if (forgeFlag !== undefined && !(FORGES as readonly string[]).includes(forgeFlag)) return usage(`--forge is ${forgeFlag}; give github, gitlab or forgejo`, table, io);
  const path = flags["--config"] ?? findConfig(io.cwd);
  if (!path) return usage(`no plywood.yml in ${io.cwd} or above it; run '${PRODUCT} init', or pass --config`, table, io);
  let config: PlywoodConfig;
  try {
    config = loadConfig(path);
  } catch (e) {
    return usage(e instanceof ConfigError ? e.message : `${path}: ${(e as Error).message}`, table, io);
  }
  const errors = checkConfig(config).filter((p) => p.severity === "error");
  if (errors.length) {
    for (const p of errors) io.err(`${path}: ${p.key} ${p.message}`);
    if (json) io.out(jsonLine("forge check", table.failed, { file: path, problems: errors }));
    return table.failed;
  }
  const settings = toChantSettings(config);
  const kind = (forgeFlag ?? settings.pipeline.forge?.kind) as ForgeKind | undefined;
  let target: ForgeTarget;
  try {
    target = fc.forgeCheckTarget(io.env, { ...(kind && (FORGES as readonly string[]).includes(kind) ? { kind } : {}), ...(flags["--repo"] ? { repo: flags["--repo"] } : {}) });
  } catch (e) {
    return usage((e as Error).message, table, io);
  }
  const env = flags["--env"] ?? "production";
  const cloud = settings.ci.identity?.cloud;
  const covered = cloud !== undefined && resolveCloudIdentity(cloud, env) !== undefined;
  const tokens = await import("@intentius/chant/forge-check");
  // chant#4913, #4964: with evidence the pull request workflow renders the ref gate job, so the default branch requires its status.
  const refGate = settings.pipeline.evidence ? await import("@intentius/chant/ref-gate-rules") : undefined;
  const runtimeOf = await loadRuntimeIdentity(config.doc, dirname(path), io.env, env);
  let uncompared: ForgeCheckResult["rows"] = [];
  const read = await fc.forgeCheck(
    {
      target,
      words: PRODUCT_WORDS,
      file: path,
      ...(requireClouds ? { requireClouds: true } : {}),
      // A row that fails until plywood.yml confirms the up identities' trust, and one for each identity two stages share.
      applyTrust: upTrustOf(config.doc),
      applyTrustKey: UP_TRUST_KEY,
      contract: (live) => {
        const defaultBranch = flags["--default-branch"] ?? live.defaultBranch ?? "main";
        const gate = refGate?.refGateStatusFor(dirname(path), defaultBranch);
        if (gate?.problem) io.err(`${PRODUCT} forge check: ${gate.problem}`);
        const repository: ForgeCheckRepository = {
          host: target.host,
          path: live.path ?? target.repo,
          defaultBranch,
          ...(live.ownerId ? { ownerId: live.ownerId } : {}),
          ...(live.repoId ? { repoId: live.repoId } : {}),
        };
        const runtime = runtimeOf?.(repository, target.kind);
        const contract = identityContract(fc, tokens, {
          config,
          root: dirname(path),
          env,
          forge: target.kind,
          repository,
          ...(gate?.status ? { refGateStatus: gate.status } : {}),
          ...(runtime ? { runtime } : {}),
        });
        const comparable = runtime ? withoutUnknownMachines(contract, runtime) : { contract, rows: [] };
        uncompared = comparable.rows;
        return comparable.contract;
      },
    },
    { fetch: globalThis.fetch, env: io.env },
  );
  const result: ForgeCheckResult = uncompared.length
    ? { ...read, rows: [...read.rows, ...uncompared], counts: { ...read.counts, "not-checked": read.counts["not-checked"] + uncompared.length }, ok: read.ok && !requireClouds }
    : read;
  const branch = ruleRequiringEarlier(result.rows);
  const change = branch === undefined ? undefined : { branch, from: EARLIER_CHECK, to: requiredStatus(config.doc, rootMember(dirname(path))) };
  // The envelope's `schema` is chant's number for every command, and its ok the exit code's, which is this result's. The result's own schema, `plywood.forge-check/v1`, is under `results`.
  const { schema, ok: _ok, ...fields } = result;
  if (json) {
    const said = jsonObject("forge check", fc.forgeCheckExit(result), { ...fields, ...(change ? { requiredStatus: change } : {}) });
    io.out(JSON.stringify({ ...said, results: { schema, ...(said.results as object) } }));
  }
  else io.out(fc.describeForgeCheck(result));
  if (change) io.err(`${PRODUCT} forge check: the branch rule on ${change.branch} requires the check ${change.from}, which an update before merge no longer reports on a pull request; require ${change.to} in its place`);
  if (!cloud && !runtimeOf) io.err(`${PRODUCT} forge check: ${path} sets no identity, so no trust was checked`);
  else if (cloud && !covered) io.err(`${PRODUCT} forge check: no identity rule covers environment ${env}, so no trust was checked`);
  return fc.forgeCheckExit(result);
}
