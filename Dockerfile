ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE} AS base
LABEL org.care.owned="true"
USER root
RUN apk add --no-cache tzdata
ENV TZ="Asia/Tehran"

# Install dependencies only when needed
FROM base AS deps
LABEL org.care.stage="deps"
RUN apk add --no-cache libc6-compat openssl
WORKDIR /build

COPY package.json package-lock.json ./
RUN npm ci --prefer-offline --include=dev --no-audit --no-fund --fetch-retries=2

# Rebuild the source code only when needed
FROM base AS builder
LABEL org.care.stage="builder"
ARG NODE_BUILD_HEAP_MB=1280
RUN apk add --no-cache libc6-compat openssl
WORKDIR /build
COPY --from=deps /build/node_modules ./node_modules
COPY prisma ./prisma
RUN npx prisma generate
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=${NODE_BUILD_HEAP_MB}"
ENV UV_THREADPOOL_SIZE=2

RUN npm run build

# Production runtime image
FROM base AS runner
RUN apk add --no-cache libc6-compat openssl python3 py3-cryptography
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=8080
ENV HOSTNAME="0.0.0.0"

RUN rm -rf /app/* /app/.[!.]* /app/..?* && \
    (getent group nodejs >/dev/null || addgroup --system --gid 1001 nodejs) && \
    (id -u nextjs >/dev/null 2>&1 || adduser --system --uid 1001 -G nodejs nextjs) && \
    mkdir -p /app/data /app/uploads /app/monitor && \
    chown -R nextjs:nodejs /app

COPY --from=builder /build/public ./public
COPY --from=builder --chown=nextjs:nodejs /build/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /build/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /build/prisma ./prisma
COPY --from=builder /build/scripts/portable_backup.py ./scripts/portable_backup.py
COPY --from=builder /build/scripts/restore_server.py ./scripts/restore_server.py
COPY --from=builder /build/scripts/restore_admin.py ./scripts/restore_admin.py
COPY --from=builder /build/scripts/migrate_v2.py ./scripts/migrate_v2.py
COPY --from=deps /build/node_modules/bcryptjs ./node_modules/bcryptjs

ARG CARE_RELEASE_SHA=unknown
ARG CARE_RELEASE_VERSION=unknown
ARG CARE_BUILD_TIMESTAMP=unknown
LABEL org.care.owned="true" \
      org.care.stage="runtime" \
      org.care.release.sha="${CARE_RELEASE_SHA}" \
      org.care.release.version="${CARE_RELEASE_VERSION}" \
      org.care.build.timestamp="${CARE_BUILD_TIMESTAMP}"

USER nextjs:nodejs

EXPOSE 8080

CMD ["node", "server.js"]
