---
title: 'Re-preview from a comment'
description: 'A /plywood preview comment previews the pull request''s head again and updates the note.'
needs: [plywood#28]
draft: true
---

Comment on the pull request:

```text
/plywood preview
```

On GitHub and Forgejo a first job reads the request and the pull request's head commit. A second previews every stack the change reaches at that commit. A third updates the note and the preview's status. Use it after a change outside the repository, such as a new ESC value.

It works on a pull request from the same repository. On one from a fork the first job says so in its log, and nothing is previewed. A later push gets a preview of its own.

On GitHub and Forgejo it also takes the preview's flags. `--target <urn>` narrows the preview to that resource and can repeat. `--target-dependents` adds the resources that depend on the targets. `--refresh` reads the cloud first.

```text
/plywood preview --target urn:pulumi:prod::shop::aws:sqs/queue:Queue::events --refresh
```

The note lists the URNs of each narrowed stack. A stack name in the comment narrows nothing, and the job previews every stack the change reaches.

A push to the target branch can leave a note behind. A job on that push then adds a stale line to the note with this comment in it, and the preview's status waits again. Comment to preview against the new tip.

The preview job holds a read token only, and drops it before your program runs. On GitHub it answers members of the organization and collaborators. Forgejo has no such check.

## On GitLab

A schedule runs the note-commands job. It reads the note and starts a new pipeline of the merge request. Its `plan` job previews the whole change, and the flags have no effect. An author below Developer starts nothing. [Add plywood to a repo](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) sets up the schedule and `CHANT_FORGE_TOKEN`, which starts the pipeline.

The pipeline runs from the merge request's own branch. Rebase a branch that was opened before the current pipeline merged.

## Limit who may ask

```yaml
agent: { comment: true }
comment_allow:
  preview: [alice, "team:acme/platform"]
  agent: ["team:acme/platform"]
```

`comment_allow` lists who may comment `/plywood preview` and `/plywood agent`, beyond write access. An entry is a login or `team:<org>/<team>`. The jobs read the list from the workflow on the default branch, so a pull request cannot add its author. A `/plywood preview` from someone off the list previews nothing, and the job's log says why.

A team entry needs the secret `PLYWOOD_TEAM_TOKEN`, a token that can read the team's members: `read:org` on GitHub, `read:organization` on Forgejo, `read_api` on GitLab. When the forge does not answer, the command does not run.

On GitLab the note-commands job holds both lists and checks the note's author. An edited note runs no command that has a list, so write a new one. A team is a group's path with its subgroup, `team:<group>/<subgroup>`, and counts the direct members of that subgroup. The token's owner must be able to see the group. Set `PLYWOOD_TEAM_TOKEN` as a variable of the note-commands pipeline schedule. That schedule's pipelines run the note-commands job, so that job alone holds the token. `apply.resume` adds a job to every scheduled pipeline, and that job holds the token too. The list covers comments. Someone who may run a pipeline on the default branch can still start the preview or the agent by hand.

`plywood ci` writes these jobs into the workflow. Run it again after you upgrade plywood.
