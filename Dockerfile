FROM node:22-bookworm-slim AS base
WORKDIR /app
COPY package.json package-lock.json .npmrc ./

# 1) Build the interface
FROM base AS build
RUN npm ci
COPY . .
RUN npm run build

# 2) Runtime dependencies only
FROM base AS runtime
ENV NODE_ENV=production IN_DOCKER=true PORT=3000
# Baileys and some dependencies require system certificates for TLS
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm ci --omit=dev && npm cache clean --force

COPY server.ts tsconfig.json ./
COPY server ./server
COPY --from=build /app/dist ./dist

# Persistent directories (volumes inherit this ownership)
RUN mkdir -p data .wa_auth && chown node:node data .wa_auth
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/auth/status').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Use `node` directly instead of `npm`: stop signals reach the application
CMD ["node", "--import", "tsx", "server.ts"]
