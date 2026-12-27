---
title: 'Read the audit trail'
description: 'Every approval and update is a row in the chant workspace ledger.'
---

```sh
npx plywood audit --since 7d
npx plywood audit updates --stack shop/prod-east --json
npx plywood audit approvals --where gate=wave-2
```

`plywood audit` reads one table of the [chant workspace ledger](https://intentius.io/chant/cli/ledger/), which lives on your repository's `chant/lifecycle` branch:

| Table | Rows |
|---|---|
| `approvals` (the default) | gates waiting and approvals given, with the actor, the time and the plan digest |
| `updates` | updates under an approval, and how each ended |
| `runs` | wave run records |
| `review-stacks` | review stacks made and removed |

Any other chant ledger table name passes as written.

The ledger keeps rows per project, so `--stack shop/prod-east` reads the rows of the `shop` project. `--json` prints the rows exactly as `chant ledger` prints them, and [`plywood query --sql "<sql>"`](/plywood/guides/query-with-sql/) runs SQL over the same tables.

## The audit record in the reports bucket

`plywood audit record` stores the ledger's approvals and updates in the reports bucket (`reports.bucket`), as `audit.jsonl` at the top of it. Each event is one `chant.audit/v1` line, and its `kind` says which event it was, such as `approved` or `override-recorded`. A run appends the lines the file lacks and keeps the ones it has.

```sh
npx plywood audit record
npx plywood audit record --check
npx plywood query audit --since 2026-11-01 --where kind=approved
```

`--check` writes nothing and exits 1 when the stored record lacks a line of the ledger. `plywood query audit` prints the stored record with the filters of `plywood query`, and `--json` prints each line in full.

`plywood estate` stores the same record. It also writes `estate.json` and `dora.json`, under `chant.estate/v1` and `chant.dora/v1`.
