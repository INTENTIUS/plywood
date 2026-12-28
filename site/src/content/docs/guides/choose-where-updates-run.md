---
title: 'Choose where updates run'
description: 'Run each update on the forge''s runner, or on a machine in your own account with its own cloud identity.'
---

An update runs on the forge's runner by default, in a job that trades its OIDC token for the up identity. With `apply.runtime` that job starts a machine in your own account and waits for it. The machine holds the up identity, and the forge's jobs hold the preview identity. chant's [Choosing Where an Apply Runs](https://intentius.io/chant/reference/security-apply-locations/) lists the threats each place stops and leaves open.

| Updates run on | Up identity stays off the forge's runner | A stolen start credential | Clean machine each run | The cloud's trust can name | In your account | First output, measured |
|---|---|---|---|---|---|---|
| Forge hosted runner | no, the job takes it | there is none; the job itself holds the up identity | yes, by the forge | the environment on GitHub, the stage on GitLab and Forgejo | no | no machine to start |
| Self-hosted runner | no, the job takes it on your host | there is none; the job itself holds the up identity | with runners registered for one job each | as above | yes | no machine to start |
| Fly Machine | yes | can run any image and command in the app, as every role the app's machines can take, and read a machine's configuration | yes, with a new disk | the repository, the operation and the job, through the machine's name | in your Fly organization | 56 to 64 seconds |
| AWS CodeBuild | yes | can run any command as the project's service role. It can be a role the job takes with its OIDC token, so no secret is stored | yes, a new container | the project | yes | 45 to 71 seconds |
| Kubernetes Job | yes | can run any image and command in the namespace, with any of its service accounts and Secrets | yes, a new pod | the namespace and the service account | in your cluster | not measured |

On every runtime, the credential that starts a machine can run any command with the machine's identity. Guard it as you guard the up role. [The start access](#the-start-access) says which jobs hold it.

