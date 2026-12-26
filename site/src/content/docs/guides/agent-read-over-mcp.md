---
title: 'Read your stacks over MCP'
description: 'An agent reads your stacks and their runs with read-only tools.'
---

```sh
npx plywood mcp
```

`plywood mcp` is chant's read-only MCP server over stdio, with plywood's tools added. Add it to your agent's MCP config. It serves chant's read tools over the workspace ledger and graph and over the run reports. It has no tool that runs or approves anything; to change a stack, the agent opens a pull request. [chant mcp](https://intentius.io/chant/cli/mcp/).

plywood's own tools:

| Tool | Returns |
|---|---|
| `plywood:stacks` | the stacks `plywood.yml` lists, and their waves |
| `plywood:settings` | the settings in force and every problem, as `plywood config check` prints them |
| `plywood:waiting` | the gates waiting for an approval, each with its digest and the command a person runs to approve it |
| `plywood:estate` | each stack's updates, waiting waves and drift checks |
| `plywood:dora` | deployment frequency, lead time, change failure rate and time to restore |
| `plywood:audit` | the approvals, overrides and updates on the audit record, newest first; takes `project`, `kind` and `limit` |
| `plywood:tips` | the tips a preview can name |
| `plywood:verbs` | the commands, and the ones a person runs |

`plywood:estate`, `plywood:dora` and `plywood:audit` read the files [`plywood estate`](/plywood/reference/cli/) writes to `reports.bucket`. `--report-url <url>` names another bucket. With no bucket, the estate and the metrics come from this repository's ledger, and the audit tool asks for one.
