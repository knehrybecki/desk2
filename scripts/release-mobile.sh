#!/bin/bash
# The phone release, built on the owner's Mac: release-mobile.sh <step>
#   android  the APK, signed with the private key
#   ios      the IPA without a signature: a signed one names the owner's devices and is not for the public
#   draft    puts both into the draft release mobile-v<version>
#   play     the signed AAB for Google Play
#   testflight  the signed IPA for App Store Connect and its archive; needs the Apple account in Xcode
#   play-upload [--dry-run]        sends the AAB to the internal test in Google Play, builds it first if needed
#   testflight-upload [--dry-run]  sends the archive to App Store Connect, builds it first if needed
# The files for the stores go to build/store, never into the public draft. Only the two upload steps send them.
# Needs, once, for Android: ~/desk-android.p12 (or DESK_ANDROID_KEYSTORE) and its password in the keychain:
#   security add-generic-password -s desk-android -a desk -w
# play-upload also needs the key of a Google service account: docs/RELEASE.md
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MOBILE="$ROOT/apps/mobile"
OUT="$MOBILE/build/release"
STORE="$MOBILE/build/store"
VERSION="$(node -p "require('$MOBILE/app.json').expo.version")"
export CI=1 EXPO_NO_TELEMETRY=1
cd "$ROOT"
mkdir -p "$OUT"

# After Gradle, before the private key: no permission that Desk does not use.
check_manifest() {
  node scripts/verify-android-manifest.mjs \
    "$MOBILE/android/app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml"
}

# Before a long build: who reports an answer of an AI must not see an error.
check_reports() {
  node scripts/verify-report-server.mjs
}

sum() { (cd "$OUT" && shasum -a 256 "$1" > "$1.sha256"); }

