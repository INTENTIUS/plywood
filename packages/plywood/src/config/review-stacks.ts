/**
 * `review_stacks`: a stack per open pull request, made from a template
 * stack's config and destroyed when the pull request closes or its TTL
 * passes. It becomes chant's `ci.prEnvironment` (template, ttl, identity);
 * the name pattern goes to the pipeline. `identity` is when a job takes the
 * up identity: `plan-then-apply`, once a person approved the head commit with
 * its preview, or `apply`, one job that holds it throughout. Only stacks the pattern names are destroyed,
 * and the pattern is chant's review stack name, `pr-{number}` with an
 * optional suffix, so chant's pulumi lexicon runs `destroy` and `stack rm`
 * on no other stack (src/review-stacks.ts).
 */
import { targetGlobMatch } from "@intentius/chant/ci-identity";
import { productDefault } from "@intentius/chant/product/defaults";
import type { ForgeKind } from "../chant-product";
import { IDENTITY_CLOUDS, identityRules, type StageIdentityRule } from "./identity";
import { withVocabularyKeys } from "./vocabulary";
import { error, isObject, oneOf, onlyKeys, warning, type ConfigGroup, type ConfigProblem, type RawConfig } from "./types";

/** chant's `ci.prEnvironment.identity`. */
export const REVIEW_IDENTITIES = ["plan-then-apply", "apply"] as const;
export type ReviewIdentity = (typeof REVIEW_IDENTITIES)[number];
/** Both defaults are chant's for every CI product. */
const defaultIdentity = (): ReviewIdentity => productDefault<ReviewIdentity>("credential.ephemeral", "plywood")!;
export const defaultReviewTtl = (): string => productDefault<string>("config.ephemeral.ttl", "plywood")!;

/** When a review stack's jobs take the up identity. */
export function reviewIdentityOf(doc: RawConfig): ReviewIdentity {
  const r = isObject(doc.review_stacks) ? doc.review_stacks : {};
  return REVIEW_IDENTITIES.find((v) => v === r.identity) ?? defaultIdentity();
}

export const DEFAULT_REVIEW_STACK_NAME = "pr-{number}";
const TTL = /^\d+[mhd]$/;
/** The names chant creates and removes (`REVIEW_STACK_NAME`, chant's pulumi lexicon): pr-{number}, or pr-{number}-<suffix>. */
export const REVIEW_STACK_NAME = /^pr-\{number\}(?:-[a-z0-9][a-z0-9-]*)?$/;
const STACK_KEY = /^[^/\s]+\/[^/\s]+$/;

/** The review stack's name for pull request `pr`, from plywood.yml's pattern. */
export function reviewStackName(pattern: string, pr: number | string): string {
  return pattern.replace("{number}", String(pr));
}

const positive = (r: StageIdentityRule): string[] => (r.environments ?? []).filter((g) => !g.startsWith("!"));
/** Whether a rule names a review stack's environment, `pr-<number>`, which a rule for every environment does not. */
const forReview = (r: StageIdentityRule): boolean => positive(r).some((g) => targetGlobMatch(g, "pr-1"));

/**
 * A review stack's jobs run for an open pull request, so their up identity
 * reaches review stacks and nothing else. One it shares with another rule, or
 * one whose rule covers another environment too, is refused.
 */
function reviewIdentityProblems(doc: RawConfig): ConfigProblem[] {
  const out: ConfigProblem[] = [];
  for (const cloud of IDENTITY_CLOUDS) {
    const rules = identityRules(doc, cloud);
    const others = rules.filter((r) => !forReview(r));
    for (const r of rules.filter(forReview)) {
      const wide = positive(r).filter((g) => !g.startsWith("pr-"));
      if (wide.length) out.push(error(`identity.stacks.${r.glob}.environments`, `covers ${wide.join(", ")} beside the review stacks' pr-*, and a review stack is updated for a pull request that is still open; give the review stacks a rule of their own with environments: ["pr-*"]`));
      const other = others.find((o) => o.up === r.up || o.preview === r.up);
      if (other) out.push(error(`identity.stacks.${r.glob}.up.${cloud}`, `is also the ${other.up === r.up ? "up" : "preview"} identity of ${other.glob === undefined ? "every stack" : other.glob}, and a review stack is updated for a pull request that is still open; give the review stacks an up identity of their own`));
    }
  }
  return out;
}

