---
title: 'Update a stack before it merges'
description: 'Opt in with apply.when, then a /plywood up comment updates the approved preview from the pull request.'
---

By default a merge cuts a release, and `plywood promote` updates the stacks from it ([Deliver every environment from a release](/plywood/guides/deliver-by-release/)). A project can update from the open pull request instead. In a new repository `plywood init --preset before-merge` writes the key, and plywood switches on chant's [apply before merge](https://intentius.io/chant/guide/apply-before-merge/).

```yaml
apply:
  when: pull-request
```

Approve the preview, then comment:

```text
/plywood up
```

The comment starts five jobs, one after the other. The pull request's program runs in the preview and the update, under the pull request's gate. The first job asks the forge four checks, and the gate asks them again:

| Check | Passes when |
|---|---|
| `approved` | someone who may write to the repository approved the head, other than its author and the people who committed or pushed to it |
| `mergeable` | the forge says the pull request merges as it stands |
| `undiverged` | the head contains the target branch's tip |
| `checks` | every check passed |

`apply.requires` lists fewer of them. Merge once the update is done; nothing updates again on merge.

Every preview that changes something waits for one approval of its digest, whatever `gate` says. An approval that `plywood approve` records counts under the same rule: the author and the people who pushed the change cannot approve it.

`approval` is `ledger` or `sealed` here, and [`sealed` counts signed approvals alone](/plywood/guides/approve-a-wave/#signed-approvals). `approval_rules` and `promotion` go with updates after the merge, and plywood refuses them beside `apply.when: pull-request`.

The pull request takes its locks when it updates, and lets go of them when it merges or closes. `locks.when: preview` takes them from its first preview.

## The five jobs

| Job | Code it runs | Forge token | Cloud identity |
|---|---|---|---|
| `apply-check` | the target branch's | writes | none |
| `apply-plan` | the pull request's | reads, for the checkout, and is dropped before the program starts | preview |
| `apply-gate` | the target branch's | writes | none |
| `apply` | the pull request's | reads, for the checkout, and is dropped before the program starts | up |
| `apply-record` | the target branch's | writes | none |

GitLab puts the member's name in front of each, as in `shop-apply-plan`. There `apply-plan` starts a manual job in the merge request's own pipeline. That job is `apply-plan-run` and makes the preview. [Add plywood to a repo](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) has the token it needs.

`apply-plan` previews the approved commit. `apply-gate` settles that preview's gate and passes on the digest it approved. `apply` starts once the gate has passed. It previews again, and the update runs when the digest is the same. A preview that moved is refused, and the job exits 4. `apply-record` writes the run to the ledger and posts the result. Under [`apply.merge: auto`](/plywood/guides/merge-after-the-update/) it also merges.

A `runner` for each stage puts `apply-plan` on the preview's runner and `apply` on the update's. The other three run on the default runner.

Make the preview's status the required one on the target branch. `npx plywood config check` prints its name, such as `plywood/preview/shop`. The five jobs run in a workflow of the default branch, so a branch rule that requires a check named `apply` has none to find on the pull request. Name the status there in its place, or `chant/ref-gate` when `plywood.yml` has `evidence`. `plywood forge check` reads the rule on the forge and names the branch when it still requires `apply`.

## The preview identity

`apply-plan` takes the role under `identity.preview`. On GitHub and Forgejo it runs in a workflow of the default branch, so the role's trust has to accept that branch as well as pull requests. `npx plywood config identities` lists the two subjects. A program that reads something at preview time needs the permission for it on the preview role.

## Run the update on a machine

With [`apply.runtime`](/plywood/reference/config/) the update runs on a machine in your own account:

```yaml
apply:
  when: pull-request
  runtime: { on: fly, profile: prod }
```

`apply` then runs the target branch's code. It starts the machine with the gate's decision and waits for it. The machine checks the recorded decision, the head and the approvals on the ledger, before it has the up identity. `apply-gate` has to be able to push `chant/lifecycle` for that. Then the approved commit is previewed with the machine's own identity. The stacks update if the digest is still the approved one. The forge's jobs hold the preview identity alone.

All the stacks update on one machine with one up identity, so `profile` is one name. The project sits at the root of its repository. A new attempt starts from the whole preview.

The clone uses a token that reads. On GitHub the job passes its own, held to `contents: read`. For a private repository on GitLab or Forgejo, save a read-only token as the secret `CHANT_GIT_READ_TOKEN` and list it under `apply.runtime.secrets`, beside the secret that starts the machine. On `aws`, store it with the build's other secrets, under `secrets` in the profile.

## Run it by hand

`npx plywood up --pr <n>` does the work of the five jobs in one process, with the credentials of your shell. It runs the pull request's program with them, so use it for a pull request you have read.