After an approval, an [update before the merge](#an-update-before-the-merge) runs the pull request's program with the up identity in every row. A runtime moves that program to the machine.

## Set it up

```yaml
apply:
  runtime: { on: fly, profile: prod }
```

| `on` | The update runs in | The cloud trusts | Set it up |
|---|---|---|---|
| none | a job on the forge's runner | the job's OIDC token | [Add plywood to a repo](/plywood/guides/add-to-a-repo/) |
| `fly` | a Fly Machine | the machine's token | [Update on a Fly Machine](/plywood/guides/update-on-a-fly-machine/) |
| `aws` | an AWS CodeBuild build | the project's service role | [Update in AWS CodeBuild](/plywood/guides/update-in-aws-codebuild/) |
| `k8s` | a Kubernetes Job | the Job's service account | [chant's Kubernetes runtime](https://intentius.io/chant/lexicons/k8s/op-runtime/) |

`profile` names the runtime's profile in `chant.config.ts`. Leave it out to use the lexicon's default profile.

A self-hosted runner needs no `apply.runtime`. Name its labels under [`runner.up`](/plywood/reference/config/).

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
3. The machine clones the repository and installs the npm packages, before it has the up identity.
4. It checks the decision against the ledger it fetched itself. A missing decision or approval exits 3. A decision that differs from the recorded one exits 4. The log gives the reason.
5. It takes the up identity and previews again. It updates each stack whose preview matches the decision. A preview that moved is refused, and the job exits 4.
6. The machine records the run on the ledger. The job shows the machine's output and exits with the update's own code.

A wave whose commit is not on the target branch installs twice: the target branch's packages for the check, then the commit's own.

Under `promotion` these jobs are in the promote workflow, and a last job finishes the promote.

Approvals and locks work as they do on the forge's runner.

### The reach of the check

The machine makes this check for an update after the merge and for one [before it](#an-update-before-the-merge). The target branch's chant runs it, before the machine has the up identity.

It runs when the machine gets chant's own script. Through that script, a stolen start credential cannot get an unapproved preview applied. It can run an approved update again while the preview still has the approved digest. Before a merge, the pull request's head also has to be the approved one. A holder can still send another script. That one skips the check and can run any command as the machine.

The check trusts the ledger. Anyone who can push `chant/lifecycle` can forge the deciding job's record there. Under `approval: ledger` they can forge the approval too. Promotes and decision points rest on the deciding job's record alone. So does an approval taken from the pull request. For an update before the merge, the gate job's record also stands for the policy and `apply.requires`.

The target branch needs the chant of this release or a later one. For a promote, the release's commit needs it. With an earlier chant the machine exits 125 and updates nothing.

The deciding job, or `apply-gate` before a merge, has to be able to push `chant/lifecycle`. It also has to keep its run record. `plywood config check` refuses `CHANT_NO_RECORD` under `env` or `pass` with `apply.runtime`. `plywood up --decide --no-record` is refused for a wave that updates on a machine.

## Start-up time

The clone and the install come before the first step of every run. The times at the top of this page come from one measurement of a small project on 28 December 2026, with chant `0.124.34`. In the waves of that run, the update itself was 30 seconds of the whole command:

| Runtime | Size | First output | Whole command |
|---|---|---|---|
| Fly Machine | 1 CPU, 2 GB | 56 and 57 seconds. Single operations took 59 and 64 | 88 to 92 seconds |
| AWS CodeBuild | small, in `us-east-2` | 45 and 71 seconds | 77 and 107 seconds |

[Update on a Fly Machine](/plywood/guides/update-on-a-fly-machine/#the-output) and [Update in AWS CodeBuild](/plywood/guides/update-in-aws-codebuild/#the-output) show the output.

## An update before the merge

With `apply.when: pull-request`, a `/plywood up` comment starts [five jobs](/plywood/guides/update-before-merge/).

1. `apply-check` asks the forge the conditions under `apply.requires`.
2. `apply-plan` previews the pull request with the preview role.
3. `apply-gate` settles the gate on that preview, and records the decision on `chant/lifecycle`.
4. `apply` runs the target branch's code. It starts one machine for every stack and sends it the decision.
5. The machine looks up that decision and its approvals on the ledger, as [a wave's machine does](#one-wave). It also compares the pull request's head with the approved one, and a head that moved exits 4.
6. With the check passed, it signs in as the up identity. The approved commit updates if its preview is still the approved one.
7. `apply-record` writes the run to the ledger and posts the result.

| Setting | With an update before the merge |
|---|---|
| `apply.runtime.profile` | one name. `plywood config check` refuses a map |
| `apply.runtime.stacks` | left out, since one job updates every stack. `plywood config check` refuses it |
| up role | one for all the stacks |
| the project | at the root of its repository |
| the machine's git token | one that reads, `CHANT_GIT_READ_TOKEN` |
| `forge_environments` | the jobs run outside them. `apply` is in `plywood-apply` on GitHub and GitLab, and [the start secret](#the-start-access) goes there |

The machine runs a commit that is still open for review, so it gets a git token that reads. GitHub supplies it. For a private repository on GitLab or Forgejo, list `CHANT_GIT_READ_TOKEN` under `apply.runtime.secrets`. `plywood config check` refuses the name of a token that writes there.

[The reach of the check](#the-reach-of-the-check) covers a stolen start credential and a forged record.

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

The machine installs the project's npm packages itself. An install script sees the profile's `env` and basic variables such as `PATH`. It also sees those that start with `NODE_` or `NPM_`. Put any other variable the install needs in the profile's `env`. A process or file an install leaves behind is still there when the machine takes the up identity.

Hooks around the update run on the machine, so their tools belong in its image.

## The start access

Keep the app or project for these updates alone, and do the same with the namespace.

| Key | Meaning |
|---|---|
| `apply.runtime.secrets` | the secrets that start a machine, by name. The default is `FLY_API_TOKEN` on `fly` |
| `apply.runtime.role` | on `aws`, the role that starts a build, by its ARN |

In the generated pipeline, only the job that starts the machine refers to them. Its place is after the gate, on the target branch's code. GitHub and GitLab hold the secret in that job's environment. A name under `secrets` stays out of `pass`, and `plywood config check` refuses one that is in both.

| Forge | Environment of the starting job | Keep the secret |
|---|---|---|
| GitHub | the wave's, from `forge_environments` or `environments.<name>.forge_environment`. Else `plywood-apply`, also for an update before the merge | as a secret of that environment. Limit its deployment branches to the default branch, and delete the repository's secret of the same name |
| GitLab | the same. A promote's job names `<environment>-apply` when its stage has a forge environment, and `plywood-apply` when it has none | as a protected, masked CI/CD variable, scoped to that environment |
| Forgejo | none, since Forgejo has no environment secrets | as a secret of the repository. Anyone who can push a branch with a workflow can read it, so limit push access to the people who may start an update |

`npx plywood ci` prints the scopes to set on GitLab.

GitLab gives a variable to every job in its environment. A generated job that starts no machine stops with exit 9 when the secret reaches it, and names the environment to scope it to. The deciding job runs in `plywood-forge`, so scope the variables it previews with there. Scheduled drift jobs stay out of the starting job's environment. Give the stacks on a machine and the stacks on the runner different environments under `forge_environments`.

A stolen start credential can run any command as the machine. Keep it in that one environment, and give it an expiry where the provider has one.

With `apply.runtime.role`, builds on `aws` start without a stored secret. On GitHub the job that takes the role is in the environment `plywood-apply`, or the one `forge_environments` names. The trust `config identities` prints asks for that environment.

## The cloud's trust

`npx plywood config identities` prints the subject of each machine and the trust to set in the cloud. A stack that `stacks` leaves on the runner gets the trust of its forge job. Remove the forge's update job from a covered stack's up role once the machine is in the trust.

`apply.runtime.issuer` names the issuer of the machine's token on `fly` and `k8s`. With it set, `npx plywood forge check` compares each cloud's trust with the machines. A subject with a placeholder left in it shows as not checked, and `--require-clouds` fails on it.

[Threat model](/plywood/reference/threat-model/) lists the secrets each job holds.

## A lost machine

A machine can stop in the middle of an update. The job then fails with `machine-lost`, and the stacks that depend on it are blocked. Part of the update may have happened. Look at the stack before you run the job again. `plywood drift` compares it with its program.

Cancelling the job stops the machine.
