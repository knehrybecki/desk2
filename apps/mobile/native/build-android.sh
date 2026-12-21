#!/usr/bin/env bash
# Builds Rust static archives consumed by the Android CMake JNI bridge.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE/desk-iroh"
: "${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to NDK 27.1.12297006}"
command -v cargo >/dev/null
cargo ndk --version >/dev/null
TARGET_DIR="${CARGO_TARGET_DIR:-$HERE/desk-iroh/target}"
OUT="$HERE/../modules/desk-iroh/android/rustlibs"
if [ "$#" -eq 0 ]; then set -- arm64-v8a x86_64; fi
for abi in "$@"; do
  case "$abi" in
    arm64-v8a) triple=aarch64-linux-android ;;
    x86_64) triple=x86_64-linux-android ;;
    *) echo "Unsupported ABI: $abi (use arm64-v8a or x86_64)" >&2; exit 1 ;;
  esac
  # Rust targets must be provisioned explicitly by CI/local setup, not during Gradle.
  CARGO_TARGET_DIR="$TARGET_DIR" RUSTFLAGS="${RUSTFLAGS:-} -C relocation-model=pic" \
    cargo ndk --target "$abi" --platform 24 build --locked --release
  mkdir -p "$OUT/$abi"
  cp "$TARGET_DIR/$triple/release/libdesk_iroh.a" "$OUT/$abi/libdesk_iroh.a"
done
