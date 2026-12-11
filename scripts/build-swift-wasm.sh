#!/bin/bash
# Rebuilds the vendored tree-sitter-swift.wasm (npm tree-sitter-swift@0.7.1 + scanner patch).
# Needs node/npm and network. On first run tree-sitter-cli downloads its own binary (npm
# postinstall, from GitHub releases) and the wasm toolchain (wasi-sdk, binaryen; ~180 MB, also
# from GitHub) into ~/.cache/tree-sitter.
# usage: scripts/build-swift-wasm.sh [patch] [out.wasm]
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PATCH=${1:-$ROOT/vendor/tree-sitter-swift/scanner.patch}
OUT=${2:-$ROOT/vendor/tree-sitter-swift/tree-sitter-swift.wasm}
PATCH=$(cd "$(dirname "$PATCH")" && pwd)/$(basename "$PATCH")
mkdir -p "$(dirname "$OUT")"; OUT=$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
npm pack --silent tree-sitter-swift@0.7.1 >/dev/null
tar xzf tree-sitter-swift-0.7.1.tgz
cd package
patch -p1 < "$PATCH"
npx --yes tree-sitter-cli@0.27.2 build --wasm -o "$OUT" .
echo "built $OUT"; shasum -a 256 "$OUT"
