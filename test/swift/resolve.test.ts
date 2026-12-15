import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import type { FastAnalyzer, FileFacts, ResolveContext } from '../../src/lang/analyzer.js';
import type { GraphEdge, GraphNode } from '../../src/model/graph.js';
import { loadSwiftFast, setParseTimeoutMicrosForTests } from '../../src/lang/swift/index.js';
import { loadSwiftParser } from '../../src/lang/treeSitter.js';
import { extractDecls } from '../../src/lang/swift/declarations.js';
import { extractRefs } from '../../src/lang/swift/references.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));

interface ExpectedEdge { from: string; to: string; kind: string; confidence: string; candidates?: string[] }
const expected = JSON.parse(readFileSync(join(BASIC, 'expected.json'), 'utf8')) as { fast: ExpectedEdge[] };

const key = (e: ExpectedEdge): string => `${e.from} -> ${e.to} :${e.kind}`;
/** Forma comparable de una arista: from, to, kind, confidence y candidates (si hay). */
const shape = (edges: readonly (GraphEdge | ExpectedEdge)[]): ExpectedEdge[] =>
  edges
    .map((e) => ({
      from: e.from, to: e.to, kind: e.kind, confidence: e.confidence,
      ...(e.candidates ? { candidates: e.candidates } : {}),
    }))
    .sort((a, b) => key(a).localeCompare(key(b)));

/** ctx trivial de la Tarea 4: todo bajo Sources/Basic, sin capa, producción. */
const ROOT = 'Sources/Basic';
const trivialCtx: ResolveContext = {
  sourceRootOf: () => ROOT,
  place: (f) => ({
    groups: (f.startsWith(`${ROOT}/`) ? f.slice(ROOT.length + 1) : f).split('/').slice(0, -1),
    layer: null,
    layerGuessed: false,
  }),
  originOf: () => 'production',
};
/** Para fuentes en línea: raíz '' y grupos = carpetas. */
const flatCtx: ResolveContext = {
  sourceRootOf: () => '',
  place: (f) => ({ groups: f.split('/').slice(0, -1), layer: null, layerGuessed: false }),
  originOf: () => 'production',
};

function swiftFilesUnder(dir: string): string[] {
  return (readdirSync(join(BASIC, dir), { recursive: true }) as string[])
    .map((p) => posix.join(dir, p.split('\\').join('/')))
    .filter((p) => p.endsWith('.swift'))
    .sort();
}

let fast: FastAnalyzer;
beforeAll(async () => { fast = await loadSwiftFast(); });

function analyze(sources: Record<string, string>): Map<string, FileFacts> {
  return new Map(Object.entries(sources).map(([f, s]) => [f, fast.analyzeFile(f, s)]));
}
function graphOf(sources: Record<string, string>, ctx: ResolveContext = flatCtx) {
  const { nodes, edges } = fast.resolve(analyze(sources), ctx);
  return { nodes, edges, byId: new Map(nodes.map((n) => [n.id, n])) };
}
const basicSources = (): Record<string, string> =>
  Object.fromEntries(swiftFilesUnder('Sources').map((f) => [f, readFileSync(join(BASIC, f), 'utf8')]));

describe('swiftFast + resolve sobre fixtures/swift/Basic/Sources', () => {
  it('produce exactamente las aristas de expected.fast', () => {
    const { edges } = graphOf(basicSources(), trivialCtx);
    expect(shape(edges)).toEqual(shape(expected.fast));
  });

  it('cada arista tiene id, evidencia y extremos que existen', () => {
    const { edges, byId } = graphOf(basicSources(), trivialCtx);
    for (const e of edges) {
      expect(e.id).toBe(`${e.from}->${e.to}:${e.kind}`);
      expect(byId.has(e.from)).toBe(true);
      expect(byId.has(e.to)).toBe(true);
      expect(e.evidence.line).toBeGreaterThan(0);
    }
    const warm = edges.find((e) => e.from.endsWith('#CheckoutViewModel.warm()'))!;
    expect(warm.evidence).toEqual({ file: 'Sources/Basic/Presentation/CheckoutViewModel.swift', line: 15 });
  });

  it('nodos de grupo, tipo, función y propiedad con su padre; ids únicos', () => {
    const { nodes, byId } = graphOf(basicSources(), trivialCtx);
    expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
    expect(byId.get('group:Sources/Basic')).toMatchObject({ kind: 'group', name: 'Basic', parent: null, origin: 'production' });
    expect(byId.get('group:Sources/Basic/Data')).toMatchObject({ kind: 'group', name: 'Data', parent: 'group:Sources/Basic' });
    expect(byId.get('Sources/Basic/Data/Cache.swift#Cache')).toMatchObject({
      kind: 'type', symbolKind: 'class', name: 'Cache', parent: 'group:Sources/Basic/Data',
      file: 'Sources/Basic/Data/Cache.swift', range: { startLine: 1, endLine: 4 }, nameLine: 1, origin: 'production',
    });
    expect(byId.get('Sources/Basic/Data/Cache.swift#Cache.load()')).toMatchObject({
      kind: 'function', symbolKind: 'function', name: 'load()', parent: 'Sources/Basic/Data/Cache.swift#Cache',
    });
    expect(byId.get('Sources/Basic/Data/Cache.swift#Cache.store')).toMatchObject({
      kind: 'property', symbolKind: 'property', parent: 'Sources/Basic/Data/Cache.swift#Cache',
    });
    expect(byId.get('Sources/Basic/Data/Cache.swift#Cache')!.layer).toBeUndefined();
    expect(nodes.filter((n) => n.kind === 'type')).toHaveLength(8);
  });

  it('un nodo dentro de #if DEBUG tiene origin debug (y sus miembros también)', () => {
    const { byId } = graphOf(basicSources(), trivialCtx);
    expect(byId.get('Sources/Basic/Data/FakeOrderRepository.swift#FakeOrderRepository')!.origin).toBe('debug');
    expect(byId.get('Sources/Basic/Data/FakeOrderRepository.swift#FakeOrderRepository.submit(_:)')!.origin).toBe('debug');
    expect(byId.get('Sources/Basic/Data/OrderRepository.swift#OrderRepository')!.origin).toBe('production');
  });
});

