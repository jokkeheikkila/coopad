FROM public.ecr.aws/docker/library/rust:1-alpine AS builder

RUN apk add --no-cache musl-dev gcc

WORKDIR /app
COPY Cargo.toml Cargo.lock ./
ENV CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_RUSTFLAGS="-C target-feature=+crt-static"
# Pre-build dependencies for better layer caching when Cargo.toml/Cargo.lock are unchanged.
RUN mkdir -p src static \
    && printf 'fn main() {}\n' > src/main.rs \
    && touch src/lib.rs static/index.html static/style.css static/diagrams.js static/app.js static/favicon.svg \
    && cargo build --release --target x86_64-unknown-linux-musl \
    && rm -rf src static target/x86_64-unknown-linux-musl/release/coopad target/x86_64-unknown-linux-musl/release/deps/coopad* target/x86_64-unknown-linux-musl/release/deps/libcoopad*

COPY src ./src
COPY static ./static
RUN rm -rf target/x86_64-unknown-linux-musl/release/.fingerprint/coopad-* \
    && touch src/lib.rs src/main.rs static/index.html static/style.css static/diagrams.js static/app.js static/favicon.svg \
    && cargo build --release --target x86_64-unknown-linux-musl \
    && mkdir -p /data \
    && chown 10001:10001 /data

FROM scratch

COPY --from=builder /app/target/x86_64-unknown-linux-musl/release/coopad /coopad
COPY --from=builder --chown=10001:10001 /data /data

USER 10001:10001
ENV PORT=3000 DATA_DIR=/data
EXPOSE 3000

ENTRYPOINT ["/coopad"]
