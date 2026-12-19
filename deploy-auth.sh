#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
node --check functions/index.js
npm ci --prefix functions --ignore-scripts --no-fund --no-audit
# Scope the rollout to existing callables. Leave hosting, rules and scheduled jobs alone.
targets=(
  functions:getMasterStatus functions:unlockMasterAdmin functions:changeMasterPassword
  functions:lockMasterAdmin functions:listRooms functions:createRoom functions:resetRoomPassword
  functions:renameRoom functions:deleteRoom functions:unlockRoom functions:checkRoomStatus
  functions:changeRoomPassword functions:manageTrustedKiosk
)
only=$(IFS=,; echo "${targets[*]}")
if command -v firebase >/dev/null; then
  firebase deploy --project opdslide --only "$only"
else
  npx --yes firebase-tools@latest deploy --project opdslide --only "$only"
fi
