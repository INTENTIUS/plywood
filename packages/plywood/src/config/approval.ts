/**
 * `gate`, `approval` and `approval_rules`: when a wave waits for people,
 * which approvals count, and how many of whom.
 *
 *   gate            always, on-destructive (default) or never; a stack may set its own
 *   approval        ledger, sealed or pr-review, chant's approval sources; the
 *                   default is ledger, and pr-review when approval_rules are set
 *   approval_rules  stack glob to { roles, count, not_author, proven, name }, or a label to a
 *                   group { all | any, name } of rules, as chant's quorum rules
 *                   and groups (chant#5349, #5354); role and quorum are the
 *                   older spellings of roles and count
 *   preview         a merged wave applies only what its pull request previewed (on by default; false turns it off)
 *
 *   approvals.involved  { agents, exclude }, chant's `approvals.involved`: the accounts an agent acts as, and with
 *                   exclude the approval of anyone behind the change counts toward no rule
 *
 * The author of a pull request does not count toward its own quorum: a rule
 * carries `notAuthor` unless it says `not_author: false`.
 * `notAuthor` needs a proven approver, and chant refuses a rule nothing can
 * prove (chant#5379): under `ledger`, with no signer in the signers file,
 * the waves would not build. So when plywood.yml sets approval rules and no
 * `approval`, plywood writes `pr-review`: the merged pull request's reviews
 * prove its reviewers, a repository with no signers keeps building, and a
 * plan still waits for a reviewer other than its author. A signed
 * `plywood approve --sign` counts under `pr-review` too.
 * A rule that names a role is met only by a proven approval, which an
 * unsigned ledger approval is not. chant finds a rule no approver can meet
 * when it builds the waves (chant#5349), and `plywood check` prints that
 * finding in chant's words (src/stages.ts).
 */
import type { OpWavesInvolved } from "@intentius/chant/op";
import { opWavesInvolvedProblems } from "@intentius/chant/op/op-waves";
import { applyWhenOf, mergeApprovalOf } from "./apply";
import { error, isObject, oneOf, onlyKeys, warning, type ConfigGroup, type ConfigProblem, type RawConfig } from "./types";
import type { ChantApprovalSource, ChantGatePolicy, ChantQuorumNode, ChantQuorumRule } from "../chant-config";

export const GATES = ["always", "on-destructive", "never"] as const;
export const DEFAULT_GATE: ChantGatePolicy = "on-destructive";
export const APPROVALS = ["ledger", "sealed", "pr-review"] as const;
export const DEFAULT_APPROVAL: ChantApprovalSource = "ledger";
/** The approval source plywood writes when approval rules are set and `approval` is not: one whose reviews prove an approver (chant#5379). */
export const RULES_DEFAULT_APPROVAL: ChantApprovalSource = "pr-review";
export const DEFAULT_PREVIEW = true;
export const APPROVAL_RULE_KEYS = ["role", "roles", "quorum", "count", "not_author", "proven", "name"] as const;
export const APPROVAL_GROUP_KEYS = ["all", "any", "name"] as const;
/** A rule's or a group's name, as chant takes it (chant#5354). */
const RULE_NAME = /^[a-z0-9_-]+$/;
/** chant's deepest group nesting (`QUORUM_MAX_DEPTH`). */
const GROUP_DEPTH = 3;

export interface ApprovalRuleSettings {
  role?: string;
  roles?: string[];
  /** plywood's spelling of `count`, which it keeps reading. */
  quorum?: number;
  count?: number;
  /** Whether the pull request's author is left out of the count. Default true. */
  not_author?: boolean;
  proven?: boolean;
  name?: string;
}

/** A group of rules: `all` met when every rule is, `any` when one is. Each holds a map of stack glob to rule, or a list. */
export interface ApprovalGroupSettings {
  all?: ApprovalRulesSettings;
  any?: ApprovalRulesSettings;
  name?: string;
}

/** `approval_rules`: stack glob to a rule, or a group's label to a group. */
export type ApprovalRulesSettings = Record<string, ApprovalRuleSettings | ApprovalGroupSettings> | Array<ApprovalRuleSettings | ApprovalGroupSettings>;

function isGroup(r: Record<string, unknown>): boolean {
  return r.all !== undefined || r.any !== undefined;
}

/**
 * The problems of an `approval_rules` value, at `key`: a map of stack glob
 * to `{ role | roles, count | quorum, proven, name }`, or of a label to a
 * group `{ all | any, name }` whose rules nest the same way, up to three
 * groups deep.
 */
