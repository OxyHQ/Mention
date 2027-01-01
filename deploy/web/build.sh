#!/usr/bin/env bash
# The exact Expo export, first-load checks and Worker used for CI and release.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root/packages/frontend"
unset APP_VARIANT EXPO_PUBLIC_DEV_HOST
export EXPO_NO_DOTENV=1 NODE_ENV=production EXPO_PUBLIC_ENV=production
export EXPO_PUBLIC_API_URL=https://api.mention.org
export EXPO_PUBLIC_API_URL_SOCKET=wss://api.mention.org
export EXPO_PUBLIC_WEB_BASE_URL=https://mention.org
export EXPO_PUBLIC_OXY_AUTH_REDIRECT_URI=https://mention.org
export EXPO_PUBLIC_FEDERATION_DOMAIN=mention.org
export EXPO_PUBLIC_FEDERATION_HANDLE_DOMAIN=mention.org
bun run build
node scripts/web-font-preload.mjs dist --check
node scripts/web-layout-preload.mjs dist --check
node scripts/web-theme-prepaint.mjs dist --check
node "$root/deploy/web/check-first-load.mjs"
