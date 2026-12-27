---
title: 'A stack per pull request'
description: 'Each open pull request gets its own stack from a template stack''s config, destroyed and removed when it closes.'
---

plywood switches on chant's [pull request environments](https://intentius.io/chant/guide/pr-environments/) with Pulumi review stacks.

```yaml
ephemeral:
  template: shop/dev
  name: pr-{number}
  ttl: 24h
```

An opened pull request gets its own stack, `shop/pr-42`, made from the template's config. Each push previews it, and its update waits for an approval of that preview on that commit:

```sh
npx plywood approve ephemeral --pr 42 --plan <digest>
```

The digest covers the head commit and the preview together, so the next push needs an approval of its own. Run the pull request's `env-check` job again once you approve, and `env-up` follows it. A preview with no changes needs no approval and starts no update.

`plywood approve review` is the earlier name of this command, and still works.

plywood runs `pulumi destroy --yes` and `pulumi stack rm --yes` on the review stack once the pull request closes. A stack whose last update is older than `ttl` goes the same way. `name` is `pr-{number}` or `pr-{number}-<suffix>`, and only stacks named so are ever destroyed. Each review stack made and removed is a row in `plywood audit review-stacks`.

Pulumi Cloud shows review stacks in its console like any other stack.

## Credentials

| Job | Runs | Cloud identity | GitHub permissions |
|---|---|---|---|
| `env-plan` | the pull request's code | preview | `contents: read`, `id-token: write` |
| `env-check` | the target branch's commit | none | `contents: read` |
| `env-up` | the pull request's code, once `env-check` found the approval | up | `contents: read`, `id-token: write` |
| `env-post` | the target branch's commit | none | `contents: write`, `pull-requests: write`, `statuses: write` |
| `env-down`, `env-sweep` | the base branch | up | those of `env-post`, and `id-token: write` |

On GitLab a job named `env-record` keeps the update's record, with the credentials of `env-post`. A rule that names the review stacks gives the jobs their two identities. Without one they log in to no cloud:

```yaml
identity:
  preview: { aws: arn:aws:iam::111111111111:role/pulumi-preview }
  up: { aws: arn:aws:iam::111111111111:role/pulumi-up }
  stacks:
    "**":
      environments: ["pr-*"]
      preview: { aws: arn:aws:iam::222222222222:role/review-preview }
      up: { aws: arn:aws:iam::222222222222:role/review-up }
```

Give the preview identity read access to the review stacks' state. `plywood config identities` prints the trust each role needs.

`env-up` runs the pull request's code with the up identity, after a person approved that commit. On a branch of the same repository, the pull request's own workflow file is the one that runs, so protect the workflow files with a required review. Give the up identity only the reach a review stack needs, such as an account set aside for previews.

`ephemeral.identity: apply` gives the review stack one job, `env-up`. It previews and updates with the up identity from its first step, and an approval names the preview's digest alone. That fits an emulator, or an account set aside for previews.