android() {
  # Android refuses an APK with a lower number than the installed one, so this needs a number like the stores.
  number_build
  export EXPO_PUBLIC_DESK_CHANNEL=apk
  local store="${DESK_ANDROID_KEYSTORE:-$HOME/desk-android.p12}" name="desk-$VERSION-android.apk"
  local apk="$MOBILE/android/app/build/outputs/apk/release/app-release.apk" signer
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  signer="$(find "$ANDROID_HOME/build-tools" -name apksigner | sort -V | tail -1)"
  # Before the long build: without the key there is nothing to release.
  test -f "$store"
  security find-generic-password -s desk-android -a desk > /dev/null
  check_reports
  (cd "$MOBILE" && pnpm exec expo prebuild --platform android --no-install)
  # Gradle does not see the channel: without --rerun it could reuse the code of a build for another place.
  (cd "$MOBILE/android" && ./gradlew :desk-iroh:testDebugUnitTest :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease \
    -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain)
  check_manifest # verify-android-manifest.mjs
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

# Grows with every commit. For a second build of the same commit set DESK_BUILD_NUMBER yourself.
number_build() {
  export DESK_BUILD_NUMBER="${DESK_BUILD_NUMBER:-$(git rev-list --count HEAD)}"
  mkdir -p "$STORE"
}

# What a build is made of, read before it starts. store-upload.mjs sends only a clean commit.
build_source() {
  if [[ -z "$(git status --porcelain)" ]]; then git rev-parse HEAD; else echo "changed files"; fi
}

# upload <store> <file> <step that builds it> [options]
upload() {
  local store="$1" file="$2" build="$3"
  shift 3
  if [[ " $* " != *" --dry-run "* ]]; then
    node scripts/store-upload.mjs "$store" "$file" --before-build "$@"
    if [[ ! -e "$file.source" ]]; then "$build"; fi
  fi
  node scripts/store-upload.mjs "$store" "$file" "$@"
}

play_upload() {
  number_build
  upload play "$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.aab" play "$@"
}

testflight_upload() {
  number_build
  apple_team
  upload testflight "$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.xcarchive" archive_ios "$@"
}

play() {
  number_build
  local source
  source="$(build_source)"
  export EXPO_PUBLIC_DESK_CHANNEL=play
  # Before the long build: Google checks that the policy the app links to is there.
  node scripts/verify-privacy-policy.mjs
  check_reports
  local store="${DESK_ANDROID_KEYSTORE:-$HOME/desk-android.p12}" out="$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.aab"
  export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  export JAVA_HOME="${JAVA_HOME:-/Applications/Android Studio.app/Contents/jbr/Contents/Home}"
  test -x "$JAVA_HOME/bin/jarsigner"
  test -f "$store"
  security find-generic-password -s desk-android -a desk > /dev/null
  rm -f "$out.source"
  (cd "$MOBILE" && pnpm exec expo prebuild --platform android --no-install)
  (cd "$MOBILE/android" && ./gradlew :desk-iroh:testDebugUnitTest :app:createBundleReleaseJsAndAssets --rerun :app:bundleRelease \
    -PreactNativeArchitectures=arm64-v8a,x86_64 --console=plain)
  check_manifest # verify-android-manifest.mjs
  cp "$MOBILE/android/app/build/outputs/bundle/release/app-release.aab" "$out"
  # Gradle signs with the debug key of the template; Google Play must get the owner's.
  zip -qd "$out" 'META-INF/*.SF' 'META-INF/*.RSA' 'META-INF/*.DSA' 'META-INF/*.EC' 'META-INF/MANIFEST.MF' || true
  KEYSTORE_PASSWORD="$(security find-generic-password -s desk-android -a desk -w)" \
    "$JAVA_HOME/bin/jarsigner" -keystore "$store" -storetype PKCS12 -storepass:env KEYSTORE_PASSWORD \
    -sigalg SHA256withRSA -digestalg SHA-256 "$out" desk > /dev/null
  local signed
  signed="$("$JAVA_HOME/bin/jarsigner" -verify -verbose:summary -certs "$out")"
  if ! grep -q "jar verified" <<< "$signed" || grep -q "CN=Android Debug" <<< "$signed"; then
    echo "The AAB does not have the private key" >&2
    exit 1
  fi
  echo "$source" > "$out.source"
  echo "Built $out"
}

# The team is in the name of the certificate that signs the Mac app.
apple_team() {
  export DESK_APPLE_TEAM="${DESK_APPLE_TEAM:-$(security find-identity -v -p codesigning | sed -nE 's/.*"Developer ID Application: .*\(([A-Z0-9]{10})\)".*/\1/p' | sort -u)}"
  [[ "$DESK_APPLE_TEAM" =~ ^[A-Z0-9]{10}$ ]] || { echo "Set DESK_APPLE_TEAM to one team" >&2; exit 1; }
}

# The archive stays: it is what goes to App Store Connect, and it has the symbols for crash reports.
archive_ios() {
  number_build
  export EXPO_PUBLIC_DESK_CHANNEL=testflight
  check_reports
  local archive="$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.xcarchive" work source
  source="$(build_source)"
  work="$(mktemp -d)"
  apple_team
  rm -rf "$archive" "$archive.source"
  bash "$MOBILE/native/build-ios.sh"
  (cd "$MOBILE" && pnpm exec expo prebuild --platform ios --no-install)
  (cd "$MOBILE/ios" && pod install)
  xcodebuild -workspace "$MOBILE/ios/Desk.xcworkspace" -scheme Desk -configuration Release \
    -destination 'generic/platform=iOS' -derivedDataPath "$work/derived" -archivePath "$archive" \
    CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$DESK_APPLE_TEAM" -allowProvisioningUpdates -quiet archive
  test -s "$archive/Products/Applications/Desk.app/main.jsbundle"
  rm -rf "$work"
  echo "$source" > "$archive.source"
  echo "Built $archive"
}

testflight() {
  archive_ios
  local work
  work="$(mktemp -d)"
  xcodebuild -exportArchive -archivePath "$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.xcarchive" -exportPath "$work" \
    -exportOptionsPlist "$MOBILE/native/export-store-ios.plist" -allowProvisioningUpdates
  mv "$work/Desk.ipa" "$STORE/desk-$VERSION-$DESK_BUILD_NUMBER.ipa"
  rm -rf "$work"
  echo "Built $STORE/desk-$VERSION-$DESK_BUILD_NUMBER.ipa"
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
  android | ios | draft | play | testflight) "$1" ;;
  play-upload) play_upload "${@:2}" ;;
  testflight-upload) testflight_upload "${@:2}" ;;
  *) echo "Use: release-mobile.sh android | ios | draft | play | testflight | play-upload | testflight-upload" >&2; exit 2 ;;
esac
