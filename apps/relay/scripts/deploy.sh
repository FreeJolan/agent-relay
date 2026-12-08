#!/bin/sh
# Builds the relay and deploys it, with the latest release's downloads, to the linked Vercel
# project's production. Locally: run `vercel link` here once. CI: set VERCEL_TOKEN, VERCEL_ORG_ID
# and VERCEL_PROJECT_ID.
set -eu
cd "$(dirname "$0")/.."
VERCEL="npx -y vercel@68.6.0"
TOKEN=${VERCEL_TOKEN:+--token=$VERCEL_TOKEN}
# Anonymous GitHub API calls are rate-limited per IP; use the gh login when there is one.
if [ -z "${GITHUB_TOKEN:-}" ] && command -v gh >/dev/null 2>&1; then
  GITHUB_TOKEN=$(gh auth token 2>/dev/null || true)
  export GITHUB_TOKEN
fi
node build.mjs
node scripts/fetch-downloads.mjs
$VERCEL pull --yes --environment production $TOKEN
$VERCEL build --prod $TOKEN
$VERCEL deploy --prebuilt --prod $TOKEN