/**
 * On GitLab and Forgejo a review stack's jobs come from the pull request's
 * own pipeline file, and no claim of their token says whether the gate ran.
 * On GitHub they come from the target branch's, and their token names it.
 */
export function reviewExposure(doc: RawConfig, forge: ForgeKind): string | undefined {
  if (forge === "github" || doc.review_stacks === undefined || !IDENTITY_CLOUDS.some((c) => identityRules(doc, c).some(forReview))) return undefined;
  const change = forge === "gitlab" ? "merge request" : "pull request";
  return `review_stacks on ${forge}: the ${change}'s own branch holds the file these jobs run from, so whoever can push a branch here can take the review stacks' up identity without an approval. Let that identity reach review stacks alone`;
}

export const reviewStacks: ConfigGroup = {
  name: "review_stacks",
  keys: ["review_stacks"],
  schema: withVocabularyKeys({
    review_stacks: {
      type: "object",
      additionalProperties: false,
      required: ["template"],
      description: "A stack per open pull request. Off when absent.",
      properties: {
        template: { type: "string", description: "The stack whose config a review stack starts from, as project/stack." },
        name: { type: "string", pattern: REVIEW_STACK_NAME.source, default: DEFAULT_REVIEW_STACK_NAME, description: "The review stack's name: pr-{number}, or pr-{number}-<suffix>. Only stacks named so are destroyed." },
        ttl: { type: "string", pattern: TTL.source, default: defaultReviewTtl(), description: "How long a review stack lives after its last update, such as 72h." },
        identity: { type: "string", enum: [...REVIEW_IDENTITIES], default: defaultIdentity(), description: "When a job takes the up identity: plan-then-apply, once a person approved the head commit with its preview, or apply, one job that holds it from the start." },
      },
    },
  }, { review_stacks: "ephemeral" }),
  check(doc) {
    const r = doc.review_stacks;
    if (r === undefined) return [];
    if (!isObject(r)) return [error("review_stacks", "must be a mapping with a template")];
    const out: ConfigProblem[] = [...onlyKeys(r, ["template", "name", "ttl", "identity"], "review_stacks"), ...oneOf(r.identity, REVIEW_IDENTITIES, "review_stacks.identity")];
    if (typeof r.template !== "string" || !STACK_KEY.test(r.template)) out.push(error("review_stacks.template", "names the template stack as project/stack"));
    else if (isObject(doc.stacks) && !(r.template in doc.stacks)) out.push(warning("review_stacks.template", `is ${r.template}, which stacks does not list; its config is copied from the backend as it stands`));
    if (r.name !== undefined && (typeof r.name !== "string" || !REVIEW_STACK_NAME.test(r.name))) {
      out.push(error("review_stacks.name", "is pr-{number} or pr-{number}-<suffix>: chant creates, destroys and removes stacks named so and no others"));
    }
    if (r.ttl !== undefined && (typeof r.ttl !== "string" || !TTL.test(r.ttl))) out.push(error("review_stacks.ttl", "is a duration such as 30m, 72h or 7d"));
    out.push(...reviewIdentityProblems(doc));
    return out;
  },
  translate(doc, out) {
    const r = doc.review_stacks;
    if (!isObject(r)) return;
    out.ci.prEnvironment = { template: r.template as string, ttl: typeof r.ttl === "string" ? r.ttl : defaultReviewTtl(), identity: reviewIdentityOf(doc) };
    out.pipeline.reviewStackName = typeof r.name === "string" ? r.name : DEFAULT_REVIEW_STACK_NAME;
  },
};