describe('swiftFast.analyzeFile', () => {
  it('FileFacts completo: decls, refs, stats, imports, debugRanges, parseError', () => {
    const src = '#if canImport(UIKit)\nimport UIKit\n#endif\nimport Foundation\n#if DEBUG\nstruct A { func f() { g() } }\n#endif\n';
    const f = fast.analyzeFile('X/A.swift', src);
    expect(f.file).toBe('X/A.swift');
    expect(f.imports).toEqual(['UIKit', 'Foundation']);
    expect(f.debugRanges).toEqual([{ startLine: 5, endLine: 7 }]);
    expect(f.decls.map((d) => d.qualified)).toEqual(['A', 'A.f()']);
    expect(f.refs).toEqual([{ fromQualified: 'A.f()', kind: 'call', name: 'g', labels: [], line: 6 }]);
    expect(f.stats).toEqual([{ qualified: 'A.f()', lines: 1, complexity: 1 }]);
    expect(f.parseError).toBe(false);
    expect(f.skipped).toBeUndefined();
  });

  it('archivo de más de 1 MB: skipped too-large, listas vacías, en < 50 ms', () => {
    const line = 'let value = computeSomething(alpha: 1, beta: 2, gamma: 3)\n';
    const src = line.repeat(Math.ceil(1_200_000 / line.length));
    expect(Buffer.byteLength(src)).toBeGreaterThan(1_200_000 - line.length);
    const t0 = performance.now();
    const f = fast.analyzeFile('Gen/Huge.swift', src);
    const ms = performance.now() - t0;
    expect(f).toEqual({
      file: 'Gen/Huge.swift', decls: [], refs: [], stats: [], imports: [], debugRanges: [],
      parseError: false, skipped: 'too-large',
    });
    expect(ms).toBeLessThan(50);
  });

  it('sintaxis rota: parseError en los hechos y en los nodos', () => {
    const { nodes } = graphOf({ 'A.swift': 'struct A {\n  let x: Int\n  func f() { let = }\n}\n' });
    const types = nodes.filter((n) => n.kind !== 'group');
    expect(types.map((n) => n.id)).toEqual(['A.swift#A', 'A.swift#A.x', 'A.swift#A.f()']);
    for (const n of types) expect(n.parseError).toBe(true);
    const ok = graphOf({ 'B.swift': 'struct B {}\n' }).byId.get('B.swift#B')!;
    expect(ok.parseError).toBeUndefined();
  });

  it('referencias: anotaciones, genéricos, constructores y llamadas con receptor', () => {
    const src = [
      'struct A: P {',
      '  let b: B',
      '  var g: Box<Item>?',
      '  func f(x y: Repo, _ z: [Elem]) -> Ret {',
      '    let r = Repo()',
      '    r.save(id: 1)',
      '    y.load { _ in }',
      '    $0.go()',
      '    self.b.run()',
      '    helper(1)',
      '    Factory.make()',
      '    let w = Gen<Arg>()',
      '    Outer.Inner.make()',
      '    super.go()',
      '  }',
      '}',
    ].join('\n');
    const refs = fast.analyzeFile('A.swift', src).refs;
    const show = refs.map((r) => `${r.fromQualified}|${r.kind}|${r.name}|${(r.labels ?? []).join(',')}|${r.receiver ?? ''}|${r.line}`);
    expect(show).toEqual([
      'A.b|type|B|||2',
      'A.g|type|Box|||3',
      'A.g|type|Item|||3',
      'A.f(x:_:)|type|Repo|||4',
      'A.f(x:_:)|type|Elem|||4',
      'A.f(x:_:)|type|Ret|||4',
      'A.f(x:_:)|construct|Repo|||5',
      'A.f(x:_:)|member-call|save|id|Repo|6',
      'A.f(x:_:)|member-call|load|*|Repo|7',
      'A.f(x:_:)|member-call|go|||8',
      'A.f(x:_:)|member-call|run||B|9',
      'A.f(x:_:)|call|helper|_||10',
      'A.f(x:_:)|member-call|make||Factory|11',
      'A.f(x:_:)|construct|Gen|||12',
      'A.f(x:_:)|type|Arg|||12',
      'A.f(x:_:)|member-call|make||Outer.Inner|13',
    ]);
  });

  it('lanza un error claro si se llama antes de loadSwiftFast', async () => {
    vi.resetModules();
    const fresh = await import('../../src/lang/swift/index.js');
    expect(() => fresh.swiftFast.analyzeFile('A.swift', 'struct A {}')).toThrow(/loadSwiftFast/);
  });
});

