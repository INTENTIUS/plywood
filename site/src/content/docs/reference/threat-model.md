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
| Update machine | `apply.runtime` names a profile in your `chant.config.ts`, and the machine runs in your own account |

Branch protection and your identities' trust policies complete the setup.

## The up identity

A job that updates presents an OIDC token of its own, and the up identity's trust accepts that token alone. The claims differ per forge:

| Forge | An up job's token | A review stack's token |
|---|---|---|
| GitHub | names the environment `plywood-apply`, or the one in `forge_environments`, on the default branch | names the environment `plywood-review`, on the default branch |
| GitLab | the default branch's subject, with the audience `<audience>/apply` | the source branch's subject, or the default branch's for `env-sweep`, with the audience `<audience>/review` |
| Forgejo | the default branch's subject, with the audience `<audience>/apply` | the pull request's subject, or the default branch's for `env-sweep`, with the audience `<audience>/review` |

`npx plywood config identities` prints each policy. [Scope state and cloud access](/plywood/guides/scope-state-access/#set-the-trust) has the steps to set it.

The table assumes that you have set the printed trust:

| Claim | GitHub | GitLab | Forgejo |
|---|---|---|---|
| The up identity's trust refuses the token of a job that previews a pull request | yes | yes | for `plan`, `record-plans` and `env-plan`. For `comment-preview` and `apply-plan` the steps protect it, as below |
| A job that runs a pull request's program starts it without a forge token that writes | yes | yes. A job in a pipeline of the default branch unsets it, as below | yes |
| A review stack's up identity needs the approval | yes | a branch in the project can skip it | a branch in the repository can skip it |

**GitHub.** Limit the deployment branches of `plywood-apply` and `plywood-review` to the default branch. GitHub Enterprise Server and Azure depend on that rule. The trust there reads the environment alone. The printed policy names the repository as `<owner>/<name>`. A repository created, renamed or transferred after 15 July 2026 has numeric ids in its token's subject by default, so set the subject to the one its tokens carry.

**GitLab.** `apply`, in an update before the merge, and `plywood-agent` run a merge request's code in a pipeline of the default branch. GitLab gives that pipeline the protected variables, and each job unsets the forge tokens before the code starts. With `apply.runtime` the update runs on its own machine, and `apply` runs the default branch's code. `apply` starts after a person approves the commit.

**Forgejo.** A job may ask for a token with any audience. `comment-preview` and `apply-plan` have the default branch's subject, so the trust alone accepts them. Each step that runs the pull request's program starts without the variables that request a token.

**Pulumi Cloud.** The preview's token and the update's have one audience there. The subject alone tells them apart. On GitHub the environment is in the subject. On GitLab and Forgejo the default branch's jobs share one.

## Each job's reach

The job names are the ones on GitHub and Forgejo. GitLab puts the member's name in front of most of them. `comment-preview` is named `replan` where `replan_job` says so.

| Job | Runs | Holds | Never holds |
|---|---|---|---|
| `comment-preview-start`, on GitHub and Forgejo | chant's own script, to read the comment and the pull request's head | a forge token that reads | a cloud identity, signing keys, a forge write token on GitHub |
| preview (`plan`, and `comment-preview` for a comment on GitHub and Forgejo) | the pull request's program | the preview identity, read-only | the update identity, signing keys |
| `plan-note`, and `check-evidence` with `evidence` | the base branch's commit | a forge write token; with `evidence`, the runner key or `id-token: write`; with `control`, `plan-note` has the token that reads the control repository | a cloud identity |
| `comment-preview-note` | the default branch's commit | a forge write token; with `control`, the token that reads the control repository | a cloud identity, signing keys |
| `check` | the check hooks the base names, on the change | a forge token that reads | a cloud identity, signing keys, a forge write token |
| `record-plans`, with `apply.when: merge` | the pull request's program, to plan each wave | the preview identity; a forge token that reads, for the checkout, dropped before the program starts | the update identity, signing keys, a forge write token |
| `record-plans-write`, after `record-plans` | plywood at the base commit, reading the plan files of `record-plans` as data | a forge write token | a cloud identity, signing keys |
| `record`, after a merge | the merged program, to record its plan | the preview identity, `id-token: write`, a forge write token; with `runner_key_secret`, the runner key | the update identity |
| up (`wave-<n>-<env>`, or `promote-<env>-wave-<n>-<name>` for a wave that `apply.runtime.stacks` leaves on the runner) | the merged program | the update identity, a forge write token, the cloud credentials the runner or `pass` gives it; with `runner_key_secret`, the runner key; with `respond.wave-refused: summary`, the summary's model key | the preview identity |
| `apply-check`, with `apply.when: pull-request` | the target branch's commit | a forge write token | a cloud identity from `identity`, a model key, signing keys |
| `apply-plan` on GitLab, after `apply-check` | the target branch's commit, to start `apply-plan-run` in the merge request's pipeline | `CHANT_FORGE_TOKEN` | a cloud identity, signing keys |
| `apply-plan`, after `apply-check`, or `apply-plan-run` on GitLab | the approved pull request's program | the preview identity; a forge token that reads, for the checkout, dropped before the program starts; on GitLab the CI/CD variables of a merge request's pipeline | the update identity, signing keys, a forge write token; on GitHub and Forgejo, a model key |
| `apply-gate`, after `apply-plan` | the target branch's commit, on the plan as data | a forge write token; with `agent.apply-failed`, the relay key | a cloud identity from `identity`, a model key, signing keys |
| `apply`, once `apply-gate` approves the plan | the approved pull request's program | the update identity; a forge token that reads, for the checkout, dropped before the program starts; on GitLab the CI/CD variables of the default branch's pipeline, with the forge tokens, the model keys, the merge token and the start secret unset before the program starts | the preview identity, signing keys, a forge write token; on GitHub and Forgejo, a model key |
| `apply`, with `apply.runtime` | the target branch's commit, to start a machine that runs the approved pull request's program | a forge token that reads and the start secret, or on `aws` the role that starts a build; on GitLab the project's CI/CD variables, with the model keys unset. The machine gets the token that reads, for its clone | the update identity, signing keys; on GitHub, a forge write token |
| `apply-record`, after `apply` | the target branch's commit, on the result as data | a forge write token; with `apply.merge: auto`, the merge token; with `runner_key_secret`, the runner key; with `agent.apply-failed`, the relay key | a cloud identity from `identity`, a model key |
| `apply-model`, after `apply-gate` or `apply-record` refuses a plan, with `respond.wave-refused: summary` | the model command on the refused plan, installed with the pinned chant release, with nothing checked out | the summary's model key, in the step that runs the command (on GitLab, on that one line); with `max_runs` or `max_cost_usd`, a forge token that reads, while it reads the ledger | a cloud identity, signing keys, a forge write token |
| `apply-summary`, after `apply-model` | the target branch's commit, on the refused plan and the summary as data | a forge write token, for the comment and the run record | a model key, a cloud identity from `identity`, signing keys |
| `wave-<n>-<env>-evidence`, with `identity: oidc` | the default branch's commit, to sign the result of the up or decide job | a forge write token, `id-token: write` | a cloud identity |
| `wave-<n>-<env>-decide`, with `apply.runtime` | the merged program, for the plan and the gate | the preview identity, a forge write token; with `runner_key_secret`, the runner key | the update identity |
| `wave-<n>-<env>-share-<k>`, with `apply.runtime` | the start of a machine that runs the merged program | a forge write token and the start secret, or on `aws` the role that starts a build | the update identity, signing keys |
| `promote-<env>`, with `promotion` | the release's program | the update identity, a forge write token; with a stack of the environment on `apply.runtime`, the preview identity in place of the update identity | signing keys |
| `release-cut` and `reject`, with `promotion` | the default branch's commit | a forge write token | a cloud identity, signing keys |
| drift | the default branch's program | the preview identity, a forge token that writes issues | the update identity, signing keys |
| drift update, with `respond.drift: up` | the default branch's program | the update identity, a forge write token | signing keys |
| `plywood-review`, with `review` | the pull request's program for a preview, and writes the model's prompt | a forge token that reads, for the checkout, dropped before the program starts; on GitLab the CI/CD variable of the model's key, unset before the program starts | a cloud identity from `identity`, a forge write token, signing keys; on GitHub and Forgejo, the model's key |
| `plywood-review-model`, with `review` | the model command on that prompt, with nothing checked out | the model's key, in the step that runs the command | a cloud identity from `identity`, a forge write token, signing keys |
| `plywood-review-note`, with `review` | the pinned chant release, on the model's answer as data | a forge token that comments on the pull request | a cloud identity from `identity`, signing keys |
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

With `apply.when: merge` and `respond.wave-refused: summary`, the waves workflow holds the summary's model key after the merge. On GitHub and Forgejo it is set for the whole workflow, so `apply-status-<n>` and `stale-notes` get it beside the up jobs, whose merged program can read it. On GitLab every job gets the CI/CD variable.

Forgejo's runner ignores `permissions:`, so the token a job checks out with is as wide as the runner makes it. The steps of `record-plans` and `plywood-review` that run the pull request's program start without it.

GitLab gives a CI/CD variable to every job of a pipeline. Each generated job that runs the pull request's code unsets the model keys of the review, the agent and the refused-wave summary before that code starts. On Linux the job's first environment stays readable in `/proc`, so a program that reads it there still gets the key. A protected CI/CD variable is the stronger control. `plywood-review-model` runs in the merge request's pipeline, so the review needs a key of its own that is not protected. On every forge, a key listed under `pass.secrets` reaches the jobs named above. Name the review agent's key in `review.key_secret`.

## Signing keys

| `evidence` | Jobs that can sign |
|---|---|
| off | none |
| `runner_key_secret` | `plan-note`, `check-evidence`, `record`, `apply-record` and each up or decide job read the key. On GitLab the key is read by separate jobs (`plan-evidence`, `check-evidence` and one for each wave) in the `chant-evidence` environment, and the jobs that run the program do not read it |
| `identity: oidc` | `plan-note`, `check-evidence` and the evidence job of each wave. On GitLab `plan-evidence` signs in place of `plan-note` |

With `runner_key_secret` on GitHub and Forgejo, an up job runs the merged program in the step that holds the key, so that program can use it. The `record` and decide jobs do the same.

The runner key signs check evidence for any check name on any commit. It counts when its public half is listed under `runners` in `.chant/trust.json` at base. Approvals are checked against the signers file, which is a separate list.

With `identity: oidc`, `.chant/trust.json` lists one signing identity: the up workflow on the default branch.
