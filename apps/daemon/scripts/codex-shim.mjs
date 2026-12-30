// Browser tools receive CODEX_CLI_PATH even when the Relay environment is
// stripped. Give them a self-contained route back to this app's bundled CLI.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , home, bin] = process.argv;
mkdirSync(join(home, 'agent-relay'), { recursive: true, mode: 0o700 });
const dir = join(realpathSync(home), 'agent-relay');
const st = lstatSync(dir);
if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077)) throw new Error('Codex socket directory must be private');

const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const bridge = fileURLToPath(new URL('./codex-bridge.mjs', import.meta.url));
const script = `#!/bin/sh
set -eu
bin=${quote(bin)}
if [ "\${AGENT_RELAY_CODEX_BIN:-}" = "$bin" ] && [ -n "\${AGENT_RELAY_NODE:-}" ]; then
  server=false
  desktop=false
  for arg in "$@"; do
    case "$arg" in
      sandbox|--|--print-startup-config|--startup-oauth|--listen|--listen=*|--stdio) exec "$bin" "$@" ;;
      app-server) server=true ;;
      --analytics-default-enabled) desktop=true ;;
    esac
  done
  if "$server" && "$desktop"; then
    # Preserve the desktop -> signed app-server parent chain. Only the
    # stdio relay runs in the background, with the desktop's original stdin.
    socket=${quote(dir)}/desktop-$$.sock
    exec 3<&0
    "$AGENT_RELAY_NODE" ${quote(bridge)} "$$" "$socket" <&3 3<&- &
    exec 3<&-
    unset AGENT_RELAY_NODE AGENT_RELAY_CODEX_BIN CODEX_CLI_PATH
    exec "$bin" "$@" --listen "unix://$socket" </dev/null >/dev/null
  fi
fi
exec "$bin" "$@"
`;

// Keep the path stable across restarts, even with multiple app bundles.
const path = join(dir, 'codex-' + createHash('sha256').update(script).digest('hex').slice(0, 16));
const temp = path + '.' + randomUUID();
writeFileSync(temp, script, { mode: 0o700, flag: 'wx' });
renameSync(temp, path);
console.log(path);
