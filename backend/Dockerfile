# syntax=docker/dockerfile:1.7

FROM rust:1-bookworm AS builder
WORKDIR /app
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/app/target \
    cargo build --release --locked -p cascade-server \
    && cp target/release/cascade-server /usr/local/bin/cascade-server

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /app cascade \
    && mkdir -p /data \
    && chown cascade /data
COPY --from=builder /usr/local/bin/cascade-server /usr/local/bin/cascade-server
USER cascade
WORKDIR /app
ENV HOST=0.0.0.0 \
    PORT=8080 \
    DATABASE_URL=sqlite:///data/cascade.db?mode=rwc \
    RUST_LOG=info,cascade_server=info \
    LOG_FORMAT=json
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["/usr/local/bin/cascade-server"]
CMD ["serve"]
