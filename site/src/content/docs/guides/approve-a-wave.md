---
title: 'Approve a wave'
description: 'plywood approve records an approval of one preview digest, and the wave''s next job updates the stacks it covers.'
---

A waiting wave's job stops with exit code 3 and prints its gate, its digest and the line that approves it:

```text
plywood: wave-2 waits for an approval. Approve the digest chant printed with 'plywood approve wave-2 --plan <digest>', then run plywood up --wave 2 again.
```

With `notify` set, the chat channel hears it too. Read the preview, then approve that digest:

```sh
npx plywood approve wave-2 --plan sha256:0a6f...
```

`npx plywood approve` with no gate finds the wave or the environment that waits and prints its digest. It approves that digest once you confirm. When several wait it lists the line for each. Add `--dry-run` to any approve line to see the approval it would record. Fetch `chant/lifecycle` first, so your clone holds the newest waiting digests.

At a terminal plywood shows the plan and asks for the target's name before it records anything. `--yes` skips the question. plywood records the approval as a row in the [chant workspace ledger](https://intentius.io/chant/cli/ledger/), and chant's [gate decision](https://intentius.io/chant/guide/decision-points/) reads it. `--resume` on the approve line starts the stopped job again, and so does `npx plywood resume --wave 2` later. An approval counts for that digest only.

## Start approved waves on a schedule

```yaml
apply:
  when: merge
  resume: 10
```

`apply.resume` is the minutes between runs of a job that looks for waves whose approval has arrived and starts each one's job again. It approves nothing. Take 5 to 60, and run `plywood init` to write the job.

| Forge | The job's credentials |
|---|---|
| GitHub | its own token, with `contents: read` and `actions: write` |
| Forgejo | the secret `CHANT_FORGE_TOKEN`, a token that may start workflows in the repository |
| GitLab | the CI/CD variable `CHANT_FORGE_TOKEN`, a token with the `api` scope that may retry jobs; create a pipeline schedule under Build, Pipeline schedules to run it |

## Ask a decision point

```yaml
apply:
  when: merge
  point: prod-apply
```

With `apply.point`, each wave's gate asks a chant [decision point](https://intentius.io/chant/guide/ops/#a-gate-that-asks-a-decision-point) of your workspace. The point's deciders and quorum decide. Declare the point in the workspace's points file, the one a record kind names under `answers.points`, with the input `gate.planDigest`, so each wave's plans are their own question:

```json
{
  "points": {
    "prod-apply": {
      "title": "Update this wave's stacks",
      "question": { "type": "noul", "instructions": "Should these previews be applied?", "criteria": { "true": "Apply them.", "false": "Do not apply them." } },
      "inputs": { "gate.component": "the op", "gate.name": "the wave's gate", "gate.planDigest": "the previews the gate binds" },
      "deciders": [{ "kind": "quorum", "count": 2, "roles": ["maintainer"] }]
    }
  }
}
```

The wave records its question on `chant/lifecycle` and stops with exit code 3. It prints the line that answers it, `chant workspace points answer <id> --answer true --by <name>`. Once the answer passes the gate, the wave's next run updates its stacks. Any other answer updates nothing.

## In a promote

A promote names its gates after the environment. The gate of `prod` is `prod`, and its first wave waits at `plywood-prod-wave-1`. The promote prints the approve line of the gate it waits at. Run the same `plywood promote` again after the approval ([Deliver every environment from a release](/plywood/guides/deliver-by-release/#carry-it-into-each-environment)).

## Signed approvals

With `approval: sealed`, add `--sign`. The approval then needs an SSH key listed in `.chant/allowed_signers` at base, and CI jobs hold no such key.

With `apply.when: pull-request` the same key seals the pull request's gate. Run `plywood init` after you set it: `init` writes `identity.gates.up` into `chant.workspace.json`, which the gate reads at base. In a `chant.workspace.jsonc` add the entry yourself.
