---
title: 'Waves and approvals'
description: 'The way stacks form waves, and the digest each gate binds.'
---

`plywood.yml` lists waves in order. The first is the canary. Stacks update in waves wherever the update runs, through chant's [gated waves](https://intentius.io/chant/guide/op-waves/).

## From a release

By default a merge cuts a release, and `plywood promote` runs the waves of each environment from it:

1. The environment's gate asks for an approval of the release's digest, unless its `gate` is `never`.
2. The promote takes the waves in order and previews the release's program in each.
3. A wave whose gate asks waits at `plywood-<env>-wave-<k>` for an approval of that preview's digest.
4. The approved wave updates, and the next one starts. A wave whose preview moved since its approval stops the promote with exit 4, which names both digests.

The approval on the pull request covers the preview its note shows. A promote asks at its own gates, and [`promote.approval`](/plywood/guides/deliver-by-release/#choose-the-reach-of-an-approval) sets how far one approval reaches.

## On merge

With `apply: { when: merge }`, or with no `promotion`, the merge runs the waves. `plywood ci` writes them to `.chant/op-waves/pulumi-up.spec.json`, which the update jobs read at base:

1. Each wave previews its stacks against the merged program.
2. The gate compares that preview's digest with the approved one.
3. A match updates the wave, and the approval is spent.
4. A mismatch refuses the wave and names both digests.

With `approvals.preview` in the spec, a merged wave also compares its fresh digest with the one `plywood run wave --record-plans` recorded for the pull request that produced the merge commit. The comparison runs under every gate policy, so a change that `gate: on-destructive` would let through unasked is checked too. A match goes on under the wave's gate as before. A different digest refuses the wave with exit 4 and applies nothing, and so does a merge with no pull request or a wave whose plans were never recorded. The wave job asks the forge for the merged pull request, so it needs a token that can read pull requests. On GitHub that is `pull-requests: read`. Forgejo's job token has it. GitLab needs a `CHANT_FORGE_TOKEN` CI/CD variable holding a project access token with `read_api`. A person who has read the new plans can approve their digest, and the wave then applies them.

`plywood init` sets `approvals.preview` and gives each wave job the token it needs, and a repository that sets `preview: false` in `plywood.yml` leaves the comparison out of its waves spec.

After each wave a job of its own posts the `plywood/up` status on the merged commit. The status passes once the last wave has updated. It fails when a stack failed. The job runs at the default branch's commit and holds `statuses: write` and no cloud identity. On GitLab it posts with `CHANT_FORGE_TOKEN`, which then needs the `api` scope. A pipeline whose token lacks it goes on without the status.

A wave whose gate asks waits for an approval of its own plan, and its job prints the `plywood approve wave-<k>` line for the digest. `gate` decides which waves ask at all.

With `apply: { when: merge, approval: pull-request }` the pull request's approval carries over to each wave whose plans it covers, and any other wave waits at its own gate. A failed stack holds only the stacks that depend on it, through chant's [failed member blocks](https://intentius.io/chant/guide/failed-member-blocks/).
