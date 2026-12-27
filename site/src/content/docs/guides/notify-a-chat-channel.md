---
title: 'Notify a chat channel'
description: 'A chat channel or a signed webhook hears about waiting waves and refused or failed updates, and about drift.'
---

plywood switches on chant's [notify](https://intentius.io/chant/guide/notify/).

```yaml
notify:
  slack: SLACK_WEBHOOK_URL
  events: [waiting, refused, failed, drift]
```

Each value names a variable; the URL itself never goes in `plywood.yml`. `teams` does the same for Microsoft Teams. `webhook` sends to any endpoint, each `chant.notify/v1` event signed with the key `webhook_key` names under `x-plywood-*` headers. `events` lists the events to send, all four when left out. The [earlier keys](/plywood/reference/config/#earlier-spellings) still work. Every event carries `source: plywood` and a summary line in plywood's words.

`plywood drift` sends one `drift` event per run that finds drift. The event names the drifted stacks and carries the run's fingerprint. A run whose finding matches the last one sends nothing. The drift issues hold the last finding: with `--forge`, a run sends again only once a stack's finding changes. A run that keeps no issues sends on every drift. The scheduled drift job maps each notify variable from the secret of the same name, as the waves workflow does.

Set `relay_key` to the variable holding a relay key, and a waiting wave's Slack message gets Approve and Decline buttons. Its Teams card gets a reply that approves. `plywood notify relay` receives them and records the approval on the ledger.

Teams reaches the relay by a mention. Set `relay_name` to the name people mention it by, such as `relay_name: plywood-relay`. The card then spells out the whole reply to send.
