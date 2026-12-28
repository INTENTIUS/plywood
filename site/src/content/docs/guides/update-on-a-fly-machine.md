---
title: 'Update on a Fly Machine'
description: 'Each update starts a Fly Machine that signs in to your cloud with its own token.'
---

Set `apply.runtime.on: fly`, and the job that updates a wave starts a Fly Machine. The machine takes the up role with a token Fly signs for it. [Choose where updates run](/plywood/guides/choose-where-updates-run/) covers the steps every runtime shares.

## Set it up

1. Create an app for these updates alone, and a token that can start machines in it:

   ```sh
   fly apps create acme-updates
   fly tokens create deploy -a acme-updates --expiry 720h
   ```

   Without `--expiry` the token is valid for 20 years.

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
6. Save the token from step 1 as `FLY_API_TOKEN` in the environment of the job that starts the machine. That is the wave's environment, or `plywood-apply`. [The start access](/plywood/guides/choose-where-updates-run/#the-start-access) has the place on each forge.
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
| `env` | plain variables for the install and the update |

The image needs Pulumi at the version your stacks use, and Node with git and bash. Build it from plywood's Debian image as in [Run in a prepared image](/plywood/guides/run-in-a-prepared-image/). A machine with an `identity` runs as root.

Give the machine a secret, such as a Pulumi Cloud token, through the app's Fly secrets.

## The machine's subject

The cloud trusts the issuer `https://oidc.fly.io/<organization>` and the subject `<organization>:<app>:<machine name>`. For an update after the merge, a machine's name stays the same for every run of its job, so the trust can name it exactly.

The name follows from the repository's address and the wave's place in `waves`. Print the identities again after you change `waves` or move the repository. Do the same after an upgrade of plywood.

For an update before the merge, chant names the machine as it starts it. `config identities` then prints `<machine>` in the subject, and the trust accepts `<organization>:<app>:*`. That trust covers every machine in the app, so keep the app for these updates alone.

## Tokens

| Token | Held by |
|---|---|
| `FLY_API_TOKEN` | the job that starts the machine |
| `CHANT_GIT_TOKEN` | the same job, which sends it to the machine. On GitHub and Forgejo it is the job's own token |

A holder of `FLY_API_TOKEN` can start any image with any command in the app, and run commands in a machine that is up. They can also read each machine's configuration. That reaches every role the app's machines can take, so guard it as you guard those roles. [The reach of the check](/plywood/guides/choose-where-updates-run/#the-reach-of-the-check) covers an update started through chant's own script.

On GitHub, `FLY_API_TOKEN` is a secret of the starting job's environment. GitLab holds both tokens as protected CI/CD variables, scoped to that environment. Forgejo keeps `FLY_API_TOKEN` as a secret of the repository, and anyone who can push a branch with a workflow can read it.

For GitLab, `CHANT_GIT_TOKEN` is a project access token with the `write_repository` scope.

The machine clones the repository and pushes the ledger branch, `chant/lifecycle`, with the git token. The job sends it once the machine is up, so the machine's configuration does not hold it. A machine that gets none within two minutes ends. The npm install runs without it in the environment, and the update can read it during the run.

With `apply.when: pull-request` the machine clones with `CHANT_GIT_READ_TOKEN`, and jobs on the forge push the ledger. The machine checks the approved decision there before it takes the up role. [An update before the merge](/plywood/guides/choose-where-updates-run/#an-update-before-the-merge) covers both.

## The output

This is one share of a wave, from a run of chant's wave command on 28 December 2026. The first column is the seconds since the command started. The names of the account and the app are left out.

```
   3.7 wave 1: wave-1-share-1 applies on the fly runtime, run a6c7d0ba-8a42-45c1-a640-1f4bc9262975, under jcs1-sha256:c1d185aa...
  52.7 added 21 packages in 7s
  56.1 blue: start 16:08:41 as arn:aws:sts::<account-id>:assumed-role/<app>-fly/<app>@891d659b4e2958
  71.1 blue: wrote out/blue.txt at 16:08:56
  72.7 gold: start 16:08:57 as arn:aws:sts::<account-id>:assumed-role/<app>-fly/<app>@891d659b4e2958
  87.6 gold: wrote out/gold.txt at 16:09:12
```

The machine signed in to AWS as the role in its profile. The other share of that wave reached its first step after 57 seconds.
