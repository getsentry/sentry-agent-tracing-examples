# syntax=docker/dockerfile:1
# Every example in one image, as it is in the repository. The build context is the repository root.
FROM --platform=$BUILDPLATFORM golang:1.27-trixie AS go
ARG TARGETARCH
WORKDIR /repo/examples
COPY examples/background/go-adk background/go-adk
COPY examples/chat/go-anthropic chat/go-anthropic
COPY examples/mcp/go-mcp-sdk mcp/go-mcp-sdk
RUN for example in */*; do CGO_ENABLED=0 GOARCH=$TARGETARCH go build -C "$example" . || exit 1; done

FROM rust:1-trixie AS rust
WORKDIR /repo/examples
COPY examples/background/rust-rig background/rust-rig
COPY examples/mcp/rust-rmcp mcp/rust-rmcp
ENV CARGO_PROFILE_DEV_DEBUG=0
RUN for example in */*; do (cd "$example" && cargo build --locked) || exit 1; done

FROM node:24-trixie-slim
RUN apt-get update && apt-get install --yes --no-install-recommends ca-certificates composer curl unzip \
    php8.4-cli php8.4-curl php8.4-mbstring php8.4-pgsql php8.4-sqlite3 php8.4-xml \
    postgresql-17 postgresql-17-pgvector \
  && rm -rf /var/lib/apt/lists/*
# Three examples search documents. Only programs in this container can reach the database.
RUN sed -i 's/scram-sha-256/trust/' /etc/postgresql/17/main/pg_hba.conf \
  && pg_ctlcluster 17 main start && su postgres -c 'psql -c "CREATE EXTENSION vector"' && pg_ctlcluster 17 main stop
COPY --from=ghcr.io/astral-sh/uv:0.11 /uv /usr/local/bin/uv
RUN npm install --global pnpm@12
WORKDIR /repo
# The storefront and the coding factory have their own sites.
COPY --exclude=chat/js-ai-sdk --exclude=coding-factory examples examples
COPY mistral-support mistral-support
COPY tools/checker tools/checker
# The Rust worker sends its spans through an OpenTelemetry Collector.
RUN curl --fail --silent --location "https://github.com/open-telemetry/opentelemetry-collector-releases/releases/download/v0.167.0/otelcol-contrib_0.167.0_linux_$(dpkg --print-architecture).tar.gz" \
  | tar --extract --gzip --directory /usr/local/bin otelcol-contrib
RUN for project in tools/checker tools/checker/mcp-client mistral-support examples/*/js-*; do \
    CI=true pnpm --dir "$project" install --frozen-lockfile || exit 1; \
  done \
  && pnpm --dir examples/channel-bot/js-eve build && rm -rf "$(pnpm store path)"
RUN for project in examples/*/python-*; do UV_PYTHON_INSTALL_DIR=/opt/python uv sync --directory "$project" --frozen --no-cache || exit 1; done
RUN for project in examples/*/laravel-* examples/*/php-*; do \
    COMPOSER_ALLOW_SUPERUSER=1 composer install --working-dir "$project" --no-interaction --no-cache || exit 1; \
  done
COPY --from=go /repo/examples examples
COPY --from=rust /repo/examples/background/rust-rig/target/debug/rust-rig examples/background/rust-rig/target/debug/
COPY --from=rust /repo/examples/mcp/rust-rmcp/target/debug/rust-rmcp examples/mcp/rust-rmcp/target/debug/
COPY demos/runner demos/runner
EXPOSE 3000
CMD ["node", "demos/runner/server.ts"]
