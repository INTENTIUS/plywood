---
title: 'Configuration'
description: 'Each key of the config file, with its default value.'
---

plywood reads the nearest `plywood.yml` (or `plywood.yaml`) in the working directory or a directory above it, stopping at the repository root. Outside a repository it reads the working directory's own. A command that reads one from a directory above names the file on stderr. `plywood config check` checks it and prints the settings in force, and `plywood.schema.json` in the package is its JSON schema.

```yaml
stacks:
  shop/dev: { dir: infra }
  shop/prod-us: { dir: infra }
promotion: [dev, prod-us]
gate: on-destructive
apply: { when: release }
locks: { when: up }
policy: { path: policy/, packs: [policy/aws-guard] }
drift: { schedule: "0 6 * * *" }
```

| Key | Default | Meaning |
|---|---|---|
| `stacks` | found by `init` | each stack as `project/stack`, with `dir`, `paths`, `gate`, `backend` and `actions` |
| `stacks.<stack>.actions` | none | the stack's day-2 actions, each a `name`, the `urn` of a `command:local:Command` or `command:remote:Command` resource in the stack, and a `description`; `config check` refuses a URN of another type, on another stack, and a name used twice |
| `waves` | one wave per environment, dev before staging before prod | a list of waves, each a list of stacks, the first wave the canary; or a mapping with `canary`, the stacks that update first, and `after`, each stack to the stacks it updates after |
| `engine` | a `plunge+` backend picks `plunge`, else Pulumi | `pulumi` or `plunge` |
| `backend` | `PULUMI_BACKEND_URL`, then `Pulumi.yaml`'s `backend.url` | the backend URL, for every stack or per stack under `stacks` |
| `gate` | `on-destructive` | `always`, `on-destructive` or `never`: when a wave waits for an approval. With `apply.when: pull-request` it is `always` |
| `approval` | `ledger`, or `pr-review` when `approval_rules` are set | `ledger`, `sealed` or `pr-review`. With `apply.when: pull-request` it is `ledger` or `sealed`, and with `apply.approval: pull-request` it is `ledger` |
| `preview` | `true` | `plywood init` sets `approvals.preview` in the waves spec, so a merged wave applies only the plans its pull request previewed, or exits 4. `false` leaves it out. It was off by default in 0.3.1 and 0.3.2 |
| `approval_rules` | none | per stack glob, `roles` from `.chant/trust.json` and a `count` of distinct approvers (default 1); read at base. The rules go with updates after the merge. With `apply.approval: pull-request` they go with `approval: ledger` |
| `approval_rules.<rule>.not_author` | `true` | leaves the pull request's author out of the rule's count; `false` counts the author's own approval |
| `approvals.involved.agents` | none | the accounts an agent acts as, which count as behind a change for `approval_rules` ([Approvals runbook](/plywood/guides/approvals-runbook/#leave-out-everyone-behind-the-change)) |
| `approvals.involved.exclude` | `false` | `true` leaves the approvals of everyone behind a change out of every rule |
| `apply.when` | `release` with `promotion`, else `merge` | `release` to [update every environment of `promotion` from a release](/plywood/guides/deliver-by-release/), `merge` for updates after the merge, or `pull-request` for `/plywood up` before it |
| `promote.approval` | `per-wave` | with `when: release`, the plans one approval covers: `per-wave`, `pull-request` or `promotion`; a plan that moved since its approval exits 4 |
| `apply.requires` | all four | with `when: pull-request`, the conditions an open pull request meets before `/plywood up` updates it: `approved`, `mergeable`, `undiverged`, `checks` |
| `apply.approval` | `per-wave` | with `apply.when: merge`, the waves one approval covers: `per-wave`, each wave's own plan, or `pull-request`, every wave whose plan the pull request's approval covers |
| `apply.resume` | off | with `apply.when: merge`, the minutes between runs of the job that starts an approved wave again, 5 to 60 ([Approve a wave](/plywood/guides/approve-a-wave/#start-approved-waves-on-a-schedule)) |
| `apply.point` | none | with `apply.when: merge`, the workspace decision point each wave's gate asks in place of `plywood approve` ([Approve a wave](/plywood/guides/approve-a-wave/#ask-a-decision-point)) |
| `apply.runtime.on` | the forge's runner | the chant lexicon whose runtime runs each update: `fly`, `k8s` or `aws`. The update takes the machine's own identity, and the up identity stays off the forge's jobs. [Choose where updates run](/plywood/guides/choose-where-updates-run/) compares them. Install the lexicon and list it in `chant.config.ts` |
| `apply.runtime.stacks` | every stack | the stacks that update on the machine, as a list of names and globs. The others update on the forge's runner with their up identity. A wave holds stacks of one kind, and each glob matches a stack. For updates after the merge and for `plywood promote`. `runtime: { on: fly, stacks: ["*/prod"] }` updates production on a machine and the rest on the runner |
| `apply.runtime.profile` | the lexicon's default profile | the runtime's profile in `chant.config.ts`, which holds the machine's identity, image and region; or a map of stack glob to profile, where the first glob that matches a stack wins. Stacks with different up identities take a profile each. With `when: pull-request`, one name |
| `apply.runtime.secrets` | `[FLY_API_TOKEN]` on `fly`, else none | the secrets that start a machine, by name; the pipeline gives them to the jobs that start one, each under its own name. [The start access](/plywood/guides/choose-where-updates-run/#the-start-access) says where to keep them on each forge |
| `apply.runtime.issuer` | none | with `fly` or `k8s`, the issuer of the machine's token: `https://oidc.fly.io/<organization>`, or the cluster's. `config identities` prints it and `forge check` compares it |
| `apply.runtime.role` | none | with `aws`, the role the jobs that start a CodeBuild build take, by its ARN |
| `locks.when` | `up` | `up`, when an update runs, or `preview`, at a pull request's first preview. `preview` adds the lock jobs, their `plywood/lock` status and the `/plywood lock` and `/plywood unlock` comments; on GitLab it is refused |
| `locks.grain` | `resource` on plunge, `stack` on stock Pulumi | `resource` or `stack` |
| `policy.path` | none | the directory of Rego rules: `deny_*` denies, `hold_*` waits for a person, `warn_*` is a note line |
| `policy.engine` | `conftest` | `conftest` or `opa`, the result shape the rules' engine prints; a hold needs `opa` |
| `policy.namespace` | every package (conftest), `main` (opa) | the Rego package to read |
| `policy.command` | the engine's own | the argv to run in place of the engine's; `{policy}` is the rules' directory at base, `{input}` the change set |
| `policy.source` | none | a shared rule set from another repository: `repo`, `ref` and `path` (default `policy`); `packs` are then paths inside it |
| `policy.providers` | none | the provider packages a stack may use; `plywood init` writes them as `deny_provider_package` in `policy.path` and as the CrossGuard pack `policy/plywood-providers` |
| `policy.packs` | none | CrossGuard packs the preview and the update run with `--policy-pack`; mandatory violations deny, advisory ones are note lines |
| `cost.command` | none | the estimator: a command line or a list of arguments that names `{planJson}`, the stack's preview JSON, and prints the stack's monthly cost; plywood ships none |
| `cost.format` | `chant` | the format of the estimator's output: `chant`, a JSON object with `monthlyDelta`, or `infracost`'s JSON |
| `cost.currency` | the estimate's, else `USD` | the currency of the amounts, a three-letter code |
| `cost.approve_above` | off | the monthly change above which a preview needs an approval of its own and a wave waits for one; a stack the estimator could not price counts as over |
| `identity.preview`, `identity.up` | the job's own credentials | each job's identity per cloud: `aws` a role ARN, `gcp` a service account, `azure` a client id, `pulumi` a Pulumi Cloud token (`team:<name>`, `user:<login>`, `organization` or `organization:admin`). With `apply.runtime` the up identity is [the machine's](/plywood/guides/choose-where-updates-run/#the-clouds-trust) |
| `identity.stacks` | none | stack glob to its own `preview` and `up` identities; the first glob that matches wins. A rule for review stacks, `environments: ["pr-*"]`, has an up identity that no other rule uses |
| `identity.up_trust` | none | `separate`, once each up identity's trust accepts the update's token alone ([Set the trust](/plywood/guides/scope-state-access/#set-the-trust)). Without it `init`, `ci`, `upgrade` and `config check` print the trust and the environment for each secret that starts a machine, and `forge check` fails |
| `identity.aws`, `identity.gcp`, `identity.azure` | none | each cloud's trade settings: `region`, `audience`, `endpoint`; `provider`, `audience`, `sts_endpoint`, `iam_endpoint`; `tenant_id`, `subscription_id`, `audience`, `authority` |
| `pulumi_cloud.org` | none | the Pulumi Cloud organization the stacks' state is in |
| `pulumi_cloud.api_url` | `https://api.pulumi.com` | the API of a self-hosted Pulumi Cloud |
| `pulumi_cloud.audience` | `urn:pulumi:org:<org>` | the OIDC token's audience |
| `ephemeral.template` | off | the stack a review stack's config starts from, as `project/stack` |
| `ephemeral.name` | `pr-{number}` | the review stack's name, `pr-{number}` or `pr-{number}-<suffix>`; only stacks named so are destroyed |
| `ephemeral.ttl` | `24h` | how long a review stack lives after its last update, such as `72h` |
| `ephemeral.identity` | `plan-then-apply` | when a job takes the up identity: `plan-then-apply`, once a person approved the head commit with its preview, or `apply`, one job that holds it from the start ([A stack per pull request](/plywood/guides/review-stacks/#credentials)) |
| `notify.slack`, `notify.teams` | off | the variable holding the incoming webhook's URL |
| `notify.webhook`, `notify.webhook_key` | off | the variables holding a generic webhook's URL and its signing key |
| `notify.events` | every event | the events to send: `waiting`, `refused`, `failed`, `drift` |
| `notify.relay_key` | off | the variable holding the relay key, so a waiting wave's Slack and Teams messages carry an approval `plywood notify relay` records |
| `notify.relay_name` | none | the relay's name as people mention it in Teams, so a waiting wave's card spells out the whole reply that approves it; needs `relay_key` and `teams` |
| `telemetry.endpoint` | off | the OTLP/HTTP base URL; `/v1/traces` is added |
| `telemetry.headers_secret` | none | the variable holding the OTLP headers |
| `telemetry.service_name` | `plywood` | the trace's `service.name` |
| `telemetry.traces` | `true` | `false` turns traces off |
| `telemetry.trace_url` | none | the URL one trace is read at, holding `{trace_id}`; each wave job logs the link to its trace |
| `reports.bucket` | none | the reports bucket, where each run's report is kept and `plywood estate` writes `estate.json`, `dora.json` and `audit.jsonl`: `s3://`, `gs://`, `az://` or `file://`; `reports.url` is read as the same key |
| `drift.schedule` | off | a five-field cron line the drift job runs on |
| `drift.stacks` | every stack | the stacks the drift job reads, by name or `project/*` glob |
| `respond.wave-refused` | `diff` | `diff`, `summary` (the diff with a model's summary above it) or `off` |
| `agent.wave-refused` | chant's defaults | the model run behind `summary`: `command`, `key_secret`, `timeout`, `max_runs` and `max_cost_usd`, each optional |
| `respond.drift` | `issue` | `issue`, `pull-request` (the issue and the drift agent's pull request), `up` (the issue and a gated update) or `off` |
| `respond.commit` | `false` | `true` has `/plywood fmt` commit the changes of the root `package.json`'s `format` script to the pull request, pushed with `PLYWOOD_COMMIT_TOKEN` ([Format from a comment](/plywood/guides/format-from-a-comment/)) |
| `review.agent` | off | `true` has a model review each pull request ([guide](/plywood/guides/agent-review-a-pull-request/)); a `review` mapping without the key is on |
| `review.instructions`, `review.command`, `review.key_secret`, `review.timeout` | `.chant/review.md`, chant's, `ANTHROPIC_API_KEY`, 10 | the instructions file on the base branch, the model command, the secret with its key, and its minutes |
| `agent.comment` | `false` | answer `/plywood agent <ask>` on a pull request; `plywood ci` writes the agent's workflow, `.chant/ops/plywood-agent.spec.json` and `ops/plywood-agent.op.ts`, the Op the workflow runs under; commit them together |
| `agent.drift` | `false` | open a pull request that fixes a drifted stack |
| `agent.command`, `agent.key_secret`, `agent.timeout` | as for `review` | the model command, its key's variable and its minutes |
| `agent.max_runs` | none | the most runs per day of each agent |
| `agent.max_cost_usd` | none | the most US dollars each agent's runs may cost per day, from the costs its runs recorded; checked before a run starts |
| `agent.max_turns` | `30` | the turn limit of the default model command |
| `agent.<alert, apply-failed, verify-failed or schedule>.max_runs`, `.max_cost_usd`, `.max_turns` | `agent`'s | that agent's own limits |
| `agent.token_env` | the job token on GitHub and Forgejo, `CHANT_FORGE_TOKEN` on GitLab | the secret holding the token the agent's push job pushes with; a GitHub push with the job token starts no workflow, so name a user's or app's token here for the agent's commit to get a preview. On GitLab the push job also reads the merge request note with it to name the requester, so it needs the `api` scope |
| `comment_allow.preview`, `comment_allow.agent` | everyone with write access | the logins and `team:<org>/<team>` entries that may comment `/plywood preview` or `/plywood agent` ([Re-preview from a comment](/plywood/guides/re-preview-from-a-comment/#limit-who-may-ask)) |
| `comment_allow.commit` | everyone with write access | the same for `/plywood fmt`, with `respond.commit: true` |
| `branches` | none | branch name to stack globs; a stack a glob matches updates from that branch alone |
| `labels` | none | pull request label to stack globs; a labelled pull request previews only the stacks its labels match |
| `forge`, `forge_url` | read from the workflow files plywood wrote, then the repository's remote | `github`, `gitlab` or `forgejo`, and the base URL of a self-hosted forge |
| `pulumi`, `plunge` | the image's release | the engine release the jobs run: one for every stack, or a map of stack glob to release |
| `image` | plywood's image for each stack's engine | an image pinned by digest, or a mapping with `name`, the `base` it is built on and the `plugins` it carries |
| `image.base` | `debian` | `debian` or `chainguard`: which of plywood's two published image sets the jobs run in. `chainguard` names the Chainguard images, which run Node 26 where the Debian images run Node 22, and end as user 65532 where the Debian images stay root. It also picks the install lines a job runs for an engine release the image does not carry: the Chainguard lines download with Node and link into `/opt/plywood/bin`. With `image.name`, it names the set your image was built FROM and picks only those lines. `plywood config check` refuses `chainguard` when the plywood release has no Chainguard images ([Versions and pins](/plywood/reference/versions-and-pins/)) |
| `runner` | chant's default runner | a label, a list of labels or a GitHub runner group; or `default`, `preview`, `up` and `drift` each mapped to one |
| `replan_job` | `comment-preview` | `replan` or `comment-preview`: the name of the job that previews a pull request again on a `/plywood preview` comment. Its note job adds `-note`. `plywood init` writes `replan` in a new `plywood.yml`. `plywood ci` says when a change here renames the jobs, so you can update required checks with it. On GitLab the comment starts a pipeline of the merge request, and the key has no effect |
| `env` | none | variable to value, set in the preview, up and drift jobs; values are written into the workflow, so a secret goes under `pass`. `CHANT_NO_RECORD` is refused with `apply.runtime`, here and under `pass` |
| `pass.secrets` | none | secrets the jobs read as variables, by name: `pass.secrets`, a list of secret names, or a mapping of variable to secret; the workflow names the secret and never holds its value. A secret listed here reaches the plan, drift and wave steps, so the review agent's model key belongs in `review.key_secret` ([Have an agent review a pull request](/plywood/guides/agent-review-a-pull-request/)) |
| `parallelism` | a preview runs a wave's stacks at once, an update one at a time | the most stacks a preview or an update runs at once in a wave |
| `promotion` | off | the environments a release moves through, first to last, such as `[dev, staging, prod]`; a merge cuts a release, and `plywood promote` carries it into each one. With `apply.when: merge` the merge updates the first one's stacks ([Promote a release through environments](/plywood/guides/promote-a-release/)). Each project takes one stack per environment, the one named after it unless `targets` names another. `promotion` goes with `apply.when: release` or `merge` |
| `environments.<name>.targets.<project>` | the stack named after the environment | under `promotion`, the stack the project updates in that environment, as `stack` or `project/stack` |
| `environments.<name>.hooks.<when>` | none | under `promotion`, commands that environment's waves run at a moment ([Run your commands](/plywood/guides/run-hooks/#hooks-for-one-environment)) |
| `forge_environments` | none | stack glob to the forge deployment environment its up jobs run in, a name or a mapping with `name` and `url`; the first glob that matches wins, a wave whose stacks are in different environments runs one job per environment, and `plywood forge check` checks each up job against it (GitHub and GitLab). An entry under `environments` whose value is a name or a `name` and `url` mapping is read here, as the earlier spelling |
| `evidence.identity` | off | `oidc`: the wave jobs sign their `plan` and `policy` checks keyless, from each job's OIDC token; `plywood init` writes the waves workflow's identity into `.chant/trust.json` ([Sign the checks](/plywood/guides/sign-checks/)) |
| `evidence.audience` | `sigstore` | with `identity`, the OIDC token's audience |
| `evidence.runner_key_secret` | off | in place of `identity`, the secret (a CI/CD variable on GitLab) holding the runner key the wave jobs sign with |
| `evidence.local` | `false` | `true`: `plywood init` names the check hooks under `local.checks` in `.chant/trust.json`, so a hook proven on a person's machine is skipped in CI |
| `packages.publish` | off | where `plywood release publish` writes the [release catalog](/plywood/guides/publish-a-pulumi-package/#list-your-packages-in-a-catalog): `s3://`, `gs://`, `az://` or `file://` |
| `packages.list.<package>` | none | a package in this repository: `path`, `source`, `names` and `type` |
| `packages.attest` | off | how each release is signed: `key_secret`, the variable holding the private key, or `identity: oidc`, with `audience`, `fulcio` and `timestamp` for a signing service of your own |
| `packages.registry` | `packages.publish` | the catalog this repository reads, a storage or `https://` URL |
| `packages.token_env` | none | the variable holding the token the catalog's host wants |
| `packages.trusted` | none | the publishers `packages.require` checks: `registry` with `key`, a public key file, or with `issuer`, `subject` and `trusted_root` (default `.chant/trusted_root.json`); `token_env` as above |
| `packages.require` | off | `attested`: a project that uses a trusted publisher's package pins [a release whose signature verifies](/plywood/guides/publish-a-pulumi-package/#require-signed-packages); read at base |
| `templates.registry` | `packages.registry` | the catalog that lists the [templates](/plywood/guides/request-an-app/) |
| `templates.apps` | `apps/{name}` | where a requested app goes |
| `templates.require` | `signed` | `signed` or `any`: the versions a request or an upgrade may name |
| `templates.token_env` | the job's token; `GITLAB_TOKEN` on GitLab | the secret whose token the [request job](/plywood/guides/request-an-app/#start-it-from-the-forge) opens pull requests with |
| `rollouts.schedule` | off | the cron of the [rollout job](/plywood/guides/roll-out-a-package/#run-it-on-a-schedule), which `plywood ci` writes when this is set |
| `rollouts.token_env` | the job's token; `GITLAB_TOKEN` on GitLab | the secret whose token the rollout job opens pull requests with |
| `rollouts.watch` | none | the packages a newer release of which starts [a rollout](/plywood/guides/roll-out-a-package/), each a `package` with `follow` (default `patch` and `minor`) and `min_age` |
| `rollouts.soak` | none | how long a wave stays merged before the next one opens: a duration, or a mapping with `duration`, `checks` (`drift`, `apply`) and `overrides` |
| `rollouts.repositories` | none | the other repositories on this forge a rollout moves projects in |
| `rollouts.canary` | none | the repositories of that list whose projects go in the first wave |
| `control` | off | the control repo this repository tells after each update of the first environment, or of every stack without `promotion`: a project key or URL, or a mapping with `repo`, `op` (default `pulumi-up`), `member`, `forge`, `token_env`, `read_token_env`, `ref` and `api_base` |

## Earlier spellings

The keys above are the ones on chant's product config reference. Each earlier spelling below reads as its key, and `plywood config check` warns on it with the key's name. A spelling set beside its key is an error.

| Spelling | Key |
|---|---|
| `environments`, a glob to a name or `{ name, url }` | `forge_environments` |
| `approval_rules.<rule>.quorum` | `approval_rules.<rule>.count` |
| `approval_rules.<rule>.role` | `approval_rules.<rule>.roles` |
| `policy.rego` | `policy.path` |
| `respond.wave_refused` | `respond.wave-refused` |
| `respond.apply_failed` | `respond.apply-failed` |
| `respond.drift: none` | `respond.drift: off` |
| `reports.url`, a storage URL | `reports.bucket` |
| `telemetry.headers_env` | `telemetry.headers_secret` |
| `review_stacks`, `review_stacks.ttl` | `ephemeral`, `ephemeral.ttl` |
| `forge.kind` | `forge` |
| `forge.url` | `forge_url` |
| `pass`, a list or a mapping | `pass.secrets` |
| `notify.slack.webhook`, `notify.teams.webhook` | `notify.slack`, `notify.teams` |
| `notify.webhook.url` | `notify.webhook` |
| `notify.webhook.key` | `notify.webhook_key` |
| `notify.on` | `notify.events` |
| `notify.relay` | `notify.relay_key` |
| `review.key_env`, `agent.key_env` | `review.key_secret`, `agent.key_secret` |
| `review: true` | `review.agent: true` |
| `control.token_secret`, `control.read_token_secret` | `control.token_env`, `control.read_token_env` |
| `runners` | `runner` |
| `image_base` | `image.base` |

plywood turns each key into chant's workspace settings, so `plywood.yml` holds no chant key. A `ci` key there is refused with the name of the plywood key that sets it.
