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

## List your packages in a catalog

A release catalog lists your packages. Each version is there with its changelog and status. The catalog is a set of files in your storage, and `packages` in this repository's `plywood.yml` says where they go:

```yaml
packages:
  publish: s3://acme-packages/registry
  list:
    bucket:
      path: .
      source: github.com/acme/bucket
      names: ["@acme/bucket", acme-bucket]
      type: "bucket:index:Bucket"
```

| Key | Meaning |
|---|---|
| `publish` | where the catalog goes: `s3://`, `gs://`, `az://` or `file://` |
| `path` | the package's directory |
| `source` | the address `Pulumi.yaml` names the package by |
| `names` | its npm, PyPI or Go names |
| `type` | the component [an app request](/plywood/guides/request-an-app/) makes |

`plywood release publish` then does two more things after it has sent the files. It records the release for each package on `chant/lifecycle`, and it writes these files. The storage's credentials go in `publishEnv` beside the registry's token.

The command exits 1 when the files cannot be written, and the release stays published. Run the same publish again to write them.

```sh
npx plywood packages
npx plywood packages deprecate bucket 1.2.0 --reason "slow startup" --use 1.2.1
npx plywood packages yank bucket 1.2.0 --reason "wrong default region"
npx plywood packages restore bucket 1.2.0
```

The first line prints the list. The others change a status and publish the list again. A [rollout](/plywood/guides/roll-out-a-package/) and an app request refuse a yanked version.

A repository that uses the packages names the catalog with `packages.registry`. It may be the storage URL, or an `https://` URL the files are served at. `packages.token_env` names the variable with the token that host wants.

## Require signed packages

`packages.attest` signs a statement for each version. It ties the version to the release's digest and commit. The signature is kept beside the version's entry.

```yaml
packages:
  publish: s3://acme-packages/registry
  list: { bucket: { path: ., source: github.com/acme/bucket } }
  attest: { key_secret: PACKAGE_KEY }
```

`PACKAGE_KEY` holds an Ed25519 or ECDSA P-256 private key in PEM. Give it to the publish through `publishEnv`. `attest: { identity: oidc }` signs with the identity of a GitHub or GitLab job, and no key is stored. The publish job then needs an OIDC token. When the signature cannot be made, the command writes no files.

A repository that uses the packages says whose signature it takes:

```yaml
packages:
  require: attested
  trusted:
    - registry: s3://acme-packages/registry
      key: keys/acme-packages.pub
```

For a keyless publisher, give the identity in place of `key`:

```yaml
    - registry: https://packages.acme.dev
      issuer: https://token.actions.githubusercontent.com
      subject: https://github.com/acme/bucket/.github/workflows/chant-release.yml@refs/heads/main
```

The certificates are checked against sigstore's trusted root, which you commit as `.chant/trusted_root.json`. `trusted_root` names another file.

`plywood check` and `plywood preview` then stop before any program runs when a project uses one of these packages in a way the signature does not cover:

- the project gives a range and its lock file holds no exact version;
- the publisher does not list that version, or has yanked it;
- the signature is missing or does not match the key and the release.

A package that no trusted publisher lists is left alone. The setting and its keys are read from the base commit. The check therefore holds when a pull request edits or moves `plywood.yml`.

The check covers the release's record in the catalog. The files your package manager installs are held by the hashes in your lock file.

The check and preview jobs read the catalog. For a catalog in private storage or behind a token, name the variables they need under `pass`.

## Mark a version

```sh
npx plywood release deprecate 1.2.0 --reason "slow startup" --replacement 1.2.1 --yes
npx plywood release yank 1.2.0 --reason "wrong default region" --yes
npx plywood release restore 1.2.0 --yes
```

Each writes the status and its reason on the ledger, and `plywood release list` prints it. On npm, `deprecate` and `yank` also set the message that npm shows when someone installs the version. PyPI and Maven Central keep serving the version, so change it on their own pages too.
