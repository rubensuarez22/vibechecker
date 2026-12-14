// Tope de candidatas ambiguas (decisión D1): con más de N candidatas no se dibuja arista; la
// llamada queda como "sin resolver" en el nodo que llama.
import { describe, it, expect, beforeAll } from 'vitest';
import type { FastAnalyzer, ResolveContext } from '../../src/lang/analyzer.js';
import { loadSwiftFast } from '../../src/lang/swift/index.js';

let fast: FastAnalyzer;
beforeAll(async () => { fast = await loadSwiftFast(); });

const ctx = (maxAmbiguousCandidates?: number): ResolveContext => ({
  sourceRootOf: () => '',
  place: (f) => ({ groups: f.split('/').slice(0, -1), layer: null, layerGuessed: false }),
  originOf: () => 'production',
  ...(maxAmbiguousCandidates === undefined ? {} : { maxAmbiguousCandidates }),
});

function resolveSources(sources: Record<string, string>, c: ResolveContext = ctx()) {
  const facts = new Map(Object.entries(sources).map(([f, s]) => [f, fast.analyzeFile(f, s)]));
  return fast.resolve(facts, c);
}

/** `n` tipos `T1..Tn`, cada uno con `func run<sig>`. */
const typesWithRun = (n: number, sig = '()'): Record<string, string> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`T${i + 1}.swift`, `struct T${i + 1} {\n    func run${sig} {}\n}\n`]));

const GO = 'Z.swift#Caller.go()';
const caller = (body: string): Record<string, string> =>
  ({ 'Z.swift': `struct Caller {\n    func go() {\n${body}\n    }\n}\n` });
const callsFromGo = (edges: { from: string; kind: string }[]) => edges.filter((e) => e.from === GO && e.kind === 'calls');

describe('tope de candidatas ambiguas', () => {
  it('5 candidatas (tope por defecto): arista ambigua con sus 5 candidatas, nada sin resolver', () => {
    const r = resolveSources({ ...typesWithRun(5), ...caller('        make().run()') });
    const calls = callsFromGo(r.edges);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ confidence: 'ambiguous', to: 'T1.swift#T1.run()' });
    expect(calls[0]!.candidates).toEqual([1, 2, 3, 4, 5].map((i) => `T${i}.swift#T${i}.run()`));
    expect(r.unresolved).toEqual([]);
  });

  it('6 candidatas: ninguna arista, una llamada sin resolver en el nodo que llama', () => {
    const r = resolveSources({ ...typesWithRun(6), ...caller('        make().run()') });
    expect(callsFromGo(r.edges)).toEqual([]);
    expect(r.unresolved).toEqual([
      { from: GO, kind: 'calls', name: 'run', candidateCount: 6, evidence: { file: 'Z.swift', line: 3 } },
    ]);
  });

  it('el tope sale del contexto (maxAmbiguousCandidates)', () => {
    const r = resolveSources({ ...typesWithRun(3), ...caller('        make().run()') }, ctx(2));
    expect(callsFromGo(r.edges)).toEqual([]);
    expect(r.unresolved.map((u) => u.candidateCount)).toEqual([3]);
    const r2 = resolveSources({ ...typesWithRun(3), ...caller('        make().run()') }, ctx(3));
    expect(callsFromGo(r2.edges)).toHaveLength(1);
    expect(r2.unresolved).toEqual([]);
  });

  it('guarda las etiquetas de la llamada', () => {
    const r = resolveSources({ ...typesWithRun(6, '(x: Int)'), ...caller('        let b = make()\n        b.run(x: 1)') });
    expect(r.unresolved).toEqual([
      { from: GO, kind: 'calls', name: 'run', labels: ['x'], candidateCount: 6, evidence: { file: 'Z.swift', line: 4 } },
    ]);
  });

  it('sin duplicados: misma llamada en la misma línea cuenta una vez; en otra línea, otra entrada', () => {
    const r = resolveSources({ ...typesWithRun(6), ...caller('        make().run(); make().run()\n        make().run()') });
    expect(r.unresolved.map((u) => u.evidence.line)).toEqual([3, 4]);
  });

  it('también aplica a tipos con demasiados homónimos (uses)', () => {
    const many = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`M${i}/Item.swift`, 'struct Item {}\n']));
    const r = resolveSources({ ...many, 'Z.swift': 'struct Caller {\n    let item: Item\n}\n' });
    expect(r.edges.filter((e) => e.from === 'Z.swift#Caller.item')).toEqual([]);
    expect(r.unresolved).toEqual([
      { from: 'Z.swift#Caller.item', kind: 'uses', name: 'Item', candidateCount: 6, evidence: { file: 'Z.swift', line: 2 } },
    ]);
  });

  it('una unión por choque de id que pasa del tope deja de ser arista y queda sin resolver', () => {
    // R1.run() -> [Base.run, R1.run] y R2.run() -> [Base.run, R2.run]: mismo id (mismo primer candidato).
    const sources = {
      'A.swift': 'class Base {\n    func run() {}\n}\n',
      'B.swift': 'class R1: Base {}\n',
      'C.swift': 'struct R1 {\n    func run() {}\n}\n',
      'D.swift': 'class R2: Base {}\n',
      'E.swift': 'struct R2 {\n    func run() {}\n}\n',
      ...caller('        R1.run()\n        R2.run()'),
    };
    const wide = resolveSources(sources, ctx(5));
    expect(callsFromGo(wide.edges).map((e) => (e as { candidates?: string[] }).candidates)).toEqual([
      ['A.swift#Base.run()', 'C.swift#R1.run()', 'E.swift#R2.run()'],
    ]);
    expect(wide.unresolved).toEqual([]);

    const capped = resolveSources(sources, ctx(2));
    expect(callsFromGo(capped.edges)).toEqual([]);
    expect(capped.unresolved).toEqual([
      { from: GO, kind: 'calls', name: 'run', candidateCount: 3, evidence: { file: 'Z.swift', line: 3 } },
    ]);
  });

  it('un choque posterior con una entrada ya topada suma candidatas, sin volver a crear la arista', () => {
    const sources = {
      'A.swift': 'class Base {\n    func run() {}\n}\n',
      'B.swift': 'class R1: Base {}\n',
      'C.swift': 'struct R1 {\n    func run() {}\n}\n',
      'D.swift': 'class R2: Base {}\n',
      'E.swift': 'struct R2 {\n    func run() {}\n}\n',
      'F.swift': 'class R3: Base {}\n',
      'G.swift': 'struct R3 {\n    func run() {}\n}\n',
      ...caller('        R1.run()\n        R2.run()\n        R3.run()'),
    };
    const r = resolveSources(sources, ctx(2));
    expect(callsFromGo(r.edges)).toEqual([]);
    expect(r.unresolved).toEqual([
      { from: GO, kind: 'calls', name: 'run', candidateCount: 4, evidence: { file: 'Z.swift', line: 3 } },
    ]);
  });
});
