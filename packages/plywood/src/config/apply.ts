/**
 * `apply`: when a change updates its stacks. `when: release` (the default
 * with `promotion`) updates from a release, which `plywood promote` carries
 * into each environment of `promotion`, the first one included; `when: merge`
 * (the default without `promotion`) updates after the merge; `when:
 * pull-request` updates an open pull request on `/plywood up`, and `requires`
 * lists what it needs first (all four by default).
 * Values follow terragucci's `apply` key.
 *
 *   apply.when merge         ci.workflow trunk-curated+apply-on-merge
 *   apply.when pull-request  ci.workflow apply-before-merge
 *   apply.when release       ci.workflow trunk-curated, where a merge records its plan
 *
 * `merge: auto` merges the pull request once its update before merge
 * applied and its record is on the ledger, with the head checked again
 * first (chant#4636 `applyMerge`). The merge uses the token in the variable
 * `merge_token_env` names, never the job's: a secret of that name on GitHub
 * and Forgejo, a protected variable on GitLab. `merge_method` is merge,
 * squash or rebase (the forge's default when absent). A refused merge
 * leaves the update recorded and says why on the pull request.
 *
 * With `when: merge`, `approval` is the waves one approval covers: per-wave,
 * where each wave waits for an approval of its own plan, or pull-request,
 * where the pull request's approval covers every wave whose plan it showed.
 *
 * With `when: merge`, `resume` is the minutes between runs of the job that
 * starts a stopped wave again once its approval is on the ledger (chant's
 * `resume`, #3683), and `point` is the workspace decision point each wave's
 * gate asks in place of `plywood approve` (chant's `point`, #3836). Both go
 * into the waves spec, read at base.
 *
 * `runtime` applies the waves on a chant op runtime (chant's
 * `waves[].runtime`): `on` is the lexicon whose runtime starts the machine
 * and `profile` its profile in chant.config.ts. The job on the forge starts
 * the machine and holds no up identity (src/jobs.ts `withJobSettings`):
 * `secrets` names what it is given to start one, and `role` the AWS role it
 * takes for that. `issuer` is the machine's token issuer, for `config
 * identities` and `forge check` (src/runtime-identity.ts). Off when absent.
 * It holds for a merge's waves and for each environment `plywood promote`
 * updates. `stacks` lists the stack globs it covers, spelled as
 * `drift.stacks` is; every stack when absent. The rest update on the forge's
 * runner with their up identity. chant sets the runtime on a whole wave, so a
 * wave holds stacks of one kind ({@link mixedWaveProblem}).
 * `profile` may map a stack glob to a profile, so stacks with
 * different up identities each update on a machine that holds their own. An
 * update before the merge is one job and one machine (chant's `applyRuntime`),
 * so it takes one profile and no `stacks`. That machine runs a commit nobody merged, so no
 * token that writes to the repository goes with it: a private repository on
 * GitLab or Forgejo names a read-only one as `CHANT_GIT_READ_TOKEN`.
 */
import { FORGE_TOKEN_VARS } from "@intentius/chant/ci-handover";
import { cloudIdentityGroups, type CloudIdentityDeclaration } from "@intentius/chant/ci-identity";
import { productDefault } from "@intentius/chant/product/defaults";
import { globMatches } from "./images";
import { error, isObject, oneOf, onlyKeys, type ConfigGroup, type ConfigProblem, type RawConfig } from "./types";
import type { ChantCiWorkflow } from "../chant-config";

export const APPLY_WHEN = ["merge", "pull-request", "release"] as const;
export type ApplyWhen = (typeof APPLY_WHEN)[number];
/** When a change updates its stacks where plywood.yml sets `promotion` and does not say. The one place this default is written. */
export const DEFAULT_APPLY_WHEN: ApplyWhen = "release";
/** The same with no `promotion`: a release moves through the environments it lists, so there is none to deliver by. */
export const APPLY_WHEN_WITHOUT_PROMOTION: ApplyWhen = "merge";

/** What an open pull request needs before `/plywood up`: an approval of its head, a forge that says it can merge, a head containing the default branch, and every check passed. */
export const APPLY_REQUIRES = ["approved", "mergeable", "undiverged", "checks"] as const;

/** With `when: merge`, the waves one approval covers: each wave's own plan, or every wave whose plan the pull request's approval covers. */
export const MERGE_APPROVALS = ["per-wave", "pull-request"] as const;
export type MergeApproval = (typeof MERGE_APPROVALS)[number];

