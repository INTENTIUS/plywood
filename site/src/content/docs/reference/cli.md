---
title: 'CLI'
description: 'Every plywood command and flag.'
---

Every command takes `--json`, which prints one JSON object on stdout in place of the text, on a failure too. `plywood --help` prints this list, and `plywood --version` the release. The object is described under [JSON output](#json-output).

## Setup

| Command | Does |
|---|---|
| `plywood init [--preset <name>] [--gate <when>] [--engine pulumi\|plunge] [--forge <kind>] [--env <env>] [--no-bucket-check] [--dry-run] [--yes]` | writes `plywood.yml`, the stacks and the workflows, from the repository; `--preset` is `release` (the default), `merge`, `before-merge` or `approve-all` |
| `plywood import <source> [<file>...]` | runs `init` with `plywood.yml` read from `pulumi-actions`, `deployments`, `spacelift` or `env0` settings; a file alone names its source by its path, and the flags are `init`'s |
| `plywood init --print-prompt` | prints the prompt that has a coding agent set plywood up |
| `plywood upgrade [<version>] [--chant <version>] [--forge <kind>] [--env <env>] [--no-install] [--dry-run]` | moves `@intentius/plywood` and the chant packages to a release, installs them, and writes the workflow again. It prints each default that moved, before it writes |
| `plywood ci [--forge <kind>] [--env <env>] [--output <file>] [--check] [--dry-run]` | writes the pull request workflow, and a file for each other job `plywood.yml` asks for. It prints each default that moved first, and a run that fails puts every file back. `--check` compares `.chant/pipeline.ts` with `plywood.yml` and writes nothing |
| `plywood config check [--config <path>]` | checks `plywood.yml` and prints the settings in force and the status to require on the default branch, with a warning for each identity, runner or state two environments share ([Scope state and cloud access](/plywood/guides/scope-state-access/#keep-environments-apart)). A setting the file leaves out and whose default has moved gets one line, with the default now, the one before and the key that keeps it |
| `plywood config identities [--config <path>] [--env <env>] [--forge <kind>] [--repo <owner/name>] [--default-branch <b>]` | prints the preview and up identity each stack takes, per cloud, and the trust to set for each: an AWS trust policy, a Google Cloud attribute condition, Azure federated credentials and Pulumi Cloud's allowed subjects. Under `apply.runtime` it prints the identity of the machine that updates each stack the runtime covers ([Choose where updates run](/plywood/guides/choose-where-updates-run/#the-clouds-trust)). The repository is the `origin` remote's unless `--repo` names it, and the default branch is `main` unless `--default-branch` does |
| `plywood forge check [--config <path>] [--env <env>] [--forge <kind>] [--repo <owner/name>] [--default-branch <b>] [--require-clouds]` | prints the identities next to the forge, cloud and Pulumi Cloud setup, and names a branch rule that still requires the earlier `apply` check. It fails without `identity.up_trust: separate`. With `--json`, `schema` is the envelope's number and `results.schema` is `plywood.forge-check/v1` |

plywood also accepts the [earlier names](#earlier-names) of some commands and flags.

### The forge

`init`, `ci` and `upgrade` pick the forge from the first of these that names one:

1. `--forge`
2. `forge` in `plywood.yml`
3. the workflow files plywood already wrote in the repository
4. the `origin` remote

`ci` prints its pick and the reason on stderr. When nothing names a forge `ci` stops with a line that asks for `--forge`. The same goes for `upgrade`. `init` takes GitHub. A repository with one forge's files keeps to that forge: `ci`, `init` and `upgrade` stop before they write another's beside them.

### The directory

Run a command anywhere in the repository. plywood finds `plywood.yml` in the directory or above it, and reads and writes the files beside it. A path you give a flag starts from the directory you are in.

## Stages

| Command | Does |
|---|---|
| `plywood check [--base <rev>] [<target>...]` | checks `plywood.yml`, then runs the check hooks at the base commit |
| `plywood preview [<stack>] [--base <rev>] [--pr <n>] [--forge <kind>] [--target <urn>]...` | previews the stacks the change reaches; `--forge` posts the note; `--target` narrows the preview to resources |
| `plywood tips [<id>]` | prints the tips a preview can name, or the one named |
| `plywood up [--wave <k>] [--decide \| --share <i> \| --group <name>]` | runs the merge's waves through the `pulumi-up` step |
| `plywood up --pr <n> [--base <rev>]` | updates an open pull request, with `apply.when: pull-request` |
| `plywood resume [--op <op>] [--wave <k>] [--dry-run]` | starts the wave jobs an approval has cleared since they stopped |
| `plywood drift [<stack>...] [--resource <urn>] [--forge <kind>] [--respond issue\|pull-request\|up\|none]` | reads each stack against the cloud; `--forge` keeps one issue per stack |

## Approvals

| Command | Does |
|---|---|
| `plywood approve <gate> --plan <digest> [--pr <n>] [--stack <stack>] [--sign] [--yes]` | records an approval of one digest at `up` (a pull request), `ephemeral` (its review stack; `review` is accepted too), `wave-<k>`, an environment or its `plywood-<env>-wave-<k>` (a promote), or `release` (a promote or rollback); `up` finds its pull request from the digest when `--pr` is left out, and an approval at `up` is recorded under `pulumi-up` too, where the waves after the merge read it |
| `plywood approve [--plan <digest>] [--dry-run]` | with no gate, finds the wave or environment that waits and approves its digest; `--dry-run`, with a gate too, prints the approval and records nothing; `--resume` starts the stopped job again |
| `plywood override <stack> --rule <id>... --reason <text> [--plan <digest>] [--sign]` | records an override of a policy denial, spent once its update runs |

## Stack operations

Each one is a request on the workspace ledger and runs once a second person approves it.

| Command | Does |
|---|---|
| `plywood state export <stack> --out <file> [--version <n>]` | writes the stack's export, or the version `--version` names, to a file on your machine |
| `plywood state unlock <stack> [--lock <id>]` | releases a stuck stack lock; on a `file://` backend it reads the id. It reads the forge's runs first and exits `held` while one that may hold the lock is still running |
| `plywood move <urn>... --from <stack> --to <stack>` | moves resources between stacks; both stacks then preview no change |
| `plywood promote --to <env> [--release <name>] [--from <env>] [--allow-skip] [--checkout-release] [--dry-run]` | carries a release into an environment of `promotion`: previews it against that environment's stacks, waits at the gates that ask, then updates them in waves. With `apply.when: merge` the merge updates the first environment, and a promote starts from the second. `--from` defaults to the environment before `--to`, and skipping one needs `--allow-skip`. The waves run on the commit the release was cut from. From a later commit the promote exits 1, and `--checkout-release` checks that commit out for the waves and then puts your checkout back |
| `plywood rollback <stack> [--digest <d>]` or `plywood rollback <env> --release <name>` | previews a release's program, then updates behind its gate. With `--release` the positional is an environment, and `--env <env>` is its alias; without it the positional is a stack |
| `plywood action <stack> <name> [--anew]` | runs an action `plywood.yml` declares under the stack's `actions` by replacing its command resource; `--anew` asks again for an action that has run |

## Ledger

| Command | Does |
|---|---|
| `plywood audit [approvals\|updates\|runs\|review-stacks] [--stack <s>] [--since <t>] [--where <f>=<v>]...` | prints the workspace ledger's rows |
| `plywood audit record [--check] [--bucket <url>] [--config <path>]` | builds the audit record from the ledger and appends the lines `audit.jsonl` in the reports bucket lacks; `--check` writes nothing and exits 1 when it lacks one |
| `plywood query <table> [--where <f>=<v>]... [--since <t>] [--at <rev>] [--config <path>]` | prints [one table](/plywood/guides/query-with-sql/): a ledger table, or `audit`, the stored audit record, with `--bucket <url>` for another bucket |
| `plywood query --sql "<sql>" [--config <path>]` | runs SQL over the ledger's tables |
| `plywood estate [--bucket <url>] [--prefix <p>] [--fail-overdue]` | writes the estate page, with overdue drift checks and delivery metrics, and the audit record as `plywood audit record` does |
| `plywood notify relay` | receives Approve clicks from Slack and Teams and records them |

## Control repo

| Command | Does |
|---|---|
| `plywood control init [--forge <kind>]` | writes, in the control repo, the workflow that runs each repository's dependents |
| `plywood control put <host/owner/name>\|defaults [--approver <glob>=<role>[:<n>]]... [--pin <tool>=<v>]... [--settings <yml>]` | sets one entry's approvers and pins on the control repo's ledger; `--settings` reads more keys from a file |
| `plywood control import <yml>`, `control list`, `control retire <host/owner/name>` | loads, lists and retires entries |
| `plywood control reconcile [--apply] [--project <key>]` | opens a pull request in each repository with its `plywood.yml` from its entry |
| `plywood control dispatch [--sha <sha>]` | tells the control repo in `plywood.yml` that this commit applied |

## View

| Command | Does |
|---|---|
| `plywood view [--export <dir> [--publish]] [--port <n>] [--no-open]` | runs [behold](https://intentius.io/behold/) on your machine over the repository's stacks, and opens the browser; `--export` writes a static copy to `<dir>`, and `--publish` uploads that copy to `views/behold` under an `s3://` `reports.bucket`, with each stack's source text left out |

`plywood view` starts behold with `npx`, at the version this plywood pins, together with the pulumi lexicon that reads the stacks. The package is fetched on the first run only, and a repository that never runs `view` never fetches it. behold answers on `http://127.0.0.1:<port>` (default 4600). The command waits for that answer and opens the browser, and Ctrl-C stops it. The repository stays as it is. An error from behold prints as one line and exits 1.

## Packages

| Command | Does |
|---|---|
| `plywood release publish <release> [--yes] [--dry-run]` | publishes the release's files; with `packages.publish`, it then records the release for each package and writes the [release catalog](/plywood/guides/publish-a-pulumi-package/#list-your-packages-in-a-catalog) |
| `plywood packages [--registry <url>]` | lists the catalog's packages, with each version's status and signature |
| `plywood packages deprecate <package> <version> --reason <text> [--use <version>]` | marks a version deprecated and writes the catalog; `--use` names the version to take in its place |
| `plywood packages yank <package> <version> --reason <text> [--use <version>]` | marks a version yanked |
| `plywood packages restore <package> <version>` | makes the version active again |
| `plywood packages consumers [--check]` | writes the versions this repository's projects pin to `.chant/packages.json`; `--check` exits 1 when the file is behind |
| `plywood templates [<template>] [--registry <url>]` | lists the templates, or one with its inputs |
| `plywood templates apps [--template <t>] [--registry <url>]` | lists the apps made from templates, and the upgrade each has |
| `plywood request <template> --name <app> [--app <existing app>] [--version <v>] [--input <name>=<value>]... [--inputs-file <file>] [--registry <url>] [--dry-run]` | opens the pull request that [adds the app](/plywood/guides/request-an-app/), or the add-on to `--app` |
| `plywood rollout <package> [<version>] [--from <v>] [--apply]` | moves a package's version [as one pull request per wave](/plywood/guides/roll-out-a-package/); a dry run without `--apply`. The newest version in the catalog is the default |
| `plywood rollout --continue [--apply]` | takes the next step of every open rollout, then starts the ones `rollouts.watch` asks for |

## Agents

| Command | Does |
|---|---|
| `plywood mcp [--report-url <url>] [--propose]` | runs a read-only MCP server over stdio, with plywood's read tools; `--propose` adds `plywood:propose`, which opens the pull request of a pushed branch, `plywood:request_plan`, which asks for another preview, and `plywood:request_from_template`, which opens the pull request `plywood request` opens |
| `plywood guard check <command line>` | prints whether the agent guard refuses a command |
| `plywood guard install [--dir <d>]` | installs the Claude Code hook and the `pulumi` and `plunge` wrappers |

The generated jobs also call `plywood ci <sub>`, `plywood components`, `plywood commit`, `plywood run`, `plywood lock`, `plywood unlock` and `plywood ledger`, which run chant's commands of the same name with plywood's words. `plywood release` runs chant's [release commands](https://intentius.io/chant/cli/release/cut/), which also [publish a Pulumi package](/plywood/guides/publish-a-pulumi-package/).

## Comments

| Comment | Does |
|---|---|
| `/plywood up [wave]` | updates from the pull request, with `apply.when: pull-request` |
| `/plywood lock`, `/plywood unlock` | takes or frees the pull request's locks, with `locks.when: preview` |
| `/plywood agent <ask>` | hands the ask to the agent, with `agent.comment: true`; on GitLab the [note-commands job](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) reads the note and starts it |
| `/plywood fmt` | commits the changes of the repository's `format` script to the pull request, with `respond.commit: true` ([guide](/plywood/guides/format-from-a-comment/)) |

## Earlier names

plywood runs the new command for each of these and names it on stderr.

| Earlier | Now |
|---|---|
| `plywood export` | `plywood state export` |
| `plywood cancel` | `plywood state unlock` |
| `plywood init --from <source>[=<file>]` | `plywood import <source> [<file>...]` |
| `plywood estate --report-url` | `plywood estate --bucket` |
| `plywood control put --file` | `plywood control put --settings` |
| `--file` on `config check`, `config identities` and `forge check` | `--config` |
| `--branch` on `config identities` and `forge check` | `--default-branch` |
| `plywood approve review` | `plywood approve ephemeral` |
| `plywood query "<sql>"` | `plywood query --sql "<sql>"` |
| `plywood audit record` with `--since`, `--file` or `--json`, and no `--check` | `plywood query audit` |

`plywood audit record --json` now prints one JSON object with the audit lines in `rows`. Release 0.4.2 printed one object per line, so a script that reads the output line by line needs to read `rows`.

## JSON output

| Field | Holds |
|---|---|
| `schema` | `1`, the version of this shape |
| `command` | the command that ran, such as `config check` |
| `ok` | `true` when the exit code is 0 |
| `exitCode` | the exit code |
| `status` | `ok`, or the exit code's name when it is above 0, such as `waiting` |
| `results` | the command's own fields, or `null` when it could not run |
| `error` | why the command failed; the last line it printed on stderr when the command gives no other reason |

The command's own fields are also at the top level, beside `command`. `plywood ci` and the stack operations report a `status` of their own there, as do `control put`, `control retire` and `control dispatch`. `control import` lists its entries under `results`. For these commands the envelope's own `status` or `results` is under `run`, as in `"run": { "status": "ok" }`. `plywood audit`, `query` on every table but `audit`, and the commands that run chant's print chant's own JSON when they finish. `plywood mcp` speaks its protocol on stdout.

`init`, `ci` and `upgrade` list each default that moved in `moved`, with its `key`.

Exit codes are on [Exit codes](/plywood/reference/exit-codes/).
