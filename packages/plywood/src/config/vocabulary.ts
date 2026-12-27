/**
 * plywood.yml against chant's product vocabulary (the reference page "CI
 * Product Config Keys"): each setting has one key there, and plywood keeps
 * reading the spelling it used before. chant's `productConfigProblems` does
 * the checking: an earlier spelling is a warning that names the key, and a
 * spelling set beside its key is an error. chant's `normaliseProductConfig`
 * moves each vocabulary key onto the spelling the group modules read, by the
 * rules here, so they see one shape.
 *
 * `forge_environments` is the one key read as the vocabulary writes it:
 * `environments.<name>` is the vocabulary's stage key, so an entry under
 * `environments` whose value is a name or a `{ name, url }` mapping is the
 * earlier spelling of a glob's forge environment and moves to
 * `forge_environments`; any other mapping there stays, a stage.
 *
 * | Key written                 | Read as                   |
 * |-----------------------------|---------------------------|
 * | `environments.<glob>`, a name or `{ name, url }` | `forge_environments.<glob>` |
 * | `approval_rules.<r>.count`  | `approval_rules.<r>.quorum` |
 * | `policy.path`               | `policy.rego`             |
 * | `respond.wave-refused`      | `respond.wave_refused`    |
 * | `respond.apply-failed`      | `respond.apply_failed`    |
 * | `respond.drift: off`        | `respond.drift: none`     |
 * | `reports.bucket`            | `reports.url`             |
 * | `telemetry.headers_secret`  | `telemetry.headers_env`   |
 * | `ephemeral`                 | `review_stacks`           |
 * | `forge: <kind>`             | `forge.kind`              |
 * | `forge_url`                 | `forge.url`               |
 * | `pass.secrets`              | `pass`                    |
 * | `notify.slack: <name>`      | `notify.slack.webhook`    |
 * | `notify.teams: <name>`      | `notify.teams.webhook`    |
 * | `notify.webhook: <name>`    | `notify.webhook.url`      |
 * | `notify.webhook_key`        | `notify.webhook.key`      |
 * | `notify.events`             | `notify.on`               |
 * | `notify.relay_key`          | `notify.relay`            |
 * | `review.key_secret`         | `review.key_env`          |
 * | `agent.key_secret`          | `agent.key_env`           |
 * | `control.token_env`         | `control.token_secret`    |
 * | `control.read_token_env`    | `control.read_token_secret` |
 * | `runner`                    | `runners`                 |
 * | `image.base`                | `image_base`              |
 */
import { normaliseProductConfig, type NormalisedConfig, type SpellingRule } from "@intentius/chant/product/config-normalise";
import { error, isObject, warning, type ConfigProblem, type RawConfig } from "./types";

/** The product name in chant's vocabulary. */
const PRODUCT = "plywood";

/** The `notify.events` words and plywood's `notify.on` words. */
const EVENT_WORDS: Readonly<Record<string, string>> = { waiting: "wave-waiting", refused: "up-refused", failed: "up-failed", drift: "drift" };

/** The schema with each key in `keys` also written under its vocabulary key (`{ runners: "runner" }`), the same fragment. */
export function withVocabularyKeys(schema: Record<string, Record<string, unknown>>, keys: Readonly<Record<string, string>>): Record<string, Record<string, unknown>> {
  const out = { ...schema };
  for (const [internal, key] of Object.entries(keys)) out[key] = schema[internal]!;
  return out;
}

function section(doc: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const v = doc[key];
  return isObject(v) ? v : undefined;
}

/** Whether an `environments` value is a glob's forge environment, as `forge_environments` takes one: a name, or a mapping of `name` and `url`. */
export function isGlobEnvironment(value: unknown): boolean {
  if (typeof value === "string") return true;
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((k) => k === "name" || k === "url");
}

/** The glob entries of `environments` (the earlier spelling) under `forge_environments`, which keeps a glob it names itself; the stage entries stay. */
function moveGlobEnvironments(doc: Record<string, unknown>): void {
  const earlier = section(doc, "environments");
  if (!earlier || (doc.forge_environments !== undefined && !isObject(doc.forge_environments))) return;
  const globs = Object.entries(earlier).filter(([, v]) => isGlobEnvironment(v));
  if (globs.length === 0) return;
  const own = section(doc, "forge_environments") ?? {};
  for (const [glob, v] of globs) {
    if (!(glob in own)) own[glob] = v;
    delete earlier[glob];
  }
  doc.forge_environments = own;
  if (Object.keys(earlier).length === 0) delete doc.environments;
}

const isName = (v: unknown): boolean => typeof v === "string";

