---
title: 'Update in Kubernetes'
description: 'Each update starts a Kubernetes Job that runs with its own service account.'
needs: [chant#5706]
draft: true
---

Set `apply.runtime.on: k8s`, and the job that updates a wave creates a Kubernetes Job. The Job's pod updates with its service account. The forge's jobs run on self-hosted runners in the same cluster. The cluster's API stays private, and the forge stores no key for it. [Choose where updates run](/plywood/guides/choose-where-updates-run/) covers the steps every runtime shares.

## Set it up

1. Create a namespace for these updates alone, with a service account the cloud trusts:

   ```yaml
   apiVersion: v1
   kind: ServiceAccount
   metadata:
     name: pulumi-up
     namespace: plywood-updates
     annotations:
       eks.amazonaws.com/role-arn: arn:aws:iam::111111111111:role/pulumi-up
   ```

   The annotation is for EKS. GKE and AKS have [their own](https://intentius.io/chant/lexicons/k8s/op-runtime/).

2. Let the runner's service account create Jobs in that namespace:

   ```yaml
   apiVersion: rbac.authorization.k8s.io/v1
   kind: Role
   metadata:
     name: start-updates
     namespace: plywood-updates
   rules:
     - { apiGroups: [batch], resources: [jobs], verbs: [create, get, list, patch, delete] }
     - { apiGroups: [""], resources: [pods, pods/log, events], verbs: [get, list] }
     - { apiGroups: [""], resources: [secrets], verbs: [create] }
   ```

   Bind the Role to the service account of the pods your runner starts for its jobs.

3. Install the lexicon and its API client in the project:

   ```sh
   npm install --save-dev @intentius/chant-lexicon-k8s @intentius/chant-k8s-client
   ```

4. Add the lexicon and a profile to `chant.config.ts`:

   ```ts
   export default {
     lexicons: ["pulumi", "k8s"],
     k8s: {
       profiles: {
         prod: {
           context: "inClusterContext",
           run: {
             namespace: "plywood-updates",
             serviceAccount: "pulumi-up",
             image: "ghcr.io/acme/pulumi-ci@sha256:3f1c...",
             env: { AWS_REGION: "eu-central-1" },
           },
         },
       },
     },
   };
   ```

   `inClusterContext` is the context of a pod that has a service account and no kubeconfig.

5. Name the runtime and the runners in `plywood.yml`:

   ```yaml
   runner: [self-hosted, cluster]
   apply:
     runtime:
       on: k8s
       profile: prod
       issuer: https://oidc.eks.eu-central-1.amazonaws.com/id/EXAMPLE
   ```

   `issuer` is the cluster's OIDC issuer. This prints it:

   ```sh
   kubectl get --raw /.well-known/openid-configuration
   ```

6. Run `npx plywood init` and `npx plywood ci`, and commit the files they write.
7. Run `npx plywood config identities`. Set the trust it prints on the up role.

## The profile

| Field of `run` | Meaning |
|---|---|
| `namespace` | the namespace the Job is created in |
| `serviceAccount` | the identity of the update |
| `image` | the pod's image |
| `resources` | the container's requests and limits |
| `deadlineSeconds` | the time the Job may take |
| `env` | plain variables for the update |
| `tokens` | service account tokens for a cloud to accept, on a cluster that supplies none |
| `podLabels`, `podAnnotations` | added to the pod |
| `nodeSelector`, `tolerations` | where the pod may run |

The image needs Pulumi at the version your stacks use, and Node with git and bash. The images in [Run in a prepared image](/plywood/guides/run-in-a-prepared-image/) have them all. Add a pull secret to the service account for a private image.

## The Job's subject

The cloud trusts the cluster's issuer and the subject `system:serviceaccount:<namespace>:<account>`. Every update under one profile has the same subject.

Anyone who can create a Job in the namespace can use its service accounts. Keep other workloads out of it.

## The git token

On GitHub and Forgejo the job sends its own token to the pod as `CHANT_GIT_TOKEN`. On GitLab, `CHANT_GIT_TOKEN` is a protected CI/CD variable that holds a project access token with the `write_repository` scope. The pod clones the repository and pushes the ledger branch, `chant/lifecycle`, with it.

With `apply.when: pull-request` the pod clones with `CHANT_GIT_READ_TOKEN`, which reads. A job on the forge pushes the ledger. [An update before the merge](/plywood/guides/choose-where-updates-run/#an-update-before-the-merge) covers both.
