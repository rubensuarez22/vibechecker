import { createRequire } from 'node:module';
import Parser from 'web-tree-sitter';

// web-tree-sitter fijado en 0.22.6: tree-sitter-wasms 0.1.13 compila sus gramáticas
// con tree-sitter-cli ~0.20/0.22, y web-tree-sitter 0.25+ rechaza ese ABI antiguo.
// OJO: en Node 25.9 el proceso `node` plano aborta (OOM de V8 al optimizar el wasm de Swift
// en segundo plano, exit 133) tras varios parseos; `node --liftoff-only` lo evita
// (v8.setFlagsFromString en runtime no surte efecto). El CLI debe arrancar con esa bandera.
const require = createRequire(import.meta.url);

let swiftParser: Promise<Parser> | undefined;

/** Carga web-tree-sitter y la gramática Swift una sola vez y reutiliza la promesa. */
export function loadSwiftParser(): Promise<Parser> {
  swiftParser ??= (async () => {
    await Parser.init();
    const wasm = require.resolve('tree-sitter-wasms/out/tree-sitter-swift.wasm');
    const swift = await Parser.Language.load(wasm);
    const parser = new Parser();
    parser.setLanguage(swift);
    return parser;
  })().catch((err: unknown) => {
    swiftParser = undefined; // no cachear un fallo de inicialización
    throw err;
  });
  return swiftParser;
}
