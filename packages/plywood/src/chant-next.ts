/**
 * The chant parity pieces plywood fills in its own words: the waves spec's
 * `approvals.preview` (chant 0.124.59) with the token each wave reads the
 * merged pull request with, and the audit log (chant#4632), {@link chantAudit},
 * since plywood calls into it.
 */
import type { CiAuditModule, OpWavesSpec } from "@intentius/chant/product/api";
import type { ForgeKind } from "./chant-product";

/** The variable chant's review reader takes the job's forge token from on GitHub and Forgejo (`reviewSourceFromEnv`). */
export const WAVE_TOKEN_VARIABLE = "GITHUB_TOKEN";

/** The token chant's review reader looks for on GitLab: a project access token with `read_api` (a CI/CD variable the repository holds). */
export const GITLAB_READ_TOKEN = "CHANT_FORGE_TOKEN";

/**
 * `spec` with `approvals.preview: true`, so a merged wave applies what its
 * pull request previewed or refuses with exit 4. The deciding job reads the
 * merged pull request from the forge, so on GitHub and Forgejo each wave also
 * gets the job's own token as `GITHUB_TOKEN` (GitHub's workflow already
 * carries `pull-requests: read` for it, and Forgejo's job token reads pull
 * requests with no scope to ask for). On GitLab the job reads the project's
 * `CHANT_FORGE_TOKEN` variable, which needs `read_api`; plywood init says so.
 * A spec that already says `approvals.preview` keeps its value, and a variable
 * a wave already sets is kept.
 */
export function withWavePreview(spec: OpWavesSpec, forge: ForgeKind): OpWavesSpec {
  const next: OpWavesSpec = spec.approvals?.preview !== undefined ? spec : { ...spec, approvals: { ...spec.approvals, preview: true } };
  if (forge === "gitlab" || next.approvals?.preview !== true) return next;
  const waves = next.waves.map((w) => ({ ...w, variables: { [WAVE_TOKEN_VARIABLE]: "${{ github.token }}", ...w.variables } }));
  return { ...next, waves };
}

export type { Attribution as ChantAttribution, CiAuditModule as ChantAudit } from "@intentius/chant/product/api";

let audit: Promise<CiAuditModule> | undefined;

/** chant's audit-log reads (chant#4632), loaded on first use. */
export function chantAudit(): Promise<CiAuditModule> {
  audit ??= import("@intentius/chant/ci-audit");
  return audit;
}

/** Tests stand in chant's audit-log reads; `reset` goes back to the real import. */
export function setChantAuditForTests(fake: CiAuditModule | "reset"): void {
  audit = fake === "reset" ? undefined : Promise.resolve(fake);
}
