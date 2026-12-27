---
title: 'Read your stacks over MCP'
description: 'An agent reads your stacks and their runs with read-only tools.'
---

```sh
npx plywood mcp
```

`plywood mcp` is chant's read-only MCP server over stdio, with plywood's tools added. Add it to your agent's MCP config. It serves chant's read tools over the workspace ledger and graph and over the run reports. It has no tool that runs or approves anything; to change a stack, the agent opens a pull request. [chant mcp](https://intentius.io/chant/cli/mcp/).

plywood adds these tools.

| Tool | Returns |
|---|---|
| `plywood:stacks` | the stacks `plywood.yml` lists, and their waves |
| `plywood:settings` | the settings in force and every problem, as `plywood config check` prints them |
| `plywood:waiting` | the gates waiting for an approval, each with its digest and the command a person runs to approve it |
| `plywood:estate` | each stack's updates, waiting waves and drift checks |
| `plywood:dora` | deployment frequency, lead time, change failure rate and time to restore |
| `plywood:audit` | the approvals, overrides and updates on the audit record, newest first; takes `project`, `kind` and `limit` |
| `plywood:templates` | the templates the release catalog lists, with their versions and inputs, and the apps made from them |
| `plywood:tips` | the tips a preview can name |
| `plywood:verbs` | the commands, and the ones a person runs |

`plywood:estate`, `plywood:dora` and `plywood:audit` read the files [`plywood estate`](/plywood/reference/cli/) writes to `reports.bucket`. `--report-url <url>` names another bucket. The audit tool needs a bucket. The other two read this repository's ledger when none is set.

## Let the agent open the pull request

```sh
CHANT_GITHUB_TOKEN=... npx plywood mcp --propose
```

`--propose` adds three tools that write to the forge. `plywood:propose` opens a pull request from a branch the agent has pushed. `plywood:request_plan` comments `/plywood preview` on a pull request. `plywood:request_from_template` opens the pull request that adds [an app from a template](/plywood/guides/agent-request-from-a-template/). The pipeline previews the change, and a person approves its update and merges.

`plywood:propose` refuses the default branch, `chant/lifecycle` and every branch `branches` names. The token is the server's: give it one that opens pull requests and comments, and nothing more. The variable is `CHANT_FORGEJO_TOKEN` on Forgejo and `CHANT_GITLAB_TOKEN` on GitLab.
