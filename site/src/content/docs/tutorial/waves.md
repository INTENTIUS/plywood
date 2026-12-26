---
title: 'Promote the release'
description: 'The merge cuts a release, and plywood promote carries it into each environment.'
---

Merge the pull request. The `plywood release` workflow waits for the merge commit's checks and cuts the next release, `0.1.1`. A promote updates the stacks from it.

## Into dev

Start the promote from the clone, with the bench's settings in your shell:

```sh
git switch main && git pull --tags
npx plywood promote --to dev --release 0.1.1
```

The `plywood promote` workflow on Forgejo's Actions page runs the same command. It asks for the stage and the release.

Under `gate: always` the promote waits twice. Each time it exits 3 and prints the line to run. The environment's gate asks first, for the release's digest:

```text
Approve it with: plywood approve dev --plan jcs1-sha256:b526...
```

Approve it as `tutor` and run the same promote again. It previews `shop/dev` and waits at the wave's gate, for the digest of that preview:

```text
approve : plywood approve plywood-dev-wave-1 --plan jcs1-sha256:88c2...
```

Approve that one too. The third run updates the stack:

```text
wave 1 (dev) of plywood-dev: applied shop/dev
Promoted release 0.1.1 into dev through 1 wave(s) of plywood-dev
```

## On to production

Run the same steps for `staging`, `prod-eu` and `prod-us`. A promote into `prod-eu` before `staging` has the release is refused:

```text
release 0.1.1 has not applied in "staging"
```

Check the result on floci, from the same shell:

```sh
url=$(pulumi stack output eventsQueueUrl --stack prod-us)
aws sqs get-queue-attributes --queue-url "$url" --attribute-names MessageRetentionPeriod
```

An environment with several stacks updates them in waves, the canary first. [Waves and approvals](/plywood/concepts/waves-and-approvals/).
