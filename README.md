# Agent Relay

Follow your Mac’s coding sessions from your phone. Send text and images, answer questions, approve commands, start or stop tasks, and review changes. Messages are end-to-end encrypted through a relay you host yourself.

Supported agents:

| Agent | Read | Send / answer / approve | New task | Stop |
| --- | --- | --- | --- | --- |
| Claude Code in [Orca](https://github.com/stablyai/orca) chats | ✓ shown like Orca's desktop chat: tool calls, diffs, reasoning, images | ✓ with images; model, effort, plan mode, slash commands, /compact, rename | ✓ with a model | ✓ |
| [Antigravity](https://antigravity.google) desktop | ✓ with reasoning, images and artifacts | ✓ with images; model and thinking level | ✓ with a model | ✓ |
| [Codex desktop](docs/agents.md#codex-desktop) | ✓ history, images, unread state | ✓ text, images, queue, steer, questions, one-time command approvals, model, effort, compact, rename | ✓ in a local project | ✓ |

**To control Codex**, quit the desktop app and run `npm run codex` from this checkout. Open Codex normally for read-only access. [Setup and limitations](docs/agents.md#codex-desktop)

The app is in English and Chinese (it follows the phone's language; you can switch in Settings).

## How it works

```
phone app ──WebSocket──▶ relay (Vercel Function) ──REST/SSE──▶ Upstash Redis ◀──REST/SSE── daemon on your Mac
```

- **Daemon** (`apps/daemon`): runs on the Mac as a LaunchAgent, reads sessions from Orca, Antigravity and Codex, and carries out what the phone asks. It only makes outbound HTTPS requests to Upstash; nothing listens on your network.
- **Relay** (`apps/relay`): a small WebSocket function on Vercel that forwards opaque frames between the phone and Upstash pub/sub. Nothing runs while the app is closed.
- **App** (`apps/mobile`): an Expo (React Native) app for Android and iOS.
- **End-to-end encryption**: the phone and the Mac agree on keys when you scan the pairing QR code (X25519, XChaCha20-Poly1305). The relay and Upstash only ever see device IDs and ciphertext.

More detail: [docs/how-it-works.md](docs/how-it-works.md) · [docs/agents.md](docs/agents.md).

## Get started

You need a Mac with Node.js 22+, a [Vercel](https://vercel.com) account and an [Upstash](https://upstash.com) Redis database (the free tiers are enough for one person).

1. **Deploy your relay**, following [docs/self-hosting.md](docs/self-hosting.md). You end up with a relay URL such as `wss://relay.example.com/api/ws` and an env file with the Upstash credentials.
2. **Install the daemon on your Mac:**

   ```sh
   git clone https://github.com/FreeJolan/agent-relay.git && cd agent-relay
   npm install
   npm run agent-relay -- init --env-file apps/relay/.env.local --relay-url wss://relay.example.com/api/ws
   npm run agent-relay -- install          # LaunchAgent: starts at login, restarts if it stops
   npm run agent-relay -- hooks install    # answer questions and send messages from the phone
   npm run agent-relay -- doctor           # checks everything the phone relies on
   ```

3. **Install the app.** Android: download the APK from [agent-relay.site](https://agent-relay.site) or the [latest release](https://github.com/FreeJolan/agent-relay/releases/latest); the app updates itself from then on (Settings → Updates) and shows what changed ([CHANGELOG.md](CHANGELOG.md)). iOS: there is no public App Store build yet; build it yourself with EAS ([docs/development.md](docs/development.md)).
4. **Pair:** run `npm run agent-relay -- pair` on the Mac and scan the QR code with the app. A code works once, for 10 minutes.

Manage phones with `npm run agent-relay -- devices` and `npm run agent-relay -- revoke <deviceId>`. A revoked phone erases its keys and everything it showed.

## CLI

```sh
npm run agent-relay -- <command>
```

| Command | What it does |
| --- | --- |
| `init --env-file <path> [--relay-url <url>]` | Writes `~/.agent-relay/config.json` (0600) with the Upstash credentials and the relay URL |
| `pair [--name <name>] [--png <file>]` | Shows a one-time pairing QR code and waits for the phone |
| `devices`, `revoke <deviceId>` | Lists or revokes paired phones |
| `install`, `uninstall`, `status` | Manages the LaunchAgent `dev.agent-relay.daemon` |
| `hooks install\|uninstall\|status` | Adds or removes the Claude Code and Antigravity hooks and the Antigravity sidecar |
| `doctor [--json]` | Self-check with a fix for every problem |
| `sessions [--json]`, `read <sessionId>` | Lists sessions or prints one session's newest history |
| `run` | Runs the daemon in the foreground |

The CLI prints English, or Chinese when your locale is Chinese (`AGENT_RELAY_LANG=en` or `zh` overrides it).

## Privacy and security

- Pairing pins the phone's public key on the Mac; everything after the handshake is sealed with keys only the two devices hold.
- The daemon serves only paired devices, only diffs files `git status` lists, and only serves artifacts from a conversation's own folder.
- Every remote action (messages, answers, new tasks, stops) is logged to `~/.agent-relay/audit.log` on the Mac.
- See [SECURITY.md](SECURITY.md) for the threat model and how to report a vulnerability.

## Development

```sh
npm install
npm run typecheck && npm test
(cd apps/mobile && npx tsc --noEmit && npx expo lint)
```

The repository is an npm workspace: `apps/daemon`, `apps/relay`, `apps/mobile`, and shared packages in `packages/` (`protocol`, `crypto`, `transport`, `client`, `i18n`). See [docs/development.md](docs/development.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
