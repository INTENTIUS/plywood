---
title: 'Now your repo'
description: 'Point the same setup at your own programs, stacks and backend.'
---

1. In your repository, run `npm i -D @intentius/plywood` and `npx plywood init`.
2. Check the order of `promotion` in `plywood.yml`, which `init` reads from the stacks' names. Edit it and run `init` again to change the order. `apply: { when: merge }` gives updates on merge.
3. Do the steps `init` lists under "Left for you": each job's cloud access through OIDC (`identity` in `plywood.yml`), and on Pulumi Cloud an OIDC issuer for the repository or the `PULUMI_ACCESS_TOKEN_PREVIEW` and `PULUMI_ACCESS_TOKEN_UP` secrets.
4. Make the preview's status a required one on the default branch. `init` prints its name, such as `plywood/preview`.
5. Open a small pull request and read the note. Then merge it.
6. Promote the release it cuts: `npx plywood promote --to <first environment> --release <version>`.

Stop the bench with `just tutorial-down`. [Add plywood to a repo](/plywood/guides/add-to-a-repo/) has the full set of options.
