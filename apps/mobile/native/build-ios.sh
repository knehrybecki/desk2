#!/bin/sh
# Builds the Rust iroh client for the iOS simulator and device and packs both into
# modules/desk-iroh/ios/DeskIroh.xcframework (a build product, not committed).
# Set CARGO_TARGET_DIR to keep build output outside the repo.
set -eu
cd "$(dirname "$0")/desk-iroh"
TARGET_DIR="${CARGO_TARGET_DIR:-target}"
OUT="$(cd ../.. && pwd)/modules/desk-iroh/ios/DeskIroh.xcframework"
HDR="$(mktemp -d)"
cp desk_iroh.h "$HDR/"
cat > "$HDR/module.modulemap" <<'MAP'
module DeskIrohC {
  header "desk_iroh.h"
  export *
}
MAP
rustup target add aarch64-apple-ios-sim aarch64-apple-ios
for t in aarch64-apple-ios-sim aarch64-apple-ios; do
  cargo build --release --target "$t"
done
rm -rf "$OUT"
xcodebuild -create-xcframework \
  -library "$TARGET_DIR/aarch64-apple-ios-sim/release/libdesk_iroh.a" -headers "$HDR" \
  -library "$TARGET_DIR/aarch64-apple-ios/release/libdesk_iroh.a" -headers "$HDR" \
  -output "$OUT"
rm -rf "$HDR"
