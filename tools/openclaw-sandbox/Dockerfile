FROM node:24.22.1-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN npm install --global openclaw@2026.10.8 \
    && npm cache clean --force
COPY start.mjs /opt/sandbox/start.mjs
USER node
WORKDIR /home/node
ENV NODE_ENV=production
HEALTHCHECK --interval=30s --timeout=20s --start-period=90s --retries=3 \
    CMD openclaw health --json > /dev/null || exit 1
ENTRYPOINT ["node", "/opt/sandbox/start.mjs"]
