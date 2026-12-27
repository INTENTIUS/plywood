/**
 * `plywood rollout`: one package's version moved across the projects that use
 * it, one pull request per wave (plywood#34, and plywood#42's template
 * upgrades).
 *
 *   plywood rollout <package> [<version>] [--from <version>] [--apply]
 *       one step of a rollout; without --apply it says what the step would be
 *   plywood rollout --continue [--apply]
 *       one step of every rollout in flight, then the releases
 *       `rollouts.watch` follows
 *
 * chant walks the waves, opens the pull requests and reads their updates
 * (`@intentius/chant/rollout`), and its pulumi lexicon moves the pins and the
 * lock files. The first wave is the projects of `waves.canary`'s stacks and
 * the repositories in `rollouts.canary`; the rest follow the order the stacks
 * read each other in. When the release catalog lists the package, the catalog
 * says the names projects use it by, its newest version, the versions that
 * are yanked, and the changelog.
 *
 * A package manager writes the lock file, and it runs with
 * {@link pinEnvironment}: what it needs to run, and no token of the job's.
 */
import type { CatalogChangelogEntry, CatalogComponent } from "@intentius/chant/lifecycle/release-catalog";
import type { CatalogFetch } from "@intentius/chant/lifecycle/release-catalog-read";
import { forgeOfCheckout } from "@intentius/chant/forge-remote";
import { gitGateLedgerPort } from "@intentius/chant/op/gate";
import { driftIssueMarker } from "@intentius/chant/drift-issue";
import { forgeClient, type ForgeFetch, type PrForge } from "@intentius/chant/pr-forge";
import {
  continueExit,
  continueRollouts,
  describeContinue,
  describeRollout,
  describeWatch,
  openRolloutCheckout,
  RolloutError,
  rolloutExit,
  rolloutForge,
  runRollout,
  watchExit,
  watchReleases,
  type PinEngine,
  type RolloutForge,
  type RolloutInFlight,
  type RolloutMarker,
  type RolloutProject,
  type RolloutResult,
  type RolloutTextInput,
  type WatchedPackage,
  type WatchSubject,
} from "@intentius/chant/rollout";
import { appNameOf, attestedFor, changelogBetween, findTemplateComponent, templateAddress, templateName, versionTemplate } from "@intentius/chant/template-request";
import { packageConsumers, pulumiPins, spawnPinExec, type PinExec } from "@intentius/chant-lexicon-pulumi/pin";
import { templatesCatalog } from "./app-templates";
import { chantProduct } from "./chant-product";
import { findConfig, loadConfig, type RawConfig } from "./config/index";
import { rolloutsOf, templatesOf } from "./config/packages";
import { stacksOf, wavesMappingOf } from "./config/stacks";
import { jsonLine } from "./envelope";
import type { ExitTable } from "./exit-codes";
import { findPulumiProjects, repoRoot } from "./init/detect";
import { forgeTargetOf } from "./mcp-propose";
import { catalogComponentNames } from "@intentius/chant/lifecycle/release-require";
import { ENGINE } from "./package-trust";
import { failed, readConfig } from "./packages";
import { checkoutReads } from "./sharing";
import { takeFlag, usage, type StageIo } from "./stages";
import { PRODUCT, PRODUCT_WORDS } from "./words";

/** The variables a package manager gets: where it is, where its own config is, and how to reach the network. */
export const PIN_VARIABLES = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "TEMP", "TMP", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "GOPRIVATE", "GONOSUMDB"] as const;

/** The environment a package manager runs with. A registry's token is read from its own config under HOME, such as ~/.npmrc. */
export function pinEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(PIN_VARIABLES.flatMap((k) => (env[k] !== undefined ? [[k, env[k]]] : [])));
}

/** chant's pins, for a package that projects use by any of `names`. */
export function namedPins(names: readonly string[], exec: PinExec): PinEngine {
  const pins = pulumiPins({ exec });
  return {
    async find(dir, root, subject, move) {
      return (await Promise.all(names.map((name) => pins.find(dir, root, { ...subject, name }, move)))).flat();
    },
    async edit(dir, root, move) {
      const edits = new Map<string, string>();
      for (const name of names) {
        const got = await pins.edit(dir, root, { ...move, name });
        if ("refused" in got) return got;
        for (const [file, text] of got.edits) {
          // Each edit is made from the file as it is, so a second one would drop the first. Two names of one pin give one text.
          if (edits.has(file) && edits.get(file) !== text) return { refused: `${file} names the package twice, by two of its names` };
          edits.set(file, text);
        }
      }
      return { edits };
    },
    async relock(dir, root, move) {
      const files = new Set<string>();
      for (const name of names) for (const f of (await pins.relock!(dir, root, { ...move, name })) ?? []) files.add(f);
      return [...files];
    },
    ...(pins.tip ? { tip: pins.tip.bind(pins) } : {}),
  };
}

