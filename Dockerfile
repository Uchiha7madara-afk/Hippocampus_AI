# syntax=docker/dockerfile:1

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit

COPY tsconfig.json vite.config.ts index.html server.ts firebase-applet-config.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

# Create non-root runtime user
RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs hippocampus

COPY --from=builder --chown=hippocampus:nodejs /app/package.json ./package.json
COPY --from=builder --chown=hippocampus:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=hippocampus:nodejs /app/dist ./dist
COPY --from=builder --chown=hippocampus:nodejs /app/server.ts ./server.ts
COPY --from=builder --chown=hippocampus:nodejs /app/firebase-applet-config.json ./firebase-applet-config.json
COPY --from=builder --chown=hippocampus:nodejs /app/src ./src

USER hippocampus
EXPOSE 8080

CMD ["node", "server.ts"]
