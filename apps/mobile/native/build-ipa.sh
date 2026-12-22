#!/bin/bash
# Builds the Release app from the generated Xcode project and packs it unsigned: build-ipa.sh <file.ipa>
# Run native/build-ios.sh and "expo prebuild --platform ios" first. Set DERIVED_DATA to keep build output elsewhere.
set -euo pipefail
OUT="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/../ios"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
DERIVED_DATA="${DERIVED_DATA:-$WORK/derived}"

pod install
xcodebuild -workspace Desk.xcworkspace -scheme Desk -configuration Release -sdk iphoneos \
  -destination 'generic/platform=iOS' -derivedDataPath "$DERIVED_DATA" CODE_SIGNING_ALLOWED=NO -quiet build

APP="$DERIVED_DATA/Build/Products/Release-iphoneos/Desk.app"
# Without the bundled JS the app would look for a development server.
test -s "$APP/main.jsbundle"
mkdir "$WORK/Payload"
cp -R "$APP" "$WORK/Payload/"
rm -f "$OUT"
(cd "$WORK" && zip -qry "$OUT" Payload)
echo "Packed $OUT"
