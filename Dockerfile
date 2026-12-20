# AgenVerse laptop backend in a container. See docs/DOCKER.md for what works inside Docker and what needs the Windows host.
# Build stage: installs everything, builds the web app and packages the VS Code extension into the website's downloads.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN cd extensions/vscode && npm ci --no-audit --no-fund && npm run package \
 && mkdir -p /app/public/downloads && cp agenverse-*.vsix /app/public/downloads/agenverse.vsix
RUN npm run build && npm prune --omit=dev

# Runtime stage: production dependencies only (start.mjs needs no Vite), running as the unprivileged node user.
FROM node:22-slim
ENV NODE_ENV=production \
    AGENVERSE_BIND_HOST=0.0.0.0 \
    AGENVERSE_DATA_DIR=/data \
    COPILOT_HOME=/copilot \
    PORT=4173
WORKDIR /app
COPY --from=build /app /app
RUN mkdir -p /data /copilot /workspace && chown -R node:node /data /copilot /workspace
USER node
EXPOSE 4173
VOLUME ["/data"]
# The server answers on /login.html once it is up; a failed check marks the container unhealthy in `docker ps`.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/login.html').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "start.mjs"]
