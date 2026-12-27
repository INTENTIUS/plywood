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

The update job runs the pull request's preview from its head in one job, under the pull request's gate. Before it runs, it asks the forge four checks:

| Check | Passes when |
|---|---|
| `approved` | the head has an approval |
| `mergeable` | the forge says the pull request merges as it stands |
| `undiverged` | the head contains the target branch's tip |
| `checks` | every check passed |

`apply.requires` lists fewer of them. Merge once the update is done; nothing updates again on merge.

The pull request takes its locks when it updates, and lets go of them when it merges or closes. `locks.when: preview` takes them from its first preview.
