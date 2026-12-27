# plywood's recipes: the @intentius/plywood package in packages/plywood, its
# CI workflow, and the docs site in site/, as plunge's justfile does for
# plunge's site.

default:
    @just --list

# The local gate: every check ci/ci.ts runs (typecheck, build, unit tests,
# bundle check, generated files, site prose lint, site build), nothing that
# deploys or records. Stops at the first failure.
check: typecheck bundle-check generated-check test site-lint site

# Install the package's dependencies from the root lock file.
install:
    npm ci

# Typecheck the package, its tests, ci/ and chant.config.ts.
typecheck:
    npm run typecheck

# Build the CLI into packages/plywood/dist/plywood.mjs.
build:
    npm run build

# Run the package's unit tests.
test:
    npm test

# Build, then run chant's bundle check (`chant dev bundle-check`) with the
# package's chantBundleCheck: runtime dependencies that are exactly what the
# bundle imports plus its needs (@intentius/chant, the pulumi lexicon, and the
# forge lexicon for each forge, which chant's generator loads for `plywood init`
# and `plywood ci`), all at the chant pin, a bundle that imports only Node's own
# modules and subpaths of those that the installed packages serve as compiled
# JS, and a packed tarball under 2048 KB.
bundle-check: build
    npm run bundle-check -w @intentius/plywood

# Check the committed workflows, Dockerfiles and schema against a render, with
# chant's `chant dev generated-check` and the renders chantGenerated declares in
# package.json. Each render writes below a temp directory, so nothing in the
# checkout changes. `just generate` writes them in place.
generated-check:
    npm run generated-check

# Render every generated file in place: the workflows, the Dockerfiles and the schema.
generate: ci images-render
    npx chant dev render packages/plywood/src/config/index.ts schemaFiles

# Confirm npm serves the behold and pulumi lexicon releases `plywood view`
# pins (src/view.ts BEHOLD_PIN). A person runs this before a release; the
# checks themselves stay on local builds and fakes.
behold-pin:
    #!/usr/bin/env bash
    set -euo pipefail
    specs="$(grep -E '^  (behold|lexicon): "' packages/plywood/src/view.ts | sed -E 's/^[^"]*"([^"]*)".*$/\1/')"
    test "$(echo "$specs" | wc -l)" -eq 2
    for spec in $specs; do
      version="$(npm view "$spec" version | tail -n 1)"
      test -n "$version" || { echo "behold-pin: npm serves nothing for $spec" >&2; exit 1; }
      echo "behold-pin: $spec is served as $version"
    done

# Build against a local chant instead of the pin, with chant's `chant dev
# local`: `just chant-local <chant-dir>` packs that checkout, installs it, builds
# and runs the bundle check, and `just chant-local --reset` goes back to the pin.
# Each installed chant package gets a chantLocal field naming the chant commit.
# For chant's origin/main, make a worktree of it first.
chant-local +args:
    npx chant dev local {{args}} --build 'just build'

# Render the four images' Dockerfiles (images/plywood-pulumi, plywood-plunge and the
# -chainguard directory of each) from packages/plywood/src/images.ts, which holds the
# engine pins and their checksums, with `chant dev render` of the module's dockerfiles
# export. The Chainguard Dockerfiles need a chant that takes `base`.
# generated-check fails when a committed Dockerfile differs.
images-render:
    npx chant dev render packages/plywood/src/images.ts dockerfiles

# Build the plywood-pulumi and plywood-plunge images into the local Docker daemon for one
# platform (default: this machine's). Each checks its engine against the release checksums;
# `checksums` is a URL of another checksums file, so a tampered one can be shown to fail.
# The third argument picks the set: `debian` (the default), `chainguard` or `both`; the
# Chainguard set takes the same tag with `-chainguard` on it. Arguments are positional, so
# `just images "" "" chainguard` builds that set for this machine's platform. Nothing is pushed.
images platform="" checksums="" set="debian": build
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p images/pack
    npm pack -w @intentius/plywood --pack-destination images/pack >/dev/null
    version="$(node -p 'require("./packages/plywood/package.json").version')"
    case "{{set}}" in
      debian) sets="debian" ;;
      chainguard) sets="chainguard" ;;
      both) sets="debian chainguard" ;;
      *) echo "images: set is debian, chainguard or both, not {{set}}" >&2; exit 2 ;;
    esac
    for s in $sets; do
      suffix=""; [ "$s" = chainguard ] && suffix="-chainguard"
      for engine in pulumi plunge; do
        tool="$(node -e 'const s=require("fs").readFileSync("packages/plywood/src/images.ts","utf8");const m=new RegExp(process.argv[1]+": \"([^\"]+)\"").exec(s);console.log(m[1])' "$engine")"
        docker build {{ if platform == "" { "" } else { "--platform " + platform } }} \
          {{ if checksums == "" { "" } else { "--build-arg CHECKSUMS_URL=" + checksums } }} \
          --build-arg CHANT_RELEASE_LABEL="$version" \
          -f "images/plywood-$engine$suffix/Dockerfile" -t "ghcr.io/intentius/plywood-$engine:$version-$engine$tool$suffix" .
      done
    done

