---
title: 'Update on a Fly Machine'
description: 'Each update starts a Fly Machine that signs in to your cloud with its own token.'
needs: [chant#5706]
draft: true
---

Set `apply.runtime.on: fly`, and the job that updates a wave starts a Fly Machine. The machine takes the up role with a token Fly signs for it. [Choose where updates run](/plywood/guides/choose-where-updates-run/) covers the steps every runtime shares.

## Set it up

1. Create an app for these updates alone, and a token that can start machines in it:

   ```sh
   fly apps create acme-updates
   fly tokens create deploy -a acme-updates
   ```

2. Install the lexicon in the project:

   ```sh
   npm install --save-dev @intentius/chant-lexicon-fly
   ```

3. Add the lexicon and a profile to `chant.config.ts`:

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

4. Name the runtime in `plywood.yml`:

   ```yaml
   apply:
     runtime:
       on: fly
       profile: prod
       issuer: https://oidc.fly.io/acme
   ```

   `issuer` ends in your organization's slug.

5. Run `npx plywood init` and `npx plywood ci`, and commit the files they write.
6. Save the token from step 1 as the secret `FLY_API_TOKEN`, in the forge environment of the jobs that update.
7. Run `npx plywood config identities`. Set the trust it prints on the up role.

## The profile

| Field | Meaning |
|---|---|
| `app` | the app the machines start in |
| `region` | the Fly region |
| `image` | the machine's image |
| `size` | `cpuKind`, `cpus` and `memoryMb` |
| `volume` | `{ sizeGb }`, for a run that needs more disk than the machine's own |
| `identity` | the roles the machine takes on AWS, Google Cloud or Azure |
| `env` | plain variables for the update |

The image needs Pulumi at the version your stacks use, and Node with git and bash. Build it from plywood's Debian image as in [Run in a prepared image](/plywood/guides/run-in-a-prepared-image/). A machine with an `identity` runs as root.

Give the machine a secret, such as a Pulumi Cloud token, through the app's Fly secrets.

## The machine's subject

The cloud trusts the issuer `https://oidc.fly.io/<organization>` and the subject `<organization>:<app>:<machine name>`. A machine's name stays the same for every run of its job, so the trust can name it exactly.

The name follows from the repository's address and the wave's place in `waves`. Print the identities again after you change `waves` or move the repository. Do the same after an upgrade of plywood.

## Tokens

| Token | Held by |
|---|---|
| `FLY_API_TOKEN` | the job that starts the machine |
| `CHANT_GIT_TOKEN` | the same job, which sends it to the machine. On GitHub and Forgejo it is the job's own token |

GitLab holds both as protected CI/CD variables, scoped to the environment. There `CHANT_GIT_TOKEN` is a project access token with the `write_repository` scope.

The machine clones the repository and pushes the ledger branch, `chant/lifecycle`, with the git token. The update can read it during the run.

With `apply.when: pull-request` the machine clones with `CHANT_GIT_READ_TOKEN`, and a job on the forge pushes the ledger. [An update before the merge](/plywood/guides/choose-where-updates-run/#an-update-before-the-merge) covers both. chant names that machine as it starts it, so `config identities` prints `<machine>` in its subject. Keep an app for these updates alone, and have the trust accept `<organization>:<app>:*`.
