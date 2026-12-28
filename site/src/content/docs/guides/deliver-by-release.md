---
title: 'Deliver every environment from a release'
description: 'The default with promotion: a merge cuts a release, and plywood promote updates each environment from it.'
---

plywood delivers by release. A merge cuts one, and `plywood promote` carries it into each environment in turn. `apply.when` picks this workflow or one of two others:

| `apply.when` | The merge | The stacks update |
|---|---|---|
| `release`, the default with `promotion` | records the preview and cuts a release | when `plywood promote` carries the release into each environment, the first one included |
| `merge`, the default without `promotion` | updates the first environment of `promotion`, or every stack when the file has no `promotion` | in the merge's waves; `plywood promote` updates the later environments |
| `pull-request` | records the update | on `/plywood up`, before the merge |

## Set it up

```yaml
stacks:
  shop/dev: { dir: infra }
  shop/prod: { dir: infra, gate: always }
promotion: [dev, prod]
apply: { when: release }
```

In a new repository `plywood init` writes both keys, with the environments in the order it reads from the stacks' names. Check that order before you commit. A release moves through two environments or more, so `init` keeps updates on merge where it finds a single one. It does the same for a stack name it cannot place in the order. It says why each time. List the environments under `promotion` and run `init` again to deliver by release with such a name.

After you change either key in a repository that has plywood, run `plywood init` and then `plywood ci`. Commit the files it writes:

| File | Holds |
|---|---|
| `plywood-promote.yml` | chant's promote workflow, with a job for each environment |
| `plywood-release.yml` | the job that cuts a version on merge |

On GitLab both names end in `.gitlab-ci.yml`, and your `.gitlab-ci.yml` [includes them](/plywood/guides/add-to-a-repo/#the-root-file-on-gitlab).

The pull request jobs preview the first environment's stacks. Each promote previews the stacks of its own environment.

## Cut the release

The cut job runs on each push to the default branch. It waits for the merge commit's checks and then cuts the next version. The `release` key sets the label:

```yaml
promotion: [dev, prod]
release:
  label: auto      # the next version, or a label of your own
  first: 1.0.0     # the first release's version; 0.1.0 when absent
```

With `release: { cut: false }` plywood writes no cut job, and a person cuts with `plywood release cut auto --yes`.

## Carry it into each environment

```sh
npx plywood promote --to dev --release 1.0.0
npx plywood promote --to prod --release 1.0.0
```

The promote workflow runs the same command on the forge: start it with the stage and the label. It previews that environment's stacks again and updates them in the order of `waves`. A release enters an environment after it has updated the one before.

The waves run on the commit the release was cut from. The workflow checks it out for you. When your checkout is on a later commit, add `--checkout-release`: the promote moves to the release's commit for the waves and puts your checkout back afterwards.

A promote that needs an approval exits 3 and prints the approve line. Someone else runs that line, and you run the same command again. The environment's own gate asks first, then each wave whose gate asks:

```sh
npx plywood approve prod --plan jcs1-sha256:42b8d035...
npx plywood approve plywood-prod-wave-1 --plan jcs1-sha256:245a82b7...
```

An environment with `gate: never` takes a release straight away. Its waves then wait where a stack in them sets a `gate` of its own:

```yaml
promotion: [dev, prod]
environments:
  dev: { gate: never }
  prod: {}
```

With `approval_rules`, set `approval` to `ledger` or `sealed`. A promote runs apart from the pull request, so its approvals are the ones on the ledger.

## Choose the reach of an approval

`promote.approval` sets the plans that one approval covers. The default is `per-wave`, and you can set `pull-request` or `promotion`:

| `promote.approval` | One approval covers | It is given at |
|---|---|---|
| `per-wave` | the plan of one wave | the wave's gate, `plywood-<env>-wave-<k>` |
| `pull-request` | the plans the pull request showed | the pull request's `up` gate |
| `promotion` | the release, the environment and the plans of all its waves | the environment's gate, once, before the first wave |

```yaml
promotion: [dev, prod]
apply: { when: release }
promote: { approval: promotion }
```

A stack may change between the approval and the update. The promote records the digest of each wave's plan and compares it with the approved one. When they differ it names both digests and exits 4, with those stacks as they were. Read the new plan and approve it with the line the promote prints. Then run the promote again. A wave with no approval yet waits with exit 3.

| Exit code | The promote |
|---|---|
| 0 | updated the environment, or had nothing to update |
| 1 | failed, or the release has yet to update the environment before |
| 3 | waits for an approval |
| 4 | found a plan that moved since its approval, and names both digests |

`promotion` previews every wave before the first one updates. Where a wave reads an output that an earlier wave changes, take `per-wave`.

## Move an existing repository to releases

A repository that sets `promotion` and leaves `apply.when` out moves to releases the next time `plywood ci` writes its workflows. `plywood ci` and `plywood config check` say so first. `plywood ci --check` exits 1 while the committed workflows differ:

```text
delivery changes from merge to release: the committed workflows update dev on merge, and plywood.yml now updates each environment from a release
```

Set this key and run `plywood ci` to keep updates on merge:

```yaml
apply: { when: merge }
```

To move:

1. Let the merge's running waves finish.
2. Run `plywood init` and then `plywood ci`, and commit the changes. plywood removes the first environment's merge workflow and the stage spec beside it.
3. With `approval_rules`, set `approval` to `ledger` or `sealed`.
4. Merge, and the cut job runs.
5. Run `plywood promote --to <first environment>` with that release, and then promote it into each environment after it.

A repository with no `promotion` keeps its updates on merge. It moves once you list two environments or more under `promotion`.

## Go back

`plywood rollback <env> --release <name>` [returns an environment to an earlier release](/plywood/guides/roll-back-a-stack/).
