---
title: 'Query the ledger'
description: 'plywood query reads one table with filters, or runs SQL over them all.'
---

```sh
npx plywood query applies --where member=shop --since 7d
npx plywood query --sql "SELECT member, wave, ended, status FROM runs WHERE op = 'pulumi-up' AND started > strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days')"
```

## One table

`plywood query <table>` prints a table of the [chant workspace ledger](https://intentius.io/chant/cli/ledger/), whose page lists the tables and their columns.

| Flag | Keeps |
|---|---|
| `--where <column>=<value>` | the rows that match; repeat it to narrow them further |
| `--since <time>` | the rows after a time, or within an age such as `7d` |
| `--at <rev>` | the ledger as it was at a commit of `chant/lifecycle` |

The table `audit` is the stored [audit record](/plywood/guides/read-the-audit-trail/#the-audit-record-in-the-reports-bucket) in the reports bucket.

## SQL

`--sql` runs [chant query](https://intentius.io/chant/cli/query/), SQLite over the ledger's tables, which its page lists. Only a `SELECT`, `WITH` or `VALUES` statement runs. On plunge the `resources` table's `engine_ownership` and `engine_owned_by` columns hold plunge's ownership verdict and the stack that owns each resource.

To read the ledger of another checkout, name its `plywood.yml` with `--config <path>`. Both forms take it.
