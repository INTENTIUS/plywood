---
title: 'The control repo'
description: 'One home for the approvers and pins of many repositories.'
---

A control repo is an ordinary repository that sets the approvers and the engine pins for many repositories. Each repository names it in `plywood.yml`:

```yaml
control: github.com/acme/infra-control
```

The control repo keeps one entry per repository, and one for the defaults, as records on its ledger. An entry holds `plywood.yml` keys, such as `gate`, `approval_rules`, `pulumi`, `policy`, `drift` or `runner`. It takes every key but `control`, since each repository names its own control repo. An entry's key replaces that whole key in the repository's `plywood.yml`. Each entry is checked as a `plywood.yml` of its own. A reviewed `control.yml` on the control repo's default branch carries the changes, and its pipeline writes them with `plywood control import control.yml`.

`plywood control reconcile --apply` then opens a pull request on each repository whose `plywood.yml` differs from its entry. Nothing writes a repository's default branch.

After a release is promoted into the first environment, the promote workflow `plywood ci` writes tells the control repo how it ended: `applied`, `partial`, `unchanged`, `waiting` or `failed`. With [`apply: { when: merge }`](/plywood/guides/deliver-by-release/) the waves workflow sends it once the merge's last wave has run. The control repo records each one and runs the repositories that depend on it when a stack applied. `plywood control init` writes the control repo's workflow for that. `plywood control dispatch` sends the same from a job of your own.
