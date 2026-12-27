---
title: 'Roll out a package version'
description: 'Move a package to a new version across your projects, one pull request per wave.'
needs: [chant#5708]
draft: true
---

```sh
npx plywood rollout @acme/bucket 1.3.0
npx plywood rollout @acme/bucket 1.3.0 --apply
```

The first line is a dry run. It lists the projects that pin the package and the waves they move in. The second opens the pull requests of the first wave. Each one changes the version and the lock file.

Run the same command again after the wave has merged and its updates have succeeded. It opens the next wave. A failed update stops the rollout, and so does a closed pull request. The output names the project.

plywood moves pins in `Pulumi.yaml`, `package.json`, `requirements.txt`, `pyproject.toml` and `go.mod`. A project that gives a range has no one version to move, and the output says so.

## Order the waves

The projects of the stacks under `waves.canary` move first. The other projects follow the order their stacks read each other in.

To move projects in other repositories too, list them:

```yaml
rollouts:
  repositories: [acme/orders, acme/search]
  canary: [acme/orders]
```

Each repository gets its own pull request in a wave. The projects of a repository under `canary` go in the first wave. The repositories are on the same forge, and your token opens pull requests in each.

## Wait between waves

```yaml
rollouts:
  soak:
    duration: 24h
    checks: [drift, apply]
```

The next wave opens once the last one has been merged for a day. The clock starts when the wave's last pull request merges. `drift` holds it while a drift issue is open for one of the wave's stacks. `apply` holds it while one of the wave's updates has failed. `soak: 24h` is the short form. `overrides` gives a package its own duration, such as `"acme/*": 1h`.

A person with write access ends the wait with the comment `/plywood skip-soak` on the wave's pull request. The next run records who did.

## Follow new releases

```yaml
packages:
  registry: s3://acme-packages/registry
rollouts:
  watch:
    - { package: acme/bucket, follow: [patch, minor], min_age: 24h }
```

```sh
npx plywood rollout --continue --apply
```

This takes the next step of every open rollout. It then starts a rollout for each watched package whose [catalog](/plywood/guides/publish-a-pulumi-package/#list-your-packages-in-a-catalog) lists a newer release.

## Run it on a schedule

```yaml
rollouts:
  schedule: "0 * * * *"
  token_env: PLYWOOD_BOT_TOKEN
```

With `rollouts.schedule` set, `npx plywood ci` writes a job that runs that command on the cron. Start the job by hand with a package, and a version if you like, to begin that package's rollout.

| Forge | File | The schedule |
|---|---|---|
| GitHub, Forgejo | `plywood-rollout.yml` in the workflows directory | in the file |
| GitLab | `plywood-rollout.gitlab-ci.yml` | a pipeline schedule on the default branch with the variable `CHANT_SCHEDULED_OP=plywood-rollout` |

The job runs from the default branch and holds no cloud identity, so `packages.registry` is an `https://` URL that serves the catalog. plywood's command is the one step that gets the token.

## Upgrade the apps of a template

```sh
npx plywood templates apps
npx plywood rollout acme/bucket 1.3.0 --apply
```

The [apps made from a template](/plywood/guides/request-an-app/) pin its version, so a rollout upgrades them. The pull request names the apps it moves, as in `Upgrade bucket to 1.3.0: orders (wave 1 of 2)`. Its text lists the changes between the two versions, from the catalog. A yanked or unsigned version is refused.

## Tokens

| Variable | Used for |
|---|---|
| `CHANT_GITHUB_TOKEN`, `CHANT_GITLAB_TOKEN` or `CHANT_FORGEJO_TOKEN` | opening pull requests, reading their checks, and cloning the other repositories |

On your machine, git pushes to this repository with your own access.

In the scheduled job, `rollouts.token_env` names the secret that holds the token. Use a token of an app or a bot account that can write contents and pull requests in each repository of the rollout. On GitHub and Forgejo the job's own token is the default. It reaches this repository alone, and a pull request opened with it starts no workflow. On GitLab the default is the CI/CD variable `GITLAB_TOKEN`, scoped to the environment `plywood-rollout`.

The package manager that writes the lock file runs without this token, and without your cloud and Pulumi credentials. For a private registry, put its token in the package manager's own config, such as `~/.npmrc`.
