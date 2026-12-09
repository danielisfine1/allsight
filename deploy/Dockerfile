# The AllSight app in one image: the Next.js web app and the server (server/),
# started together by deploy/start.sh. Postgres runs in its own container
# (deploy/compose.yml). Build from the repo root:
#   docker compose -f deploy/compose.yml build
FROM node:24-bookworm-slim

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# Dependencies first, so code changes don't reinstall them.
COPY package.json package-lock.json ./
COPY server/package.json server/
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
CMD ["bash", "deploy/start.sh"]
