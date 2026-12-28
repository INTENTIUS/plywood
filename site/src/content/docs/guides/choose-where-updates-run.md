---
title: 'Choose where updates run'
description: 'Run each update on the forge''s runner, or on a machine in your own account with its own cloud identity.'
needs: [chant#5706]
draft: true
---

By default an update runs on the forge's runner, in a job that trades its OIDC token for the up identity. With `apply.runtime` that job starts a machine in your own account and waits for it. The machine holds the up identity, and the forge's jobs hold the preview identity alone.

```yaml
apply:
  runtime: { on: fly, profile: prod }
```

| `on` | The update runs in | The cloud trusts | Set it up |
|---|---|---|---|
| none | a job on the forge's runner | the job's OIDC token | [Add plywood to a repo](/plywood/guides/add-to-a-repo/) |
| `fly` | a Fly Machine | the machine's token | [Update on a Fly Machine](/plywood/guides/update-on-a-fly-machine/) |
| `aws` | an AWS CodeBuild build | the project's service role | [Update in AWS CodeBuild](/plywood/guides/update-in-aws-codebuild/) |
| `k8s` | a Kubernetes Job | the Job's service account | [Update in Kubernetes](/plywood/guides/update-in-kubernetes/) |

`profile` names the runtime's profile in `chant.config.ts`. Leave it out to use the lexicon's default profile.

## Some stacks on a machine

`stacks` lists the stacks the runtime covers. Here production updates on a Fly Machine, and every other stack updates on the forge's runner:

```yaml
apply:
  runtime:
    on: fly
    stacks: ["*/prod"]
    profile: prod
```

Each entry is a stack name or a glob. The machine updates the covered stacks. The job of any other stack takes its up role from `identity`, as it does with no runtime. Give production an up role of its own under `identity.stacks`, so the role on the runner reaches the other stacks alone.

A wave updates in one place. By default each environment is a wave, so `*/prod` covers a whole one. `plywood config check` refuses a wave that holds stacks of both kinds, and names the wave and the stacks. Put them in waves of their own under `waves`. It also refuses an entry that matches no stack.

`stacks` works for updates after the merge and for `plywood promote`. An environment with no covered stack promotes in one job on the forge's runner.

## Delivery modes

| Delivery | Updates run on |
|---|---|
| `merge`, with or without `promotion` | the forge's runner, or a runtime |
| `release`, the default with `promotion` | the forge's runner, or a runtime |
| `pull-request` | the forge's runner, or a runtime |

A runtime holds for every environment, unless `stacks` names the ones it covers. Under `promotion`, `plywood promote` starts a machine for each part of the environment's update. `npx plywood config identities --env prod` prints the machines of an environment named `prod`.

A release carries the update it was cut with. One that was cut before `apply.runtime` was set promotes on the forge's runner. Cut a new release to promote it on a machine.

## One wave

Each wave has a job that decides and a job that starts the machine.

1. The deciding job previews the wave with the preview identity and settles its gate.
2. The next job starts the machine and sends it the decision. On `aws` it can take the role that starts a build; on `fly` and `k8s` it logs in to no cloud.
3. The machine checks out the same commit and previews again. It updates each stack whose preview matches the decision. A preview that moved is refused, and the job exits 4.
4. The machine records the run on the ledger. The job shows the machine's output and exits with the update's own code.

Under `promotion` these jobs are in the promote workflow, and a last job finishes the promote.

Approvals and locks work as they do on the forge's runner.

## An update before the merge

With `apply.when: pull-request`, a `/plywood up` comment starts [five jobs](/plywood/guides/update-before-merge/).

1. `apply-check` asks the forge the conditions under `apply.requires`.
2. `apply-plan` previews the pull request with the preview role.
3. `apply-gate` settles the gate on that preview.
4. `apply` runs the target branch's code. It starts one machine for every stack, and the machine updates when its own preview matches the decision.
5. `apply-record` writes the run to the ledger and posts the result.

| Setting | With an update before the merge |
|---|---|
| `apply.runtime.profile` | one name. `plywood config check` refuses a map |
| `apply.runtime.stacks` | left out, since one job updates every stack. `plywood config check` refuses it |
| up role | one for all the stacks |
| the project | at the root of its repository |
| the machine's git token | one that reads, `CHANT_GIT_READ_TOKEN` |
| `forge_environments` | the jobs run outside them, so keep the start secret as a secret of the repository, and protected on GitLab |

The machine runs a commit that is still open for review, so it gets a git token that reads. GitHub supplies it. For a private repository on GitLab or Forgejo, list `CHANT_GIT_READ_TOKEN` under `apply.runtime.secrets`. `plywood config check` refuses the name of a token that writes there.

A new attempt starts from the whole preview.

## Protection rules

`environments.<name>.forge_environment` and `forge_environments` put the jobs of an update in an environment of the forge. A protection rule on that environment asks at each job that decides and at each job that applies. A promote of one wave asks three times. The job that opens the promote asks first, and the wave's deciding and applying jobs ask after it. To be asked once, take the approval in plywood with `gate`. Then leave the reviewers off the forge's environment.

## Several up identities

A machine holds the identity of its profile. Where `identity.stacks` gives stacks different up identities, give each a profile:

```yaml
apply:
  runtime:
    on: fly
    profile:
      shop/dev: dev
      "*": prod
```

Each key is a stack glob, and the first one that matches a stack wins. The stacks of a wave that share a profile update in one job group. `plywood config check` names the stacks when one profile would update two identities.

## Variables

`env` and `pass` in `plywood.yml` set variables on the forge's jobs. Put each variable the update needs in the profile's `env` too, so the machine's preview matches the decided one.

The machine installs the project's npm packages itself. Hooks around the update run on the machine, so their tools belong in its image.

## The start access

Whoever can start a machine can use its identity, so the start access is as powerful as the up role. Keep the app or project for these updates alone, and do the same with the namespace. Keep the start secret in the protected environment that `forge_environments` names.

| Key | Meaning |
|---|---|
| `apply.runtime.secrets` | the secrets that start a machine, by name. The default is `FLY_API_TOKEN` on `fly` |
| `apply.runtime.role` | on `aws`, the role that starts a build, by its ARN |

The jobs that start a machine are the only ones that get them. A name under `secrets` stays out of `pass`, and `plywood config check` refuses one that is in both.

## The cloud's trust

`npx plywood config identities` prints the subject of each machine and the trust to set in the cloud. A stack that `stacks` leaves on the runner gets the trust of its forge job. Remove the forge's update job from a covered stack's up role once the machine is in the trust.

`apply.runtime.issuer` names the issuer of the machine's token on `fly` and `k8s`. With it set, `npx plywood forge check` compares each cloud's trust with the machines. A subject with a placeholder left in it shows as not checked, and `--require-clouds` fails on it.

## A lost machine

A machine can stop in the middle of an update. The job then fails with `machine-lost`, and the stacks that depend on it are blocked. Part of the update may have happened. Look at the stack before you run the job again. `plywood drift` compares it with its program.

Cancelling the job stops the machine.
