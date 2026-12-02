#!/usr/bin/env bash
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 20.12) is required. Install it from https://nodejs.org" >&2
  exit 1
fi

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_MINOR="$(echo "$NODE_VERSION" | cut -d. -f2)"

if [ "$NODE_MAJOR" -lt 20 ] || { [ "$NODE_MAJOR" -eq 20 ] && [ "$NODE_MINOR" -lt 12 ]; }; then
  echo "Error: Node.js >= 20.12 is required (found v${NODE_VERSION})." >&2
  exit 1
fi

echo "Installing dependencies..."
npm install --no-audit --no-fund

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example."
else
  echo "Keeping existing .env file."
fi

echo "Running typecheck and unit tests..."
npm run typecheck
npm test

TMP_BASE="${TMPDIR:-/tmp}"
DEMO_DIR="${TMP_BASE%/}/docdrift-demo"
echo "Generating no-API-key demo fixtures in ${DEMO_DIR}..."
npm run demo -- "$DEMO_DIR"

cat << 'EOF'

DocDrift is ready. To run against live docs later:
  1. Fill in your keys and target URLs in .env
  2. Start the Trigger.dev worker:   npm run dev
  3. Set the Firecrawl webhook secret:
     npx trigger.dev webhooks set-secret firecrawl --from-env FIRECRAWL_WEBHOOK_SECRET -e dev
  4. Start the live review UI:       npm run review
  5. Trigger a webhook check:        npm run firecrawl-check

EOF

open_browser() {
  local url="$1"
  if command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 || true
  elif command -v cmd.exe >/dev/null 2>&1; then
    cmd.exe /c start "" "$url" >/dev/null 2>&1 || true
  fi
}

pick_port() {
  node -e '
    const net = require("node:net");
    const tryPort = (p) => {
      const s = net.createServer();
      s.once("error", () => tryPort(p + 1));
      s.once("listening", () => { s.close(() => console.log(p)); });
      s.listen(p, "127.0.0.1");
    };
    tryPort(4310);
  '
}

read -r -p "Do you want to open the webui demo? (y/n) " REPLY || REPLY="n"

case "$REPLY" in
  [yY]|[yY][eE][sS])
    DEMO_PORT="$(pick_port)"
    DEMO_URL="http://localhost:${DEMO_PORT}"
    echo "Starting demo review UI at ${DEMO_URL} (Ctrl+C to stop)..."
    (
      sleep 1.5
      open_browser "$DEMO_URL"
    ) &
    PORT="$DEMO_PORT" DOCDRIFT_OUT="$DEMO_DIR" DOCDRIFT_DEMO=1 npx tsx scripts/review-server.ts
    ;;
  *)
    echo "Skipped demo UI. You can launch it anytime with:"
    echo "  DOCDRIFT_OUT=${DEMO_DIR} DOCDRIFT_DEMO=1 npx tsx scripts/review-server.ts"
    ;;
esac