describe('resolve: reglas', () => {
  const edgesOf = (sources: Record<string, string>) => shape(graphOf(sources).edges);

  it('extensión en el mismo archivo: un solo nodo, conformances fusionadas', () => {
    const { nodes, edges, byId } = graphOf({
      'A.swift': 'struct A {}\nextension A: P {\n  func x() {}\n}\n',
      'P.swift': 'protocol P {}\n',
    });
    expect(nodes.filter((n) => n.id === 'A.swift#A')).toHaveLength(1);
    expect(byId.get('A.swift#A')!.symbolKind).toBe('struct');
    expect(byId.get('A.swift#A.x()')!.parent).toBe('A.swift#A');
    expect(shape(edges)).toEqual([{ from: 'A.swift#A', to: 'P.swift#P', kind: 'implements', confidence: 'probable' }]);
    expect(edges[0]!.evidence).toEqual({ file: 'A.swift', line: 2 });
  });

  it('extensión en otro archivo: miembros con id propio y padre = el tipo; conformance desde el tipo', () => {
    const { nodes, edges, byId } = graphOf({
      'Model/A.swift': 'struct A {}\n',
      'Model/P.swift': 'protocol P { func y() }\n',
      'Ext/A+P.swift': 'extension A: P {\n  func y() {}\n}\n',
    });
    expect(byId.has('Ext/A+P.swift#A')).toBe(false);
    expect(byId.get('Ext/A+P.swift#A.y()')).toMatchObject({ kind: 'function', parent: 'Model/A.swift#A' });
    expect(nodes.some((n) => n.symbolKind === 'extension')).toBe(false);
    expect(shape(edges)).toEqual([{ from: 'Model/A.swift#A', to: 'Model/P.swift#P', kind: 'implements', confidence: 'probable' }]);
    expect(edges[0]!.evidence).toEqual({ file: 'Ext/A+P.swift', line: 1 });
  });

  it('extensión de un tipo que no es único: miembros cuelgan del grupo de su carpeta', () => {
    const { byId } = graphOf({
      'X/A.swift': 'struct A {}\n',
      'Y/A.swift': 'struct A {}\n',
      'Ext/A+.swift': 'extension A {\n  func z() {}\n}\n',
    });
    expect(byId.get('Ext/A+.swift#A.z()')!.parent).toBe('group:Ext');
  });

  it('sobrecargas que chocan en el mismo id: un solo nodo', () => {
    const { nodes } = graphOf({ 'A.swift': 'struct A {\n  func f(_ a: Int) {}\n  func f(_ b: String) {}\n}\n' });
    expect(nodes.filter((n) => n.id === 'A.swift#A.f(_:)')).toHaveLength(1);
    expect(nodes.find((n) => n.id === 'A.swift#A.f(_:)')!.range).toEqual({ startLine: 2, endLine: 2 });
  });

  it('mismo nombre de tipo en 2 archivos: ambiguous con candidatos', () => {
    expect(edgesOf({
      'X/Dup.swift': 'struct Dup {}\n',
      'Y/Dup.swift': 'struct Dup {}\n',
      'U.swift': 'struct U {\n  let d: Dup\n}\n',
    })).toEqual(shape([{
      from: 'U.swift#U.d', to: 'X/Dup.swift#Dup', kind: 'uses', confidence: 'ambiguous',
      candidates: ['X/Dup.swift#Dup', 'Y/Dup.swift#Dup'],
    }]));
  });

  it('llamada libre: método propio, si no una función global única; si no, nada', () => {
    expect(edgesOf({
      'A.swift': 'struct A {\n  func f() { g(); h(); print(1) }\n  func g() {}\n}\n',
      'G.swift': 'func g() {}\nfunc h() {}\n',
    })).toEqual(shape([
      { from: 'A.swift#A.f()', to: 'A.swift#A.g()', kind: 'calls', confidence: 'probable' },
      { from: 'A.swift#A.f()', to: 'G.swift#h()', kind: 'calls', confidence: 'probable' },
    ]));
  });

  it('receptor con tipo conocido (local inferido o estático) y sin el miembro', () => {
    expect(edgesOf({
      'Repo.swift': 'final class Repo {\n  func save() {}\n  static func make() -> Int { 0 }\n}\n',
      'Other.swift': 'final class Other {\n  func save() {}\n  func missing() {}\n}\n',
      'A.swift': 'struct A {\n  let o: Repo\n  func f() {\n    let r = Repo()\n    r.save()\n    _ = Repo.make()\n    o.missing()\n  }\n}\n',
    })).toEqual(shape([
      { from: 'A.swift#A.f()', to: 'Repo.swift#Repo', kind: 'creates', confidence: 'probable' },
      { from: 'A.swift#A.f()', to: 'Repo.swift#Repo.make()', kind: 'calls', confidence: 'probable' },
      { from: 'A.swift#A.f()', to: 'Repo.swift#Repo.save()', kind: 'calls', confidence: 'probable' },
      { from: 'A.swift#A.o', to: 'Repo.swift#Repo', kind: 'uses', confidence: 'probable' },
    ]));
  });

  it('el miembro se busca también en los supertipos del proyecto', () => {
    expect(edgesOf({
      'Base.swift': 'class Base {\n  func ping() {}\n}\n',
      'Sub.swift': 'final class Sub: Base {}\n',
      'A.swift': 'struct A {\n  func f(s: Sub) { s.ping() }\n}\n',
    })).toEqual(shape([
      { from: 'A.swift#A.f(s:)', to: 'Base.swift#Base.ping()', kind: 'calls', confidence: 'probable' },
      { from: 'A.swift#A.f(s:)', to: 'Sub.swift#Sub', kind: 'uses', confidence: 'probable' },
      { from: 'Sub.swift#Sub', to: 'Base.swift#Base', kind: 'inherits', confidence: 'probable' },
    ]));
  });

  it('sin auto-aristas: referencias al propio nodo o a su tipo ancestro se omiten', () => {
    expect(edgesOf({
      'Node.swift': 'final class Node {\n  var next: Node?\n  func clone() -> Node { Node() }\n  func again() { again() }\n}\n',
    })).toEqual(shape([]));
  });

  it('creates subsume a uses para el mismo (from, to)', () => {
    expect(edgesOf({
      'Repo.swift': 'struct Repo {}\n',
      'A.swift': 'struct A {\n  func f() {\n    let r: Repo = Repo()\n    _ = r\n  }\n}\n',
    })).toEqual(shape([{ from: 'A.swift#A.f()', to: 'Repo.swift#Repo', kind: 'creates', confidence: 'probable' }]));
  });

  it('aristas con el mismo id y alguna ambigua: se unen los candidatos, gana la primera evidencia', () => {
    const { edges } = graphOf({
      'Cache.swift': 'final class Cache {\n  func load() {}\n}\n',
      'Store.swift': 'final class Store {\n  func load() {}\n}\n',
      'A.swift': 'struct A {\n  func f(c: Cache, xs: [Int]) {\n    c.load()\n    xs.forEach { $0.load() }\n  }\n}\n',
    });
    const calls = edges.filter((e) => e.kind === 'calls');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      to: 'Cache.swift#Cache.load()', confidence: 'ambiguous',
      candidates: ['Cache.swift#Cache.load()', 'Store.swift#Store.load()'],
      evidence: { file: 'A.swift', line: 3 },
    });
  });

  it('origen de los grupos: production si algún descendiente lo es', () => {
    const ctx: ResolveContext = {
      ...flatCtx,
      originOf: (f) => (f.startsWith('T/') ? 'test' : 'production'),
    };
    const { byId } = graphOf({ 'T/A.swift': 'struct A {}\n', 'P/B.swift': 'struct B {}\n', 'P/Sub/C.swift': 'struct C {}\n' }, ctx);
    expect(byId.get('group:T')).toMatchObject({ origin: 'test', parent: null, name: 'T' });
    expect(byId.get('group:P')!.origin).toBe('production');
    expect(byId.get('group:P/Sub')).toMatchObject({ parent: 'group:P', name: 'Sub' });
    expect(byId.get('T/A.swift#A')!.parent).toBe('group:T');
  });

  it('nodos sin grupos ni raíz cuelgan de null', () => {
    const n: GraphNode = graphOf({ 'Main.swift': 'func main() {}\n' }).byId.get('Main.swift#main()')!;
    expect(n.parent).toBeNull();
  });
});

