import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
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

interface Ctx {
  f: number; s: number; dir: Piece['dir']; counts: number[]; others: number[];
}
const slicesOf = (c: Ctx, g: number): number => Math.ceil(c.counts[g]! / 4);
const has = (c: Ctx, g: number, s: number, role: number): boolean => c.counts[g]! > s * 4 + role;
/** Elige (feature, rebanada) de forma determinista: propia o de otra feature acoplada. */
function pick(c: Ctx, n: number, k: number): { g: number; s: number } {
  const g = k % 3 === 0 || c.others.length === 0 ? c.f : c.others[(n + k) % c.others.length]!;
  return { g, s: (c.s * 3 + n + k) % slicesOf(c, g) };
}
const ent = (t: { g: number; s: number }): string => `F${t.g}Item${t.s}`;
const repoT = (t: { g: number; s: number }): string => `F${t.g}Repository${t.s}`;

/** Métodos de relleno con referencias a tipos del proyecto, llenando exactamente `budget` líneas. */
function filler(budget: number, c: Ctx, seed: number): string[] {
  const out: string[] = [];
  const ints: string[] = [];
  let n = seed * 100;
  const block = (kind: number): string[] => {
    const e1 = ent(pick(c, n, 1)), t2 = pick(c, n, 2), e2 = ent(t2), e3 = ent(pick(c, n, 3));
    const r1 = repoT(pick(c, n, 4)), r2 = repoT(t2);
    switch (kind) {
      case 0: ints.push(`tweak${n}`); return SMALL(n);
      case 1: ints.push(`rule${n}`); return BIG(n);
      case 2: return [
        `    func sync${n}(_ other: ${e1}, with repo: ${r2}) -> Int {`,
        `        let copy = ${e3}(id: ${n}, name: "n${n}", score: ${n % 9})`,
        `        var total = other.update(${n % 5}) + copy.configure(1)`,
        `        for item in repo.load() {`, `            total += item.load()`, `        }`,
        `        guard total > 0 else { return 0 }`, `        return total + other.save()`, `    }`];
      case 3: return [
        `    func fan${n}(_ items: [${e1}], _ extra: ${e2}) -> Int {`,
        `        items.forEach { _ = $0.update(${n % 4}) }`,
        `        let ids = items.map { $0.load() }`, `        var sum = 0`, `        for id in ids { sum += id }`,
        `        if extra.save() > sum { sum = extra.configure(${n % 3}) }`, `        return sum`, `    }`];
      case 4: return [
        `    func move${n}(from source: ${r1}, to target: ${r2}) throws -> Int {`,
        `        var moved = 0`, `        for item in source.load() {`,
        `            let clone = ${e2}(id: item.id, name: item.name, score: item.score)`,
        `            try target.save(clone)`, `            moved += clone.update(${n % 5})`, `        }`,
        `        return moved`, `    }`];
      case 5: {
        const t = pick(c, n, 6);
        if (!has(c, t.g, t.s, 2)) return block(3);
        return [
          `    func run${n}(_ useCase: F${t.g}LoadItem${t.s}UseCase, limit: Int) -> Int {`,
          `        let items = useCase.load()`, `        var count = 0`, `        for item in items {`,
          `            if item.score > limit { count += item.configure(${n % 3}) }`, `        }`,
          `        return count + useCase.update(limit)`, `    }`];
      }
      case 6: {
        if (ints.length < 2) return block(2);
        return [
          `    func chain${n}() -> Int {`,
          `        let first = ${ints[ints.length - 1]}(${n % 5 + 1})`,
          `        let second = ${ints[ints.length - 2]}(${n % 3 + 1})`,
          `        if first > second { return first - second }`, `        return first + second`, `    }`];
      }
      default: { // solo en Data: construye una implementación concreta
        const t = pick(c, n, 7);
        if (c.dir !== 'Data' || !has(c, t.g, t.s, 1)) return block(4);
        return [
          `    func build${n}() -> Int {`, `        let repo = F${t.g}RepositoryImpl${t.s}()`,
          `        let items = repo.load()`, `        _ = items.map { $0.configure(${n % 4}) }`,
          `        return items.count + repo.update(${n % 5})`, `    }`];
      }
    }
  };
  const order = [2, 3, 0, 4, 5, 2, 3, 6, 1, 4, 7, 5];
  for (let i = 0; ; i++) {
    let b = block(order[i % order.length]!);
    if (b.length + 1 > budget) b = SMALL(n);
    if (b.length + 1 > budget) break;
    out.push('', ...b);
    budget -= b.length + 1;
    n++;
  }
  for (let k = 0; k < budget; k++) out.push(`    // pad ${seed}.${k}`); // ajuste exacto
  return out;
}

