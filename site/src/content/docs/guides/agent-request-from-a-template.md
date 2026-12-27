---
title: 'Have an agent request an app'
description: 'An agent asks for an app from a template, and the request goes through the same pull request and approval as a person''s.'
needs: [chant#5708]
draft: true
---

```sh
CHANT_GITHUB_TOKEN=... npx plywood mcp --propose
```

`plywood mcp --propose` is chant's MCP server on its propose tier. It serves the read tools of `plywood mcp` and adds `plywood:request_from_template`. All it may do is open a pull request. People still approve and merge the change. Without `--propose`, the server lists no request tool.

`plywood:templates` is a read tool, so both servers have it. It gives the versions and inputs of each template in the catalog. It also lists the apps this repository made from them.

The tool takes the arguments of [`plywood request`](/plywood/guides/request-an-app/).

| Argument | Meaning |
|---|---|
| `template` | the template's name in the catalog |
| `version` | the template's version; the newest when left out |
| `name` | the app's name, which names its directory and the request branch |
| `app` | the app an add-on template joins |
| `inputs` | the template's inputs, by name |

A call opens one pull request on `request/<template>/<name>`, the same pull request `plywood request` opens, with `via: mcp` in its body. plywood previews it like any other change, and its update runs after a person approves the digest. A second call for the same request opens nothing and returns `existing: true`.

An input marked `sensitive` is refused, since the request is written into a pull request. The agent leaves it out, and a person sets it with `pulumi config set --secret`. The answer to a refused call carries the reason codes `plywood request` prints, and nothing is pushed.
