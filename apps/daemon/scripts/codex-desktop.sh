#!/bin/sh
# Start just this copy of the desktop app with the shared transport.
set -eu
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app=${1:-/Applications/ChatGPT.app}
if [ "$#" -eq 0 ] && [ ! -d "$app" ]; then app=/Applications/Codex.app; fi
case "$app" in /*) ;; *) app="$PWD/$app" ;; esac
bin="$app/Contents/Resources/codex-cli/bin/codex"
if [ ! -x "$bin" ]; then bin="$app/Contents/Resources/codex"; fi
if [ ! -x "$bin" ]; then echo "Can't find the bundled Codex CLI in $app" >&2; exit 1; fi
if pgrep -u "$(id -u)" -x "$(basename "$app" .app)" >/dev/null; then
  echo "Quit $(basename "$app" .app) first, then run npm run codex again." >&2
  exit 1
fi
home=${CODEX_HOME:-$HOME/.codex}
cli=$(node "$dir/codex-shim.mjs" "$home" "$bin")
# Codex checks the resolved browser plugin path against CODEX_HOME.
home=$(CDPATH= cd -P -- "$home" && pwd)
exec /usr/bin/open --env "CODEX_CLI_PATH=$cli" \
  --env "AGENT_RELAY_CODEX_BIN=$bin" --env "AGENT_RELAY_NODE=$(command -v node)" \
  --env "CODEX_HOME=$home" "$app"