describe('fix round 1: parser acotado y árboles profundos', () => {
  const HANG = 'func f() {\n  r.save(id: 1) { _';
  const DEEP = 'struct A: P, Q<B> {\n  let b: B\n  var g: Box<Item>?\n  init(x: Int) { self.init(y: x) }\n  func f(x y: Repo, _ z: [Elem]) -> Ret where Ret: Foo {\n    let r = Repo()\n    r.save(id: 1) { _ in }\n    $0.go()\n  }\n}\n'.slice(0, 183);

  // Antes (web-tree-sitter < 0.25.3) estas entradas colgaban la recuperación de errores del core
  // (tree-sitter PR #4257) y caían en el tope de 1 s. Ahora parsean al instante con el árbol
  // tolerante a errores normal: no pasan por el tope.
  it.each([
    ['M.swift', '{e(){_'],
    ['A.swift', HANG],
  ])('entrada a medio escribir que colgaba el core (%s): parsea rápido, sin pasar por el tope', async (file, src) => {
    fast.analyzeFile('W.swift', 'struct W {}\n'); // calentamiento
    const t0 = performance.now();
    const f = fast.analyzeFile(file, src);
    expect(performance.now() - t0).toBeLessThan(200);
    // Árbol tolerante normal (raíz ERROR con la llamada dentro), no un parse cancelado: aquí no
    // hay declaraciones completas, así que analyzeFile da listas vacías con parseError.
    expect(f).toEqual({ file, decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: true });
    const parser = await loadSwiftParser();
    const t1 = performance.now();
    const tree = parser.parse(src, null, { progressCallback: () => performance.now() - t1 > 1000 });
    expect(tree).not.toBeNull();
    expect(tree!.rootNode.hasError).toBe(true);
    expect(tree!.rootNode.descendantsOfType('call_expression')).toHaveLength(1);
    tree!.delete();
    const ok = fast.analyzeFile('Cache.swift', 'final class Cache {\n  var store: Store?\n  func load() {}\n}\n');
    expect(ok.parseError).toBe(false);
    expect(ok.decls.map((d) => d.qualified)).toEqual(['Cache', 'Cache.store', 'Cache.load()']);
    expect(ok.refs).toEqual([{ fromQualified: 'Cache.store', kind: 'type', name: 'Store', line: 2 }]);
    expect(ok.stats).toEqual([{ qualified: 'Cache.load()', lines: 1, complexity: 1 }]);
  }, 10_000);

  it('el tope de tiempo sigue de respaldo: al agotarse, parseError y listas vacías; el parser sigue sirviendo', () => {
    const big = Array.from({ length: 3000 }, (_, i) => `struct S${i} { func f() { g(${i}) } }`).join('\n') + '\n';
    setParseTimeoutMicrosForTests(1);
    let f: FileFacts | undefined;
    try {
      expect(() => { f = fast.analyzeFile('Big.swift', big); }).not.toThrow();
    } finally {
      setParseTimeoutMicrosForTests(undefined);
    }
    expect(f).toEqual({ file: 'Big.swift', decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: true });
    const ok = fast.analyzeFile('Big.swift', big);
    expect(ok.parseError).toBe(false);
    expect(ok.decls).toHaveLength(6000);
    expect(fast.analyzeFile('B.swift', 'struct B {}\n').decls.map((d) => d.qualified)).toEqual(['B']);
  }, 10_000);

  it('árbol patológicamente profundo: analyzeFile no lanza', () => {
    expect(() => fast.analyzeFile('A.swift', DEEP)).not.toThrow();
  });

  it('extractRefs es iterativo: 5000 llamadas encadenadas y 5000 clausuras anidadas', async () => {
    const parser = await loadSwiftParser();
    const chain = 'struct A {\n  func f() {\n    v' + '.m()'.repeat(5000) + '\n  }\n}\n';
    let tree = parser.parse(chain)!;
    const refs = extractRefs(tree, extractDecls(tree, chain));
    tree.delete();
    expect(refs).toHaveLength(5000);
    expect(refs.every((r) => r.kind === 'member-call' && r.name === 'm' && r.fromQualified === 'A.f()')).toBe(true);
    const nested = 'struct A {\n  func f() {\n' + '{ '.repeat(5000) + 'x.y()' + ' }'.repeat(5000) + '\n  }\n}\n';
    tree = parser.parse(nested)!;
    const deep = extractRefs(tree, extractDecls(tree, nested));
    tree.delete();
    expect(deep.map((r) => `${r.fromQualified}|${r.name}`)).toEqual(['A.f()|y']);
  });
});