export function approvalRulesProblems(rules: unknown, key: string, depth = 0): ConfigProblem[] {
  const entries: Array<[string, unknown]> = Array.isArray(rules) ? rules.map((r, i) => [`[${i}]`, r]) : isObject(rules) ? Object.entries(rules).map(([k, r]) => [`.${k}`, r]) : [];
  if (!Array.isArray(rules) && !isObject(rules)) return [error(key, "must map a stack glob to { roles, count }, or a label to a group with all or any")];
  const out: ConfigProblem[] = [];
  for (const [at, r] of entries) {
    const k = `${key}${at}`;
    if (!isObject(r)) {
      out.push(error(k, "must be a mapping of roles, count and proven, or a group with all or any"));
      continue;
    }
    if (r.name !== undefined && (typeof r.name !== "string" || !RULE_NAME.test(r.name))) out.push(error(`${k}.name`, "is lowercase letters, digits, - and _"));
    if (isGroup(r)) {
      out.push(...onlyKeys(r, APPROVAL_GROUP_KEYS, k));
      if (r.all !== undefined && r.any !== undefined) out.push(error(k, "is a group of all or of any, not both"));
      if (depth + 1 > GROUP_DEPTH) out.push(error(k, `nests groups more than ${GROUP_DEPTH} deep`));
      else out.push(...approvalRulesProblems(r.all ?? r.any, `${k}.${r.all !== undefined ? "all" : "any"}`, depth + 1));
      continue;
    }
    out.push(...onlyKeys(r, APPROVAL_RULE_KEYS, k));
    if (r.role !== undefined && typeof r.role !== "string") out.push(error(`${k}.role`, "must be a string"));
    if (r.roles !== undefined && (!Array.isArray(r.roles) || r.roles.some((x) => typeof x !== "string"))) out.push(error(`${k}.roles`, "must be a list of strings"));
    for (const c of ["quorum", "count"] as const) if (r[c] !== undefined && (!Number.isInteger(r[c]) || (r[c] as number) < 1)) out.push(error(`${k}.${c}`, "must be a whole number, 1 or more"));
    if (r.quorum !== undefined && r.count !== undefined) out.push(error(`${k}.quorum`, "is count's older spelling; set count alone"));
    if (r.not_author !== undefined && typeof r.not_author !== "boolean") out.push(error(`${k}.not_author`, "is true or false"));
    if (r.proven !== undefined && typeof r.proven !== "boolean") out.push(error(`${k}.proven`, "is true or false"));
  }
  return out;
}

/** Whether `approval` names one of chant's approval sources. */
export function approvalSet(v: unknown): v is ChantApprovalSource {
  return typeof v === "string" && (APPROVALS as readonly string[]).includes(v);
}

/**
 * The approval the merge's waves name for themselves: `pr-review` when
 * `approval_rules` are set and `approval` is not, as a stage with rules
 * takes, so the merged pull request's reviews prove the approvers a rule
 * asks for (a rule carries `notAuthor` unless it says otherwise). A written
 * `approval` is each wave's own under per-wave coverage. Under
 * `apply.approval: pull-request` it is none, and chant gives each wave the
 * pull request's approval. None is chant's default, the ledger.
 */
export function wavesApprovalOf(doc: RawConfig): ChantApprovalSource | undefined {
  if (!approvalSet(doc.approval)) return doc.approval_rules !== undefined ? RULES_DEFAULT_APPROVAL : undefined;
  return mergeApprovalOf(doc) === "per-wave" && doc.approval !== DEFAULT_APPROVAL ? doc.approval : undefined;
}

/** `approval`, else `pr-review` when `approval_rules` are set, else `ledger`. */
export function approvalOf(doc: RawConfig): ChantApprovalSource {
  if (approvalSet(doc.approval)) return doc.approval;
  return doc.approval_rules !== undefined ? RULES_DEFAULT_APPROVAL : DEFAULT_APPROVAL;
}

export function gateOf(doc: RawConfig): ChantGatePolicy {
  // The gate of an update before merge asks for an approval of every plan that changes something, whatever `gate` says.
  if (applyWhenOf(doc) === "pull-request") return "always";
  return typeof doc.gate === "string" && (GATES as readonly string[]).includes(doc.gate) ? (doc.gate as ChantGatePolicy) : DEFAULT_GATE;
}

/**
 * Whether `plywood init` writes `approvals.preview` into the waves spec: on
 * unless plywood.yml says `preview: false`. It was off in 0.3.1 and 0.3.2
 * while chant refused the second of two disjoint merges (plywood#55, fixed in
 * chant 0.124.67) and a pull request that creates an autonamed resource
 * (plywood#56, fixed in chant 0.124.60).
 */
export function previewOf(doc: RawConfig): boolean {
  return doc.preview !== false;
}

