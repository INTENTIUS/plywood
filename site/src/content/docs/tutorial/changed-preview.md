---
title: 'A preview that changed after review'
description: 'A new push has a new digest, and the approval you gave names the old one.'
---

Open a new pull request that sets `corpus:workerCount: "4"` on `dev`, and approve its preview. The program's default is three worker queues, so the preview creates `worker-3`.

Before you merge, push one more commit that sets `corpus:workerCount: "5"`. The preview job runs again, and the note now shows two queues to create and a new digest. The approval you gave names the old digest, so the `plywood/preview/shop/dev` status waits again. Read the new preview and approve its digest. Then merge.

The merge cuts `0.1.2`. Run a promote of it into `dev`:

```sh
git pull --tags
npx plywood promote --to dev --release 0.1.2
```

You approved `0.1.1` at the same gate on the page before. That approval names the digest of `0.1.1`, so the gate asks for one of `0.1.2`:

```text
plywood dev waits for an approval of jcs1-sha256:5c1e...
```

The wave's gate works the same way. It binds the preview the promote just ran, and a preview with other changes needs an approval of its own. [Fix a refused wave](/plywood/guides/fix-a-refused-wave/).