function slicePiece(f: number, s: number, role: number, features: number, long = false): Piece {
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
        '    func load() -> Int { id }', '    func save() -> Int { score }',
        '    func update(_ delta: Int) -> Int { score + delta }', '    func configure(_ value: Int) -> Int { id + value }',
      ],
      tail: ['}'],
    };
  }
  if (role === 1) {
    const tail = ['}', '', `extension ${item} {`, '    func render() -> String { name }', '}'];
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
        '        store.append(item)', '    }', '',
        `    func update(_ delta: Int) -> Int { store.count + delta }`,
        `    func configure(_ value: Int) -> Int { store.count * value }`,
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
        '', '    func update(_ delta: Int) -> Int { load().count + delta }',
        '    func configure(_ value: Int) -> Int { load().count * value }',
        ...cross,
        ...(long ? longFunction(item) : []),
      ],
      tail: ['}'],
    };
  }
  const violates = (f * 3 + s) % 7 === 0; // presentación -> datos
  return {
    dir: 'Presentation', name: `${item}ViewModel.swift`,
    head: [
      'import Foundation', '',
      `final class ${item}ViewModel {`, `    private let useCase: ${useCase}`, `    private(set) var items: [${item}] = []`,
      ...(violates ? [`    private let data = ${impl}()`] : []), '',
      `    init(useCase: ${useCase}) {`, '        self.useCase = useCase', '    }', '',
      '    func load() {', '        items = useCase.load()', '    }', '',
      '    func update(_ delta: Int) -> Int { items.count + delta }',
      '    func configure(_ value: Int) -> Int { items.count * value }',
      ...(violates ? ['', '    func refresh() -> Int {', '        data.load().count', '    }'] : []),
    ],
    tail: ['}', '', `extension ${item} {`, '    func render(prefix: String) -> String { prefix + name }', '}'],
  };
}

/** Función larga (60+ líneas) con muchas ramas, para ejercitar las métricas. */
function longFunction(item: string): string[] {
  const out = ['', `    func longFlow(_ items: [${item}]) -> Int {`, '        var total = 0'];
  for (let i = 0; i < 14; i++) {
    out.push(`        if items.count > ${i} {`, `            total += items[${i}].score * ${i + 1}`,
      `        } else if total > ${i * 3} {`, `            total -= ${i}`, '        }');
  }
  out.push('        return total', '    }');
  return out;
}

function render(p: Piece, target: number, seed: number, c: Ctx): string {
  const fixed = p.head.length + p.tail.length;
  const lines = [...p.head, ...filler(Math.max(0, target - fixed), c, seed), ...p.tail];
  return lines.join('\n') + '\n';
}

const MARKER = '.vibechecker-bench';

export async function generateProject(dir: string, files = 800, linesPerFile = 80): Promise<void> {
  // solo se borra un directorio vacío o uno creado antes por este generador
  const entries = await readdir(dir).catch(() => [] as string[]);
  if (entries.length > 0 && !entries.includes(MARKER)) {
    throw new Error(`${dir} no está vacío y no es un proyecto generado (falta ${MARKER})`);
  }
  await rm(dir, { recursive: true, force: true });
  const root = join(dir, 'Sources', 'Bench');
  await mkdir(root, { recursive: true });
  await writeFile(join(dir, MARKER), 'generated by bench/generate.ts\n');
  await writeFile(join(dir, 'Package.swift'), [
    '// swift-tools-version:5.9', 'import PackageDescription', '',
    'let package = Package(', '    name: "Bench",', '    products: [.library(name: "Bench", targets: ["Bench"])],',
    '    targets: [.target(name: "Bench", path: "Sources/Bench")]', ')', '',
  ].join('\n'));

  const features = Math.min(40, Math.max(2, Math.round(files / 25)), files);
  const counts = Array.from({ length: features }, (_, f) => Math.floor(files / features) + (f < files % features ? 1 : 0));
  const writes: Promise<void>[] = [];
  for (let f = 0; f < features; f++) {
    // cada feature acopla con 2-3 más (distintas de sí misma)
    const others = [...new Set([1, 3, 7].map((d) => (f + d) % features))].filter((g) => g !== f);
    for (let j = 0; j < counts[f]!; j++) {
      const s = Math.floor(j / 4);
      const role = j % 4;
      const outlierType = files >= 100 && f === 0 && s === 0 && role === 1; // clase de 300+ líneas
      const outlierFunc = files >= 100 && f === 0 && s === 0 && role === 2; // función de 60+ líneas
      const piece = slicePiece(f, s, role, features, outlierFunc);
      const dirName = piece.dir;
      const out = join(root, `Feature${f}`, dirName, piece.name);
      const target = outlierType ? Math.max(linesPerFile, 320) : outlierFunc ? linesPerFile + 70 : linesPerFile;
      const text = render(piece, target, f * 1000 + j, { f, s, dir: dirName, counts, others });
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
