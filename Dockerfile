# ---- Stage 1: Build client, server bundle & verify local ONNX models ----
FROM node:22-bookworm-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Download & SHA-256-verify CommunityForensics ViT, comparative capcheck, and Adobe Trustmark decoder_Q.onnx.
# Fail the build immediately if verification fails or decoder_Q.onnx is missing.
RUN npm run build \
  && npx tsx scripts/fetch-models.ts --include-comparative \
  && npx tsx scripts/fetch-models.ts --verify-only \
  && test -f server/assets/models/trustmark/decoder_Q.onnx

# ---- Stage 2: Minimal production runtime ----
FROM node:22-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
    tini \
    ffmpeg \
    libimage-exiftool-perl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV APP_ROOT=/app
ENV MODELS_DIR=/app/server/assets/models

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/server/assets ./server/assets
COPY --from=build /app/docs/evaluation-results.json ./docs/evaluation-results.json

RUN groupadd --system metascope && useradd --system --gid metascope metascope \
  && mkdir -p /tmp/metascope-uploads \
  && chown -R metascope:metascope /app /tmp/metascope-uploads

USER metascope

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server.js"]