describe('fix round 1: receptores con ámbito', () => {
  const edgesOf = (sources: Record<string, string>) => shape(graphOf(sources).edges.filter((e) => e.kind === 'calls'));
  const lib = {
    'Repo.swift': 'final class Repo {\n  func save() {}\n}\n',
    'Other.swift': 'final class Other {\n  func save() {}\n}\n',
  };
  const amb = (from: string) => ({
    from, to: 'Other.swift#Other.save()', kind: 'calls', confidence: 'ambiguous',
    candidates: ['Other.swift#Other.save()', 'Repo.swift#Repo.save()'],
  });
  const call = (from: string, to: string) => ({ from, to, kind: 'calls', confidence: 'probable' });

  it('variable de for-in sin tipo tapa a la propiedad: receptor desconocido', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo\n  func f(others: [Other]) {\n    for repo in others { repo.save() }\n  }\n}\n' }))
      .toEqual([amb('A.swift#A.f(others:)')]);
  });

  it('parámetro de clausura: desconocido sin tipo, conocido con tipo', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo\n  func f(others: [Other]) {\n    others.forEach { repo in repo.save() }\n  }\n}\n' }))
      .toEqual([amb('A.swift#A.f(others:)')]);
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo\n  func f(others: [Other]) {\n    others.forEach { (repo: Other) in repo.save() }\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f(others:)', 'Other.swift#Other.save()')]);
  });

  it('case let y catch ligan nombres desconocidos', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo\n  func f(v: E) {\n    switch v {\n    case let .k(repo): repo.save()\n    default: break\n    }\n  }\n}\n' }))
      .toEqual([amb('A.swift#A.f(v:)')]);
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo\n  func f() {\n    do { try g() } catch let repo { repo.save() }\n  }\n}\n' }))
      .toEqual([amb('A.swift#A.f()')]);
  });

  it('los parámetros de una función anidada no se filtran a la exterior', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  func f(r: Repo) {\n    func inner(r: Other) {}\n    r.save()\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f(r:)', 'Repo.swift#Repo.save()')]);
  });

  it('un let dentro de un bloque no se filtra fuera del bloque', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  func f(r: Other) {\n    if true { let r = Repo() }\n    r.save()\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f(r:)', 'Other.swift#Other.save()')]);
  });

  it('guard let x = x e if let conservan el tipo; x!.m() también', () => {
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo?\n  func f() {\n    guard let repo = repo else { return }\n    repo.save()\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f()', 'Repo.swift#Repo.save()')]);
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo?\n  func f() {\n    if let r = repo { r.save() }\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f()', 'Repo.swift#Repo.save()')]);
    expect(edgesOf({ ...lib, 'A.swift': 'struct A {\n  let repo: Repo?\n  func f() {\n    repo!.save()\n  }\n}\n' }))
      .toEqual([call('A.swift#A.f()', 'Repo.swift#Repo.save()')]);
  });

  it('T() con T parámetro genérico no crea nada', () => {
    expect(shape(graphOf({ 'T.swift': 'struct T {}\n', 'A.swift': 'struct A {\n  func f<T: P>() -> T {\n    T()\n  }\n}\n' }).edges)).toEqual([]);
  });
});

