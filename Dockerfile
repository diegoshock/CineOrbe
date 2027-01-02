FROM rust:bookworm AS server
WORKDIR /app
RUN --mount=type=bind,target=/source --mount=type=secret,id=ca \
    set -eu; if test -f /run/secrets/ca; then export CARGO_HTTP_CAINFO=/run/secrets/ca; fi; \
    cp -r /source/Cargo.toml /source/Cargo.lock /source/src .; cargo build --locked --release

FROM node:24-bookworm AS web
WORKDIR /app
RUN --mount=type=bind,target=/source --mount=type=secret,id=ca \
    set -eu; if test -f /run/secrets/ca; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; \
    cp -r /source/package*.json /source/public /source/*.tsx /source/index.html /source/style.css .; npm ci; npm run build

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 ca-certificates mesa-va-drivers intel-media-va-driver i965-va-driver && rm -rf /var/lib/apt/lists/*
WORKDIR /
RUN mkdir -p /config /cache /media && ln -s /config /data && chown 99:100 /config /cache
COPY --chmod=755 --from=web /app/dist /dist
COPY --chmod=755 --from=server /app/target/release/cineorbe /usr/local/bin/cineorbe
COPY --chmod=644 metadata.py /metadata.py
COPY --chmod=644 integrations.py /integrations.py
COPY --chmod=644 intro_scan.py /intro_scan.py
ENV CINEORBE_ENGINE=1 CINEORBE_READ_ONLY=1 SCAN_INTERVAL=900 ENCODER=auto CACHE_HOURS=24
USER 99:100
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=6s --start-period=10s --retries=3 CMD ["python3","-c","import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=4).read()"]
ENTRYPOINT ["/usr/local/bin/cineorbe"]
