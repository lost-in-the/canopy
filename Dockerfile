# Stage 1: Build static Canopy bundles, portal UI, and Node runtime
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json biome.json ./
COPY src ./src
COPY scripts ./scripts
COPY schemas ./schemas
RUN npm run build

# Stage 2: Minimal read-only strict-CSP workspace server (zero node_modules!)
FROM node:22-alpine AS server
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4173 \
    CANOPY_DATA_DIR=/data \
    CANOPY_BASE_PATH=/
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/dist/canopy.esm.js ./dist/canopy.esm.js
COPY --from=builder /app/dist/canopy-core.esm.js ./dist/canopy-core.esm.js
COPY --from=builder /app/dist/canopy.css ./dist/canopy.css
COPY --from=builder /app/dist/canopy-index.worker.js ./dist/canopy-index.worker.js
COPY --from=builder /app/dist/canopy-layout.worker.js ./dist/canopy-layout.worker.js
COPY --from=builder /app/dist/canopy-node.esm.js ./dist/canopy-node.esm.js
COPY --from=builder /app/dist/portal ./dist/portal
COPY --from=builder /app/scripts/canopy-cli.mjs ./scripts/canopy-cli.mjs
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4173
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4173) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
ENTRYPOINT ["node", "/app/scripts/canopy-cli.mjs"]
CMD ["serve"]

# Stage 3 (optional): Full CLI container including headless Node elkjs for `canopy export`
FROM server AS cli
USER root
COPY --from=builder /app/node_modules/elkjs ./node_modules/elkjs
USER node
