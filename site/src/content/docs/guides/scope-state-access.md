---
title: 'Scope state and cloud access'
description: 'Preview and update run as different identities, and on Pulumi Cloud they use different tokens.'
---

plywood switches on chant's [cloud identities](https://intentius.io/chant/guide/security-cloud-identities/).

```yaml
identity:
  preview: { aws: arn:aws:iam::111111111111:role/pulumi-preview }
  up: { aws: arn:aws:iam::111111111111:role/pulumi-up }
  stacks:
    "shop/prod-*":
      preview: { aws: arn:aws:iam::222222222222:role/pulumi-preview }
      up: { aws: arn:aws:iam::222222222222:role/pulumi-up }
```

The OIDC trade happens before the pull request's code is checked out, and later steps never see the token variables. plywood refuses one identity for both stages. A stack glob takes the first rule that matches it, then the every-stack pair. `plywood config identities` prints the identity each stack takes.

On Pulumi Cloud, give each stage its own token. Each job then trades its OIDC token for its own access token:

```yaml
pulumi_cloud:
  org: acme
identity:
  preview: { pulumi: team:ci-preview }
  up: { pulumi: team:ci-up }
```

The job that runs a pull request's program never holds the token that updates. Stock Pulumi opens a stack's ESC environments with the job's token.

## Keep environments apart

`plywood config check` warns when two environments share access, and passes. It reads the checkout alone.

| Warning on | Shared access | Change |
|---|---|---|
| `identity` | stacks of two environments take one preview or up identity, which then reaches the state of each | a rule per environment in `identity.stacks` |
| `runners` | one self-hosted runner can take a pull request's preview and an update | labels on `runners.up` that no preview job uses |
| `stacks.<stack>` | the stack reads the outputs of a stack in another environment, through a StackReference in its checked-in `stack-export.json` or an entry in `waves.after` | a stack of its own environment to read from |

A stack's environment is its stage in `promotion`. Without `promotion` it is the one the stack's name ends in, such as `prod` in `shop/prod`.