/**
 * `approval_rules` as chant's quorum rules and groups, in the order
 * plywood.yml lists them. A rule's map key is its stack glob, chant's
 * `targets`; a list's rules cover every stack. A group's key is its label.
 */
export function quorumOf(rules: ApprovalRulesSettings): ChantQuorumNode[] {
  const entries: Array<[string | undefined, ApprovalRuleSettings | ApprovalGroupSettings]> = Array.isArray(rules) ? rules.map((r) => [undefined, r]) : Object.entries(rules);
  return entries.map(([glob, r]): ChantQuorumNode => {
    const named = r.name !== undefined ? { name: r.name } : {};
    const g = r as ApprovalGroupSettings;
    if (g.all !== undefined) return { ...named, all: quorumOf(g.all) };
    if (g.any !== undefined) return { ...named, any: quorumOf(g.any) };
    const rule = r as ApprovalRuleSettings;
    const roles = [...(rule.role !== undefined ? [rule.role] : []), ...(rule.roles ?? [])];
    const out: ChantQuorumRule = { ...named, ...(glob !== undefined ? { targets: [glob] } : {}), count: rule.count ?? rule.quorum ?? 1, ...(roles.length ? { roles } : {}), ...(rule.not_author === false ? {} : { notAuthor: true }) };
    if (rule.proven) out.proven = true;
    return out;
  });
}

const ruleSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    roles: { type: "array", items: { type: "string" }, description: "Roles from .chant/trust.json, any of which counts." },
    role: { type: "string", description: "One role; the older spelling of roles." },
    count: { type: "integer", minimum: 1, default: 1, description: "Distinct approvers the stacks need." },
    quorum: { type: "integer", minimum: 1, description: "The older spelling of count." },
    not_author: { type: "boolean", default: true, description: "Leave the pull request's author out of the count. false lets the author's own approval count." },
    proven: { type: "boolean", default: false, description: "Only approvers a seal or a review proves count toward count." },
    name: { type: "string", pattern: RULE_NAME.source, description: "The rule's name in its progress line, the preview note and the pending fact." },
  },
};

/** The schema's `$defs` for approval rules and groups, which `approval_rules` and the stage keys refer to. */
export const APPROVAL_DEFS = {
  approvalNode: {
    anyOf: [
      ruleSchema,
      {
        type: "object",
        additionalProperties: false,
        properties: {
          all: { anyOf: [{ type: "object", additionalProperties: { $ref: "#/$defs/approvalNode" } }, { type: "array", items: { $ref: "#/$defs/approvalNode" } }], description: "Met when every rule in it is met." },
          any: { anyOf: [{ type: "object", additionalProperties: { $ref: "#/$defs/approvalNode" } }, { type: "array", items: { $ref: "#/$defs/approvalNode" } }], description: "Met when one rule in it is met." },
          name: { type: "string", pattern: RULE_NAME.source },
        },
      },
    ],
  },
};

/** `approvals.involved` as the waves spec takes it, or undefined. */
export function involvedOf(doc: RawConfig): OpWavesInvolved | undefined {
  const involved = isObject(doc.approvals) ? doc.approvals.involved : undefined;
  return isObject(involved) ? (structuredClone(involved) as OpWavesInvolved) : undefined;
}

/** Whether a rule somewhere counts approvers: `approval_rules`, or an environment's own. */
function anyRules(doc: RawConfig): boolean {
  return doc.approval_rules !== undefined || (isObject(doc.environments) && Object.values(doc.environments).some((e) => isObject(e) && e.approval_rules !== undefined));
}

function involvedProblems(doc: RawConfig): ConfigProblem[] {
  if (doc.approvals === undefined) return [];
  if (!isObject(doc.approvals)) return [error("approvals", "is a map with involved")];
  const out = onlyKeys(doc.approvals, ["involved"], "approvals");
  if (doc.approvals.involved === undefined) return out;
  out.push(...opWavesInvolvedProblems(doc.approvals.involved).map((p) => error("approvals.involved", p.replace(/^`approvals\.involved(\.\w+)?` /, (_m, key: string | undefined) => (key ? `${key.slice(1)} ` : "")))));
  if (!anyRules(doc)) out.push(error("approvals.involved", "decides who counts toward approval_rules, and plywood.yml sets none"));
  return out;
}

/**
 * The settings an approval of the pull request does not keep. Before a merge
 * chant asks its gate for one ledger approval, signed for `sealed`
 * (src/sealed-gate.ts), and counts by no rule and no review. Under
 * `apply.approval: pull-request` a wave takes the pull request's ledger
 * approval, judged by the rules and by no signature or review.
 */
