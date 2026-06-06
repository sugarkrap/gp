# ═══════════════════════════════════════════════════════════════════════════════
# Build stage — Node.js environment for compiling the game client and servers
# ═══════════════════════════════════════════════════════════════════════════════
FROM node:20-alpine AS builder
WORKDIR /app

# Enable pnpm via corepack
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate

# Copy dependency manifests and install all deps (dev + prod) needed for building
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Copy source code
COPY . .

# Build the game client (no editor)
RUN pnpm build:game

# Build the API server bundle
RUN pnpm build:server

# Build the multiplayer game server bundle
RUN pnpm build:server-game

# ═══════════════════════════════════════════════════════════════════════════════
# Production dependencies stage — stripped node_modules for runtime
# ═══════════════════════════════════════════════════════════════════════════════
FROM node:20-alpine AS prod-deps
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.33.4 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile

# ═══════════════════════════════════════════════════════════════════════════════
# Runtime stage — nginx + Node.js serving static game + running servers
# ═══════════════════════════════════════════════════════════════════════════════
FROM nginx:alpine

# Install Node.js, npm, and supervisor (process manager)
# npm is needed to install tsx globally for transpiling server scripts at runtime
RUN apk add --no-cache nodejs npm supervisor

# Install tsx globally so the game server can dynamically import .ts server scripts
RUN npm install -g tsx

WORKDIR /app

# Copy production node_modules
COPY --from=prod-deps /app/node_modules /app/node_modules

# Copy built game static files to nginx web root
# Rename index.game.html → index.html so nginx serves it by default
COPY --from=builder /app/dist-game /usr/share/nginx/html
RUN mv /usr/share/nginx/html/index.game.html /usr/share/nginx/html/index.html

# Copy built server bundles
COPY --from=builder /app/build /app/build

# Copy assets (read by the API server at runtime)
COPY --from=builder /app/assets /app/assets

# Copy server scripts (loaded dynamically by the game server at runtime)
COPY --from=builder /app/src/serverscripts /app/serverscripts

# Copy package.json (some tools detect project root from it)
COPY --from=builder /app/package.json /app/package.json

# Ensure upload temp dir exists (tools routes reference it)
RUN mkdir -p /app/uploads/temp

# Copy runtime configuration and startup scripts
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/supervisord.conf /etc/supervisor/conf.d/supervisord.conf
COPY docker/start-api-server.cjs /app/start-api-server.cjs

# Tell the API server where the assets live
ENV GAME_ASSETS_DIR=/app/assets
ENV NODE_ENV=production

# HTTP (nginx static files + /api/* reverse proxy)
EXPOSE 80
# WebRTC signaling server (direct access)
EXPOSE 3002

CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor/conf.d/supervisord.conf"]
