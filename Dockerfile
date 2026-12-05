# syntax=docker/dockerfile:1

# Stage 1: install the production dependencies. better-sqlite3 is a native module; it normally comes prebuilt,
# and the build tools are here only as a fallback when no prebuilt binary exists for the platform.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Stage 2: the app, without build tools, running as an unprivileged user.
FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8003 HOST=0.0.0.0 DATA_DIR=/data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown node:node /data
USER node
# All accounts and data (data/auth.db and data/users/*.db) live here: keep it on a volume.
VOLUME /data
EXPOSE 8003
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/auth/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
