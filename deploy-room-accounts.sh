#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if (( $(node -p 'process.versions.node.split(".")[0]') < 22 )); then
  echo "Select Node.js 22 or newer in Cloud Shell before running this script." >&2
  exit 1
fi
node --check functions/index.js
npm ci --prefix functions --ignore-scripts --no-fund --no-audit
node --test tests/auth.test.cjs tests/playback.test.cjs
if [[ "${1:-}" == "--check" ]]; then exit 0; fi
if [[ "$#" != 0 ]]; then echo "Usage: bash deploy-room-accounts.sh [--check]" >&2; exit 1; fi
npx --yes firebase-tools@14.27.0 deploy --project opdslide --only functions:roomAccounts,functions:manageAccounts,functions:accountLogin
