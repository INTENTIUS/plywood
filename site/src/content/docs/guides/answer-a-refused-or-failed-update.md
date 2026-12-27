---
title: 'Read why an update stopped'
description: 'A refused wave posts its change since the approval, and a failed update posts the failure.'
---

A stopped wave gets a comment on the pull request that merged its commit. With no such pull request the comment goes on an issue.

| Event | Key | Default | Comment |
|---|---|---|---|
| a wave refused for a moved preview, a hold or a decline | `respond.wave-refused` | `diff` | each change that differs from the approved preview, or the holder; `summary` puts a model's summary above it |
| a failed update | `respond.apply-failed` | `triage` | the failed stacks and resources with the engine's error |
| a description that leaves out deletes or replaces | `respond.description` | `off` | with `check`, the deletes and replaces it leaves out |

`off` turns a comment off. A later run edits the same comment.

`summary` is off unless you set it. `agent.wave-refused` sets the model run, and every key in it is optional:

```yaml
respond:
  wave-refused: summary
agent:
  wave-refused:
    key_secret: SUMMARY_KEY
    max_runs: 20
    max_cost_usd: 2
```

A reached limit or a failed model run leaves the diff in the comment with a note that the summary was skipped. The summary approves nothing.

With `apply.when: pull-request` the preview and the update run the pull request's code, so their jobs hold no model key. `apply-gate` or `apply-record` hands a refused plan to two more jobs. `apply-model` checks nothing out and holds the key in one step. `apply-summary` writes the comment from the target branch's commit.

`apply-model` runs in the job image and skips the pipeline's setup steps, so the image has to hold the model command. The default command starts Claude Code with `npx`. Both `node:22` and plywood's images carry it. For a `command` of your own, set `image` to an image that holds it.

The description check asks a decide service. Name a `decide.backends` entry of `chant.config.ts` and its pinned model:

```yaml
respond:
  description: check
decide:
  backend: laya
  model: laya-2026-10
```

The check reads `chant.config.ts` at the target branch, so a pull request cannot change the service. It only comments and never gates an update.

The waves workflow reads `wave-refused` and `apply-failed` from the waves spec `plywood ci` writes. `plywood ci` also puts all three keys on the pull request's own jobs. `decide` reaches those jobs only with `description: check`; `plywood check` warns when it is set without the check, and `plywood ci` leaves it off.