describe('fix round 1: nombres con punto y orden de nodos', () => {
  it('extensión de un tipo externo con punto no cae en el tipo del proyecto con el mismo último segmento', () => {
    const { edges, byId } = graphOf({
      'Model/Configuration.swift': 'struct Configuration {}\nprotocol Themed {}\n',
      'UI/Button+Style.swift': 'import UIKit\nextension UIButton.Configuration: Themed {\n  static func primary() -> Int { 0 }\n}\n',
    });
    expect(byId.get('UI/Button+Style.swift#UIButton.Configuration.primary()')!.parent).toBe('group:UI');
    expect(shape(edges)).toEqual([]);
  });

  it('referencia de tipo calificada externa no resuelve al tipo del proyecto', () => {
    expect(shape(graphOf({ 'Data.swift': 'struct Data {}\n', 'U.swift': 'struct U {\n  let d: Foundation.Data\n}\n' }).edges)).toEqual([]);
  });

  it('nombres con punto del proyecto sí resuelven (Outer.Inner)', () => {
    const { edges, byId } = graphOf({
      'Outer.swift': 'struct Outer {\n  struct Inner {\n    static func make() {}\n  }\n}\n',
      'Ext.swift': 'extension Outer.Inner {\n  func z() {}\n}\n',
      'U.swift': 'struct U {\n  let i: Outer.Inner\n  func f() {\n    _ = Outer.Inner()\n    Outer.Inner.make()\n  }\n}\n',
    });
    expect(byId.get('Ext.swift#Outer.Inner.z()')!.parent).toBe('Outer.swift#Outer.Inner');
    expect(shape(edges)).toEqual(shape([
      { from: 'U.swift#U.i', to: 'Outer.swift#Outer.Inner', kind: 'uses', confidence: 'probable' },
      { from: 'U.swift#U.f()', to: 'Outer.swift#Outer.Inner', kind: 'creates', confidence: 'probable' },
      { from: 'U.swift#U.f()', to: 'Outer.swift#Outer.Inner.make()', kind: 'calls', confidence: 'probable' },
    ]));
  });

  it('cada padre aparece antes que sus hijos en nodes', () => {
    const { nodes } = graphOf({
      'A/Ext.swift': 'extension Outer {\n  struct Nested {\n    func z() {}\n  }\n}\n',
      'Z/Deep/Outer.swift': 'struct Outer {\n  struct Inner {\n    func y() {}\n  }\n}\n',
    });
    expect(nodes.find((n) => n.id === 'A/Ext.swift#Outer.Nested')!.parent).toBe('Z/Deep/Outer.swift#Outer');
    const index = new Map(nodes.map((n, i) => [n.id, i]));
    for (const [i, n] of nodes.entries()) if (n.parent !== null) expect(index.get(n.parent)!).toBeLessThan(i);
  });
});

describe('supertipos calificados', () => {
  it('class A: Foundation.X no hereda del X del proyecto; class A: Outer.Inner sí', () => {
    const { edges } = graphOf({
      'X.swift': 'class X {}\n',
      'Outer.swift': 'struct Outer {\n  class Inner {}\n}\n',
      'A.swift': 'class A: Foundation.X {}\nclass B: Outer.Inner {}\n',
    });
    expect(shape(edges)).toEqual([{ from: 'A.swift#B', to: 'Outer.swift#Outer.Inner', kind: 'inherits', confidence: 'probable' }]);
  });

  it('el miembro no se busca en un supertipo externo con el mismo último nombre', () => {
    const calls = graphOf({
      'X.swift': 'class X {\n  func ping() {}\n}\n',
      'A.swift': 'class A: Foundation.X {}\nstruct U {\n  func f(a: A) { a.ping() }\n}\n',
    }).edges.filter((e) => e.kind === 'calls');
    expect(calls).toEqual([]);
  });
});

