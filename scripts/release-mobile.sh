#!/bin/bash
# The phone release, built on the owner's Mac: release-mobile.sh android | ios | draft
#   android  the APK, signed with the private key
#   ios      the IPA without a signature: a signed one names the owner's devices and is not for the public
#   draft    puts both into the draft release mobile-v<version>
# Needs, once, for Android: ~/desk-android.p12 (or DESK_ANDROID_KEYSTORE) and its password in the keychain:
#   security add-generic-password -s desk-android -a desk -w
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
OUT="$MOBILE/build/release"
VERSION="$(node -p "require('$MOBILE/app.json').expo.version")"
export CI=1 EXPO_NO_TELEMETRY=1
cd "$ROOT"
mkdir -p "$OUT"

sum() { (cd "$OUT" && shasum -a 256 "$1" > "$1.sha256"); }

android() {
  local store="${DESK_ANDROID_KEYSTORE:-$HOME/desk-android.p12}" name="desk-$VERSION-android.apk"
  local apk="$MOBILE/android/app/build/outputs/apk/release/app-release.apk" signer
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  signer="$(find "$ANDROID_HOME/build-tools" -name apksigner | sort -V | tail -1)"
  # Before the long build: without the key there is nothing to release.
  test -f "$store"
  security find-generic-password -s desk-android -a desk > /dev/null
  (cd "$MOBILE" && pnpm exec expo prebuild --platform android --no-install)
  (cd "$MOBILE/android" && ./gradlew :desk-iroh:testDebugUnitTest :app:assembleRelease \
    -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain)
  # The password goes to the signer alone, never to the output.
  KEYSTORE_PASSWORD="$(security find-generic-password -s desk-android -a desk -w)" \
    "$signer" sign --ks "$store" --ks-type PKCS12 --ks-key-alias desk --ks-pass env:KEYSTORE_PASSWORD "$apk"
  node scripts/verify-android-apk.mjs "$apk"
  if "$signer" verify --print-certs "$apk" | grep -q "CN=Android Debug"; then
    echo "The APK still has the debug key" >&2
    exit 1
  fi
  cp "$apk" "$OUT/$name"
  sum "$name"
}

ios() {
  local name="desk-$VERSION-ios-unsigned.ipa"
  bash "$MOBILE/native/build-ios.sh"
  (cd "$MOBILE" && pnpm exec expo prebuild --platform ios --no-install)
  bash "$MOBILE/native/build-ipa.sh" "$OUT/$name"
  sum "$name"
}

draft() {
  local notes file
  notes="$(mktemp)"
  for file in "desk-$VERSION-android.apk" "desk-$VERSION-ios-unsigned.ipa"; do
    (cd "$OUT" && shasum -a 256 --check "$file.sha256")
  done
  node scripts/release-meta.mjs | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).body)' > "$notes"
  GH_REPO=knehrybecki/desk2 GITHUB_SHA="$(git rev-parse "mobile-v$VERSION^{commit}")" \
    bash scripts/publish-mobile.sh "mobile-v$VERSION" "$OUT" "$notes"
  rm -f "$notes"
}

case "${1:-}" in
  android | ios | draft) "$1" ;;
  *) echo "Use: release-mobile.sh android | ios | draft" >&2; exit 2 ;;
esac
