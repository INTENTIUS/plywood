---
title: 'Approvals runbook'
description: 'The people who approve each stack, and the reasons an approval stops counting.'
---

plywood switches on chant's [approval rules](https://intentius.io/chant/guide/approval-rules/).

## Who may approve

`.chant/trust.json` maps roles to people, and `plywood.yml` maps stacks to roles:

```yaml
approval: sealed
approval_rules:
  "shop/prod-*": { roles: [platform], count: 2 }
  "*": { roles: [developers] }
```

Both files are read at base. A rule that names a role counts only proven approvals. Pair it with `approval: sealed` for signed approvals or `approval: pr-review` for the forge's reviews. With `approval_rules` and no `approval` key, plywood uses `pr-review`, so the merged pull request's reviews prove its reviewers even in a repository whose signers file names nobody. The rules judge updates after the merge, so they go with `apply.when: release` or `merge`. `roles` takes a list, any of which counts. The author of a pull request does not count toward its own quorum, unless the rule sets `not_author: false`.

## Leave out everyone behind the change

```yaml
approval: pr-review
approval_rules:
  "*": { count: 1 }
approvals:
  involved:
    agents: [acme-bot]
    exclude: true
```

`approvals.involved` widens who counts as the author. The people behind a change are the pull request's author and each login a `Requested-by:` line in a commit message names. The accounts in `agents`, which an agent acts as, count too. With `exclude: true`, an approval by any of them counts toward no rule. Without it, they are left out of the rules that leave out the author. A person who asked an agent for a change can then no longer approve it alone.

plywood reads the list at base. Run `plywood init` after you change it.

## An approval that no longer counts

| Cause | Next step |
|---|---|
| the preview changed after the approval | approve the new digest |
| a wave already updated under that approval | approve again |
| fewer approvers than the rule asks | ask another approver |
| the key is missing from `.chant/allowed_signers` at base | add it in a reviewed pull request |
