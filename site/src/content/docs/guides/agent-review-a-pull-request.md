---
title: 'Have an agent review a pull request'
description: 'A model compares the pull request''s description with its previews and posts one note.'
---

plywood switches on chant's [review agent](https://intentius.io/chant/guide/review-agent/).

```yaml
review:
  agent: true
```

`plywood ci` then writes three jobs for each pull request:

| Job | Runs | Model key | Forge write token |
|---|---|---|---|
| `plywood-review` | the pull request's code: it previews the change and writes the prompt from the description, the diff and the change set | none | none |
| `plywood-review-model` | the model command on that prompt; it checks nothing out | in one step | none |
| `plywood-review-note` | posts the model's note | none | comments on the pull request |

The note gives the risk, and any mismatch between the stated intent and the previews. On GitLab the jobs' names start with the project's, and the note job runs from a schedule on the default branch. The review approves and gates nothing.

## Set the model's key

Store the key as a secret (GitHub and Forgejo) or a CI/CD variable (GitLab) named `ANTHROPIC_API_KEY`, or under the name `key_secret` gives. Leave it out of [`pass.secrets`](/plywood/reference/config/), because a secret listed there also reaches the plan, drift and wave steps, which run your programs. `plywood config check` warns when the review agent's key is listed there.

On GitLab, scope the review's key to the environment `plywood-model`, which the job that runs the model names. That job is in the merge request's pipeline, so leave the variable unprotected. Anyone who can push a branch can then read it. Give the review a key of its own with a spending limit. [Scope the variables on GitLab](/plywood/guides/add-to-a-repo/#scope-the-variables-on-gitlab) lists the others.

`review: true` is the earlier spelling, and still works. Four more keys go beside `agent`:

| Key | Default |
|---|---|
| `instructions`: the instructions file on the base branch | `.chant/review.md` |
| `command`: the model command, prompt on stdin and answer on stdout | chant's |
| `key_secret`: the variable holding the model's key | `ANTHROPIC_API_KEY` |
| `timeout`: minutes the command may run | chant's |
