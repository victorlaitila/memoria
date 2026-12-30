#!/bin/sh
# Cloudflare runs this after every merge to main. It goes back to the previous version if the new one isn't closed to others.
set -eu
cd "$(dirname "$0")"
: "${PUBLIC_URL:?the online address is missing}"

npm ci --prefix ..
npm ci
npm run notes
npm run typecheck --prefix ..
npm test --prefix ..

# The settings are already stored at Cloudflare, and a deployment keeps them.
npx wrangler deploy

# The old version can still answer for a moment, so one good answer proves nothing. All three have to be good.
for _ in 1 2 3; do
  sleep 10
  if ! node check.ts "$PUBLIC_URL"; then
    echo 'THE CHECK FAILED. Going back to the previous version.'
    npx wrangler rollback --yes --message 'The check after the deployment failed'
    exit 1
  fi
done
