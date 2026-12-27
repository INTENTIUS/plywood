---
title: 'Format from a comment'
description: 'A /plywood fmt comment runs the repository''s formatter on the pull request and commits the result to its branch.'
needs: [plywood#194]
draft: true
---

```yaml
respond:
  commit: true
```

Give the root `package.json` a `format` script, such as `prettier --write .`. Set the secret `PLYWOOD_COMMIT_TOKEN`. Run `plywood ci` and commit its files. Now comment on a pull request:

```text
/plywood fmt
```

The job runs `npm run format` on the pull request's head. A second job commits the changed files to the branch and replies on the pull request. The new commit gets a preview of its own, and an approved pull request needs its approval again.

## The two jobs

The pull request may have changed the script, so the job that runs it holds no cloud identity. A read token fetches the pull request and is dropped before the script starts. The result leaves as a patch.

A second job checks the patch and runs no code from the pull request. `PLYWOOD_COMMIT_TOKEN` is on its last step, which pushes. The patch may change source files of Pulumi's languages, by these endings: `.ts` `.tsx` `.js` `.mjs` `.cjs` `.py` `.go` `.cs` `.fs` `.vb` `.java`. Any other file in it refuses the whole patch. `plywood.yml` and the policy directory are always refused, as are the pipeline files.

Each pull request gets at most three of these commits. A pull request from a fork is refused.

## The token

`PLYWOOD_COMMIT_TOKEN` is a user's or an app's token for this repository alone. A push with the job's own token starts no preview, so the job always takes this one.

| Forge | Give the token |
|---|---|
| GitHub | write access to contents, pull requests and issues |
| Forgejo | `write:repository` and `write:issue` |
| GitLab | the `api` and `write_repository` scopes, as a protected and masked variable limited to the push job's environment, which `plywood ci` prints |

On GitLab, include the commit jobs' file from `.gitlab-ci.yml`. The [note-commands job](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) reads the comment and starts them.

## Limit who may ask

```yaml
respond:
  commit: true
comment_allow:
  commit: [alice, "team:acme/platform"]
```

Someone with write access to the repository may ask. `comment_allow.commit` narrows that to the logins and teams it lists. [Re-preview from a comment](/plywood/guides/re-preview-from-a-comment/#limit-who-may-ask) describes the entries and the token a team needs.
