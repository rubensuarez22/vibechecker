# Vendored tree-sitter-swift grammar (WASM)

`tree-sitter-swift.wasm` is the Swift grammar compiled for `web-tree-sitter` 0.22.6.

- Source: npm `tree-sitter-swift@0.7.1` (MIT, see `LICENSE`) plus `scanner.patch`.
- Built with `tree-sitter-cli@0.27.2` (`build --wasm`) from the package's pre-generated
  `parser.c`, which is ABI 14: loadable by web-tree-sitter 0.22.6. Regenerating `parser.c`
  with CLI 0.27 would produce ABI 15, which needs web-tree-sitter >= 0.25.
- sha256: `d88fb0e5be846484b715ba6305c1f59a31533b7dfc06b4f6d899991496a182af`
- Node names are the same as upstream 0.7.1.

## Why patched / why not `tree-sitter-wasms`

- `tree-sitter-wasms@0.1.13` ships an old emscripten build that makes V8 on Node 24/25
  abort ("Fatal process out of memory: Zone"). This build works on Node 22, 24 and 25
  with no flags, and is about 2x faster.
- Upstream's external scanner (<= 0.7.1) has bugs that corrupt later parses in the same
  process under web-tree-sitter: `create()` returns `calloc(0, ...)`, `deserialize()` does
  not reset `ongoing_raw_str_hash_count` for short buffers, and the `BANG` entry uses
  `1UL <<` (32-bit `unsigned long` in wasm) instead of `1ULL <<`.

## Rebuild

    scripts/build-swift-wasm.sh

Network is needed: on first run tree-sitter-cli fetches its binary and the wasm toolchain
(wasi-sdk, binaryen; ~180 MB, into `~/.cache/tree-sitter`) from GitHub releases. A clean rebuild reproduces the sha256 above.
