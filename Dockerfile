# AgenVerse laptop backend in a container. See docs/DOCKER.md for what works inside Docker and what needs the Windows host.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production \
    AGENVERSE_BIND_HOST=0.0.0.0 \
    AGENVERSE_DATA_DIR=/data \
    COPILOT_HOME=/copilot
WORKDIR /app
COPY --from=build /app /app
RUN mkdir -p /data /copilot && chown -R node:node /data /copilot
USER node
EXPOSE 4173
VOLUME ["/data"]
CMD ["node", "start.mjs"]
