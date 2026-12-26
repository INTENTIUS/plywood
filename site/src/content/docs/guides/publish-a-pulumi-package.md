---
title: 'Publish a Pulumi package'
description: 'Release a component package from its own repository: its tests run first, then the files go to a package registry.'
---

A team's shared Pulumi components are a language package on npm, PyPI or a private registry. `plywood release` runs chant's release commands. They test the package and record the release. A second command publishes it. Programs then depend on the package as on any other, and their lock file holds the version.

These commands run in the package's own repository, with `@intentius/plywood` installed there.

## Declare the release

Put a `release` block in the repository's `chant.config.ts`. This one builds a Python package and uploads it to a private index:

```ts
export default {
  release: {
    green: "forge-checks",
    artifacts: [{ name: "python", build: "python -m build", outputs: ["dist/*"] }],
    check: ["python -m pytest"],
    publish: [
      {
        type: "pypi",
        files: ["artifact:python"],
        uploadUrl: "https://pypi.acme.dev/legacy/",
        simpleUrl: "https://pypi.acme.dev/simple/",
        tokenEnv: "ACME_PYPI_TOKEN",
      },
    ],
  },
};
```

| Key | Meaning |
|---|---|
| `green` | `forge-checks` cuts a release only from a commit whose checks passed on the forge |
| `artifacts` | the commands that build the package, and the files they write; the release records each file's digest |
| `check` | commands that run before the release is recorded; the first one that fails refuses it |
| `publish` | the registries, in order |

The build has to give the package the release's version. The cut passes it as `CHANT_RELEASE_LABEL`, and `release.version` writes it into a manifest.

An npm package names its directory and its registry:

```ts
publish: [{ type: "npm", packages: ["."], registry: "https://npm.pkg.github.com", access: "restricted" }]
```

chant also publishes to Maven Central and NuGet. Its [publish targets](https://intentius.io/chant/reference/publish-targets/) page lists each target's fields and the variables its credentials are read from.

## Cut and publish

```sh
npx plywood release cut 1.2.0
npx plywood release cut 1.2.0 --yes
npx plywood release publish 1.2.0 --yes
```

The first line is a dry run: it runs the checks and records nothing. The second records the release on `chant/lifecycle` and tags the commit. A failing check exits 1 with `release-check-failed` and leaves no record or tag.

The publish uploads the files the cut recorded, and refuses a file whose digest differs. Running it again sends nothing the registry already holds.

## Release from CI

Add a `workflow` key to the `release` block, then write the workflow with `npx plywood release workflow`:

```ts
workflow: {
  trigger: "dispatch",
  chant: "npx --no-install plywood",
  publishEnv: { ACME_PYPI_TOKEN: "${{ secrets.ACME_PYPI_TOKEN }}" },
},
```

You start the workflow by hand with the version. One job cuts the release and hands its files to the publish job, so the registry gets the files the tests passed on.

`publishEnv` gives the registry's token to the publish alone. The cut runs the package's build and tests without it.

| Forge | The token's value | The token reaches |
|---|---|---|
| GitHub, Forgejo | `"${{ secrets.ACME_PYPI_TOKEN }}"` | the publish step |
| GitLab | `"$ACME_PYPI_TOKEN"`, a masked CI/CD variable | the publish job; every other job of the file unsets it first |

On GitLab the jobs also read `CHANT_RELEASE_TOKEN`. It is a project access token with `write_repository`, and it pushes the tag and the ledger.

A variable the build itself needs goes in `env`, which every job of the workflow reads.

## Sign the release

`signing: true` in the `release` block signs the files on a forge release and pushed images with Sigstore, using the CI job's identity. Name the forge release as a target to have the package's files signed there:

```ts
signing: true,
publish: [
  { type: "forge", forge: "github", repo: "acme/pulumi-bucket", assets: ["artifact:python"] },
],
```

`npx plywood release verify 1.2.0 --sigstore` checks the signatures. An npm package published from GitHub Actions or GitLab CI with an OIDC token carries npm's own provenance.

A Forgejo job's token gets no certificate from the public Sigstore, so sign there with a key: `signing: { key, publicKey }`.

## Mark a version

```sh
npx plywood release deprecate 1.2.0 --reason "slow startup" --replacement 1.2.1 --yes
npx plywood release yank 1.2.0 --reason "wrong default region" --yes
npx plywood release restore 1.2.0 --yes
```

Each writes the status and its reason on the ledger, and `plywood release list` prints it. On npm, `deprecate` and `yank` also set the message that npm shows when someone installs the version. PyPI and Maven Central keep serving the version, so change it on their own pages too.