describe('fix round 3: constructores calificados, padres acíclicos, if-let/else', () => {
  it('os.Logger(…) y os.Logger.make() no caen en el Logger del proyecto; let x: os.Logger tampoco', () => {
    const { edges } = graphOf({
      'Logger.swift': 'struct Logger {\n  static func make() {}\n}\n',
      'L.swift': 'import os\nenum Log {\n  static func make() { _ = os.Logger(subsystem: "a", category: "b") }\n  static let net: os.Logger = os.Logger(subsystem: "a", category: "b")\n  static func g() { os.Logger.make() }\n  static func h() { let l = os.Logger(); l.make() }\n}\n',
    });
    expect(shape(edges)).toEqual([]);
  });

  it('las ligaduras de if let no se ven en la rama else', () => {
    const { edges } = graphOf({
      'Repo.swift': 'final class Repo {\n  func save() {}\n}\n',
      'Other.swift': 'final class Other {\n  func save() {}\n}\n',
      'A.swift': 'struct A {\n  let r: Repo\n  let o: Other?\n  func f() {\n    if let r = o { r.save() } else { r.save() }\n  }\n}\n',
    });
    expect(shape(edges.filter((e) => e.kind === 'calls'))).toEqual(shape([
      { from: 'A.swift#A.f()', to: 'Other.swift#Other.save()', kind: 'calls', confidence: 'probable' },
      { from: 'A.swift#A.f()', to: 'Repo.swift#Repo.save()', kind: 'calls', confidence: 'probable' },
    ]));
  });

  it('if let encadenado: cada ligadura ve las anteriores', () => {
    const { edges } = graphOf({
      'Repo.swift': 'final class Repo {\n  func save() {}\n}\n',
      'Other.swift': 'final class Other {\n  func save() {}\n}\n',
      'A.swift': 'struct A {\n  let o: Other?\n  func f() {\n    if let a = o, let b = a { b.save() }\n  }\n}\n',
    });
    expect(shape(edges.filter((e) => e.kind === 'calls'))).toEqual([
      { from: 'A.swift#A.f()', to: 'Other.swift#Other.save()', kind: 'calls', confidence: 'probable' },
    ]);
  });

  it('extensiones anidadas mutuas entre archivos: sin ciclo de padres y resolve termina', () => {
    // En un proceso aparte con tope de tiempo: si hubiera un ciclo, el recorrido de padres no acabaría.
    const index = new URL('../../src/lang/swift/index.ts', import.meta.url).href;
    const code = `
      const { loadSwiftFast } = await import(${JSON.stringify(index)});
      const fast = await loadSwiftFast();
      const ctx = { sourceRootOf: () => '', place: () => ({ groups: [], layer: null, layerGuessed: false }), originOf: () => 'production' };
      const src = { 'X.swift': 'extension B {\\n  struct A {}\\n}\\n', 'Y.swift': 'extension A {\\n  struct B {}\\n}\\n' };
      const facts = new Map(Object.entries(src).map(([f, s]) => [f, fast.analyzeFile(f, s)]));
      const { nodes } = fast.resolve(facts, ctx);
      process.stdout.write(JSON.stringify(nodes.map((n) => [n.id, n.parent])));
    `;
    const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20_000 });
    expect(r.signal, 'resolve no terminó (ciclo de padres)').toBeNull();
    expect(r.status, r.stderr).toBe(0);
    const pairs = JSON.parse(r.stdout) as [string, string | null][];
    const parent = new Map(pairs);
    expect(parent.size).toBe(2);
    for (const [id] of pairs) {
      const seen = new Set<string>();
      for (let p: string | null = id; p !== null; p = parent.get(p) ?? null) {
        expect(seen.has(p)).toBe(false);
        seen.add(p);
      }
    }
    const index2 = new Map(pairs.map(([id], i) => [id, i]));
    for (const [id, p] of pairs) if (p !== null) expect(index2.get(p)!).toBeLessThan(index2.get(id)!);
  }, 30_000);
});