# Compare the chant pins with terragucci's (scripts/same-chant.mjs): its main
# branch on GitHub, or `just same-chant --peer <dir>` for a checkout.
same-chant *args:
    node scripts/same-chant.mjs {{args}}

# Render .github/workflows/ci.yml from ci/ci.ts, same-chant.yml from same-chant/ci.ts and publish.yml from
# chant.config.ts's release block (chant release workflow). CI fails when a
# committed file differs from the render.
ci:
    npx chant build ci -o .github/workflows/ci.yml --format yaml
    npx chant build same-chant -o .github/workflows/same-chant.yml --format yaml
    npx chant release workflow --forge github

# The tutorial bench (stack/): a local Forgejo with a runner and the floci AWS
# emulator, with the repository tutor/shop holding the plunge corpus's aws-ts
# program and stacks dev, staging, prod-us and prod-eu. Containers, network and
# volumes are named plywood-tutorial; files go to stack/.state. Nothing reaches
# a real cloud, Pulumi Cloud or the default Pulumi backend.

# Start the bench, seed it and print its addresses.
tutorial-up:
    stack/tutorial.sh up

# Remove the bench's containers, network and volumes. Files under stack/.state stay.
tutorial-down:
    stack/tutorial.sh down

# Remove the bench, set stack/.state aside as stack/.state.<time>, and start afresh.
tutorial-reset:
    stack/tutorial.sh reset

# pulumi preview of a stack inside the bench on the file:// or floci S3 backend (`just tutorial-preview dev s3`).
tutorial-preview stack="dev" backend="file":
    stack/tutorial.sh preview {{stack}} {{backend}}

# Fail if a real-cloud or Pulumi Cloud URL appears in the bench's logs.
tutorial-scan:
    stack/tutorial.sh scan

# The bench on chant's e2e harness (e2e/, plywood#25): the harness's floci,
# Forgejo and runner with plywood's seed, and plywood#22's claims as harness
# scenarios (e2e/scenarios), each a plain run that must pass and a BREAK run
# that must be caught. It runs on the pinned chant's @intentius/chant/e2e-harness.
# Same names and ports as the tutorial bench, so run one or the other.
#   just e2e lint                 the scenarios against plywood's rules and the harness's lint
#   just e2e dry-run pw-disjoint  a scenario's two arms, step by step; touches nothing
#   just e2e image [<plunge>]     the job image: plywood's images (released, or `just images` first) and, if named, a linux plunge build
#   just e2e up                   start and seed the bench
#   just e2e claim pw-disjoint    record the scenario's row and render EVIDENCE.md
#   just e2e job-logs <dir>       copy every Forgejo job log (.log.zst decompressed, and .log) into <dir> for the scan
#   just e2e down                 remove the bench's containers and volumes
e2e *args:
    npx tsx e2e/main.ts {{args}}

# Install the site's dependencies from its lock file.
site-install:
    cd site && npm ci

# Build the docs site (Astro + Starlight) into site/dist/, as
# .github/workflows/pages.yml does. The build checks needs and drafts first,
# then rooms, links and contrast, so a broken link or a token below WCAG AA
# fails it. A production build leaves draft pages out.
site: site-install
    cd site && npm run build

# Serve the docs site locally with live reload at
# http://127.0.0.1:<port>/plywood/, draft pages included. `just site-serve 4322`
# picks another port. Astro 7 runs the dev server in the background;
# `just site-stop` stops it.
site-serve port="4321": site-install
    cd site && npm run dev -- --host 127.0.0.1 --port {{port}}

# Build, then serve site/dist/ exactly as it will be published, at
# http://127.0.0.1:<port>/plywood/.
site-preview port="4321": site
    cd site && npm run preview -- --host 127.0.0.1 --port {{port}}

# Stop the background dev server that site-serve started.
site-stop:
    cd site && npx astro dev stop

# The site's prose lint: the `sentences` rules plus the house rules, with no
# baseline. Any finding fails.
site-lint: site-install
    cd site && npm run lint:prose
