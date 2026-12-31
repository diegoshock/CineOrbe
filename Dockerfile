FROM node:24-bookworm AS web
WORKDIR /app
COPY package*.json ./
RUN --mount=type=secret,id=ca NODE_EXTRA_CA_CERTS=/run/secrets/ca npm ci
COPY public public
COPY index.html accounts.tsx main.tsx style.css ./
RUN npm run build

FROM rust:bookworm AS server
WORKDIR /app
COPY Cargo.* ./
COPY src src
RUN --mount=type=secret,id=ca if test -f /run/secrets/ca; then export CARGO_HTTP_CAINFO=/run/secrets/ca; fi && cargo build --locked --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=web /app/dist dist
COPY --from=server /app/target/release/cineorbe .
COPY metadata.py .
EXPOSE 8080
CMD ["./cineorbe"]