/** Each vocabulary key and the spelling the groups read it under, in the order they are applied. */
const RULES: readonly SpellingRule[] = [
  moveGlobEnvironments,
  { from: "ephemeral", to: "review_stacks" },
  { from: "runner", to: "runners" },
  { from: "image.base", to: "image_base" },
  { from: "forge", to: "forge.kind", if: isName },
  { from: "forge_url", to: "forge.url" },
  // A map of variable to secret stays as it was.
  { from: "pass.secrets", to: "pass", if: (v, pass) => Array.isArray(v) && Object.keys(pass).length === 1 },
  { from: "policy.path", to: "policy.rego" },
  { from: "approval_rules.<rule>.count", to: "approval_rules.<rule>.quorum" },
  { from: "respond.wave-refused", to: "respond.wave_refused" },
  { from: "respond.apply-failed", to: "respond.apply_failed" },
  { from: "respond.drift", to: "respond.drift", if: (v) => v === "off", value: () => "none" },
  { from: "reports.bucket", to: "reports.url" },
  { from: "telemetry.headers_secret", to: "telemetry.headers_env" },
  { from: "review.key_secret", to: "review.key_env" },
  { from: "agent.key_secret", to: "agent.key_env" },
  { from: "control.token_env", to: "control.token_secret" },
  { from: "control.read_token_env", to: "control.read_token_secret" },
  { from: "notify.slack", to: "notify.slack.webhook", if: isName },
  { from: "notify.teams", to: "notify.teams.webhook", if: isName },
  { from: "notify.webhook", to: "notify.webhook.url", if: isName },
  { from: "notify.webhook_key", to: "notify.webhook.key" },
  { from: "notify.events", to: "notify.on", value: (v) => (Array.isArray(v) ? v.map((e) => (typeof e === "string" ? (EVENT_WORDS[e] ?? e) : e)) : v) },
  { from: "notify.relay_key", to: "notify.relay" },
];

/** Each earlier spelling and its key, the longest first, so `notify.webhook.key` is read before `notify.webhook`. `pass` is a key as a map. */
const CURRENT: ReadonlyArray<{ earlier: RegExp; key: string }> = RULES.flatMap((r) => (typeof r === "function" || r.from === r.to || r.to === "pass" ? [] : [r]))
  .sort((a, b) => b.to.length - a.to.length)
  .map(({ from, to }) => ({ earlier: new RegExp(`^${to.replaceAll(".", "\\.").replace("<rule>", "(.+)")}(?=\\.|$)`), key: from.replace("<rule>", "$1") }));

/** `key` as the vocabulary spells it. The groups read the earlier spelling (`policy.rego`), and a person reads `policy.path`. */
export function currentKey(key: string): string {
  const rule = CURRENT.find((r) => r.earlier.test(key));
  return rule ? key.replace(rule.earlier, rule.key) : key;
}

/** A group's problem in the vocabulary's keys: its own, each dotted key its message names, and the list of a section's keys. */
export function inCurrentKeys(p: ConfigProblem): ConfigProblem {
  const message = p.message
    .replace(/^(is not a key of (\S+); its keys are )(.+)$/, (_m, head: string, section: string, keys: string) => {
      const names = keys.split(", ").map((k) => currentKey(`${section}.${k}`)).map((k) => (k.startsWith(`${section}.`) ? k.slice(section.length + 1) : k));
      return `${head}${[...new Set(names)].join(", ")}`;
    })
    .replace(/(?<![\w./:-])[a-z_]+(?:\.[a-z_-]+)+(?![\w./:-]*\/)/g, currentKey);
  return { ...p, key: currentKey(p.key), message };
}

/** A plywood.yml set both ways is an error, and its earlier spelling is the value kept. */
const normalise = (config: RawConfig): NormalisedConfig => normaliseProductConfig(config, { product: PRODUCT, layout: "single", rules: RULES, whenBoth: "to" });

/**
 * The config with each vocabulary key moved onto the spelling the groups
 * read. The input is not changed; a config that holds no vocabulary key comes
 * back as it was.
 */
export const readVocabulary = (config: RawConfig): RawConfig => normalise(config).config;

/** `image_base` against `image.base`, the contract's `image base`: a row chant's vocabulary does not hold, so its earlier spelling is checked here in the same way. */
function imageBaseSpelling(written: RawConfig): ConfigProblem[] {
  if (written.image_base === undefined) return [];
  if (section(written, "image")?.base !== undefined) return [error("image_base", "and image.base are both set; set image.base alone (image.base)")];
  const put = typeof written.image === "string" ? "; with a reference of your own, write image as { name, base }" : "";
  return [warning("image_base", `is an earlier spelling, still accepted${put}; the key is image.base`)];
}

/** chant's findings for a plywood.yml as written, as plywood's problems: an earlier spelling is a warning, the rest are errors. */
export function vocabularyProblems(written: RawConfig): ConfigProblem[] {
  const found = normalise(written).problems.map((p) => (p.level === "warning" ? warning(p.path, `${p.message}; the key is ${p.key}`) : error(p.path, `${p.message} (${p.key})`)));
  return [...found.filter((p) => p.key !== "image_base"), ...imageBaseSpelling(written)];
}
