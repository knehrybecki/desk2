#!/bin/sh
# Compiles ClientRegistry.swift with its tests (no Expo, no native library) and runs them.
set -e
here=$(cd "$(dirname "$0")" && pwd)
out=${TMPDIR:-/tmp}/desk-registry-tests
mkdir -p "$out"
swiftc -swift-version 5 -module-cache-path "$out/mc" "$here/../ClientRegistry.swift" "$here/main.swift" -o "$out/registry-tests"
"$out/registry-tests"
