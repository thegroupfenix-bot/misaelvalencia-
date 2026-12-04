#!/usr/bin/env bash
# Recorrido aislado del alta: GOS (Node 20, SQLite de archivo) + Mailpit (SMTP real) + Chromium.
# Requiere docker, chromium y playwright-core (NODE_PATH). Nunca toca producción ni staging.
# Uso: NODE_PATH=/tmp/pw/node_modules CHROME_PATH=/usr/bin/chromium bash tests/e2e/alta-journey.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
W="$(mktemp -d)"; PORT="${GOS_PORT:-18080}"; NET=glv-alta-e2e-$$
SECRET_JWT="$(head -c24 /dev/urandom | od -An -tx1 | tr -d ' \n')"; PIIK="$(head -c32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
cleanup(){ docker rm -f $NET-mail $NET-gos >/dev/null 2>&1 || true; docker network rm $NET >/dev/null 2>&1 || true; rm -rf "$W"; }
trap cleanup EXIT
docker network create $NET >/dev/null
docker run -d --name $NET-mail --network $NET -p 127.0.0.1:18025:8025 axllent/mailpit --smtp-auth-accept-any --smtp-auth-allow-insecure >/dev/null
# Build + dependencias con Node 20 (como el Dockerfile) y better-sqlite3 del lockfile
docker run --rm -v "$ROOT":/src:ro -v "$W":/out node:20 bash -c '
  set -e; cp -r /src/glv-connect /tmp/g; cd /tmp/g/frontend && npm ci --no-audit --no-fund >/dev/null && VITE_API_URL= npx vite build --outDir /tmp/g/backend/public >/dev/null
  cd /tmp/g/backend && npm ci --omit=dev --no-audit --no-fund >/dev/null; node -v > /out/node-version; cp -r /tmp/g/backend /out/backend'
docker run -d --name $NET-gos --network $NET -p 127.0.0.1:$PORT:8080 -v "$W/backend":/app -w /app \
 -e NODE_ENV=test -e PORT=8080 -e DB_PATH=/app/e2e.sqlite -e JWT_SECRET="$SECRET_JWT" -e PII_ENCRYPTION_KEY="$PIIK" \
 -e REGISTRATION_CODE_SECRET=e2e-only -e CLIENT_ORIGIN=http://127.0.0.1:$PORT -e SMTP_HOST=$NET-mail -e SMTP_PORT=1025 -e SMTP_USER=e2e -e SMTP_PASS=e2e \
 node:20 node server.js >/dev/null
for i in $(seq 60); do curl -sf http://127.0.0.1:$PORT/health >/dev/null && break; sleep 1; done
export GOS_URL=http://127.0.0.1:$PORT MAIL_URL=http://127.0.0.1:18025 GOS_CONTAINER=$NET-gos NODE_VERSION="$(cat $W/node-version)"
node "$ROOT/tests/e2e/alta-journey.mjs"