/** For tests: the forge, the catalog and the package manager. */
export interface RolloutDeps {
  forge?: (repository: string) => RolloutForge;
  catalogFetch?: CatalogFetch;
  fetch?: ForgeFetch;
  exec?: PinExec;
  /** The URL a repository of `rollouts.repositories` is cloned from. */
  cloneUrl?: (repository: string) => string;
  now?: () => number;
}

interface Session {
  root: string;
  doc: RawConfig;
  io: StageIo;
  deps: RolloutDeps;
  mode: "dry-run" | "apply";
  projects: RolloutProject[];
  component(name: string): CatalogComponent | undefined;
  words: Awaited<ReturnType<Awaited<ReturnType<typeof chantProduct>>["assertProductWords"]>>;
}

/** Open the repositories the rollout moves projects in, run `body`, and take the checkouts away again. */
async function session<T>(config: { root: string; doc: RawConfig }, mode: Session["mode"], io: StageIo, deps: RolloutDeps, body: (s: Session) => Promise<T>): Promise<T> {
  const { root, doc } = config;
  const settings = rolloutsOf(doc);
  const words = (await chantProduct()).assertProductWords(PRODUCT_WORDS);
  const target = deps.forge ? undefined : forgeTargetOf(root, doc, io.env);
  if (mode === "apply" && target && !target.token) throw new Error(`${PRODUCT} has no forge token in its environment; set CHANT_${target.kind.toUpperCase()}_TOKEN to one that can push a branch and open pull requests`);
  const forgeAt = (repo: string): RolloutForge => deps.forge?.(repo) ?? rolloutForge({ ...target!, repo }, { words, log: (l) => io.err(`${PRODUCT} rollout: ${l}`), ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  const catalog = templatesOf(doc).registry ? await templatesCatalog({ root, doc, env: io.env, catalogFetch: deps.catalogFetch }) : undefined;
  const cleanups: (() => void)[] = [];
  const projects: RolloutProject[] = [];
  try {
    const own = target?.repo ?? ".";
    const soaksOnDrift = settings.soak?.checks?.some((c) => c.kind === "drift") ?? false;
    for (const repo of [own, ...settings.repositories.filter((r) => r !== own)]) {
      const forge = forgeAt(repo);
      const other = repo !== own;
      const checkout = await openRolloutCheckout(repoRoot(root), forge, { env: io.env, ...(other ? { cloneUrl: deps.cloneUrl?.(repo) ?? cloneUrl(root, repo, target!.token, target!.kind), ...(target?.token ? { token: target.token } : {}) } : {}) });
      cleanups.push(checkout.cleanup);
      const roots = findPulumiProjects(checkout.dir).map((p) => p.dir);
      const file = findConfig(checkout.dir);
      const theirs = other ? (file ? loadConfig(file).doc : {}) : doc;
      projects.push({
        key: repo,
        dir: checkout.dir,
        base: checkout.base,
        head: checkout.head,
        push: checkout.push,
        forge: soaksOnDrift && target ? withDrift(forge, forgeClient({ ...target, repo }, deps.fetch), theirs) : forge,
        roots,
        ...(await orderOf(checkout.dir, theirs)),
        ...(other ? { canary: settings.canary.includes(repo) ? ["**"] : [] } : {}),
      });
    }
    return await body({ root, doc, io, deps, mode, projects, words, component: (name) => catalog && findTemplateComponent(catalog, ENGINE, name) });
  } finally {
    for (const c of cleanups) c();
  }
}

/** `forge`, answering a soak's drift check from the issue `plywood drift` keeps for each stack: it names the project of every stack that has one open. */
function withDrift(forge: RolloutForge, client: Pick<PrForge, "findIssue">, doc: RawConfig): RolloutForge {
  return {
    ...forge,
    async openDriftIssue() {
      const open: { url: string; body: string }[] = [];
      for (const [stack, { dir }] of Object.entries(stacksOf(doc))) {
        const issue = await client.findIssue(driftIssueMarker(PRODUCT, stack));
        if (issue) open.push({ url: issue.url ?? "", body: `\`${dir ?? "."}\`` });
      }
      return open.length ? { url: open[0]!.url, body: open.map((i) => i.body).join("\n") } : undefined;
    },
  };
}

/** A repository's clone URL on the origin's forge, the token in its user part. */
function cloneUrl(root: string, repo: string, token: string, kind: string): string {
  const at = forgeOfCheckout(root, { kind: kind as "github" | "gitlab" | "forgejo" });
  if (!at) throw new Error("the origin remote names no forge, so rollouts.repositories cannot be cloned");
  const url = new URL(`${at.url}/${repo}.git`);
  if (token) {
    url.username = kind === "gitlab" ? "oauth2" : "x-access-token";
    url.password = token;
  }
  return url.toString();
}

/** This repository's canary projects, and the projects each one reads, from its stacks. */
async function orderOf(dir: string, doc: RawConfig): Promise<Pick<RolloutProject, "canary" | "dependsOn">> {
  const stacks = stacksOf(doc);
  const projectOf = (key: string): string => stacks[key]?.dir ?? ".";
  const dependsOn = new Map<string, Set<string>>();
  for (const e of await checkoutReads(dir, findConfig(dir))) {
    const [reader, upstream] = [projectOf(e.reader), projectOf(e.upstream)];
    if (reader !== upstream) dependsOn.set(reader, (dependsOn.get(reader) ?? new Set()).add(upstream));
  }
  return { canary: [...new Set((wavesMappingOf(doc).canary ?? []).map(projectOf))], dependsOn };
}

const plain = (v: string | null): string => (v ?? "").replace(/^v/, "");

interface Move {
  name: string;
  to?: string | undefined;
  from?: string | undefined;
}

/** One step of one rollout. */
async function step(s: Session, move: Move): Promise<RolloutResult> {
  const component = s.component(move.name);
  // One rollout has one name, whichever of the package's names it was asked for by: its branches carry it.
  const name = component ? templateAddress(component, ENGINE) : move.name;
  const names = component ? [...new Set([...catalogComponentNames(component, ENGINE), name])] : [name];
  const to =plain(move.to ?? component?.latest ?? null);
  if (!to) throw new RolloutError(`the version to move ${move.name} to is not given, and ${component ? "every version in the catalog is withdrawn" : "no catalog lists the package"}`);
  const settings = templatesOf(s.doc);
  const target = component?.versions.find((v) => plain(v.version) === to);
  if (component && !target) throw new RolloutError(`the catalog lists no version ${to} of ${move.name}`);
  if (target && target.status.state !== "active") throw new RolloutError(`${move.name} ${to} is ${target.status.state}${target.status.reason ? ` (${target.status.reason})` : ""}`);
  const template = component && target && versionTemplate(target, ENGINE) ? templateAddress(component, ENGINE) : undefined;
  if (template && !attestedFor(target!, settings.require)) throw new RolloutError(`${move.name} ${to} has no signature that counts, and templates.require is signed`);
  const yanked = new Map((component?.versions ?? []).filter((v) => v.status.state === "yanked" && v.version).map((v) => [plain(v.version), v.status.reason]));
  const soak = rolloutsOf(s.doc).soak;
  return runRollout({
    kind: "package",
    name,
    engine: namedPins(names, s.deps.exec ?? spawnPinExec(pinEnvironment(s.io.env))),
    projects: s.projects,
    to,
    ...(move.from ? { from: plain(move.from) } : {}),
    mode: s.mode,
    aliases: names,
    yanked,
    words: s.words,
    ...(soak ? { soak } : {}),
    ...(s.mode === "apply" ? { gates: gitGateLedgerPort({ cwd: s.root }) } : {}),
    ...(s.deps.now ? { now: s.deps.now } : {}),
    ...(component && template ? { text: (w: RolloutTextInput) => upgradeText(w, component, template, settings.apps) } : {}),
  });
}

/** The pull request of a template's upgrade: the apps it moves, and what changed in the template since the version they were on. */
function upgradeText(w: RolloutTextInput, component: CatalogComponent, template: string, apps: string): { title: string; lines: string[] } {
  const nameOf = (root: string): string => appNameOf(apps, root) ?? root;
  const oldest = w.moving.map((m) => m.from).sort((a, b) => a.localeCompare(b, "en", { numeric: true }))[0] ?? w.from;
  const changes = changelogBetween(component, oldest, w.to);
  return {
    title: `Upgrade ${templateName(template)} to ${w.to}: ${w.moving.map((m) => nameOf(m.root)).join(", ")} (wave ${w.wave} of ${w.waves})`,
    lines: [
      `Wave ${w.wave} of ${w.waves}${w.canary ? " (canaries)" : ""}: upgrade the apps made from ${template} to ${w.to}.`,
      "",
      "This pull request moves the template's pin in these projects:",
      "",
      ...w.moving.map((m) => `- \`${m.root}\` from ${m.from}`),
      ...changes.flatMap((c) => ["", `Changes in ${c.version}:`, "", ...(c.entries.length ? c.entries.map((e) => `- ${entryText(e)}`) : ["- none recorded"])]),
    ],
  };
}

/** One changelog line. The words are another repository's commit message, so a mention in it notifies nobody here. */
const entryText = (e: CatalogChangelogEntry): string => `${e.scope ? `${e.scope}: ` : ""}${e.subject}`.replace(/@(?=[A-Za-z0-9])/g, "@\u200b") + ` (${e.sha.slice(0, 7)})`;

/** The packages `rollouts.watch` names, with the projects of this repository that pin each. */
function watched(s: Session): WatchSubject[] {
  const own = s.projects[0]!;
  const uses = packageConsumers(own.dir, own.roots);
  return rolloutsOf(s.doc).watch.map((rule) => {
    const component = s.component(rule.package);
    const name = component ? templateAddress(component, ENGINE) : rule.package;
    const names = new Set([name, ...(component ? catalogComponentNames(component, ENGINE) : [])]);
    const pins = new Map<string, string[]>();
    const ranges: string[] = [];
    for (const u of uses) {
      if (!names.has(u.pkg) && !(u.key && names.has(u.key))) continue;
      if (u.version === null) ranges.push(u.project);
      else pins.set(u.version, [...(pins.get(u.version) ?? []), u.project]);
    }
    return { kind: "package", name, names: [...names], pins, ranges, rule: { ...(rule.follow ? { follow: rule.follow } : {}), ...(rule.minAgeMs !== undefined ? { minAgeMs: rule.minAgeMs } : {}) } };
  });
}

/** One step of every rollout in flight, then the releases the watch follows. */
async function advance(s: Session): Promise<{ rollouts: RolloutInFlight[]; watched: WatchedPackage[] }> {
  const run = (m: RolloutMarker) => step(s, { name: m.name, to: m.to, from: m.from });
  const rollouts = await continueRollouts(s.projects.map((p) => p.forge), run, s.words);
  const { require } = templatesOf(s.doc);
  const listed = (name: string) => s.component(name)?.versions.filter((v) => v.status.state === "active" && v.version && (!versionTemplate(v, ENGINE) || attestedFor(v, require)));
  const found = await watchReleases({
    subjects: watched(s),
    sources: {
      versions: async ({ name }) => listed(name)?.map((v) => plain(v.version)),
      published: async ({ name }, version) => listed(name)?.find((v) => plain(v.version) === version)?.time,
    },
    inFlight: rollouts,
    forge: s.projects[0]!.forge,
    start: ({ name }, from, to) => step(s, { name, from, to }),
    words: s.words,
    ...(s.deps.now ? { now: new Date(s.deps.now()) } : {}),
  });
  return { rollouts, watched: found };
}

/** `plywood rollout`. */
export async function rollout(args: string[], json: boolean, table: ExitTable, io: StageIo, deps: RolloutDeps = {}): Promise<number> {
  const from = takeFlag(args, "--from");
  if (from.missing) return usage("--from takes a version", table, io);
  const onward = from.rest.includes("--continue");
  const mode = from.rest.includes("--apply") ? "apply" : "dry-run";
  const rest = from.rest.filter((a) => a !== "--apply" && a !== "--continue" && a !== "--dry-run");
  if (rest.some((a) => a.startsWith("-")) || (onward ? rest.length > 0 || from.value !== undefined : rest.length < 1 || rest.length > 2)) return usage("rollout <package> [<version>] [--from <version>] [--apply], or rollout --continue [--apply]", table, io);
  if (from.rest.includes("--dry-run") && mode === "apply") return usage("rollout takes --apply or --dry-run", table, io);
  const config = readConfig(table, io);
  if (typeof config === "number") return config;
  try {
    return await session(config, mode, io, deps, async (s) => {
      if (onward) {
        const r = await advance(s);
        const code = continueExit(r.rollouts) || watchExit(r.watched) ? table.failed : table.done;
        if (json) io.out(jsonLine("rollout", code, { mode, ...r }));
        else io.out([describeContinue(r.rollouts), ...(r.watched.length ? [describeWatch(r.watched)] : [])].join("\n"));
        return code;
      }
      const r = await step(s, { name: rest[0]!, to: rest[1], from: from.value });
      const code = rolloutExit(r);
      if (json) io.out(jsonLine("rollout", code, r));
      else io.out(describeRollout(r));
      return code;
    });
  } catch (e) {
    return failed("rollout", e, json, table, io);
  }
}
