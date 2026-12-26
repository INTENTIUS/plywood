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

One job previews every stack the change reaches at the pull request's head. A second job then updates the note and the `plywood/preview` status. Use it after a change outside the repository, such as a new ESC value.

The comment also takes the preview's flags. `--target <urn>` narrows the preview to that resource and can repeat. `--target-dependents` adds the resources that depend on the targets. `--refresh` reads the cloud first.

```text
/plywood preview --target urn:pulumi:prod::shop::aws:sqs/queue:Queue::events --refresh
```

The note lists the URNs of each narrowed stack. A stack name in the comment narrows nothing, and the job previews every stack the change reaches.

A push to the target branch can leave a note behind. A job on that push then adds a stale line to the note with this comment in it, and the `plywood/preview` status waits again. Comment to preview against the new tip.

The preview job holds a read token only, and drops it before your program runs. On GitHub only someone with write access to the repository can start it. Forgejo has no such check. On GitLab the scheduled note-commands job reads the comment and starts the preview, and it ignores an author below Developer; [Add plywood to a repo](/plywood/guides/add-to-a-repo/#comment-commands-on-gitlab) sets up the schedule.

## Limit who may ask

```yaml
agent: { comment: true }
comment_allow:
  preview: [alice, "team:acme/platform"]
  agent: ["team:acme/platform"]
```

On GitHub and Forgejo, `comment_allow` lists who may comment `/plywood preview` and `/plywood agent`, beyond write access. An entry is a login or `team:<org>/<team>`. The jobs read the list from the workflow on the default branch, so a pull request cannot add its author. A `/plywood preview` from someone off the list previews nothing, and the job's log says why.

A team entry needs the secret `PLYWOOD_TEAM_TOKEN`, a token that can read the team's members: `read:org` on GitHub, `read:organization` on Forgejo. When the forge does not answer, the command does not run.

`plywood ci` writes the two jobs into the workflow. Run it again after you upgrade plywood.
