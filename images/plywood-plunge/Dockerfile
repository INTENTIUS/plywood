# Rendered from dockerfiles in packages/plywood/src/images.ts by chant dev render.
# Edit the module, then run npm run images -w @intentius/plywood. Build from the repository root
# after npm pack -w @intentius/plywood --pack-destination images/pack, with --build-arg CHANT_RELEASE_LABEL=<the packed version>
# (just images passes the committed one; a release passes its label); nothing pushes it.
FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc AS fetch
ARG TARGETARCH
ARG CHECKSUMS_URL=https://github.com/INTENTIUS/plunge/releases/download/plunge-v0.2.2/plunge-v0.2.2-checksums.txt
RUN { ok=; for try in 1 2 3; do if apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip; then ok=1; break; fi; [ "$try" = 3 ] || { echo "apt-get install failed (try $try of 3); trying again in $((try * 15))s" >&2; sleep $((try * 15)); }; done; [ -n "$ok" ]; } && rm -rf /var/lib/apt/lists/*
RUN set -e; a="$TARGETARCH" && case "$a" in (amd64) w=x64 ;; (arm64) w=arm64 ;; (*) echo "plunge 0.2.2: chant fetches it for amd64 and arm64, not $a" >&2; exit 1 ;; esac && f="plunge-v0.2.2-linux-$w.tar.gz" && t="$(mktemp -d)" && { curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors --connect-timeout 20 --max-time 600 -o "$t/$f" "https://github.com/INTENTIUS/plunge/releases/download/plunge-v0.2.2/$f" || { echo "chant: download failed: plunge 0.2.2 $f for linux/$a" >&2; exit 1; }; } && case "$a" in (amd64) want=8e43586f39446c37f95c0c90c2d53ecd1f3249e994ab35b9275e2f998dc9ef21 ;; (arm64) want=36348959f4f5bbfef16aa49ce98b96446fda155a91299edae3df9f587a599ea9 ;; (*) want= ;; esac && { curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors --connect-timeout 20 --max-time 600 -o "$t/sums" "$CHECKSUMS_URL" || { echo "chant: download failed: plunge 0.2.2 plunge-v0.2.2-checksums.txt for linux/$a" >&2; exit 1; }; } && line="$(sed -n "s#^\([0-9a-f]\{64\}\)  *[*.]*/*$f\$#\1#p" "$t/sums")" && { [ -n "$line" ] || { echo "plunge 0.2.2: $f is not in plunge-v0.2.2-checksums.txt" >&2; exit 1; }; } && { [ -z "$want" ] || [ "$line" = "$want" ] || { echo "plunge 0.2.2: plunge-v0.2.2-checksums.txt lists $line for $f; chant records $want" >&2; exit 1; }; } && want="$line" && echo "$want  $t/$f" | sha256sum -c - >/dev/null && mkdir -p "/opt/plywood/plunge-0.2.2" && tar -xzf "$t/$f" -C "/opt/plywood/plunge-0.2.2" --strip-components=1
RUN set -e; a="$TARGETARCH" && case "$a" in (amd64) w=x86_64 ;; (arm64) w=aarch64 ;; (*) echo "aws-cli 2.42.1: chant fetches it for amd64 and arm64, not $a" >&2; exit 1 ;; esac && f="awscli-exe-linux-$w-2.42.1.zip" && t="$(mktemp -d)" && { curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors --connect-timeout 20 --max-time 600 -o "$t/$f" "https://awscli.amazonaws.com/$f" || { echo "chant: download failed: aws-cli 2.42.1 $f for linux/$a" >&2; exit 1; }; } && case "$a" in (amd64) want=ff2631c32c5db291b099600f404bc493454ec66c125ff4604625da90480c1f47 ;; (arm64) want=98f5f03bb6508a06ce9d9d6d2db97932dce735f3b7ad85616324a95edf4b815f ;; (*) want= ;; esac && { [ -n "$want" ] || { echo "aws-cli 2.42.1: no sha256 is recorded for $f" >&2; exit 1; }; } && echo "$want  $t/$f" | sha256sum -c - >/dev/null && mkdir -p "/opt/plywood/aws-cli-2.42.1" && unzip -q "$t/$f" -d "$t" && "$t/aws/install" -i "/opt/plywood/aws-cli-2.42.1" -b "/opt/plywood/aws-cli-2.42.1/bin"
FROM node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
ARG CHANT_RELEASE_LABEL
ENV USER=plywood
ENV HOME=/tmp
ENV NODE_DISABLE_COMPILE_CACHE=1
ENV npm_config_logs_max=0
ENV PULUMI_HOME=/opt/plywood/pulumi-home
ENV PULUMI_SKIP_UPDATE_CHECK=true
RUN { ok=; for try in 1 2 3; do if apt-get update && apt-get install -y --no-install-recommends git ca-certificates; then ok=1; break; fi; [ "$try" = 3 ] || { echo "apt-get install failed (try $try of 3); trying again in $((try * 15))s" >&2; sleep $((try * 15)); }; done; [ -n "$ok" ]; } && rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/cache/ldconfig/aux-cache
RUN git config --system --add safe.directory '*'
COPY --from=fetch /opt/plywood/ /opt/plywood/
RUN ln -sf /opt/plywood/plunge-0.2.2/plunge /usr/local/bin/plunge && ln -sf /opt/plywood/aws-cli-2.42.1/v2/current/bin/aws /usr/local/bin/aws
RUN npm install -g --no-audit --no-fund npm@11.21.3 && npm cache clean --force && rm -rf /tmp/.npm
RUN mkdir -p /opt/plywood/pulumi-home && chmod 1777 /opt/plywood/pulumi-home && plunge version && aws --version
RUN plunge plugin install resource command 1.3.0 && chmod -R a+rX /opt/plywood/pulumi-home
COPY images/pack/intentius-plywood-${CHANT_RELEASE_LABEL}.tgz /tmp/intentius-plywood-${CHANT_RELEASE_LABEL}.tgz
RUN { ok=; for try in 1 2 3; do if npm install -g --omit=dev --no-audit --no-fund --fetch-retries=5 --fetch-retry-mintimeout=10000 --fetch-retry-maxtimeout=120000 /tmp/intentius-plywood-${CHANT_RELEASE_LABEL}.tgz; then ok=1; break; fi; [ "$try" = 3 ] || { echo "npm install failed (try $try of 3); trying again in $((try * 15))s" >&2; sleep $((try * 15)); }; done; [ -n "$ok" ]; } && rm -f /tmp/intentius-plywood-${CHANT_RELEASE_LABEL}.tgz && npm cache clean --force && plywood --version
LABEL org.opencontainers.image.title="plywood-plunge"
LABEL org.opencontainers.image.description="plunge 0.2.2, the AWS CLI 2.42.1 and the plywood CLI"
LABEL org.opencontainers.image.version="${CHANT_RELEASE_LABEL}"
LABEL org.opencontainers.image.source="https://github.com/INTENTIUS/plywood"
LABEL org.opencontainers.image.licenses="Apache-2.0"
LABEL org.opencontainers.image.base.name="node:22-bookworm-slim"
LABEL org.opencontainers.image.base.digest="sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee"
LABEL io.intentius.chant.image.base="debian"
CMD ["bash"]
