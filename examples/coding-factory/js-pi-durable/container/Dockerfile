# The ticket sandbox image: Debian with git, Cloudflare's sandbox-shim for
# @cloudflare/sandbox's Files API, and pi-env's daemon, which serves
# pi-durable's ExecutionEnv over the Container's exec stdio.
FROM node:24-slim AS pi-env
ARG PI_ENV_VERSION=1.8.0
ARG PI_ENV_SHA256=8d085377f551c153802db2965c1d7e2ada71aaf6cc0e7a1095a6629b115befe4
WORKDIR /pi-env
RUN npm pack "@earendil-works/pi-env@${PI_ENV_VERSION}" \
  && tar xzf "earendil-works-pi-env-${PI_ENV_VERSION}.tgz" \
  && echo "${PI_ENV_SHA256}  package/bin/pi-env-linux-x64/pi-env" | sha256sum -c -

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*
COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
COPY --from=pi-env /pi-env/package/bin/pi-env-linux-x64/pi-env /usr/local/bin/pi-env
RUN useradd --create-home agent && mkdir /workspace && chown agent:agent /workspace
WORKDIR /workspace
ENTRYPOINT ["sleep", "infinity"]
