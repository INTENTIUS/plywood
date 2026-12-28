# Security policy

## Supported version

The latest release of `@intentius/plywood` gets security fixes. The images named in that release are covered with it.

## Report a vulnerability

Report it privately on GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. The report goes to the maintainers alone. Leave the details out of public issues and pull requests.

Include:

- the version of plywood and the forge
- the `plywood.yml` keys involved, with secrets and account ids removed
- the steps to reproduce it
- the access an attacker needs, and the access they gain

The maintainers answer in the same private report. A fix ships in a new release, with a security advisory on the repository.

## Scope

The [threat model](https://intentius.io/plywood/reference/threat-model/) lists each generated job with the credentials it holds, and the exposure that stays on each forge. A job that reaches more than the page says is a vulnerability.

Report a problem in chant, which generates the jobs, on the [chant repository](https://github.com/INTENTIUS/chant). If you are unsure which of the two it is in, report it here.
