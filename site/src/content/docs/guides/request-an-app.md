---
title: 'Request an app from a template'
description: 'One command opens the pull request that adds an app from a published template, with its version pinned.'
needs: [chant#5708]
draft: true
---

A template is a published component package with a `template.yml` beside its code. `plywood request` makes a small Pulumi project that uses the component. The project arrives as a pull request. It is previewed and approved like any other change.

## Make a package a template

Add `template.yml` to the package's directory:

```yaml
contract: 1
kind: app
description: A bucket with its access rules.
inputs:
  - { name: bucketName, kind: string, description: The bucket's name. }
  - { name: replicas, kind: number, default: 1 }
  - { name: apiKey, kind: string, sensitive: true }
```

An input is a `string`, `number`, `bool`, `list`, `map` or `object`. An input with a `default` may be left out of a request. `kind: addon` makes a template that joins an app that is already there.

The package's entry under `packages.list` needs its `source` and `type`. The next [release](/plywood/guides/publish-a-pulumi-package/#list-your-packages-in-a-catalog) puts the template in the catalog.

## Name the catalog

In the repository where the apps live:

```yaml
templates:
  registry: s3://acme-packages/registry
  apps: apps/{name}
  require: signed
```

| Key | Default | Meaning |
|---|---|---|
| `registry` | `packages.registry` | the catalog that lists the templates |
| `apps` | `apps/{name}` | where a requested app goes |
| `require` | `signed` | `signed` takes signed versions only; `any` takes every version |

For a registry under `packages.trusted`, plywood checks each signature itself. For any other registry it takes the catalog's word that a version is signed.

## Request the app

```sh
npx plywood templates
npx plywood templates acme/bucket
npx plywood request acme/bucket --name orders --input bucketName=orders-data --dry-run
npx plywood request acme/bucket --name orders --input bucketName=orders-data
```

The first two lines list the templates and one template's inputs. The dry run prints the branch and the files:

```
would open a pull request from request/bucket/orders
  apps/orders/Pulumi.yaml
  apps/orders/Pulumi.dev.yaml
```

The last line opens the pull request. `CHANT_GITHUB_TOKEN`, `CHANT_GITLAB_TOKEN` or `CHANT_FORGEJO_TOKEN` holds a token that opens pull requests, and git pushes the branch with your own access. A second call returns the one that is open.

The new app gets one stack for each environment of `promotion`. Without `promotion` it gets the stack names your listed stacks use.

In a repository that `plywood init` set up, the pull request also holds the files that add the new project to the pipeline, such as `chant.workspace.json` and the waves. The pipeline previews the app from its first commit.

`--version` asks for one version; the newest active one is the default. `--app orders` adds an add-on to the app `orders`. `--inputs-file` reads the inputs from a JSON file and suits lists and maps.

## Request from the forge

With `templates` set, `npx plywood ci` writes a job that runs `plywood request`. A person starts it with a template and a name, and a form or a portal can start it through the forge's API.

| Forge | File | Start it with |
|---|---|---|
| GitHub, Forgejo | `plywood-request.yml` in the workflows directory | a dispatch with the inputs `template`, `version`, `name`, `inputs` and `app` |
| GitLab | `plywood-request.gitlab-ci.yml` | a pipeline of the default branch with `CHANT_REQUEST_TEMPLATE`, `CHANT_REQUEST_NAME` and `CHANT_REQUEST_INPUTS` |

`inputs` is one JSON object of the template's inputs. The pull request names the person who started the job.

The job runs from the default branch and holds no cloud identity, so `templates.registry` is an `https://` URL that serves the catalog. `packages.token_env` names the token for that URL.

```yaml
templates:
  registry: https://packages.acme.dev
  token_env: PLYWOOD_BOT_TOKEN
```

`templates.token_env` names the secret with the token that pushes the branch and opens the pull request. Use a token of an app or a bot account that can write contents, pull requests and workflows. On GitHub and Forgejo the job's own token is the default. A pull request opened with it starts no workflow, so it gets its preview on the next push by a person. On GitLab the default is the CI/CD variable `GITLAB_TOKEN`: a project access token with the `api` and `write_repository` scopes. Scope it to the environment `plywood-request`.

## Secret inputs

The files go into a pull request, so they never hold a secret. A value for an input marked `sensitive` is refused with `sensitive-input`. The project declares a secret config key for it, and you set the value on the stack:

```sh
pulumi config set --secret app_apiKey --stack dev
```

## Reason codes

A refusal exits 1 with a code. Nothing is pushed.

| Code | Meaning |
|---|---|
| `not-active` | the version is yanked or deprecated |
| `unknown-input` | the template has no input of that name |
| `app-exists` | an app of that name is there already |
| `sensitive-input` | the input is a secret |

## The apps you have

```sh
npx plywood templates apps
```

This lists each app made from a template with its version and add-ons. An app that is behind also shows the version it can move to. A [rollout](/plywood/guides/roll-out-a-package/#upgrade-the-apps-of-a-template) moves them.

An agent can ask for an app [over MCP](/plywood/guides/agent-request-from-a-template/).