describe('ronda real-app 1: ámbito de los tipos anidados', () => {
  const edgesOf = (sources: Record<string, string>) => shape(graphOf(sources).edges);
  const PANEL = 'final class Panel {\n  struct State {}\n  class Base {}\n  static func make() -> Int { 0 }\n}\n';

  it('fuera de su contenedor, el nombre simple de un tipo anidado no lo encuentra (es del SDK)', () => {
    expect(edgesOf({
      'Panel.swift': PANEL,
      'MiApp.swift': [
        'struct MiApp: App {',
        '  @State var x = 0',
        '  var y: State<Int>',
        '  var z: [State]',
        '  func f() -> State { State() }',
        '  func g() { _ = State.make() }',
        '}',
        'final class Sub: Base {}',
        'extension State {}',
        '',
      ].join('\n'),
    })).toEqual([]);
  });

  it('dentro del contenedor, de su extensión o de un tipo anidado en él, el nombre simple sí lo encuentra', () => {
    expect(edgesOf({
      'Panel.swift': PANEL.replace('}\n', '}\n  var state: State\n'),
      'Panel+Run.swift': 'extension Panel {\n  func run() -> State { State() }\n}\n',
      'Inner.swift': 'extension Panel {\n  struct Inner {\n    let s: State\n  }\n  final class Child: Base {}\n}\n',
    })).toEqual(shape([
      { from: 'Inner.swift#Panel.Child', to: 'Panel.swift#Panel.Base', kind: 'inherits', confidence: 'probable' },
      { from: 'Inner.swift#Panel.Inner.s', to: 'Panel.swift#Panel.State', kind: 'uses', confidence: 'probable' },
      { from: 'Panel+Run.swift#Panel.run()', to: 'Panel.swift#Panel.State', kind: 'creates', confidence: 'probable' },
      { from: 'Panel.swift#Panel.state', to: 'Panel.swift#Panel.State', kind: 'uses', confidence: 'probable' },
    ]));
  });

  it('un subtipo ve los tipos anidados de su supertipo', () => {
    expect(edgesOf({
      'Panel.swift': PANEL.replace('final class', 'class'),
      'Fast.swift': 'final class FastPanel: Panel {\n  let s: State\n}\n',
    })).toEqual(shape([
      { from: 'Fast.swift#FastPanel', to: 'Panel.swift#Panel', kind: 'inherits', confidence: 'probable' },
      { from: 'Fast.swift#FastPanel.s', to: 'Panel.swift#Panel.State', kind: 'uses', confidence: 'probable' },
    ]));
  });

  it('un tipo anidado en un subtipo ve por herencia los tipos anidados del supertipo, también para buscar miembros', () => {
    expect(edgesOf({
      'Outer.swift': 'class Outer {\n  class Base {\n    func hello() {}\n  }\n}\n',
      'Fast.swift': 'final class Fast: Outer {\n  final class B: Base {\n    func go() { hello() }\n  }\n}\n',
    })).toEqual(shape([
      { from: 'Fast.swift#Fast', to: 'Outer.swift#Outer', kind: 'inherits', confidence: 'probable' },
      { from: 'Fast.swift#Fast.B', to: 'Outer.swift#Outer.Base', kind: 'inherits', confidence: 'probable' },
      { from: 'Fast.swift#Fast.B.go()', to: 'Outer.swift#Outer.Base.hello()', kind: 'calls', confidence: 'probable' },
    ]));
  });

  it('herencia circular entre tipos anidados: resolve termina', () => {
    const { edges } = graphOf({
      'X.swift': 'class X: Y.In {\n  class In: Y {}\n}\nclass Y: X.In {\n  class In: X {}\n}\nstruct U {\n  func f() { _ = In() }\n}\n',
    });
    expect(Array.isArray(edges)).toBe(true);
  });

  it('desde fuera, el nombre calificado Panel.State sí resuelve (anotación, init y miembro estático)', () => {
    expect(edgesOf({
      'Panel.swift': PANEL.replace('struct State {}', 'struct State {\n    static func make() -> Int { 0 }\n  }'),
      'MiApp.swift': 'struct MiApp {\n  var y: Panel.State\n  func f() { _ = Panel.State(); _ = Panel.State.make() }\n}\n',
    })).toEqual(shape([
      { from: 'MiApp.swift#MiApp.f()', to: 'Panel.swift#Panel.State', kind: 'creates', confidence: 'probable' },
      { from: 'MiApp.swift#MiApp.f()', to: 'Panel.swift#Panel.State.make()', kind: 'calls', confidence: 'probable' },
      { from: 'MiApp.swift#MiApp.y', to: 'Panel.swift#Panel.State', kind: 'uses', confidence: 'probable' },
    ]));
  });
});

describe('ronda real-app 1: cada uso queda como evidencia de la arista', () => {
  it('dos usos en la misma línea y en otra línea del mismo miembro: tres evidencias en orden', () => {
    const { edges } = graphOf({
      'Repo.swift': 'struct Repo {}\n',
      'A.swift': 'struct A {\n  func f(_ a: Repo, _ b: Repo) {\n    let c: Repo? = nil\n    _ = c\n  }\n}\n',
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]!.evidence).toEqual({ file: 'A.swift', line: 2 });
    expect(edges[0]!.moreEvidence).toEqual([{ file: 'A.swift', line: 2 }, { file: 'A.swift', line: 3 }]);
  });

  it('argumento por defecto: el uso del parámetro y el init del valor por defecto cuentan los dos', () => {
    const { edges } = graphOf({
      'Repo.swift': 'struct Repo {}\n',
      'A.swift': 'struct A {\n  func f(r: Repo = Repo()) {}\n}\n',
    });
    expect(shape(edges)).toEqual([{ from: 'A.swift#A.f(r:)', to: 'Repo.swift#Repo', kind: 'creates', confidence: 'probable' }]);
    expect(edges[0]!.evidence).toEqual({ file: 'A.swift', line: 2 });
    expect(edges[0]!.moreEvidence).toEqual([{ file: 'A.swift', line: 2 }]);
  });

  it('un solo uso: sin moreEvidence', () => {
    const { edges } = graphOf({ 'Repo.swift': 'struct Repo {}\n', 'A.swift': 'struct A {\n  let r: Repo\n}\n' });
    expect(edges[0]!.moreEvidence).toBeUndefined();
  });
});
