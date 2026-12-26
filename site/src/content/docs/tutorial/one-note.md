---
title: 'One change, four stacks'
description: 'The note previews the first environment, and each promote previews its own.'
---

Make the same change in the other three stack files, `Pulumi.staging.yaml`, `Pulumi.prod-us.yaml` and `Pulumi.prod-eu.yaml`, and push.

The preview job runs again and replaces the note in place. The note covers the first environment of `promotion`, which is `dev`. Its table keeps one row:

```text
| `shop/dev` | shop | previewed | 0 | 1 | 0 | 0 |
```

The merge puts the other three files in the same release. Each environment gets its own preview when a promote brings the release there, against its stacks as they are at that moment.

Approve the note's digest with the line at its end:

```sh
npx plywood approve up --plan jcs1-sha256:71d2...
```

`plywood approve up` finds the pull request from the digest, and the `plywood/preview/shop/dev` status passes.

## Every stack in one note

An environment with more stacks has a row for each, and stacks that take the same change share one group in the summary. Under `--preset merge` the note covers every stack the pull request reaches:

```text
4 stacks: 1 group, 0 destroys or replacements.

~ aws:sqs/queue:Queue events: messageRetentionSeconds

Stacks: shop/dev, shop/prod-eu, shop/prod-us, shop/staging
```

[Why previews are grouped](/plywood/concepts/why-previews-are-grouped/).
