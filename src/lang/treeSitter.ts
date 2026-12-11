import { fileURLToPath } from 'node:url';
import Parser from 'web-tree-sitter';

// web-tree-sitter fijado en 0.22.6 (ABI 14). La gramática Swift es un wasm propio y parcheado
// en vendor/tree-sitter-swift/ (ver su README.md); no usar tree-sitter-wasms.
// vendor/ queda dos niveles por encima tanto de src/lang/ como de dist/lang/.
const SWIFT_WASM = fileURLToPath(
  new URL('../../vendor/tree-sitter-swift/tree-sitter-swift.wasm', import.meta.url),
);

let swiftParser: Promise<Parser> | undefined;

/** Carga web-tree-sitter y la gramática Swift una sola vez y reutiliza la promesa. */
export function loadSwiftParser(): Promise<Parser> {
  swiftParser ??= (async () => {
    await Parser.init();
    const swift = await Parser.Language.load(SWIFT_WASM);
    const parser = new Parser();
    parser.setLanguage(swift);
    return parser;
  })().catch((err: unknown) => {
    swiftParser = undefined; // no cachear un fallo de inicialización
    throw err;
  });
  return swiftParser;
}