export const APPLY_MERGE = ["manual", "auto"] as const;
export const MERGE_METHODS = ["merge", "squash", "rebase"] as const;
/** The fewest and most minutes between runs of the resume job: GitHub runs a schedule at most every five. */
export const RESUME_MINUTES = { least: 5, most: 60 } as const;
/** A decision point's name. */
const POINT_NAME = /^[a-z][a-z0-9-]*$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** chant's lexicons whose runtime runs a command line on a machine made for the run. */
export const APPLY_RUNTIMES = ["fly", "k8s", "aws"] as const;
/** A profile's name, as chant's waves spec takes it. */
const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The issuer of a machine's token: an https URL. */
const ISSUER = /^https:\/\/[^\s/?#]+(\/[^\s?#]*)?$/;
/** Fly's, which ends in the organization a token's subject starts with. */
const FLY_ISSUER = /^https:\/\/oidc\.fly\.io\/([a-z0-9-]+)\/?$/;
const ROLE_ARN = /^arn:aws[\w-]*:iam::\d{12}:role\/\S+$/;
const RUNTIME_KEYS = ["on", "stacks", "profile", "secrets", "issuer", "role"] as const;

/** `apply.runtime` in the contract's shape. */
export interface ApplyRuntime {
  /** The lexicon whose runtime applies the waves. */
  on: (typeof APPLY_RUNTIMES)[number];
  /** The stack globs it covers; every stack when absent. */
  stacks?: string[];
  /** The runtime's profile, or stack glob to profile; the lexicon's default when absent and for a stack no glob matches. */
  profile?: string | Record<string, string>;
  /** The secrets the jobs that start a machine alone are given, each under its own name. */
  secrets?: string[];
  /** The issuer of the machine's token on `fly` and `k8s`. */
  issuer?: string;
  /** With `aws`, the role the starting jobs take. */
  role?: string;
}

/** The runtime the updates of a merge, a promote or an open pull request run on, or undefined for the forge's runner. */
export function applyRuntimeOf(doc: RawConfig): ApplyRuntime | undefined {
  const r = isObject(doc.apply) && isObject(doc.apply.runtime) ? doc.apply.runtime : undefined;
  const on = APPLY_RUNTIMES.find((name) => name === r?.on);
  if (!r || !on) return undefined;
  return {
    on,
    ...(Array.isArray(r.stacks) ? { stacks: r.stacks.map(String) } : {}),
    ...(typeof r.profile === "string" ? { profile: r.profile } : isObject(r.profile) ? { profile: Object.fromEntries(Object.entries(r.profile).map(([glob, v]) => [glob, String(v)])) } : {}),
    ...(Array.isArray(r.secrets) ? { secrets: r.secrets.map(String) } : {}),
    ...(typeof r.issuer === "string" ? { issuer: r.issuer } : {}),
    ...(typeof r.role === "string" ? { role: r.role } : {}),
  };
}

/** Whether `stack` updates on the runtime: a glob of `stacks` matches it, or there is no `stacks`. */
export const runtimeCovers = (r: Pick<ApplyRuntime, "stacks">, stack: string): boolean => r.stacks === undefined || r.stacks.some((glob) => globMatches(glob, stack));

/** Why `stacks` cannot pick from `known`: a glob that matches none of them, whose stacks would update on the forge's runner. */
export function unmatchedStacksProblem(r: Pick<ApplyRuntime, "stacks">, known: readonly string[]): string | undefined {
  const none = (r.stacks ?? []).filter((glob) => !known.some((stack) => globMatches(glob, stack)));
  return none.length ? `${none.join(", ")} matches no stack; the stacks are ${known.join(", ") || "none"}` : undefined;
}

/**
 * Why a wave cannot update: some of its stacks are on the runtime and some
 * are not. chant's `runtime` is the wave's, and every job group and share of
 * the wave takes it, so the stacks cannot be told apart within one.
 */
export function mixedWaveProblem(r: Pick<ApplyRuntime, "on" | "stacks">, wave: string, stacks: readonly string[]): string | undefined {
  const covered = stacks.filter((stack) => runtimeCovers(r, stack));
  if (covered.length === 0 || covered.length === stacks.length) return undefined;
  const rest = stacks.filter((stack) => !covered.includes(stack));
  return `covers ${covered.join(", ")} and not ${rest.join(", ")}, and wave ${wave} updates them together; a wave updates on ${r.on} or on the forge's runner, so put them in waves of their own under waves`;
}

/** The variable the Fly runtime reads its API token from, and the secret of the same name that holds it. */
export const FLY_TOKEN = "FLY_API_TOKEN";

/** The secrets the jobs that start a machine are given: the ones listed, else {@link FLY_TOKEN} on Fly. */
export const startSecrets = (r: Pick<ApplyRuntime, "on" | "secrets"> | undefined): readonly string[] => r?.secrets ?? (r?.on === "fly" ? [FLY_TOKEN] : []);

/** The Fly organization `apply.runtime.issuer` ends in. */
export const flyOrganization = (issuer: string | undefined): string | undefined => (issuer === undefined ? undefined : FLY_ISSUER.exec(issuer)?.[1]);

/** The problems with `secrets`, `issuer` and `role`, which each go with the runtimes that read them. */
function startProblems({ on, secrets, issuer, role }: RawConfig): ConfigProblem[] {
  const out: ConfigProblem[] = [];
  if (secrets !== undefined) {
    if (!Array.isArray(secrets) || secrets.length === 0 || !secrets.every((s) => typeof s === "string" && VARIABLE.test(s))) out.push(error("apply.runtime.secrets", "lists the names of the secrets that start a machine, such as [FLY_API_TOKEN]"));
    else if (new Set(secrets).size !== secrets.length) out.push(error("apply.runtime.secrets", "names a secret twice"));
  }
  if (issuer !== undefined) {
    if (on === "aws") out.push(error("apply.runtime.issuer", "is the issuer of a machine's token, and a CodeBuild build takes its project's service role and presents none; drop issuer"));
    else if (typeof issuer !== "string" || !(on === "fly" ? FLY_ISSUER : ISSUER).test(issuer)) out.push(error("apply.runtime.issuer", `is ${on === "fly" ? "https://oidc.fly.io/<organization>" : "the cluster's OIDC issuer, an https URL"}`));
  }
  if (role !== undefined) {
    if (typeof role !== "string" || !ROLE_ARN.test(role)) out.push(error("apply.runtime.role", "is an AWS role ARN, such as arn:aws:iam::123456789012:role/start-up"));
    else if (on !== "aws") out.push(error("apply.runtime.role", `is the role that starts a CodeBuild build, and apply.runtime.on is ${String(on)}; drop role`));
  }
  return out;
}

function runtimeProblems(doc: RawConfig, runtime: unknown): ConfigProblem[] {
  if (runtime === undefined) return [];
  if (!isObject(runtime)) return [error("apply.runtime", `is a mapping with on (${APPLY_RUNTIMES.join(", ")}), stacks, profile, secrets, issuer and role`)];
  const out: ConfigProblem[] = [...onlyKeys(runtime, RUNTIME_KEYS, "apply.runtime")];
  if (runtime.on === undefined) out.push(error("apply.runtime.on", `names the runtime the updates run on; give one of ${APPLY_RUNTIMES.join(", ")}`));
  else out.push(...oneOf(runtime.on, APPLY_RUNTIMES, "apply.runtime.on"));
  if (runtime.stacks !== undefined) {
    const { stacks } = runtime;
    if (!Array.isArray(stacks) || stacks.length === 0 || !stacks.every((s) => typeof s === "string" && s !== "")) out.push(error("apply.runtime.stacks", "lists the stacks the runtime covers, by name or glob, such as [shop/prod]; leave it out for every stack"));
    else if (applyWhenOf(doc) === "pull-request") out.push(error("apply.runtime.stacks", "picks the stacks that update on a machine, and an update before merge is one job for every stack; leave stacks out, or set apply.when: merge"));
    else if (isObject(doc.stacks)) {
      const none = unmatchedStacksProblem({ stacks: stacks as string[] }, Object.keys(doc.stacks));
      if (none) out.push(error("apply.runtime.stacks", none));
    }
  }
  const named = (v: unknown): boolean => typeof v === "string" && PROFILE_NAME.test(v);
  if (isObject(runtime.profile)) {
    if (Object.keys(runtime.profile).length === 0) out.push(error("apply.runtime.profile", "maps each stack glob to a profile, and names none"));
    for (const [glob, v] of Object.entries(runtime.profile)) if (!named(v)) out.push(error(`apply.runtime.profile.${glob}`, PROFILE_PROBLEM));
  } else if (runtime.profile !== undefined && !named(runtime.profile)) out.push(error("apply.runtime.profile", `${PROFILE_PROBLEM}, or a mapping of stack glob to one`));
  out.push(...startProblems(runtime));
  if (applyWhenOf(doc) === "pull-request") {
    if (isObject(runtime.profile)) out.push(error("apply.runtime.profile", "maps stack globs to profiles, and an update before merge runs on one machine; name one profile, or set apply.when: merge"));
    const writes = Array.isArray(runtime.secrets) ? runtime.secrets.filter((s) => FORGE_TOKENS.includes(s)) : [];
    if (writes.length) out.push(error("apply.runtime.secrets", `names ${writes.join(", ")}, a token the forge takes writes from, and an update before merge runs a commit nobody merged; for a private repository name CHANT_GIT_READ_TOKEN, a token that can only read it`));
  }
  return out;
}

/** The names a forge token goes by, the one a machine pushes the ledger with among them. */
const FORGE_TOKENS: readonly unknown[] = [...FORGE_TOKEN_VARS, "CHANT_GIT_TOKEN"];

/** Two stacks with two up identities, for the message where one job or machine updates both. */
const PROFILE_EACH = "map each stack glob to a profile of its own";
/** The same before merge, where one machine updates every stack. */
export const ONE_UP_IDENTITY = "an update before merge runs on one machine, so give its stacks one up identity";

const PROFILE_PROBLEM = 'is the name of a profile in chant.config.ts: letters, digits, ".", "-" and "_"';

/** The profile a stack's machine runs under: the first glob that matches it where `profile` is a mapping. */
export function runtimeProfileFor(r: Pick<ApplyRuntime, "profile">, stack: string): string | undefined {
  if (typeof r.profile !== "object") return r.profile;
  return Object.entries(r.profile).find(([glob]) => globMatches(glob, stack))?.[1];
}

/**
 * Why each environment's stacks cannot update under these profiles, or
 * undefined. A machine updates with its profile's one identity, so two
 * stacks `identity` gives different up identities, or one of them none, take
 * a profile each, in one environment or two. A stack the runtime does not
 * cover takes no profile. `advice` ends the message.
 */
export function sharedProfileProblem(cloud: CloudIdentityDeclaration | undefined, stacks: Readonly<Record<string, readonly string[]>>, r: Pick<ApplyRuntime, "profile" | "stacks">, advice: string = PROFILE_EACH): string | undefined {
  if (!cloud) return undefined;
  const byProfile = new Map<string | undefined, Map<string, string[]>>();
  for (const { targets, identity } of Object.entries(stacks).flatMap(([env, keys]) => cloudIdentityGroups(cloud, env, undefined, keys.filter((stack) => runtimeCovers(r, stack))))) {
    for (const stack of targets) {
      const profile = runtimeProfileFor(r, stack);
      const ups = byProfile.get(profile) ?? new Map<string, string[]>();
      byProfile.set(profile, ups);
      const up = JSON.stringify(identity?.apply ?? null);
      ups.set(up, [...(ups.get(up) ?? []), stack]);
    }
  }
  for (const [profile, ups] of byProfile) {
    if (ups.size > 1) return `${profile === undefined ? "the default profile" : `profile ${profile}`} would update ${[...ups.values()].map((s) => s.join(", ")).join(" and ")} with one identity, and identity gives them ${ups.size} different ones; ${advice}`;
  }
  return undefined;
}

/** `apply.merge: auto` as chant's `applyMerge`, or undefined. */
export function applyMergeOf(doc: RawConfig): { tokenEnv: string; method?: (typeof MERGE_METHODS)[number] } | undefined {
  const a = isObject(doc.apply) ? doc.apply : {};
  if (a.merge !== "auto" || typeof a.merge_token_env !== "string") return undefined;
  const method = (MERGE_METHODS as readonly unknown[]).includes(a.merge_method) ? (a.merge_method as (typeof MERGE_METHODS)[number]) : undefined;
  return { tokenEnv: a.merge_token_env, ...(method ? { method } : {}) };
}

/** `apply.resume` and `apply.point` as the waves spec takes them. */
export function wavesApplyOf(doc: RawConfig): { resume?: { schedule: string }; point?: string } {
  const a = isObject(doc.apply) ? doc.apply : {};
  return {
    ...(typeof a.resume === "number" ? { resume: { schedule: a.resume >= RESUME_MINUTES.most ? "0 * * * *" : `*/${a.resume} * * * *` } } : {}),
    ...(typeof a.point === "string" ? { point: a.point } : {}),
  };
}

export const WORKFLOW_OF: Readonly<Record<ApplyWhen, ChantCiWorkflow>> = {
  merge: "trunk-curated+apply-on-merge",
  "pull-request": "apply-before-merge",
  release: "trunk-curated",
};

/** When `doc` updates its stacks: `apply.when`, else the default for a repository with `promotion` or without. */
export function applyWhenOf(doc: RawConfig): ApplyWhen {
  const a = isObject(doc.apply) ? doc.apply : {};
  return APPLY_WHEN.find((w) => w === a.when) ?? (doc.promotion === undefined ? APPLY_WHEN_WITHOUT_PROMOTION : DEFAULT_APPLY_WHEN);
}

/** The waves one approval of a merged pull request covers: `apply.approval`, else chant's default for every CI product, which is each wave's own. */
export function mergeApprovalOf(doc: RawConfig): MergeApproval {
  const a = isObject(doc.apply) ? doc.apply : {};
  return MERGE_APPROVALS.find((v) => v === a.approval) ?? productDefault<MergeApproval>("stage.merge approval coverage", "plywood")!;
}

/** `words` with the coverage `doc` asks for, which chant's waves spec and preview note read. */
export function withMergeApproval<W extends { approval?: MergeApproval }>(words: W, doc: RawConfig): W {
  return applyWhenOf(doc) === "merge" && mergeApprovalOf(doc) === "pull-request" ? { ...words, approval: "pull-request" } : words;
}

/** The checks apply.requires lists, in plywood.yml's order; all four when it lists none. */
export function applyRequiresOf(doc: RawConfig): string[] {
  const a = isObject(doc.apply) ? doc.apply : {};
  return Array.isArray(a.requires) ? (a.requires as unknown[]).filter((r): r is string => typeof r === "string") : [...APPLY_REQUIRES];
}

export const apply: ConfigGroup = {
  name: "apply",
  keys: ["apply"],
  schema: {
    apply: {
      type: "object",
      additionalProperties: false,
      properties: {
        when: { type: "string", enum: [...APPLY_WHEN], default: DEFAULT_APPLY_WHEN, description: "release for plywood promote into every environment of promotion, merge for updates after the merge, or pull-request for /plywood up before it. merge when plywood.yml has no promotion." },
        requires: {
          type: "array",
          items: { type: "string", enum: [...APPLY_REQUIRES] },
          uniqueItems: true,
          description: "What an open pull request needs before /plywood up updates it. All four when absent. Only with when: pull-request.",
        },
        approval: { type: "string", enum: [...MERGE_APPROVALS], default: mergeApprovalOf({}), description: "The waves one approval of a merged pull request covers: per-wave, each wave's own plan, or pull-request, every wave whose plan the pull request's approval covers. Only with when: merge." },
        merge: { type: "string", enum: [...APPLY_MERGE], default: "manual", description: "auto merges the pull request once its update before merge applied. Only with when: pull-request." },
        merge_token_env: { type: "string", description: "The variable holding the token the merge uses: a secret on GitHub and Forgejo, a protected variable on GitLab. Needed with merge: auto." },
        merge_method: { type: "string", enum: [...MERGE_METHODS], description: "merge, squash or rebase. The forge's default when absent." },
        resume: { type: "integer", minimum: RESUME_MINUTES.least, maximum: RESUME_MINUTES.most, description: "Minutes between runs of the job that starts a stopped wave again once its approval is recorded. No such job when absent. Only with when: merge." },
        point: { type: "string", pattern: POINT_NAME.source, description: "The workspace decision point each wave's gate asks in place of plywood approve. Only with when: merge." },
        runtime: {
          type: "object",
          additionalProperties: false,
          required: ["on"],
          description: "Runs each update, or those of the stacks it lists, on a machine started for it, with the machine's own identity. The forge's runner when absent.",
          properties: {
            on: { type: "string", enum: [...APPLY_RUNTIMES], description: "The chant lexicon whose runtime starts the machine. chant.config.ts lists it in lexicons." },
            stacks: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "The stacks that update on the machine, by name or glob. The rest update on the forge's runner. A wave holds stacks of one kind. Every stack when absent. Not with when: pull-request." },
            profile: {
              anyOf: [
                { type: "string", pattern: PROFILE_NAME.source },
                { type: "object", minProperties: 1, additionalProperties: { type: "string", pattern: PROFILE_NAME.source } },
              ],
              description: "The runtime's profile in chant.config.ts: the machine's identity, image and region. A map of stack glob to profile gives stacks with different up identities a machine each; the first glob that matches wins. With when: pull-request, one name. The lexicon's default profile when absent.",
            },
            secrets: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", pattern: VARIABLE.source }, description: "The secrets the jobs that start a machine alone are given, each under its own name. FLY_API_TOKEN when absent and on is fly." },
            issuer: { type: "string", pattern: ISSUER.source, description: "With fly or k8s, the issuer of the machine's token: https://oidc.fly.io/<organization>, or the cluster's. config identities and forge check read it." },
            role: { type: "string", pattern: ROLE_ARN.source, description: "With aws, the role the jobs that start a build take. Give it what starting the CodeBuild build needs." },
          },
        },
      },
    },
  },
  check(doc) {
    if (doc.apply === undefined) return [];
    if (!isObject(doc.apply)) return [error("apply", "must be a mapping")];
    const a = doc.apply;
    const out: ConfigProblem[] = [
      ...onlyKeys(a, ["when", "requires", "approval", "merge", "merge_token_env", "merge_method", "resume", "point", "runtime"], "apply"),
      ...runtimeProblems(doc, a.runtime),
      ...oneOf(a.when, APPLY_WHEN, "apply.when"),
      ...oneOf(a.approval, MERGE_APPROVALS, "apply.approval"),
      ...oneOf(a.merge, APPLY_MERGE, "apply.merge"),
      ...oneOf(a.merge_method, MERGE_METHODS, "apply.merge_method"),
    ];
    if (a.when === "release" && doc.promotion === undefined) out.push(error("apply.when", "release updates each environment of promotion from a release, and plywood.yml has no promotion; list the environments in order under promotion"));
    if (a.merge === "auto") {
      if (a.when !== "pull-request") out.push(error("apply.merge", "auto merges after an update before merge; set apply.when: pull-request, or drop it"));
      if (typeof a.merge_token_env !== "string" || !VARIABLE.test(a.merge_token_env)) out.push(error("apply.merge_token_env", "names the variable holding the merge's token, such as PLYWOOD_MERGE_TOKEN; merge: auto never merges with the job's token"));
    } else if (a.merge_token_env !== undefined || a.merge_method !== undefined) {
      out.push(error(a.merge_token_env !== undefined ? "apply.merge_token_env" : "apply.merge_method", "goes with apply.merge: auto"));
    }
    if (a.resume !== undefined && !(Number.isInteger(a.resume) && (a.resume as number) >= RESUME_MINUTES.least && (a.resume as number) <= RESUME_MINUTES.most)) out.push(error("apply.resume", `is the minutes between the resume job's runs, from ${RESUME_MINUTES.least} to ${RESUME_MINUTES.most}`));
    if (a.point !== undefined) {
      if (typeof a.point !== "string" || !POINT_NAME.test(a.point)) out.push(error("apply.point", "names a decision point the workspace declares: lowercase letters, digits and hyphens, starting with a letter"));
      else if (doc.approval_rules !== undefined || doc.approval !== undefined) out.push(error("apply.point", `takes its deciders and quorum from the point, so drop ${doc.approval !== undefined ? "approval" : "approval_rules"}`));
    }
    for (const key of ["approval", "resume", "point"] as const) if (a[key] !== undefined && applyWhenOf(doc) !== "merge") out.push(error(`apply.${key}`, "is for the waves a merge runs; set apply.when: merge, or drop it"));
    if (a.requires !== undefined) {
      if (!Array.isArray(a.requires)) out.push(error("apply.requires", `must be a list of ${APPLY_REQUIRES.join(", ")}`));
      else {
        for (const r of a.requires) out.push(...oneOf(r, APPLY_REQUIRES, "apply.requires"));
        if (a.when !== "pull-request") out.push(error("apply.requires", "applies only to an update before merge; set apply.when: pull-request, or drop it"));
      }
    }
    return out;
  },
  translate(doc, out) {
    const when = applyWhenOf(doc);
    out.ci.workflow = WORKFLOW_OF[when];
    if (when === "pull-request") {
      const a = doc.apply as Record<string, unknown>;
      out.pipeline.applyRequires = Array.isArray(a.requires) ? [...(a.requires as string[])] : [...APPLY_REQUIRES];
      const merge = applyMergeOf(doc);
      if (merge) out.pipeline.applyMerge = merge;
    }
  },
};
