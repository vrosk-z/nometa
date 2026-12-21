# syntax=docker/dockerfile:1

# ---- Stage 1: install deps and build the standalone server ----
FROM docker.io/library/node:26-alpine AS builder
WORKDIR /app

# Copy workspace manifests first so `npm ci` is cached until deps change.
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
RUN npm ci

# Copy the rest of the source and build. `output: "standalone"` emits a
# self-contained server at .next/standalone that already bundles the
# transpiled @maralys/core workspace package and the next-intl proxy.
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ---- Stage 2: minimal runtime image ----
FROM docker.io/library/node:26-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

# Run as an unprivileged user.
RUN addgroup -g 1001 -S nodejs \
	&& adduser -S nextjs -u 1001

# public/ (incl. geo datasets) is not part of standalone; copy it explicitly.
COPY --from=builder /app/public ./public

# The standalone bundle: server.js + minimal traced node_modules + .next.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
# Static assets are emitted separately from the standalone bundle.
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs
EXPOSE 3000

CMD ["node", "server.js"]
