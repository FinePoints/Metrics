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
targets=(
  firestore:rules storage
  functions:getMasterStatus functions:unlockMasterAdmin functions:changeMasterPassword
  functions:lockMasterAdmin functions:configureSecurity functions:emailAccess functions:accessDesk
  functions:manageAccounts functions:accountLogin functions:accountRooms functions:roomAccounts functions:listRooms functions:createRoom functions:setRoomType functions:resetRoomPassword
  functions:renameRoom functions:deleteRoom functions:unlockRoom functions:checkRoomStatus
  functions:changeRoomPassword functions:lockRoom functions:manageTrustedKiosk
)
only=$(IFS=,; echo "${targets[*]}")
node - "${targets[@]}" <<'NODE'
const api = require("./functions");
for (const name of process.argv.slice(2)) {
  if (name.startsWith("functions:") && !api[name.split(":")[1]]) throw Error("Unknown "+name);
}
NODE
if [[ "${1:-}" == "--check" ]]; then
  echo "Package and tests passed. No changes deployed."
  exit 0
fi
if [[ "$#" != 0 ]]; then echo "Usage: bash deploy-waltoncast.sh [--check]" >&2; exit 1; fi
npx --yes firebase-tools@14.27.0 deploy --project opdslide --only "$only"
echo "Account functions and rules deployed. Deploying the separate activity log trigger…"
npx --yes firebase-tools@14.27.0 deploy --project opdslide --only functions:slideActivity
echo "WaltonCast 1.2.72 backend deployment complete. Publish the website and reload TVs."
