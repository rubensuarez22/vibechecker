import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Generador determinista de un paquete SwiftPM sintético (sin aleatoriedad: todo sale de índices).
// Cada feature se compone de "rebanadas" de 4 archivos (roles):
//   0 Domain/Item+Repository  1 Data/RepositoryImpl  2 Domain/UseCase  3 Presentation/ViewModel
// Un rol solo referencia roles menores de su rebanada, así que cualquier recorte compila.

interface Piece {
  dir: 'Domain' | 'Data' | 'Presentation';
  name: string;
  head: string[]; // hasta dentro del cuerpo del tipo, donde se inserta el relleno
  tail: string[]; // cierre del tipo y extras
}

const SMALL = (n: number): string[] => [
  `    func tweak${n}(_ value: Int) -> Int {`,
  `        if value > ${n % 9} { return value - ${n % 5} }`,
  `        return value + ${(n % 3) + 1}`,
  `    }`,
];

const BIG = (n: number): string[] => [
  `    func rule${n}(_ value: Int) -> Int {`,
  `        guard value > ${n % 7} else { return 0 }`,
  `        var total = 0`,
  `        for step in 0..<value {`,
  `            if step % 2 == 0 { total += step } else { total -= 1 }`,
  `        }`,
  `        switch total {`,
  `        case 0: return ${(n % 4) + 1}`,
  `        default: return total`,
  `        }`,
  `    }`,
];

/** Métodos de relleno (con if/guard/for/switch) que ocupan como máximo `budget` líneas. */
function filler(budget: number, seed: number): string[] {
  const out: string[] = [];
  let n = seed * 100;
  for (;;) {
    const big = BIG(n);
    const block = n % 3 !== 0 && big.length + 1 <= budget ? big : SMALL(n);
    if (block.length + 1 > budget) break;
    out.push('', ...block);
    budget -= block.length + 1;
    n++;
  }
  return out;
}

function slicePiece(f: number, s: number, role: number, features: number): Piece {
  const P = `F${f}`;
  const item = `${P}Item${s}`;
  const repo = `${P}Repository${s}`;
  const impl = `${P}RepositoryImpl${s}`;
  const useCase = `${P}LoadItem${s}UseCase`;
  if (role === 0) {
    return {
      dir: 'Domain', name: `${item}.swift`,
      head: [
        'import Foundation', '',
        `struct ${item}: Equatable {`, '    let id: Int', '    var name: String', '    var score: Int', '}', '',
        `protocol ${repo} {`, `    func load() -> [${item}]`, `    func save(_ item: ${item}) throws`, '}', '',
        `extension ${item} {`,
      ],
      tail: ['}'],
    };
  }
  if (role === 1) {
    const tail = ['}'];
    if ((f + s) % 11 === 0) { // ciclo de 2 tipos
      tail.push('', `final class ${P}CacheA${s} {`, `    var peer: ${P}CacheB${s}?`, '}', '',
        `final class ${P}CacheB${s} {`, `    var peer: ${P}CacheA${s}?`, '}');
    }
    if (s % 5 === 0) { // doble de prueba solo en DEBUG
      tail.push('', '#if DEBUG', `final class Fake${impl}: ${repo} {`, `    var items: [${item}] = []`,
        `    func load() -> [${item}] { items }`, `    func save(_ item: ${item}) throws { items.append(item) }`, '}', '#endif');
    }
    return {
      dir: 'Data', name: `${impl}.swift`,
      head: [
        'import Foundation', '',
        `enum ${P}Failure${s}: Error { case empty }`, '',
        `final class ${impl}: ${repo} {`, `    private var store: [${item}] = []`, '    init() {}', '',
        `    func load() -> [${item}] {`, '        if store.isEmpty { return [] }', '        return store', '    }', '',
        `    func save(_ item: ${item}) throws {`, `        guard !item.name.isEmpty else { throw ${P}Failure${s}.empty }`,
        '        store.append(item)', '    }',
      ],
      tail,
    };
  }
  if (role === 2) {
    const o = (f + features - 1) % features; // otra feature (features >= 2 salvo files=1)
    const cross = features > 1
      ? ['', `    func related(_ other: F${o}Item0) -> Bool {`, '        other.score > 0', '    }'] : [];
    return {
      dir: 'Domain', name: `${useCase}.swift`,
      head: [
        'import Foundation', '',
        `struct ${useCase} {`, `    let repository: ${repo}`, '',
        `    func load() -> [${item}] {`, '        let items = repository.load()', `        var result: [${item}] = []`,
        '        for item in items {', '            if item.score > 0 { result.append(item) }', '        }', '        return result', '    }',
        ...cross,
      ],
      tail: ['}'],
    };
  }
  const violates = s % 6 === 0; // presentación -> datos
  return {
    dir: 'Presentation', name: `${item}ViewModel.swift`,
    head: [
      'import Foundation', '',
      `final class ${item}ViewModel {`, `    private let useCase: ${useCase}`, `    private(set) var items: [${item}] = []`,
      ...(violates ? [`    private let data = ${impl}()`] : []), '',
      `    init(useCase: ${useCase}) {`, '        self.useCase = useCase', '    }', '',
      '    func load() {', '        items = useCase.load()', '    }',
      ...(violates ? ['', '    func refresh() -> Int {', '        data.load().count', '    }'] : []),
    ],
    tail: ['}'],
  };
}

function render(p: Piece, target: number, seed: number): string {
  const fixed = p.head.length + p.tail.length;
  const lines = [...p.head, ...filler(Math.max(0, target - fixed), seed), ...p.tail];
  return lines.join('\n') + '\n';
}

export async function generateProject(dir: string, files = 800, linesPerFile = 80): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  const root = join(dir, 'Sources', 'Bench');
  await mkdir(root, { recursive: true });
  await writeFile(join(dir, 'Package.swift'), [
    '// swift-tools-version:5.9', 'import PackageDescription', '',
    'let package = Package(', '    name: "Bench",', '    products: [.library(name: "Bench", targets: ["Bench"])],',
    '    targets: [.target(name: "Bench", path: "Sources/Bench")]', ')', '',
  ].join('\n'));

  const features = Math.min(40, Math.max(2, Math.round(files / 25)), files);
  const writes: Promise<void>[] = [];
  for (let f = 0; f < features; f++) {
    const count = Math.floor(files / features) + (f < files % features ? 1 : 0);
    for (let j = 0; j < count; j++) {
      const piece = slicePiece(f, Math.floor(j / 4), j % 4, features);
      const out = join(root, `Feature${f}`, piece.dir, piece.name);
      const text = render(piece, linesPerFile, f * 1000 + j);
      writes.push(mkdir(dirname(out), { recursive: true }).then(() => writeFile(out, text)));
    }
  }
  await Promise.all(writes);
}

// CLI: tsx bench/generate.ts <dir> [files] [lines]
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, files, lines] = process.argv.slice(2);
  if (!dir) throw new Error('uso: tsx bench/generate.ts <dir> [files] [lines]');
  await generateProject(dir, files ? Number(files) : undefined, lines ? Number(lines) : undefined);
}
