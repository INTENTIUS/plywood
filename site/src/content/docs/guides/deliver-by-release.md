---
title: 'Deliver every environment from a release'
description: 'Set apply.when to release: a merge cuts a release, and plywood promote updates each environment from it.'
---

`apply.when` says when a change reaches its stacks:

| `apply.when` | The merge | The stacks update |
|---|---|---|
| `merge`, the default | updates the first environment of `promotion`, or every stack when the file has no `promotion` | in the merge's waves; `plywood promote` updates the later environments |
| `pull-request` | records the update | on `/plywood up`, before the merge |
| `release` | records the preview and cuts a release | when `plywood promote` carries the release into each environment, the first one included |

## Turn it on

```yaml
stacks:
  shop/dev: { dir: infra }
  shop/prod: { dir: infra, gate: always }
promotion: [dev, prod]
apply: { when: release }
```

`release` needs `promotion`, the list of environments in order. Run `plywood init` in a new repository and `plywood ci` in one that has plywood. Commit the files it writes:

| File | Holds |
|---|---|
| `plywood-promote.yml` | chant's promote workflow, with a job for each environment |
| `plywood-release.yml` | the job that cuts a version on merge |

On GitLab both names end in `.gitlab-ci.yml`, and your `.gitlab-ci.yml` includes them.

The pull request jobs stay as they are.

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

The promote workflow runs the same command on the forge: start it with the stage and the label. Each promote previews that environment's stacks again and updates them in the order of `waves`. A release enters an environment after it has updated the one before.

A promote that needs an approval exits 3 and prints the approve line. Someone else runs that line, and you run the promote again. The environment's own gate asks first, then each wave whose gate asks:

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

`promote.approval` sets the plans that one approval covers:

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

A stack may change between the approval and the update. With the key set, the promote compares the new plan with the approved one and exits 4 when they differ, with those stacks as they were. Read the new plan and approve it with the line the promote prints. Then run the promote again. With the key absent, each wave waits at its own gate with exit 3. A wave whose plan moved waits there again.

| Exit code | The promote |
|---|---|
| 0 | updated the environment, or had nothing to update |
| 1 | failed, or the release has yet to update the environment before |
| 3 | waits for an approval |
| 4 | found a plan that moved since its approval |

`promotion` previews every wave before the first one updates. Where a wave reads an output that an earlier wave changes, take `per-wave`.

## Move an existing repository to releases

1. Let the merge's running waves finish.
2. Set `apply: { when: release }`, run `plywood ci`, and commit the changes. plywood removes the first environment's merge workflow and the stage spec beside it.
3. Merge, and the cut job runs.
4. Run `plywood promote --to <first environment>` with that release, and then promote it into each environment after it.

Setting `apply: { when: merge }` and running `plywood ci` changes it back.

## Go back

`plywood rollback <env> --release <name>` [returns an environment to an earlier release](/plywood/guides/roll-back-a-stack/).
