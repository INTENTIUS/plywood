---
title: 'Add plywood to a repo'
description: 'plywood init finds each Pulumi.yaml and its stacks, writes plywood.yml and the waves spec, and renders the pipeline for your forge.'
prompt: setup
---

```sh
npm i -D @intentius/plywood
npx plywood init
```

`init` does five things:

1. Finds each `Pulumi.yaml` and lists its stacks from the `Pulumi.<stack>.yaml` files beside it.
2. Writes `plywood.yml` with only the settings it could not read from the repository. A `plywood.yml` already there is kept as it is.
3. Writes the environments to `promotion` in `plywood.yml`, first to last, in the order it reads from the stacks' names. Updates then come [from a release](/plywood/guides/deliver-by-release/) that each merge cuts.
4. Renders the pipeline for the forge your `origin` remote names: `.github/workflows/plywood.yml`, `.gitlab/plywood.yml` or `.forgejo/workflows/plywood.yml`, and the workflows that cut and promote a release beside it.
5. Prints the secrets and settings left for you to add.

A release moves through two environments or more. `init` keeps updates on merge where it finds a single one or a stack name it cannot place in the order, and it says why. It then writes one wave per environment to `.chant/op-waves/pulumi-up.spec.json`. The first wave is the canary. List the environments under `promotion` and run `init` again to settle a name it could not place.

It also writes `chant.workspace.json`, `chant.config.ts`, `plywood.component.ts`, `.chant/pipeline.ts` and `ops/pulumi-up.op.ts`, which chant reads. The last is the `pulumi-up` Op the waves run under; run by hand with `npx chant run pulumi-up`, it previews each stack in wave order. With `evidence` in `plywood.yml` it writes `.chant/trust.json` too ([Sign the checks](/plywood/guides/sign-checks/)). Commit them with the rest.

The pipeline is chant's [pull request CI](https://intentius.io/chant/guide/pull-request-ci/) with plywood's words on its notes, statuses and comments.

The top of each generated file says that it is yours. It also names the command that generates it. Keep jobs of your own in a file beside it. Jobs you add to the pull request workflow stay through each `plywood ci`.

## Options

| Flag | Effect |
|---|---|
| `--preset release\|merge\|before-merge\|approve-all` | when updates run and when a wave waits; `release` when left out |
| `--gate always\|on-destructive\|never` | when a wave waits for an approval |
| `--engine pulumi\|plunge` | the engine the stacks run; `init` picks plunge only with this flag |
| `--from <source>[=<file>]` | read `pulumi-actions`, `deployments`, `spacelift` or `env0` settings from the repository, or from the files named |
| `--forge github\|gitlab\|forgejo` | the forge, when `origin` does not say |
| `--dry-run` | print the files `init` would write, and write none |

## Presets

| Preset | A stack updates | A wave waits for an approval |
|---|---|---|
| `release`, the default | when `plywood promote` carries a release into its environment | when its preview deletes or replaces a resource |
| `merge` | on merge, in waves | when its preview deletes or replaces a resource |
| `before-merge` | on a `/plywood up` comment, before the merge | when its preview deletes or replaces a resource |
| `approve-all` | as with `release` | when it changes anything |

Each environment's own gate also asks before a release enters it, unless its `gate` is `never`.

## Per forge

| Forge | Pipeline file | Status |
|---|---|---|
| GitHub | `.github/workflows/plywood.yml` | `plywood/preview` check |
| GitLab | `.gitlab/plywood.yml` | `plywood/preview` external status |
| Forgejo | `.forgejo/workflows/plywood.yml` | `plywood/preview` commit status |

A project at the root of its repository adds its name to the status, as in `plywood/preview/shop`. `plywood init` and `plywood config check` print the exact one. Make it a required status on the default branch, or `chant/ref-gate` when `plywood.yml` has `evidence` ([Sign the checks](/plywood/guides/sign-checks/)). [plywood.yml](/plywood/reference/config/) lists every key.

## The root file on GitLab

GitLab reads `.gitlab-ci.yml`, which stays yours. plywood adds one include to it and writes its jobs to the file the include names. The root also lists the stages of every included file:

```yaml
include:
  - local: .gitlab/plywood.yml

# The stages of every included file. GitLab reads this list in place of theirs, in any order of the includes.
# plywood adds the ones its file gains; add yours here.
stages:
  - plan
  - plan-note
```

`plywood ci` names each other file it writes, such as `pulumi-up.gitlab-ci.yml` with the waves. Include it too, in any order.

The list takes in the files you include with `local:` and the ones they include. Add the stages of these includes to it yourself:

