#!/bin/sh
# Start just this copy of the desktop app with the shared transport. Codex
# also invokes its CLI for setup, version checks and other helper commands.
set -eu
dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -n "${AGENT_RELAY_CODEX_BIN:-}" ]; then
  case " $* " in
    *" --print-startup-config "*|*" --startup-oauth "*|*" --listen "*|*" --stdio "*) exec "$AGENT_RELAY_CODEX_BIN" "$@" ;;
    *" app-server "*"--analytics-default-enabled "*)
      exec "$AGENT_RELAY_NODE" "$dir/codex-bridge.mjs" "$@" ;;
    *) exec "$AGENT_RELAY_CODEX_BIN" "$@" ;;
  esac
fi

app=${1:-/Applications/ChatGPT.app}
if [ "$#" -eq 0 ] && [ ! -d "$app" ]; then app=/Applications/Codex.app; fi
bin="$app/Contents/Resources/codex-cli/bin/codex"
if [ ! -x "$bin" ]; then bin="$app/Contents/Resources/codex"; fi
if [ ! -x "$bin" ]; then echo "Can't find the bundled Codex CLI in $app" >&2; exit 1; fi
if pgrep -u "$(id -u)" -x "$(basename "$app" .app)" >/dev/null; then
  echo "Quit $(basename "$app" .app) first, then run npm run codex again." >&2
  exit 1
fi
exec /usr/bin/open --env "CODEX_CLI_PATH=$dir/codex-desktop.sh" \
  --env "AGENT_RELAY_CODEX_BIN=$bin" --env "AGENT_RELAY_NODE=$(command -v node)" \
  --env "CODEX_HOME=${CODEX_HOME:-$HOME/.codex}" "$app"
