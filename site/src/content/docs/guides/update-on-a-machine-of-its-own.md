---
title: 'Update on a machine of its own'
description: 'apply.runtime runs the updates of a merge on a machine with its own cloud identity.'
needs: [chant#5706]
draft: true
---

By default a merge's updates run on the forge's runner, in a job that trades its OIDC token for the up identity. With `apply.runtime` that job starts a machine and waits for it. The machine holds the up identity, and the forge's jobs hold the preview identity alone.

```yaml
apply:
  runtime: { on: fly, profile: prod }
```

| `on` | The update runs in | The cloud trusts |
|---|---|---|
| `fly` | a Fly machine | the machine's token: `<org>:<app>:<machine name>` |
| `k8s` | a Kubernetes Job | its service account: `system:serviceaccount:<namespace>:<account>` |
| `aws` | a CodeBuild build | the project's service role |

`profile` names the runtime's profile in `chant.config.ts`. Leave it out to use the lexicon's default profile.

## Delivery modes

A runtime works with `apply.when: merge`. That is the default delivery when `plywood.yml` has no `promotion`.

| Delivery | Updates run on |
|---|---|
| `merge`, no `promotion` | the forge's runner, or a runtime |
| `merge` with `promotion` | the first environment on the forge's runner or a runtime, the later ones on the forge's runner |
| `release`, the default with `promotion` | the forge's runner, in the `plywood promote` job |
| `pull-request` | the forge's runner, in the pull request's job |

`plywood config check` refuses `apply.runtime` in the last two.

With `promotion`, a merge updates the first environment on the machine. The forge's job then cuts the release, once the machine reports the update done. `plywood config identities --env dev` prints the machines of an environment named `dev`.

## Set it up

1. Install the runtime's lexicon in the project: `npm install --save-dev @intentius/chant-lexicon-fly`, or `-k8s`, or `-aws`.
2. Add the lexicon and a profile to `chant.config.ts`:

   ```ts
   export default {
     lexicons: ["pulumi", "fly"],
     fly: {
       profiles: {
         prod: {
           app: "acme-updates",
           region: "fra",
           image: "ghcr.io/acme/pulumi-ci@sha256:3f1c...",
           identity: { aws: { roleArn: "arn:aws:iam::111111111111:role/pulumi-up" } },
           env: { AWS_REGION: "eu-central-1" },
         },
       },
     },
   };
   ```

3. Set `apply.runtime` in `plywood.yml`, and run `npx plywood init` and `npx plywood ci`. Commit the files they write.
4. Run `npx plywood config identities`. It prints the subject of each machine and the trust to set in the cloud, in place of the update job's.
5. Give the start token to the update job's forge environment.

The profile's `image` must have Pulumi at the version your stacks use. It also needs Node with git and bash. The images in [Run in a prepared image](/plywood/guides/run-in-a-prepared-image/) have them all. The machine installs the project's npm packages itself.

`env` and `pass` in `plywood.yml` set variables on the forge's jobs. Put each variable the update needs in the profile's `env`. Give the machine a secret through the runtime's own store:

| Runtime | Secrets, such as a Pulumi Cloud token |
|---|---|
| `fly` | the app's Fly secrets |
| `k8s` | the pod's environment, set by the cluster |
| `aws` | the profile's `secrets` |

Hooks around the update run on the machine too, so their tools belong in the image.

## One wave

Each wave has a job that decides and a job that starts the machine.

1. The deciding job previews the wave with the preview identity and settles its gate.
2. The next job starts the machine and sends it the decision. It logs in to no cloud.
3. The machine checks out the same commit and previews again. It updates each stack whose preview matches the decision. A preview that moved is refused, and the job exits 4.
4. The machine records the run on the ledger. The job shows the machine's output and exits with the update's own code.

Approvals and locks work as they do on the forge's runner.

One profile serves every wave, so every stack updates with one identity. Where `identity.stacks` gives stacks several up identities, `plywood config check` prints a warning.

## The start token

Whoever can start a machine in the app can use its identity. The start token is as powerful as the role. Keep it in the protected environment that `forge_environments` names. Give these updates an app of their own on Fly. A Kubernetes runtime gets its own namespace. An AWS runtime gets its own CodeBuild project.

| Runtime | Start access | Git token |
|---|---|---|
| `fly` | the secret `FLY_API_TOKEN` | on GitHub and Forgejo, the job's own token |
| `k8s` | the runner's access to the cluster | on GitHub and Forgejo, the job's own token |
| `aws` | the role `apply.runtime.role` names, or the runner's own AWS credentials | the profile's `gitToken`, from Secrets Manager or Parameter Store |

Two keys set the start access. The jobs that start a machine are the only ones that get it.

```yaml
apply:
  runtime:
    on: aws
    profile: prod
    role: arn:aws:iam::111111111111:role/start-up
    secrets: [START_KEY]
```

`role` goes with `aws`. The job trades its OIDC token for that role. Let the role start the CodeBuild project's builds, read them and stop them. The build updates with the project's own service role.

`secrets` lists secrets by name. The job gets each one under the same name. On Fly the list takes the place of `FLY_API_TOKEN`. A name listed here stays out of `pass`, and `plywood config check` refuses one that is in both.

GitLab holds `FLY_API_TOKEN` and `CHANT_GIT_TOKEN` as protected CI/CD variables. Scope both to the environment. `CHANT_GIT_TOKEN` is a project access token with the `write_repository` scope.

The git token clones the repository and pushes the ledger branch, `chant/lifecycle`. The machine can read it during the run.

## The cloud's trust

`plywood config identities` prints the subject of each machine. For a stack on Fly:

```text
  Updates run on fly, profile prod, with the machine's own identity; no job on the forge holds an up identity for them
    shop/prod
      started by  wave-1-prod-share-1
      machine  chant-pulumi-up-wave-1-share-1-5c1e0f7a
      trust  issuer https://oidc.fly.io/acme, subject acme:acme-updates:chant-pulumi-up-wave-1-share-1-5c1e0f7a
```

A machine's name stays the same for every run of its job, so the trust can name it exactly. The name follows from the repository's address and the wave's place in `waves`. Copy the subject from `plywood config identities`. Print the identities again after you change `waves` or move the repository. Do the same after an upgrade of plywood.

`apply.runtime.issuer` names the issuer of the machine's token:

| Runtime | `issuer` |
|---|---|
| `fly` | `https://oidc.fly.io/<organization>`. Setting `FLY_ORG` to the organization's slug does the same |
| `k8s` | the cluster's OIDC issuer. `kubectl get --raw /.well-known/openid-configuration` prints it |

With the issuer set, `plywood forge check` compares each cloud's trust with the machines. A subject with a placeholder left in it shows as not checked, and `--require-clouds` fails on it.

## A lost machine

A machine can stop in the middle of an update. The job then fails with `machine-lost`, and the stacks that depend on it are blocked. Part of the update may have happened. Look at the stack before you run the job again. `plywood drift` compares it with its program.

Cancelling the job stops the machine.
