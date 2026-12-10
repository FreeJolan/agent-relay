# How it works

```
phone app ──WebSocket──▶ relay (Vercel Function) ──REST/SSE──▶ Upstash Redis ◀──REST/SSE── daemon on the Mac
```

## Components

| Path | What |
| --- | --- |
| `apps/daemon` | The Mac side: adapters for Orca, Antigravity and Codex, the long-running service, pairing, the LaunchAgent installer, hooks, the CLI |
| `apps/relay` | Vercel project: WebSocket gateway (`src/ws.ts`), health check, connectivity check page |
| `apps/mobile` | Expo (React Native) app |
| `packages/protocol` | Relay frames, channels, the session model and the app-level protocol |
| `packages/crypto` | Pairing offer and proof, the sealed channel (pure JavaScript, works in Node and React Native) |
| `packages/transport` | Upstash REST client: commands, PUBLISH, SUBSCRIBE over Server-Sent Events, a reconnecting subscriber |
| `packages/client` | Phone-side logic shared by the app and the test probes: pairing, `RelayClient`, `SessionStore` |
| `packages/i18n` | The tiny translation runtime used by the app, the daemon and the CLI |
| `tools/probes` | Simulators and measurement scripts used during development |

## Message flow

- The daemon keeps one SSE subscription to `to:mac:<machineId>`. Phones publish to it through the relay; the daemon publishes its answers to `to:phone:<deviceId>`, which the relay subscribes to for each open phone connection.
- A phone connection starts with `auth` (device ID and token, checked against the device record in Redis), then carries opaque frames. Connections are replaced before Vercel's maximum function duration.
- The phone says `hello` on every fresh connection; the Mac answers with a full session snapshot, then pushes `sessions_patch` diffs and the history of the session the phone has open.
- `hello` lists the optional protocol parts the app understands (`features`). With `rich-history` the Mac adds tool details (commands, diffs, task lists), reasoning, notices and image references to history events, and after the first full window pushes only what changed (`history.from`); apps that don't list it get the older, plainer history. Images are fetched one at a time with `read_image`. With `visuals` an Orca chat's inline page (`::orca-visual{…}`, which the Mac turns into Markdown for every app) ends with a link the app opens with `read_visual`.
- Opening a session sends `watch_session`; the Mac pushes its newest window of history (about 50 events, 25-70 KB with tool details) and then what changes while it stays open. The phone keeps the last 30 conversations it opened (in its cache folder, cleared on unpair) and shows them at once next time; its `watch_session.have` lists a digest per event seq (`describeHistory`), so the Mac sends only what changed since, or the whole window with `reset` when the phone's copy can't be continued. Image references carry their pixel size so the phone can lay them out before they load.
- `Session.unread` marks sessions with something nobody has looked at (see [agents.md](agents.md) for where it comes from per agent). A session open on a phone counts as read as things arrive; `mark_read` marks one read or unread by hand.
- Images the phone sends go up in pieces (`upload_image`, at most 192 KiB each) to `~/.agent-relay/uploads/` (removed after two days) and are named by their upload ids in `send_message.images`. `session_options` / `set_session_option` read and change a session's model, effort and plan mode; `compact_session` and `rename_session` act on Orca chats.

## Pairing and encryption

- `agent-relay pair` creates a one-time offer (relay URL, Mac public key, device ID, token, secret, expiry) and shows it as a QR code. The token lets the phone connect to the relay; the device record expires in 10 minutes unless pairing completes.
- The phone generates its own X25519 key pair and proves it saw the QR secret with an HMAC bound to its public key. The Mac pins the phone's public key.
- After that every frame is sealed with XChaCha20-Poly1305 using keys derived from the pinned pair; the relay and Redis only see device IDs and ciphertext. Replays and stale frames (clock skew over 10 minutes) are rejected.
- `agent-relay revoke` deletes the device record and the pinned key; the phone then wipes its keys and everything it showed.

## The daemon

- **Always:** one SSE subscription with a self-published heartbeat every 2 idle minutes (so a silently dead stream is noticed), and `caffeinate -i` so the Mac does not idle-sleep (a closed lid still sleeps unless the Mac is on power with an external display).
- **While a phone is online** (said `hello`, heartbeat within 60 s, relay connection open): checks every 3 s and re-lists a source only when its files changed (Orca at most every 5 s) or its list is a minute old; pushes list diffs; pushes the open session's history when its transcript changes (at most every 4 s).
- **Right after the phone sends a message or stops a turn:** re-lists at 0.4, 1.5 and 4 s and checks the open session's transcript every 0.6 s for 20 s, pushing the first few changes at once. Sends are idempotent per `clientMsgId`, but only a delivered send is remembered: retrying a failed one tries again.
- **With no phone online** it publishes nothing; every 4 minutes it checks the sources' files and re-lists only a source whose files changed, so a fresh snapshot is ready the moment the app opens.
- **Self-check:** the Orca, Antigravity and Codex checks of `agent-relay doctor` run 20 s after start, on `hello` when the last run is over 10 minutes old, and every 10 minutes while a phone is online. Problems show above the session list on the phone; Settings → Mac self-check shows the whole report.
- **Language:** the phone sends its language in `hello`; health checks and errors are rendered in it.
- **State** lives in `~/.agent-relay/` (0700): `config.json`, `identity.json` (the Mac's key pair), `devices.json` (pinned phone keys), `pending/`, `audit.log`. Logs: `~/Library/Logs/agent-relay/daemon.log`.

## Usage and cost

Measured with `tools/probes/src/usage.ts` (the app left open on a busy running session) and Upstash's own counter:

| | Upstash commands | Upstash traffic | Vercel |
| --- | --- | --- | --- |
| App closed | ~720 a day (the daemon's channel heartbeat) | — | nothing runs |
| App open | ~460 an hour | ~6 MB an hour | one function instance while connected |

Upstash bills PUBLISH, GET and SUBSCRIBE; messages delivered on a subscription are not counted. Four hours of app use a day is about 80K commands and 0.7 GB a month, well inside the free plan. On Vercel, a connected phone keeps one function with 1 GB provisioned memory (about $0.013 per GB-hour in `sin1`), plus cents of CPU and transfer.

The daemon logs `upstash_usage` every hour and its commands per phone session in `polling_stopped`.
