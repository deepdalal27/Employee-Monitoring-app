# FinDeependence WorkPulse server + dashboard in one image.
#
#   docker build -t workpulse .
#   docker run -p 8080:8080 -v workpulse-data:/data workpulse
#
# All state (SQLite database, screenshots, agent installers) lives in /data.

# ---- dashboard (static files) ----
FROM node:22-bookworm-slim AS dashboard
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY dashboard/ ./
RUN npm run build

# ---- server dependencies ----
# better-sqlite3 compiles from source: the full image has python3/make/g++ and the
# same Debian release (bookworm) as the slim runtime, so the binary matches.
FROM node:22-bookworm AS server
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/src ./src
COPY server/scripts ./scripts

# ---- runtime ----
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080 \
    DASHBOARD_DIR=/app/dashboard/dist
WORKDIR /app/server
COPY --from=server /app/server ./
COPY --from=dashboard /app/dashboard/dist /app/dashboard/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]
