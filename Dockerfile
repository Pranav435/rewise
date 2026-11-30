# Rewise in one container: the Vite build of the React client and the Hono Worker, served by `vite preview`,
# which runs the Worker in workerd (Cloudflare's runtime) exactly as production does. Accounts live in a local
# D1 (SQLite) copy under .wrangler/state, kept in a volume by compose.yaml.
#
# No key is needed. Without DEEPGRAM_API_KEY speech is simulated; without a Cloudflare login (no
# CLOUDFLARE_API_TOKEN) reports are examples; without the Google keys "Continue with Google" says it is not set up.

# Debian, not Alpine: workerd needs glibc.
FROM node:24-bookworm-slim

# ca-certificates: the Worker calls Deepgram, Google and (with a token) Cloudflare over HTTPS.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    WRANGLER_SEND_METRICS=false

WORKDIR /app
RUN chown node:node /app
USER node

# Dependencies first, so a code change does not reinstall them. Dev dependencies are needed: `vite preview`
# and the Cloudflare plugin serve the app.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci

COPY --chown=node:node . .

# The build runs scripts/sync-dev-vars.ts first. No .env reaches the image (.dockerignore) and the image has no
# Cloudflare login, so the build is offline and keyless; keys are applied when the container starts.
RUN npm run build \
 && rm -f .dev.vars dist/rewise/.dev.vars \
 && mkdir -p .wrangler/state

# Accounts and saved reports (local D1). Declared here so a fresh named volume is owned by `node`.
VOLUME ["/app/.wrangler/state"]

EXPOSE 8787

HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["sh", "docker/entrypoint.sh"]
