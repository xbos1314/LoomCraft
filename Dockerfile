# syntax=docker/dockerfile:1

# ---------- Stage 1: build server (TS) + web console (Vite) ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY web/package.json web/package-lock.json* ./web/
RUN npm ci --no-audit --no-fund && (npm --prefix web ci --no-audit --no-fund || npm --prefix web install --no-audit --no-fund)

COPY tsconfig.json ./
COPY src ./src
COPY skills ./skills
COPY assets ./assets
COPY web ./web
RUN npm run build && npm --prefix web run build

# ---------- Stage 2: runtime (production deps only) ----------
FROM node:24-bookworm-slim AS runtime

# Chromium + ffmpeg back cover capture and promo video rendering (optional but
# enabled by default so the six creation categories work out of the box).
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium ffmpeg ca-certificates fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    LOOMCRAFT_PORT=9888 \
    LOOMCRAFT_DATA_DIR=/data \
    CHROME_BIN=/usr/bin/chromium

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/skills ./skills
COPY --from=build /app/assets ./assets
COPY bin ./bin

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 9888

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.LOOMCRAFT_PORT||9888)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/standalone.js"]
