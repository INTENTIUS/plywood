---
title: 'Threat model'
description: 'The reach of each job, starting with the preview job that runs the pull request''s program.'
---

A Pulumi preview runs the program, so the preview job runs code from the pull request.

## Own the pipeline

The guards on this page are jobs in your repository and identities in your cloud account. plywood generates a clear starting point, and your team decides how each guard is set.

| Pattern | Where you own it |
|---|---|
| Split jobs | `plan` runs the pull request's program, and `plan-note` writes the note with the base branch's code. Both are in the generated pipeline file |
| Cloud identities | The preview and up identities are in your cloud account. `npx plywood config identities` prints the trust each one needs |
| Approvals | Each approval is a record on your repository's `chant/lifecycle` branch, bound to the preview digest it was shown |
| Update machine | `apply.runtime` names a profile in your `chant.config.ts`, and the machine runs in your own account. [Choose where updates run](/plywood/guides/choose-where-updates-run/) compares the security of each choice |

Branch protection and your identities' trust policies complete the setup.

## The up identity

A job that updates presents an OIDC token of its own, and the up identity's trust accepts that token alone. The claims differ per forge:

| Forge | An up job's token | A review stack's token |
|---|---|---|
| GitHub | names the environment `plywood-apply`, or the one in `forge_environments`, on the default branch | names the environment `plywood-review`, on the default branch |
| GitLab | the default branch's subject, with the audience `<audience>/apply` | the source branch's subject, or the default branch's for `env-sweep`, with the audience `<audience>/review` |
| Forgejo | the default branch's subject, with the audience `<audience>/apply` | the default branch's subject, with the audience `<audience>/review` |

