# Contributing

Thanks for helping. Agent Relay is small; the easiest way to keep it working is to keep changes focused and tested.

## Before you start

- For anything bigger than a fix, open an issue first so we can agree on the approach.
- Read [docs/how-it-works.md](docs/how-it-works.md). The daemon controls coding agents that may run with full access on someone's Mac, so changes to pairing, encryption, the relay, or anything the phone can make the Mac do get extra scrutiny.

## Making a change

1. Fork the repository and create a branch.
2. Make the change, with tests where the behaviour can be tested (`*.test.ts` next to the code, run with vitest).
3. Run the checks:

   ```sh
   npm run typecheck && npm test
   (cd apps/mobile && npx tsc --noEmit && npx expo lint)
   ```

4. Open a pull request describing what changed and how you tested it. For app changes, say which platform and version you tried it on and add a screenshot.

## Conventions

- TypeScript everywhere, strict mode. No new dependencies without a reason; prefer the platform and Expo modules.
- User-facing text goes through i18n: `apps/mobile/src/i18n/{en,zh}.ts` for the app, `apps/daemon/src/i18n.ts` for the daemon and CLI. English is the source; keep the Chinese entries complete.
- Comments explain why, not what. Keep the README and `docs/` in sync with behaviour.
- Never commit credentials, signing keys, or personal paths and IDs.

## Releases

Maintainers tag releases; CI builds and publishes the app. See [docs/releasing.md](docs/releasing.md).
