---
title: 'Update in AWS CodeBuild'
description: 'Each update starts a CodeBuild build that runs with the project''s service role.'
needs: [chant#5706]
draft: true
---

Set `apply.runtime.on: aws`, and the job that updates a wave starts a CodeBuild build. The build updates with the project's service role. [Choose where updates run](/plywood/guides/choose-where-updates-run/) covers the steps every runtime shares.

## Set it up

1. Create a CodeBuild project for these updates alone. Its service role holds the permissions your stacks need, and may write to the project's log group. Turn on CloudWatch Logs, which the job reads the output from.
2. Store a git token that can read the repository and push to it in Secrets Manager. Let the service role read it.
3. Create the role that starts a build. Let it trust the OIDC tokens of the forge's update jobs, and allow it these actions on the project and its log group:

   | Action | Used to |
   |---|---|
   | `codebuild:StartBuild`, `codebuild:StopBuild` | start a build, and stop it when the job is cancelled |
   | `codebuild:BatchGetBuilds`, `codebuild:ListBuildsForProject` | follow the build |
   | `logs:GetLogEvents` | show its output |

4. Install the lexicon in the project:

   ```sh
   npm install --save-dev @intentius/chant-lexicon-aws
   ```

5. Add the lexicon and a profile to `chant.config.ts`:

   ```ts
   export default {
     lexicons: ["pulumi", "aws"],
     aws: {
       profiles: {
         prod: {
           project: "acme-updates",
           region: "eu-central-1",
           image: "ghcr.io/acme/pulumi-ci@sha256:3f1c...",
           gitToken: { secretsManager: "acme/git-token" },
         },
       },
     },
   };
   ```

6. Name the runtime in `plywood.yml`:

   ```yaml
   apply:
     runtime:
       on: aws
       profile: prod
       role: arn:aws:iam::111111111111:role/start-up
   ```

7. Run `npx plywood init` and `npx plywood ci`, and commit the files they write.
8. Run `npx plywood config identities`. It prints the role that starts a build and the trust policy to set on it. With the preview role in [`identity`](/plywood/reference/config/), it prints that role's too.

## The two roles

| Role | Taken by | Used to |
|---|---|---|
| `apply.runtime.role` | the job that starts the build, with its OIDC token | start, follow and stop builds of the project |
| the project's service role | the build | update the stacks |

The service role trusts `codebuild.amazonaws.com`. Anyone who may start a build in the project can use it, so grant `codebuild:StartBuild` as you would grant the service role itself.

Leave `role` out when the runner has AWS credentials of its own that may start the build.

## The profile

| Field | Meaning |
|---|---|
| `project` | the CodeBuild project |
| `region` | the project's region |
| `image` | an image in place of the project's |
| `computeType` | a size in place of the project's, such as `BUILD_GENERAL1_MEDIUM` |
| `timeoutMinutes` | the minutes a build may run, in place of the project's |
| `gitToken` | the stored git token, as `{ secretsManager }` or `{ parameterStore }` |
| `secrets` | more stored secrets, by the variable each becomes |
| `env` | plain variables for the update |

The image needs Pulumi at the version your stacks use, and Node with git and bash. The images in [Run in a prepared image](/plywood/guides/run-in-a-prepared-image/) have them all. CodeBuild pulls an image from a private registry with the service role.

Name a Pulumi Cloud token under `secrets`. The build reads each secret with the service role, and the forge's jobs see the names alone.

The build pushes the ledger branch, `chant/lifecycle`, with the git token.

With `apply.when: pull-request` a commit still open for review runs there, and a job on the forge pushes the ledger. Store a git token that reads in place of `gitToken`, and name it `CHANT_GIT_READ_TOKEN` under `secrets`. The commit's program can read every secret the service role can, so keep tokens that write out of the role's reach.
