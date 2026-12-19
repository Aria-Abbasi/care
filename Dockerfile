ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE} AS base
USER root
RUN apk add --no-cache tzdata
ENV TZ="Asia/Tehran"

# Install dependencies only when needed
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /build

COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund --fetch-retries=2

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /build
COPY --from=deps /build/node_modules ./node_modules
COPY prisma ./prisma
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=1536"

RUN npm run build

# Production image, copy all the files and run next
FROM base AS runner
RUN apk add --no-cache python3 py3-cryptography
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=8080
ENV HOSTNAME="0.0.0.0"

RUN rm -rf /app/* /app/.[!.]* /app/..?* && \
    (getent group nodejs >/dev/null || addgroup --system --gid 1001 nodejs) && \
    (id -u nextjs >/dev/null 2>&1 || adduser --system --uid 1001 -G nodejs nextjs) && \
    mkdir -p /app/data /app/uploads && \
    chown -R nextjs:nodejs /app

COPY --from=builder /build/public ./public
COPY --from=builder --chown=nextjs:nodejs /build/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /build/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /build/prisma ./prisma
COPY --from=builder /build/scripts/portable_backup.py ./scripts/portable_backup.py

USER nextjs:nodejs

EXPOSE 8080

CMD ["node", "server.js"]
