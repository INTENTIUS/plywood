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

## Set the trust

The preview and the update present different OIDC tokens. Each up identity's policy accepts the update's token alone:

1. Run `npx plywood config identities`. It prints a policy for each identity, with placeholders for the values it cannot read.
2. Set each one in the cloud. The review stacks' up identity has a policy of its own.
3. On GitHub, create the environments `plywood-apply` and, with `ephemeral`, `plywood-review`. Limit the deployment branches of each to the default branch.
4. Say that the trust is in place:

```yaml
identity:
  up_trust: separate
```

5. Run `npx plywood forge check`. It compares each cloud's policy with the printed one, and fails without `up_trust`.

The policy for GitHub names the repository as `<owner>/<name>`. For a repository created after 15 July 2026, GitHub puts numeric ids in the subject by default. The same holds after a rename or a transfer. `gh api repos/<owner>/<repo>/actions/oidc/customization/sub --jq .sub_claim_prefix` prints the form yours uses. Put that form in the policy.

With `apply.runtime` a machine holds the up identity, and the policy trusts the machine. [Choose where updates run](/plywood/guides/choose-where-updates-run/) compares the runtimes.

A repository without the key sees the policies again from `init`, `ci`, `upgrade` and `config check`. [Threat model](/plywood/reference/threat-model/#the-up-identity) has the claims per forge.

## Upgrade an existing repository

A pipeline from an earlier plywood presents the older token for its updates. Change the pipeline and the policies together, because an update cannot log in between the two:

1. Run `npx plywood upgrade`. It writes the pipeline and prints each policy.
2. Open the pull request with the new pipeline. Its preview works before you change a policy.
3. Add the GitHub environments of the list above.
4. Wait for running updates to finish. Then set the new policies and merge the pull request.
5. Add `up_trust: separate` in a second pull request.
6. On GitLab, give [`CHANT_FORGE_TOKEN`](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) the `api` scope. [Scope each CI/CD variable](/plywood/guides/add-to-a-repo/#scope-the-variables-on-gitlab) to its environment before you merge, and rebase the open merge requests afterwards.

A project at the root of its repository posts its status as `plywood/preview/<project>`. `npx plywood config check` prints the exact name for your branch rule.

## Keep environments apart

`plywood config check` warns when two environments share access, and passes. It reads the checkout alone.

| Warning on | Shared access | Change |
|---|---|---|
| `identity` | stacks of two environments take one preview or up identity, which then reaches the state of each | a rule per environment in `identity.stacks` |
| `runner` | one self-hosted runner can take a pull request's preview and an update | labels on `runner.up` that no preview job uses |
| `stacks.<stack>` | the stack reads the outputs of a stack in another environment, through a StackReference in its checked-in `stack-export.json` or an entry in `waves.after` | a stack of its own environment to read from |

A stack's environment is its stage in `promotion`. Without `promotion` it is the one the stack's name ends in, such as `prod` in `shop/prod`.
