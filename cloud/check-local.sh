#!/bin/bash
# Runs check.ts against the full online version on this computer, with new and empty data. Stops it afterwards.
set -euo pipefail
cd "$(dirname "$0")"
if curl -s -o /dev/null http://127.0.0.1:4760/; then
  echo 'Something is already running on port 4760. Stop it first.' >&2
  exit 1
fi
data=$(mktemp -d)
npm run --silent notes
npx wrangler dev --port 4760 --ip 127.0.0.1 --persist-to "$data" >"$data/server.log" 2>&1 &
server=$!
trap 'pkill -P $server || true; kill $server 2>/dev/null || true; wait $server 2>/dev/null || true; rm -rf "$data"' EXIT
for _ in $(seq 1 40); do
  curl -s -o /dev/null http://127.0.0.1:4760/ && break
  sleep 1
done
node check.ts "--persist-to=$data" || { tail -30 "$data/server.log" >&2; exit 1; }
