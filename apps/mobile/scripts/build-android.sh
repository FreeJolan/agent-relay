#!/bin/sh
# Builds a release APK and signs it with your own key (the prebuild template would sign release
# builds with the public debug keystore). Output: apps/mobile/dist/agent-relay-<version>.apk
#
#   ARCHS=arm64-v8a,x86_64 apps/mobile/scripts/build-android.sh
#
# Needs the Android SDK, JDK 17 and a keystore:
#   ANDROID_KEYSTORE           path to the .jks       (default ~/.agent-relay/android/release.jks)
#   ANDROID_KEYSTORE_PASSWORD  its password           (default: storePassword in keystore.properties next to it)
#   ANDROID_KEY_ALIAS          the key's alias        (default agent-relay)
#   JAVA_HOME_17               a JDK 17               (default ~/.agent-relay/tools/jdk-17)
#   ANDROID_HOME               the Android SDK        (default ~/Library/Android/sdk)
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
TOOLS="$HOME/.agent-relay/tools"
KEYDIR="$HOME/.agent-relay/android"

export JAVA_HOME="${JAVA_HOME_17:-$TOOLS/jdk-17/Contents/Home}"
# A separate Gradle home by default: global init scripts in ~/.gradle/init.d may not support Gradle 9.
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$TOOLS/gradle-home}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export NODE_ENV=production
export EXPO_NO_TELEMETRY=1
ARCHS="${ARCHS:-arm64-v8a}"
KEYSTORE="${ANDROID_KEYSTORE:-$KEYDIR/release.jks}"
KEY_ALIAS="${ANDROID_KEY_ALIAS:-agent-relay}"
if [ -z "${ANDROID_KEYSTORE_PASSWORD:-}" ]; then
  ANDROID_KEYSTORE_PASSWORD=$(sed -n 's/^storePassword=//p' "$(dirname "$KEYSTORE")/keystore.properties")
fi
export ANDROID_KEYSTORE_PASSWORD
[ -f "$KEYSTORE" ] || { echo "No keystore at $KEYSTORE (set ANDROID_KEYSTORE)" >&2; exit 1; }

cd "$ROOT"
# Always sync: app.json changes (version, versionCode, plugins) only reach android/ through prebuild.
npx expo prebuild --platform android --no-install
(cd android && ./gradlew assembleRelease -PreactNativeArchitectures="$ARCHS" --console=plain)

BUILD_TOOLS=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
VERSION=$(node -p "require('./app.json').expo.version")
UNSIGNED=android/app/build/outputs/apk/release/app-release.apk
OUT="dist/agent-relay-$VERSION.apk"
mkdir -p dist

"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-key-alias "$KEY_ALIAS" --ks-pass env:ANDROID_KEYSTORE_PASSWORD --out "$OUT" "$UNSIGNED"
"$BUILD_TOOLS/apksigner" verify --print-certs "$OUT" | grep -E "Signer.*certificate (DN|SHA-256 digest)"
BUILT=$("$BUILD_TOOLS/aapt2" dump badging "$OUT" | sed -n "s/.*versionName='\\([^']*\\)'.*/\\1/p" | head -1)
if [ "$BUILT" != "$VERSION" ]; then
  echo "APK says versionName=$BUILT but app.json says $VERSION" >&2
  exit 1
fi
echo "APK: $ROOT/$OUT"
