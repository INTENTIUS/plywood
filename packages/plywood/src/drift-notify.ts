/**
 * The drift event `plywood drift` sends (plywood#30). When plywood.yml's
 * `notify.on` takes `drift` (or `notify.on` is left out, which takes every
 * event) and a run finds drift, the run sends one signed event through
 * chant's notify with plywood's words: chant's `driftNotifyFields` and
 * `productSendOptions` on `@intentius/chant/ci-product` (chant#4610), and
 * `makeNotifyEvent` and `sendNotify` on `@intentius/chant/notify`. The
 * event names the drifted stacks, the ones whose read failed, and the run's
 * fingerprint, which `driftNotifyFields` computes from the drifted stacks'
 * records (chant#4896, #4944).
 *
 * A run whose finding is the last run's sends nothing. The last finding is
 * the drift issues: each drifted stack's issue carries its fingerprint, and
 * chant's `trackIssue` answers `unchanged` when the finding is the same. So
 * a run with `--forge` whose every drifted stack's issue is unchanged sends
 * nothing; a run without issues (no `--forge`, or `respond.drift: none`)
 * has no last finding and sends on every drift.
 *
 * A failed delivery is a line on stderr and never changes the exit code.
 */
import type { SendNotifyOptions } from "@intentius/chant/notify";
import type { CiProductWords, DriftIssueRecord, DriftNotifyModule, NotifyConfig } from "@intentius/chant/product/api";

/** One stack's read, as the notice reads it. */
export interface DriftNoticeStack {
  stack: string;
  ok: boolean;
  drifted: number;
  /** chant's drift records for the stack. */
  records: readonly DriftIssueRecord[];
  issue?: { action: string };
}

/** The part of chant plywood calls to send the event, with chant's resolved words for plywood (`assertProductWords`). */
export type ChantDriftNotify = DriftNotifyModule & { words: CiProductWords };

/** What the run did about the event, for the output. */
export interface DriftNotice {
  sent: boolean;
  /** Why nothing was sent, when nothing was. */
  reason?: string;
  fingerprint?: string;
  deliveries?: Array<{ target: string; ok: boolean; detail: string }>;
}

/** Whether `notify` takes the drift event. */
export function notifiesDrift(notify: NotifyConfig | undefined): boolean {
  return notify !== undefined && (notify.events === undefined || notify.events.includes("drift"));
}

/** Send the run's drift event, or say why not. */
export async function sendDriftNotice(input: {
  notify: NotifyConfig | undefined;
  results: readonly DriftNoticeStack[];
  chant: ChantDriftNotify;
  env: NodeJS.ProcessEnv;
  environment?: string;
  log: (line: string) => void;
  /** Tests pass a loopback fetch. */
  fetch?: SendNotifyOptions["fetch"];
}): Promise<DriftNotice | undefined> {
  if (!notifiesDrift(input.notify)) return undefined;
  const drifted = input.results.filter((r) => r.ok && r.drifted > 0);
  if (drifted.length === 0) return undefined;
  const failed = input.results.filter((r) => !r.ok).map((r) => r.stack);
  const c = input.chant;
  const fields = c.driftNotifyFields(c.words, {
    stacks: drifted,
    ...(failed.length ? { failed } : {}),
    ...(input.environment ? { environment: input.environment } : {}),
  });
  const fingerprint = fields.drift?.fingerprint;
  if (drifted.every((r) => r.issue?.action === "unchanged")) {
    return { sent: false, reason: "no drift event was sent: every drifted stack's finding is the one its issue already holds", ...(fingerprint ? { fingerprint } : {}) };
  }
  const event = c.makeNotifyEvent(fields, { env: input.env });
  const deliveries = await c.sendNotify(input.notify, event, c.productSendOptions(c.words, { env: input.env, log: input.log, ...(input.fetch ? { fetch: input.fetch } : {}) }));
  return { sent: deliveries.some((d) => d.ok), ...(fingerprint ? { fingerprint } : {}), deliveries, ...(deliveries.some((d) => d.ok) ? {} : { reason: "no drift event was delivered" }) };
}

let loaded: Promise<DriftNotifyModule> | undefined;

/** chant's drift fields and notify (chant#4610). */
export function chantDriftNotify(): Promise<DriftNotifyModule> {
  loaded ??= (async () => {
    const product = await import("@intentius/chant/ci-product");
    const notify = await import("@intentius/chant/notify");
    return {
      driftNotifyFields: product.driftNotifyFields,
      productSendOptions: product.productSendOptions,
      makeNotifyEvent: notify.makeNotifyEvent,
      sendNotify: notify.sendNotify,
    };
  })();
  return loaded;
}

/** Tests stand in chant's notify; `reset` goes back to the real imports. */
export function setChantDriftNotifyForTests(fake: DriftNotifyModule | "reset"): void {
  loaded = fake === "reset" ? undefined : Promise.resolve(fake);
}