function pullRequestApprovalProblems(doc: RawConfig): ConfigProblem[] {
  if (applyWhenOf(doc) === "pull-request") {
    const own = Object.entries(isObject(doc.stacks) ? doc.stacks : {}).filter(([, s]) => isObject(s) && s.gate !== undefined && s.gate !== "always").map(([stack]) => `stacks.${stack}.gate`);
    return [
      ...[...(doc.gate !== undefined && doc.gate !== "always" ? ["gate"] : []), ...own].map((key) => warning(key, "is for the waves a merge runs. With apply.when: pull-request every update that changes something waits for one approval of its plan; set gate: always, or leave it out")),
      ...(doc.approval === "pr-review" ? [error("approval", "is pr-review, which goes with the waves a merge runs, and apply.when: pull-request updates before the merge on an approval of the plan. Set approval to ledger or sealed, or set apply.when: merge")] : []),
      ...(doc.approval_rules !== undefined ? [error("approval_rules", "count the approvers of a merge's waves and of a release, and apply.when: pull-request updates before the merge on one approval of the plan. Drop approval_rules, or set apply.when to merge or release")] : []),
    ];
  }
  if (applyWhenOf(doc) !== "merge" || mergeApprovalOf(doc) !== "pull-request") return [];
  if (doc.approval === "sealed" || doc.approval === "pr-review") return [error("approval", `is ${doc.approval}, which each wave asks of an approval of its own plan, and apply.approval: pull-request takes the pull request's ledger approval instead. Set apply.approval: per-wave to keep ${doc.approval}, or approval: ledger`)];
  if (doc.approval_rules !== undefined && doc.approval === undefined) return [error("approval_rules", "take the merged pull request's reviews when approval is left out, and apply.approval: pull-request takes the pull request's ledger approval. Set approval: ledger to judge that approval by the rules, or apply.approval: per-wave")];
  return [];
}

export const approval: ConfigGroup = {
  name: "approval",
  keys: ["gate", "approval", "approval_rules", "approvals", "preview"],
  schema: {
    gate: { type: "string", enum: [...GATES], default: DEFAULT_GATE, description: "always, on-destructive or never." },
    approval: { type: "string", enum: [...APPROVALS], default: DEFAULT_APPROVAL, description: "ledger, sealed or pr-review. Default ledger, and pr-review when approval_rules are set, so the merged pull request's reviews prove the approvers the rules need." },
    preview: {
      type: "boolean",
      default: DEFAULT_PREVIEW,
      description: "true (the default): plywood init sets approvals.preview in the waves spec, so a merged wave applies only the plans its pull request previewed, or exits 4. false leaves it out.",
    },
    approvals: {
      type: "object",
      additionalProperties: false,
      properties: {
        involved: {
          type: "object",
          additionalProperties: false,
          description: "Who else is behind a change, for approval_rules: each login a Requested-by: trailer names, and agents. Read at base.",
          properties: {
            agents: { type: "array", minItems: 1, items: { type: "string", pattern: "\\S" }, description: "The accounts an agent acts as, as logins or principals such as github:acme-bot." },
            exclude: { type: "boolean", default: false, description: "true: an approval by anyone behind the change counts toward no rule." },
          },
        },
      },
    },
    approval_rules: {
      description: "Approval rules, read at base: stack glob to { roles, count, not_author, proven, name }, or a label to a group with all or any of such rules, nested up to three deep. A list of rules covers every stack.",
      anyOf: [{ type: "object", additionalProperties: { $ref: "#/$defs/approvalNode" } }, { type: "array", items: { $ref: "#/$defs/approvalNode" } }],
    },
  },
  check(doc) {
    const out: ConfigProblem[] = [...oneOf(doc.gate, GATES, "gate"), ...oneOf(doc.approval, APPROVALS, "approval")];
    if (doc.preview !== undefined && typeof doc.preview !== "boolean") out.push(error("preview", "must be true or false"));
    out.push(...involvedProblems(doc));
    out.push(...pullRequestApprovalProblems(doc));
    const rules = doc.approval_rules;
    if (rules === undefined) return out;
    // plywood#156: a rule no approver can prove is chant's finding (chant#5349), which `plywood check` and `plywood ci` print in chant's words.
    return [...out, ...approvalRulesProblems(rules, "approval_rules")];
  },
  translate(doc, out) {
    out.pipeline.gate = gateOf(doc);
    out.pipeline.approval = approvalOf(doc);
    out.pipeline.excludeAuthor = true;
    if (isObject(doc.approval_rules) || Array.isArray(doc.approval_rules)) out.pipeline.quorum = quorumOf(doc.approval_rules as ApprovalRulesSettings);
  },
};