`npx plywood config identities` prints each policy. [Scope state and cloud access](/plywood/guides/scope-state-access/#set-the-trust) has the steps to set it.

The table assumes that you have set the printed trust, and on GitLab the [scope of each variable](/plywood/guides/add-to-a-repo/#scope-the-variables-on-gitlab):

| Claim | GitHub | GitLab | Forgejo |
|---|---|---|---|
| A job that previews a pull request can take no up identity | yes, the trust refuses its token | yes, the trust refuses its token | yes. The trust refuses its token, or the job has no token to present |
| A job that runs a pull request's program starts it without a forge token that writes | yes | yes | yes |
| A review stack's up identity needs the approval | yes | a branch in the project can skip it | yes |

An update before the merge is the exception by design. After `apply-gate` approves the plan, `apply` runs the pull request's program with the up identity. With `apply.runtime` that program runs on the machine.

**GitHub.** Limit the deployment branches of `plywood-apply` and `plywood-review` to the default branch. GitHub Enterprise Server and Azure depend on that rule. The trust there reads the environment alone. The printed policy names the repository as `<owner>/<name>`. [Set the trust](/plywood/guides/scope-state-access/#set-the-trust) covers a repository with numeric ids in its subject. The job `record-plans` uploads the plans after the program ran. That program can reach the runner's upload credential. It can also ask for an OIDC token, which the up identity's trust refuses.

**GitLab.** Every job names the environment its variables are scoped to, or none. `apply`, in an update before the merge, and `plywood-agent` run a merge request's code in a pipeline of the default branch. Each stops with exit 9 when a forge token, or a key it has no use for, reaches it. Two exposures stay:

- A merge request's pipeline runs the file on its own branch. Anyone who can push a branch can remove `env-check` there and take the review stacks' up identity. The token has no claim that says whether the check ran. Keep that identity in an account set aside for previews.
- `plywood-review-model` reads an unprotected key, which anyone who can push a branch can read too. Give the review a key of its own with a spending limit.

GitLab also gives every job a `CI_JOB_TOKEN`, which the scripts unset before the pull request's code starts. On Linux a program can still read it from `/proc`. With it the program can write to the repository, where the project allows pushes from jobs.

**Forgejo.** A job that may ask for a token can ask for any audience. Four jobs that run the pull request's program from the default branch's workflow may not ask: `comment-preview`, `apply-plan`, `env-plan` and `env-up`. Each has a job before it, such as `apply-plan-identity`, that trades the token. That job checks nothing out and hands over credentials that expire. Two exposures stay:

- `apply`, in an update before the merge, can also ask for the audience of the review stacks. It starts after a person approves the plan.
- Forgejo's runner ignores `permissions:`, so the token a job checks out with is as wide as the runner makes it. Each step that runs the pull request's program starts without it.

**Every forge.** Anyone who can push a branch to a repository on GitHub or Forgejo can add a workflow that reads the repository's secrets. Keep the up identity's credentials out of them. On GitHub an environment limited to the default branch guards a secret. The agent's own model key is in the job that runs its command. A runner that several jobs share also shares its files and processes between them, so give the update jobs a runner of their own under `runner.up`.

**Pulumi Cloud.** The preview's token and the update's have one audience there. The subject alone tells them apart. On GitHub the environment is in the subject. On GitLab and Forgejo the default branch's jobs share one.

## A machine for the update

With `apply.runtime` the up identity stays off the forge's runner. The job that starts the machine holds a credential that can run any command with the machine's identity, on every runtime. Guard that credential as you guard the up role.

chant's script on the machine checks the recorded decision and its approvals against `chant/lifecycle`. It does so for updates before and after the merge. Before a merge it also checks that the pull request's head is the approved one. The target branch's chant makes the check, and the machine takes the up identity once it passes. Through that script a stolen credential cannot get an unapproved preview applied. It can run an approved update again while the preview still has the approved digest. A holder can also send another script. That one skips the check and can run any command as the machine.

The check trusts the ledger. Anyone who can push `chant/lifecycle` can forge the record it reads. [The reach of the check](/plywood/guides/choose-where-updates-run/#the-reach-of-the-check) has the details.

The machine then previews again and updates when the preview matches the decision. That catches a preview that moved.

Only the job that starts the machine refers to the start credential. It runs after the gate, with the target branch's code:

| Forge | `role` on `aws` | A stored secret, such as `FLY_API_TOKEN` |
|---|---|---|
| GitHub | in the wave's environment, or `plywood-apply` | a secret of that same environment, limited to the default branch |
| GitLab | the trust asks for the default branch's subject and a separate audience | a protected variable scoped to the wave's environment, or `plywood-apply`. A promote uses `<environment>-apply`. Any other generated job it reaches stops with exit 9 |
| Forgejo | as on GitLab | a secret of the repository, which anyone who can push a branch with a workflow can read |

After a merge, a machine on `fly` or `k8s` holds a git token that writes, to push the ledger. Before one it holds a token that reads. For an update before the merge on Fly, the trust accepts every machine in the app, so keep the app for those updates.

[Choose where updates run](/plywood/guides/choose-where-updates-run/) has the table for each runtime. chant's [Choosing Where an Apply Runs](https://intentius.io/chant/reference/security-apply-locations/) lists the threats that stay open in each place.

## Proof of the approver

`approval` picks the approvals that count:

| Setting | The approver is proven by |
|---|---|
| `ledger`, the default | nothing beyond the record. It holds the name, the time and the preview's digest. Anyone who can push `chant/lifecycle` can write a record in another person's name |
| `sealed` | an SSH signature from a key in `.chant/allowed_signers` at base |
| `pr-review`, the default with `approval_rules` | the merged pull request's reviews on the forge |

A rule under `approval_rules` with `roles`, `proven: true` or the default `not_author: true` counts proven approvals alone. With `ledger`, limit the accounts that can push `chant/lifecycle`.

## Each job's reach

The job names are the ones on GitHub and Forgejo. GitLab puts the member's name in front of most of them. `comment-preview` is named `replan` where `replan_job` says so.

| Job | Runs | Holds | Never holds |
|---|---|---|---|
| `comment-preview-start`, on GitHub and Forgejo | chant's own script, to read the comment and the pull request's head | a forge token that reads | a cloud identity, signing keys, a forge write token on GitHub |
| preview (`plan`, and `comment-preview` for a comment on GitHub and Forgejo) | the pull request's program | the preview identity, read-only | the update identity, signing keys |
| `comment-preview-identity`, `apply-plan-identity`, `env-plan-identity` and `env-up-identity`, on Forgejo | the trade of an OIDC token, with nothing checked out | the identity it hands to the job after it | a forge write token, signing keys, the identity of any other job |
| `plan-note`, and `check-evidence` with `evidence` | the base branch's commit | a forge write token; with `evidence`, the runner key or `id-token: write`; with `control`, `plan-note` has the token that reads the control repository | a cloud identity |
| `comment-preview-note` | the default branch's commit | a forge write token; with `control`, the token that reads the control repository | a cloud identity, signing keys |
| `check` | the check hooks the base names, on the change | a forge token that reads | a cloud identity, signing keys, a forge write token |
| `record-plans`, with `apply.when: merge` | the pull request's program, to plan each wave | the preview identity; a forge token that reads, for the checkout, dropped before the program starts | the update identity, signing keys, a forge write token |
| `record-plans-write`, after `record-plans` | plywood at the base commit, reading the plan files of `record-plans` as data | a forge write token | a cloud identity, signing keys |
| `record`, after a merge | the merged program, to record its plan | the preview identity, `id-token: write`, a forge write token; with `runner_key_secret`, the runner key | the update identity |
| up (`wave-<n>-<env>`, or `promote-<env>-wave-<n>-<name>` for a wave that `apply.runtime.stacks` leaves on the runner) | the merged program | the update identity, a forge write token, the cloud credentials the runner or `pass` gives it; with `runner_key_secret`, the runner key; with `respond.wave-refused: summary`, the summary's model key | the preview identity |
| `apply-check`, with `apply.when: pull-request` | the target branch's commit | a forge write token | a cloud identity from `identity`, a model key, signing keys |
| `apply-plan` on GitLab, after `apply-check` | the target branch's commit, to start `apply-plan-run` in the merge request's pipeline | `CHANT_FORGE_TOKEN` | a cloud identity, signing keys |
| `apply-plan`, after `apply-check`, or `apply-plan-run` on GitLab | the approved pull request's program | the preview identity; a forge token that reads, for the checkout, dropped before the program starts | the update identity, signing keys, a forge write token, a model key |
| `apply-gate`, after `apply-plan` | the target branch's commit, on the plan as data | a forge write token; with `agent.apply-failed`, the relay key | a cloud identity from `identity`, a model key, signing keys |
| `apply`, once `apply-gate` approves the plan | the approved pull request's program | the update identity; a forge token that reads, for the checkout, dropped before the program starts | the preview identity, signing keys, a forge write token, a model key |
| `apply`, with `apply.runtime` | the target branch's commit, to start a machine that runs the approved pull request's program | a forge token that reads and the start secret, or on `aws` the role that starts a build; on GitLab the variables scoped to `plywood-apply`. The machine gets the token that reads, for its clone | the update identity, signing keys; on GitHub, a forge write token |
| `apply-record`, after `apply` | the target branch's commit, on the result as data | a forge write token; with `apply.merge: auto`, the merge token; with `runner_key_secret`, the runner key; with `agent.apply-failed`, the relay key | a cloud identity from `identity`, a model key |
| `apply-model`, after `apply-gate` or `apply-record` refuses a plan, with `respond.wave-refused: summary` | the model command on the refused plan, installed with the pinned chant release, with nothing checked out | the summary's model key, in the step that runs the command (on GitLab, on that one line); with `max_runs` or `max_cost_usd`, a forge token that reads, while it reads the ledger | a cloud identity, signing keys, a forge write token |
| `apply-summary`, after `apply-model` | the target branch's commit, on the refused plan and the summary as data | a forge write token, for the comment and the run record | a model key, a cloud identity from `identity`, signing keys |
| `wave-<n>-<env>-evidence`, with `identity: oidc` | the default branch's commit, to sign the result of the up or decide job | a forge write token, `id-token: write` | a cloud identity |
| `wave-<n>-<env>-decide`, with `apply.runtime` | the merged program, for the plan and the gate | the preview identity, a forge write token; with `runner_key_secret`, the runner key | the update identity, the start secret |
| `wave-<n>-<env>-share-<k>`, with `apply.runtime` | the start of a machine that runs the merged program | a forge write token and the start secret, or on `aws` the role that starts a build | the update identity, signing keys |
| `promote-<env>`, with `promotion` | the release's program | the update identity, a forge write token; with a stack of the environment on `apply.runtime`, the preview identity in place of the update identity | signing keys |
| `release-cut` and `reject`, with `promotion` | the default branch's commit | a forge write token | a cloud identity, signing keys |
| drift | the default branch's program | the preview identity, a forge token that writes issues | the update identity, signing keys |
| drift update, with `respond.drift: up` | the default branch's program | the update identity, a forge write token | signing keys |
| `plywood-review`, with `review` | the pull request's program for a preview, and writes the model's prompt | a forge token that reads, for the checkout, dropped before the program starts | a cloud identity from `identity`, a forge write token, signing keys, the model's key |
| `plywood-review-model`, with `review` | the model command on that prompt, with nothing checked out | the model's key, in the step that runs the command | a cloud identity from `identity`, a forge write token, signing keys |
| `plywood-review-note`, with `review` | the pinned chant release, on the model's answer as data | a forge token that comments on the pull request | a cloud identity from `identity`, signing keys |
| agent prepare, on GitLab | the default branch's commit, to read the ask and the change | a forge token that reads notes | a cloud identity, signing keys, the model's key |
| agent | the agent's command, on a checkout of the change or the default branch | the model's key, a forge token that reads | a cloud identity, signing keys, a forge write token |
| agent push | a check of the agent's change, then the push | a forge write token | a cloud identity, signing keys, the model's key |
| `env-plan`, with `ephemeral` | the pull request's program | the review stacks' preview identity | every up identity, a forge write token, signing keys |
| `env-up`, once `env-check` finds the approval | the approved pull request's program | the review stacks' up identity | the up identity of any other stack, a forge write token, signing keys |
| `env-check` and `env-post`, with `ephemeral` | the base branch's commit | a forge token, which writes in `env-post` | a cloud identity from `identity`, signing keys |
| `env-down` and `env-sweep`, with `ephemeral` | the removal of the environment, from the base or default branch | a forge write token, the review stacks' up identity | the up identity of any other stack, signing keys |
| `plywood-fmt` on GitLab, with `respond.commit` | the default branch's commit, to start `plywood-fmt-run` in the merge request's pipeline | `CHANT_FORGE_TOKEN` | a cloud identity, signing keys |
| `plywood-fmt`, with `respond.commit`, or `plywood-fmt-run` on GitLab | the repository's format command, on the pull request | a forge token that reads, dropped before the command starts | a cloud identity, signing keys, a forge write token |
| `plywood-fmt-push`, with `respond.commit` | a check of the changed files, then the push | `PLYWOOD_COMMIT_TOKEN`, on the push step | a cloud identity, signing keys |
| `request`, with `templates` | `plywood request` from the default branch, with the inputs a person gives | a forge token that writes branches and pull requests | a cloud identity, signing keys |
| `rollout`, with `rollouts` | `plywood rollout` from the default branch | a forge token that writes branches and pull requests | a cloud identity, signing keys |
| `control-dispatch`, with `control` | the message to the control repository | `CHANT_CONTROL_TOKEN`; after an up workflow, a forge write token | a cloud identity, signing keys |
| status, lock and resume jobs | plywood on the base or default branch, or on the pull request's commit for `approval-status` | a forge write token | a cloud identity, signing keys |

The secrets under `pass` also reach the preview and drift jobs, and every job that updates (`record`, up and `apply`). So do the decide and share jobs of `apply.runtime`, and `apply-check`, `apply-plan`, `apply-gate` and `apply-record`. With `apply.runtime`, `apply` gets the start secret in their place. An agent for alerts or failed applies adds `CHANT_RELAY_KEY` to the jobs that report to it and to the jobs that run it.

A preview from a comment covers pull requests from the same repository. A comment on a fork's pull request previews nothing on GitHub and Forgejo. The first job reads the head commit, and the preview checks out that commit, so a push after the comment is left for its own preview. GitLab starts a pipeline of the merge request for the comment, and its `plan` job makes the preview.

An update before the merge starts once someone else approves the head. An approval on the forge counts when its author has write access. Whoever opened the pull request cannot approve it, and neither can anyone who committed or pushed to it. That also holds for an approval that `plywood approve` records. No approval counts while the forge cannot tell who pushed a commit.

A job that holds a cloud identity trades its forge OIDC token before the program is checked out, and every later step that runs the program starts without the token request variables. On Pulumi Cloud the preview job and the update job each get their own access token, and one identity for both is refused. Policy, approvers and pins are read at base, so a pull request cannot change the rules that judge it. Identities are chant's [cloud identities](https://intentius.io/chant/guide/security-cloud-identities/). Under `apply.approval: pull-request`, a wave judges the pull request's approvals by the rules at base, reading the author from the forge with the job's token.

With `apply.when: merge` and `respond.wave-refused: summary`, the waves workflow holds the summary's model key after the merge. On GitHub and Forgejo it is set for the whole workflow, so `apply-status-<n>` and `stale-notes` get it beside the up jobs, whose merged program can read it. GitLab's up jobs hold it too, since its scope is their environments.

A key listed under `pass.secrets` reaches the jobs named above on every forge. Scope each of those variables yourself on GitLab. Unsetting a variable in a script leaves it readable in `/proc` on Linux, so the environment scope is the control there. Name the review agent's key in `review.key_secret`.

## Signing keys

| `evidence` | Jobs that can sign |
|---|---|
| off | none |
| `runner_key_secret` | `plan-note`, `check-evidence`, `record`, `apply-record` and each up or decide job read the key. On GitLab the key is read by separate jobs (`plan-evidence`, `check-evidence` and one for each wave) in the `chant-evidence` environment, and the jobs that run the program do not read it |
| `identity: oidc` | `plan-note`, `check-evidence` and the evidence job of each wave. On GitLab `plan-evidence` signs in place of `plan-note` |

With `runner_key_secret` on GitHub and Forgejo, an up job runs the merged program in the step that holds the key, so that program can use it. The `record` and decide jobs do the same.

The runner key signs check evidence for any check name on any commit. It counts when its public half is listed under `runners` in `.chant/trust.json` at base. Approvals are checked against the signers file, which is a separate list.

With `identity: oidc`, `.chant/trust.json` lists one signing identity: the up workflow on the default branch.
