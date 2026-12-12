#!/bin/sh
# Starts Rewise inside the container (see Dockerfile and compose.yaml).
set -eu

# compose.yaml passes every variable, blank when unset. A value copied unchanged from .env.example
# ("your_..._here") counts as not set, so `cp .env.example .env` still starts in demo mode instead of
# calling Deepgram, Google or Cloudflare with a fake key.
for name in DEEPGRAM_API_KEY AI_MODEL GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET \
            CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN FORCE_MOCK AI_OFFLINE \
            LOCAL_LLM_URL LOCAL_LLM_TOKEN LOCAL_LLM_MODEL; do
  eval "value=\${$name:-}"
  case "$value" in
    ""|your_*) unset "$name" ;;
  esac
done

# Write .dev.vars from the environment (and decide demo mode for reports: no Cloudflare login means AI_OFFLINE=1),
# then hand the result to the built Worker, which `vite preview` reads from dist/.
node_modules/.bin/tsx scripts/sync-dev-vars.ts
cp .dev.vars dist/rewise/.dev.vars

echo ""
echo "  Rewise is starting. Open http://localhost:${REWISE_PORT:-8787}"
echo ""

exec node_modules/.bin/vite preview --host 0.0.0.0 --port 8787 --strictPort