- `remote:`, `template:` and `project:`
- a `local:` path with a wildcard

plywood keeps the stages you add. A `stages:` list you wrote yourself stays as it is, and `plywood ci` names the ones to add.

An earlier plywood wrote its jobs into `.gitlab-ci.yml` itself. That file works as it is. The next `plywood init` or `plywood ci` moves the jobs to `.gitlab/plywood.yml` and says so once. Your own jobs stay in the root with their stages and your `include:`. Commit both files.

## Comment commands on GitLab

GitLab starts no pipeline on a merge request note, so the `.gitlab/plywood.yml` that plywood writes has a `note-commands` job that reads the notes for you. It runs only in a pipeline of the default branch started with `CHANT_NOTE_COMMANDS=1`, one run at a time. Add a pipeline schedule for it under Build, Pipeline schedules:

- target branch: the default branch;
- variable `CHANT_NOTE_COMMANDS` with the value `1`;
- interval: as often as you want comments answered, for example `*/5 * * * *`.

Each run reads the merge requests updated in the last day and their notes. It ignores comments from authors below Developer. Each other `/plywood` comment gets a reply on the merge request, and the run starts the job it asks for. It answers each note once, and records it on `chant/lifecycle`, so the job token must be allowed to push to the repository (a project setting under CI/CD, Job token permissions).

The job calls GitLab's API with `CHANT_GITLAB_TOKEN`, or `GITLAB_TOKEN` when that is unset; the job token cannot list notes or start pipelines. Add a project access token with the `api` scope and a role that may run pipelines on the default branch as a masked, protected CI/CD variable named `CHANT_GITLAB_TOKEN`. The scheduled job runs on a protected branch and sees the variable. A merge request pipeline does not.

A change's code runs in its own merge request pipeline, which `CHANT_FORGE_TOKEN` starts. Add this CI/CD variable, protected and masked, with a token of the `api` scope. Its user may start one and play the manual jobs in it:

| Comment | Starts |
|---|---|
| `/plywood preview` | every job of a new one |
| `/plywood up`, with `apply.when: pull-request` | the manual job `<member>-apply-plan-run` |
| `/plywood fmt`, with `respond.commit` | the manual job `<member>-plywood-fmt-run` |

A branch keeps the CI files it was opened with. Rebase the open ones once those files change.

With `agent.comment: true`, the job also starts the agent when it reads `/plywood agent <ask>`. The note's author is the requester. An edited note gets a refusal, so write a new note to ask again. You can start the agent by hand too, from Build, Pipelines, New pipeline. Pick the default branch. Set `CHANT_AGENT_PR` to the merge request's number and `CHANT_AGENT_ASK` to the ask. You are then the requester. Pushes use `CHANT_FORGE_TOKEN`, or the variable `agent.token_env` names. Give it a project access token with the `api` scope.

## Scope the variables on GitLab

GitLab gives a CI/CD variable to every job its environment scope matches. Protect and mask each variable, and scope it to the environment of the jobs that read it. `plywood ci` prints the list for your `plywood.yml`:

| Variable | Environment scope |
|---|---|
| `CHANT_FORGE_TOKEN` | `plywood-forge`. Also each environment under `forge_environments` for updates after the merge, the environment of a job that starts a machine after the merge, and `*-agent-push` for an agent without `agent.token_env` |
| `CHANT_GITLAB_TOKEN`, the merge token, the control repository's tokens | `plywood-forge` |
| the secrets that start a machine, `CHANT_GIT_TOKEN` | the environment of the job that starts it: the wave's under `forge_environments`, else `plywood-apply`. For a promote, `<environment>-apply` |
| the relay key | `plywood-forge`, and each environment of a job that updates after the merge |
| the variable `agent.token_env` names | `*-agent-push` |
| `PLYWOOD_COMMIT_TOKEN` | `*plywood-fmt-push` |
| the variable `evidence.runner_key_secret` names | `chant-evidence` |
| the agent's model key | `plywood-model` |
| the key of the refused-wave summary | `plywood-model` for updates before the merge. For updates after it, `plywood-forge` and each environment under `forge_environments` |
| the review's model key | `plywood-model`, and left unprotected, since its job runs in the merge request's pipeline |

Add a variable once for each of its scopes. The update before a merge and the agent run a merge request's code in a pipeline of the default branch. Each stops with exit 9 when one of the forge tokens, or a key it has no use for, reaches it. Scope the variables you list under `pass` yourself.

`npx plywood forge check` finds each of the project's variables that is unprotected or scoped to every environment. The review's key is left out of that check.
