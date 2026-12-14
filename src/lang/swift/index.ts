import type { Node, Parser, Tree } from 'web-tree-sitter';
import type { FastAnalyzer, FileFacts } from '../analyzer.js';
import { loadSwiftParser } from '../treeSitter.js';
import { functionStats } from './complexity.js';
import { debugRanges } from './debugRegions.js';
import { extractDecls } from './declarations.js';
import { extractRefs } from './references.js';
import { resolve, resolveSteps } from './resolve.js';

/** Archivos más grandes (en bytes UTF-8) se omiten sin parsear: `skipped: 'too-large'`. */
export const MAX_FILE_BYTES = 1_000_000;
/** Tope por archivo para el parser (µs); si se agota, el archivo queda con parseError. */
export const PARSE_TIMEOUT_MICROS = 1_000_000;

let timeoutMicros = PARSE_TIMEOUT_MICROS;
/** Solo tests: cambia el tope de parseo (`undefined` restaura PARSE_TIMEOUT_MICROS). */
export function setParseTimeoutMicrosForTests(micros: number | undefined): void {
  timeoutMicros = micros ?? PARSE_TIMEOUT_MICROS;
}

let parser: Parser | undefined;

/** Módulos importados (`import UIKit`, `import struct Foo.Bar` -> `Foo`), en orden. */
function importsOf(root: Node): string[] {
  const out: string[] = [];
  for (const c of root.namedChildren) {
    if (c.type !== 'import_declaration') continue;
    const id = c.namedChildren.find((k) => k.type === 'identifier');
    const mod = id?.namedChildren.find((k) => k.type === 'simple_identifier')?.text ?? id?.text;
    if (mod) out.push(mod);
  }
  return out;
}

/** Capa rápida de Swift (tree-sitter). Usar `loadSwiftFast()` antes de `analyzeFile`. */
export const swiftFast: FastAnalyzer = {
  language: 'swift',
  extensions: ['.swift'],

  analyzeFile(relFile: string, source: string): FileFacts {
    if (!parser) throw new Error('swiftFast.analyzeFile: el parser Swift no está cargado; espera a loadSwiftFast() antes');
    if (Buffer.byteLength(source, 'utf8') > MAX_FILE_BYTES) {
      return { file: relFile, decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: false, skipped: 'too-large' };
    }
    const failed: FileFacts = { file: relFile, decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: true };
    let tree: Tree | null = null;
    try {
      // Tope de tiempo, solo de respaldo: desde web-tree-sitter 0.25.3 el core ya no se cuelga
      // con textos a medio escribir. El progressCallback cancela devolviendo true; entonces
      // parse() devuelve null.
      const deadline = performance.now() + timeoutMicros / 1000;
      tree = parser.parse(source, null, { progressCallback: () => performance.now() > deadline });
      if (!tree) throw new Error('parse cancelado por tiempo');
      const decls = extractDecls(tree, source);
      return {
        file: relFile,
        decls,
        refs: extractRefs(tree, decls),
        stats: functionStats(tree),
        imports: importsOf(tree.rootNode),
        debugRanges: debugRanges(source),
        parseError: tree.rootNode.hasError,
      };
    } catch {
      // reset() es obligatorio: sin él, el siguiente parse retoma la pila de recuperación vieja
      // y construye un árbol enorme.
      // Tiempo agotado o árbol que un extractor no puede recorrer: el llamador conserva los
      // últimos hechos buenos del archivo cuando ve parseError.
      parser.reset();
      return failed;
    } finally {
      tree?.delete(); // memoria wasm
    }
  },

  resolve,
  resolveSteps,
};

/** Carga la gramática (una vez) y devuelve el adaptador listo para usar. */
export async function loadSwiftFast(): Promise<FastAnalyzer> {
  parser = await loadSwiftParser();
  return swiftFast;
}

export { swiftExact } from './exactIndex.js';
