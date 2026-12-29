#!/usr/bin/env bash
# Launches the built app. App data lives in app/.data (demo: app/.data-demo) unless AMW_DATA_DIR is set.
set -euo pipefail
cd "$(dirname "$0")/.."
unset ELECTRON_RUN_AS_NODE
# Electron 42+ uses macOS UNUserNotificationCenter, which rejects Electron's default linker-signed
# binary (UNErrorDomain error 1). Re-sign once with a local ad-hoc bundle signature so native
# notifications work in dev/demo runs too.
if [[ "$(uname -s)" == "Darwin" && -d ./node_modules/electron/dist/Electron.app ]]; then
  if codesign -dv ./node_modules/electron/dist/Electron.app 2>&1 | grep -q 'linker-signed'; then
    codesign --force --sign - ./node_modules/electron/dist/Electron.app >/dev/null 2>&1 || true
  fi
fi
exec ./node_modules/.bin/electron . "$@"
