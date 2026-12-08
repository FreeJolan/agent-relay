# Development

## Setup

```sh
npm install                  # Node.js 22 or newer
npm run typecheck            # daemon, relay, packages, tools
npm test                     # vitest: daemon, packages and the app's pure modules
(cd apps/mobile && npx tsc --noEmit && npx expo lint)
```

All three must pass before a pull request is merged; CI runs the same commands.

## Daemon

```sh
npm run agent-relay -- run          # in the foreground, logging JSON lines to stdout
npm run agent-relay -- sessions     # what the adapters see, without any network
npm run agent-relay -- read <sessionId>
npm run agent-relay -- doctor
```

`AGENT_RELAY_HOME` points the daemon at another state folder than `~/.agent-relay`, which is handy for a second, throw-away daemon while testing (pair a test phone with it, revoke it afterwards). `ORCA_CLI_COMMAND` points it at another `orca` executable.

The LaunchAgent (`npm run agent-relay -- install`) runs the daemon from the checkout it was installed from; run `install` again after pulling to restart it with the new code (`doctor` warns when the running version is older than the code).

## App

```sh
cd apps/mobile
npx expo start               # dev server; pairing by paste works in the web build too
```

Text lives in `src/i18n/en.ts` (the source of keys) and `src/i18n/zh.ts`; components get `t` from `useT()`. Keep pure modules free of hooks: pass `t` in.

### Android

`scripts/build-android.sh` builds and signs a release APK into `apps/mobile/dist/`. It needs the Android SDK, JDK 17 and a signing keystore of your own; see the variables at the top of the script. An APK signed with another key can't update an installed one, so uninstall the official app before installing your own build.

The app checks for updates in release builds only (Settings → Updates), against `AGENT_RELAY_UPDATE_URL` (default `https://agent-relay.site/dl/latest.json`).

### iOS

iOS builds go through [EAS](https://docs.expo.dev/eas/). The Expo account and project come from the environment (`app.config.ts`), so for a fork create your own EAS project and export `EXPO_OWNER` and `EAS_PROJECT_ID` before running `eas`. For a local, unsigned device build (for a simulator farm that re-signs apps), run `npx expo prebuild -p ios`, `pod install` in `ios/`, then build `generic/platform=iOS` with `CODE_SIGNING_ALLOWED=NO` and zip `Payload/AgentRelay.app` into an `.ipa`.

## Relay

```sh
npm run relay:deploy         # bundle with esbuild, then vercel build + deploy --prebuilt
```

## Probes

`tools/probes` holds simulators used while building and testing:

```sh
npm run app -w @agent-relay/probes                 # a simulated phone: pairs once, then list / read / watch
npx tsx tools/probes/src/m2.ts <command>           # list, send, answer, decide, history, targets, create, stop, changes, change, health
npx tsx tools/probes/src/usage.ts [minutes]        # keeps a session open and reports what it received
```

The simulated phone keeps its pairing in `~/.agent-relay/probe/`.
