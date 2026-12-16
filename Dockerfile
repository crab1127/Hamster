# 独立 server 镜像：前端嵌入二进制，单进程提供 API + 网页 UI。
# 构建：docker build -t hdm-server .
# 运行见 docker-compose.yml / docs/deploy.md

# --- frontend ---
FROM node:22-bookworm AS web
WORKDIR /src
RUN corepack enable && corepack prepare pnpm@latest --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages ./packages
RUN pnpm install --filter web... --frozen-lockfile
COPY apps/web ./apps/web
RUN pnpm --filter web build

# --- rust ---
FROM rust:1-bookworm AS rust
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends \
    pkg-config libssl-dev \
    && rm -rf /var/lib/apt/lists/*
# 工作区其它成员只需清单与源码可解析；本阶段只编译 server。
COPY Cargo.toml Cargo.lock ./
COPY apps/server ./apps/server
COPY apps/desktop ./apps/desktop
COPY apps/mcp ./apps/mcp
COPY crates ./crates
COPY --from=web /src/apps/web/dist/ ./apps/server/web/
RUN cargo build -p server --release \
    && strip target/release/server

# --- runtime ---
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=rust /src/target/release/server /app/server
ENV HDM_SERVER_HOST=0.0.0.0 \
    HDM_SERVER_PORT=18321 \
    MEDIAFORGE_APP_DIR=/data \
    MEDIAFORGE_DATA_DIR=/data
EXPOSE 18321
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:18321/api/health >/dev/null || exit 1
CMD ["/app/server"]
