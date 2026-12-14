import { fileURLToPath } from 'node:url';
import { Language, Parser } from 'web-tree-sitter';

// web-tree-sitter fijado en 0.27.3: corrige el bucle infinito de la recuperación de errores al
// final del archivo (core < 0.25.3) y sigue cargando gramáticas ABI 14. La gramática Swift es un
// wasm propio y parcheado en vendor/tree-sitter-swift/ (ver su README.md); no usar tree-sitter-wasms.
// vendor/ queda dos niveles por encima tanto de src/lang/ como de dist/lang/.
const SWIFT_WASM = fileURLToPath(
  new URL('../../vendor/tree-sitter-swift/tree-sitter-swift.wasm', import.meta.url),
);

let swiftParser: Promise<Parser> | undefined;

/** Carga web-tree-sitter y la gramática Swift una sola vez y reutiliza la promesa. */
export function loadSwiftParser(): Promise<Parser> {
  swiftParser ??= (async () => {
    // init() localiza su propio web-tree-sitter.wasm junto al módulo (import.meta.url).
    await Parser.init();
    const swift = await Language.load(SWIFT_WASM);
    const parser = new Parser();
    parser.setLanguage(swift);
    return parser;
  })().catch((err: unknown) => {
    swiftParser = undefined; // no cachear un fallo de inicialización
    throw err;
  });
  return swiftParser;
}
