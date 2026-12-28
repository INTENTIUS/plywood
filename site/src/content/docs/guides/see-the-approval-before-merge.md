---
title: 'See the approval before merge'
description: 'plywood/approval on the pull request says whether its approval covers every wave.'
---

With `apply: { when: merge, approval: pull-request }`, or `approval: pr-review`, an approval given on the pull request reaches the waves its merge runs. The `plywood/approval` status on the pull request shows how far it reaches. By default each wave asks at its own gate after the merge, and the status is `success`.

Under `apply.approval: pull-request`, `approval_rules` and `approvals.involved.exclude` judge the pull request's approvals, so `count: 2` takes two people's approvals of its plans. Set `approval: ledger` beside the rules. Each wave asks for `sealed` or `pr-review` at its own gate. Both go with `apply.approval: per-wave`. plywood refuses them beside `pull-request`.

It is `pending` while some wave's plans at the head have no approval of the pull request's preview covering them. Once one approval covers them all it is `success` and names the approver. A branch rule that requires the status keeps the merge closed while it is `pending`.

`plywood ci` writes the plans workflow that posts it (on GitLab, the `record-plans`, `record-plans-write` and `approval-status` jobs). On each push `record-plans` plans the head with a token that reads, logged in with the preview identity when `plywood.yml` sets `identity`. `record-plans-write` then checks out the base commit and records those plans. The status is read again on each push and review.

An approval on the ledger starts no run on the forge, so `plywood approve up` posts the status again itself on the open pull requests into the target branch:

```sh
npx plywood approve up --plan jcs1-sha256:71d2... --forge github --branch main
```

`--forge` falls back to `forge` in `plywood.yml`, then to the CI job's forge. `--branch` falls back to the job's target branch. Posting needs a forge token in the shell. When plywood cannot tell the forge or the branch, or the post fails, the approval still stands: plywood prints the `plywood run wave ... --approval-status --open` line to post it by hand, and the status moves at the next push or review anyway.

An approval of another digest leaves the status `pending`. So does a push after the approval that changes a wave's plans.
