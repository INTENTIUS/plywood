# plywood

Pulumi ops and governance.

Built on chant; can run plunge as its engine.

It runs Pulumi previews and updates from pull requests on GitHub, GitLab or Forgejo. A change gets one preview note for every stack it reaches, then rolls out in waves, each behind an approval of its preview digest.

It is a starting point your team owns. The whole pipeline is CI files in your repository, set from `plywood.yml`. plywood adds no service.

The runtime underneath is [chant](https://intentius.io/chant/), which terragucci shares. With [plunge](https://intentius.io/plunge/), the Pulumi fork from the same team, the pipeline also gets updates per resource.

The docs are at https://intentius.io/plywood/. The site lives in `site/`, and `just site-serve` serves it locally, while [EVIDENCE.md](EVIDENCE.md) lists the e2e scenarios and their status.

Apache-2.0 (see LICENSE).
