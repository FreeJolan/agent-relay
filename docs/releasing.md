# Releasing

The app and the daemon share one version (`node scripts/version.mjs` prints it). A release is a tag on `main`; CI does the rest.

## Cutting a release

1. Open a pull request that sets the version and says what changed:

   ```sh
   node scripts/version.mjs 0.7.0     # app.json version and versionCode, apps/daemon/src/version.ts
   ```

   Android's `versionCode` is derived from the version (0.7.0 → 700), so minor and patch stay below 100.

   Add a `## 0.7.0 — <date>` section to both [CHANGELOG.md](../CHANGELOG.md) and [CHANGELOG.zh-CN.md](../CHANGELOG.zh-CN.md): a few lines for people using the app, in Markdown. The app shows them before an update and in Settings → Updates → Changelog, and the GitHub release starts with the English ones. The release fails if either file lacks the section.

2. Merge it once CI is green, then tag the merge commit:

   ```sh
   git switch main && git pull
   git tag v0.7.0 && git push origin v0.7.0
   ```

3. The **Release** workflow then:

   - runs the checks and confirms the tag matches the version in the code and both changelogs have notes for it;
   - builds and signs the Android APK and publishes a GitHub release with it, its SHA-256, the changelog's notes and the list of merged pull requests;
   - redeploys the relay with the new download: `https://agent-relay.site/dl/agent-relay-<version>.apk` and the manifest the app checks, `https://agent-relay.site/dl/latest.json`, which also carries the notes of the last 12 releases in both languages;
   - builds the iOS app on EAS and submits it to TestFlight.

Installed Android apps notice the release within a few hours (or at once from Settings → Updates) and offer to install it. TestFlight delivers the iOS build to testers once Apple has processed it (usually 10 to 30 minutes).

If something fails after the GitHub release exists, fix it and run **Deploy relay** by hand (Actions → Deploy relay → Run workflow), or delete the release and tag and push the tag again.

## How updates reach users

| | Android | iOS |
| --- | --- | --- |
| Where it is installed from | The APK from agent-relay.site or GitHub Releases | TestFlight |
| How the app learns about a release | Checks `dl/latest.json` on launch and every 6 hours, or when asked | The same check; TestFlight also notifies testers |
| How it is installed | The app downloads the APK, checks its SHA-256 and opens Android's installer; Android refuses an APK signed with a different key | Opens TestFlight |
| What's new | Settings → Updates shows the notes of every release since the installed one before you install; after an update the session list offers a look at them | The same, once a release is offered; the changelog is always in Settings |

Some Android vendors add their own checks before installing an app from outside their store (Huawei, for example, asks for the phone's account password); the app hands the APK to the system installer and the rest is up to the phone.

The relay itself deploys with each release, so a relay change ships with the app version that needs it. Keep the relay compatible with the previous app version: phones update at their own pace.

## Optional Android mirror

An Android mirror serves the same signed APK under `/dl/`. The phone uses the version, exact size and SHA-256 from the configured update manifest. It never needs a pairing token to fetch an APK.

On Debian with Python 3.9+, systemd and Nginx, copy the files from `apps/relay/mirror/` to the server. From the copied directory, run the following as root.

```sh
install -d /opt/agent-relay
install -m 0644 sync.py /opt/agent-relay/sync-downloads.py
install -m 0644 agent-relay-downloads.service agent-relay-downloads.timer /etc/systemd/system/
install -m 0644 downloads.conf /etc/nginx/snippets/agent-relay-downloads.conf
systemctl daemon-reload
systemctl start agent-relay-downloads.service
systemctl enable --now agent-relay-downloads.timer
```

The service fetches `https://agent-relay.site/dl/latest.json` every five minutes. For a fork, set `AGENT_RELAY_SITE_URL` to the original HTTPS site in a systemd service override. The mirror verifies the size and SHA-256 before replacing files and keeps the previous APK for downloads in progress.

Add `include /etc/nginx/snippets/agent-relay-downloads.conf;` inside the existing HTTPS server block and run `nginx -t && systemctl reload nginx`. Check that a request for `Range: bytes=0-262143` returns HTTP 206 with the expected Content-Range. Then set the repository variable `ANDROID_MIRROR_URL` and run **Deploy relay**. The next release also picks up the variable. To withdraw the mirror, clear the variable and redeploy.

The manifest keeps `android.url` for older apps. From 0.10.1, tapping download starts a race for the same 256 KiB at the resume offset. The app saves the first valid range, cancels the other requests and continues in 2 MiB pieces. A stalled or failed piece retries on another route. If the final checksum differs, the phone discards the file and retries once from the original URL alone.

## Secrets and variables

Set these in the repository's Settings → Secrets and variables → Actions. Account IDs are secrets too, so they are masked in the public workflow logs. Jobs whose credentials are missing are skipped with a warning.

| Name | Kind | What |
| --- | --- | --- |
| `ANDROID_KEYSTORE_BASE64` | secret | The release keystore (`base64 < release.jks`). Keep a backup: without it, installed apps can't be updated. |
| `ANDROID_KEYSTORE_PASSWORD` | secret | Its password |
| `ANDROID_KEY_ALIAS` | variable | Optional, default `agent-relay` |
| `VERCEL_TOKEN` | secret | A Vercel access token for the team that owns the relay project |
| `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | secrets | From `apps/relay/.vercel/project.json` after `vercel link` |
| `SITE_URL` | variable | Optional, default `https://agent-relay.site` |
| `ANDROID_MIRROR_URL` | variable | Optional public HTTPS origin for Android downloads, e.g. `https://mirror.example.com`. The URL appears in the public manifest. |
| `UPDATE_URL` | variable | Optional, the manifest the app checks, default `https://agent-relay.site/dl/latest.json` |
| `IOS_INSTALL_URL` | variable | Optional, a public TestFlight or App Store link shown on the site and in the app |
| `IOS_RELEASE` | variable | `true` to build and submit the iOS app |
| `EXPO_TOKEN` | secret | An Expo access token that can see the project: a personal access token of the account that owns it (expo.dev → Account settings → Access tokens), or a robot of the organization that owns it. A robot of another organization fails with `Entity Not Authorized`. |
| `EXPO_OWNER`, `EAS_PROJECT_ID` | secrets | The Expo account and EAS project |
| `APPLE_TEAM_ID`, `APPLE_TEAM_TYPE` | secrets | The Apple developer team (`APPLE_TEAM_TYPE` is `INDIVIDUAL` or `COMPANY_OR_ORGANIZATION`) |
| `ASC_APP_ID` | secret | The app's Apple ID in App Store Connect |
| `ASC_API_KEY_P8_BASE64`, `ASC_KEY_ID`, `ASC_ISSUER_ID` | secrets | An App Store Connect team API key (App Manager role) for signing and TestFlight uploads |

## Releasing by hand

Everything CI does also works locally, which helps when CI is down:

```sh
# Android: signs with ~/.agent-relay/android/release.jks unless ANDROID_KEYSTORE is set
apps/mobile/scripts/build-android.sh
node scripts/changelog.mjs 0.7.0 > /tmp/notes.md
gh release create v0.7.0 apps/mobile/dist/agent-relay-0.7.0.apk --notes-file /tmp/notes.md --generate-notes
npm run relay:deploy                     # needs `vercel link` in apps/relay

# iOS: with the variables above exported (and the key at EXPO_ASC_API_KEY_PATH)
cd apps/mobile
node scripts/eas-submit-profile.mjs      # writes the App Store Connect settings into eas.json
npx eas-cli@28.2.0 build -p ios --profile production --non-interactive --auto-submit
git checkout eas.json                    # don't commit them
```
