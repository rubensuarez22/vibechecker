import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ExactFacts, ExactOccurrence } from '../../src/lang/analyzer.js';
import type { ExactSymbolEx } from '../../src/lang/swift/exactIndex.js';
import { findHelper } from '../../src/lang/swift/exactIndex.js';
import { swiftExact } from '../../src/lang/swift/index.js';
import { applyExact, mergeExact } from '../../src/core/merge.js';
import { defaultConfig } from '../../src/core/config.js';
import { layerViolations } from '../../src/core/rules.js';
import type { Graph, GraphEdge, GraphNode } from '../../src/model/graph.js';
import { edgeId } from '../../src/model/ids.js';
import { basicGraph } from '../helpers/basicGraph.js';

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BASIC = resolve(REPO, 'fixtures/swift/Basic');
const HELPER_PKG = resolve(REPO, 'swift-helper');
const mac = process.platform === 'darwin';

interface Expected { from: string; to: string; kind: string; confidence: string; candidates?: string[] }
const expected = JSON.parse(readFileSync(join(BASIC, 'expected.json'), 'utf8')) as { fast: Expected[]; exact: Expected[] };

const CVM = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
const key = (e: { from: string; to: string; kind: string }) => `${e.from}->${e.to}:${e.kind}`;
const shape = (e: GraphEdge): Expected => ({
  from: e.from, to: e.to, kind: e.kind, confidence: e.confidence, ...(e.candidates ? { candidates: e.candidates } : {}),
});
const sorted = <T extends { from: string; to: string; kind: string }>(xs: T[]) => [...xs].sort((a, b) => key(a).localeCompare(key(b)));

/** Archivos (no grupos) del grafo. */
const filesOf = (g: Graph) => [...new Set([...g.nodes.values()].flatMap((n) => (n.kind !== 'group' && n.file ? [n.file] : [])))].sort();

describe('mergeExact (índice real de Basic)', () => {
  let facts: ExactFacts;

  beforeAll(async () => {
    if (!mac) return;
    if (!(await findHelper())) {
      await run('swift', ['build', '-c', 'release'], { cwd: HELPER_PKG, maxBuffer: 1 << 26 });
    }
    if (!existsSync(join(BASIC, '.build/out/v5/units'))) {
      await run('swift', ['build', '--build-tests'], { cwd: BASIC, maxBuffer: 1 << 26 });
    }
    const { graph } = await basicGraph();
    let r = await swiftExact.load(BASIC, filesOf(graph));
    if ('unavailable' in r) throw new Error(r.unavailable);
    // Si algún archivo del fixture cambió después del último build, se reindexa una vez.
    const dates = r.unitDates;
    const stale = filesOf(graph).some((f) => (dates.get(f) ?? 0) < statSync(join(BASIC, f)).mtimeMs);
    if (stale) {
      await run('swift', ['build', '--build-tests'], { cwd: BASIC, maxBuffer: 1 << 26 });
      r = await swiftExact.load(BASIC, filesOf(graph));
      if ('unavailable' in r) throw new Error(r.unavailable);
    }
    facts = r;
  }, 900_000);

  const realMtimes = (g: Graph) => new Map(filesOf(g).map((f) => [f, statSync(join(BASIC, f)).mtimeMs]));

  it.skipIf(!mac)('con todo fresco, las aristas desde Sources/ son exactamente expected.exact', async () => {
    const { graph } = await basicGraph();
    const { graph: merged, status } = await mergeExact(graph, facts, realMtimes(graph));
    const fromSources = [...merged.edges.values()].filter((e) => e.from.startsWith('Sources/'));
    expect(sorted(fromSources.map(shape))).toEqual(sorted(expected.exact));
    expect(fromSources.every((e) => e.awaitingConfirmation === undefined)).toBe(true);
    for (const e of merged.edges.values()) {
      expect(e.id).toBe(edgeId(e.from, e.to, e.kind));
      expect(merged.nodes.has(e.from) && merged.nodes.has(e.to)).toBe(true);
    }
    expect(status).toEqual({ available: true, indexedFiles: 9, staleFiles: 0 });
  });

  it.skipIf(!mac)('un archivo modificado después del índice vuelve a la capa rápida con awaitingConfirmation', async () => {
    const { graph } = await basicGraph();
    const mtimes = realMtimes(graph);
    mtimes.set(CVM, Date.now() + 86_400_000);
    const { graph: merged, status } = await mergeExact(graph, facts, mtimes);
    expect(status).toEqual({ available: true, indexedFiles: 8, staleFiles: 1 });

    const fromCvm = [...merged.edges.values()].filter((e) => e.from.startsWith(`${CVM}#`));
    const fastCvm = expected.fast.filter((e) => e.from.startsWith(`${CVM}#`));
    expect(sorted(fromCvm.map(shape))).toEqual(sorted(fastCvm));
    expect(fromCvm.every((e) => e.awaitingConfirmation === true)).toBe(true);
    const warm = fromCvm.find((e) => e.from.endsWith('CheckoutViewModel.warm()'));
    expect(warm?.confidence).toBe('ambiguous');
    expect(warm?.candidates).toEqual([
      'Sources/Basic/Data/Cache.swift#Cache.load()',
      'Sources/Basic/Data/Store.swift#Store.load()',
    ]);

    const others = [...merged.edges.values()].filter((e) => e.from.startsWith('Sources/') && !e.from.startsWith(`${CVM}#`));
    expect(sorted(others.map(shape))).toEqual(sorted(expected.exact.filter((e) => !e.from.startsWith(`${CVM}#`))));
  });

  it.skipIf(!mac)('no muta el grafo de entrada', async () => {
    const { graph } = await basicGraph();
    const before = structuredClone(graph);
    const { graph: merged } = await mergeExact(graph, facts, realMtimes(graph));
    expect(graph).toEqual(before);
    expect(merged).not.toBe(graph);
    expect(merged.edges).not.toBe(graph.edges);
    expect(merged.nodes).not.toBe(graph.nodes);
  });
});

describe('mergeExact (sintético)', () => {
  // A.swift
  //  1 protocol P {
  //  2   func f()
  //  3 }
  //  4 class Base {}
  //  5 class Sub: Base, P {
  //  6   var x: Int { 1 }
  //  7   let other = Other()
  //  8   override init() { super.init() }
  //  9   func f() { _ = x; helper(); other.g(); Sub.k(); sdk() }
  // 10   func helper() {}
  // 11   static func k() {}
  // 12 }
  // B.swift
  //  1 struct Other {
  //  2   func g() {}
  //  3 }
  //  4 extension Other: P {
  //  5   func f() { g() }
  //  6 }
  const A = 'A.swift';
  const B = 'B.swift';
  const id = (f: string, q: string) => `${f}#${q}`;
  const n = (
    f: string, q: string, kind: GraphNode['kind'], symbolKind: GraphNode['symbolKind'], start: number, end: number,
    parent: string | null, nameLine = start,
  ): GraphNode => ({
    id: id(f, q), kind, name: q.slice(q.lastIndexOf('.', q.indexOf('(') < 0 ? q.length : q.indexOf('(')) + 1),
    parent, symbolKind, file: f, range: { startLine: start, endLine: end }, nameLine, origin: 'production',
  });
  const nodesA = [
    n(A, 'P', 'type', 'protocol', 1, 3, 'group:x'),
    n(A, 'P.f()', 'function', 'function', 2, 2, id(A, 'P')),
    n(A, 'Base', 'type', 'class', 4, 4, 'group:x'),
    n(A, 'Sub', 'type', 'class', 5, 12, 'group:x'),
    n(A, 'Sub.x', 'property', 'property', 6, 6, id(A, 'Sub')),
    n(A, 'Sub.other', 'property', 'property', 7, 7, id(A, 'Sub')),
    n(A, 'Sub.init()', 'function', 'initializer', 8, 8, id(A, 'Sub')),
    n(A, 'Sub.f()', 'function', 'function', 9, 9, id(A, 'Sub')),
    n(A, 'Sub.helper()', 'function', 'function', 10, 10, id(A, 'Sub')),
    n(A, 'Sub.k()', 'function', 'function', 11, 11, id(A, 'Sub')),
  ];
  /** Nodos de B; `shift` simula líneas agregadas arriba después de indexar. */
  const nodesB = (shift = 0) => [
    n(B, 'Other', 'type', 'struct', 1 + shift, 3 + shift, 'group:x'),
    n(B, 'Other.g()', 'function', 'function', 2 + shift, 2 + shift, id(B, 'Other')),
    n(B, 'Other.f()', 'function', 'function', 5 + shift, 5 + shift, id(B, 'Other')),
  ];
  const group: GraphNode = { id: 'group:x', kind: 'group', name: 'x', parent: null, origin: 'production' };

  const e = (from: string, to: string, kind: GraphEdge['kind'], file: string, line: number, extra: Partial<GraphEdge> = {}): GraphEdge => ({
    id: edgeId(from, to, kind), from, to, kind, confidence: 'probable', evidence: { file, line }, ...extra,
  });
  const fastEdges = [
    e(id(A, 'Sub'), id(A, 'Base'), 'inherits', A, 5),
    e(id(A, 'Sub'), id(A, 'P'), 'implements', A, 5),
    e(id(A, 'Sub.other'), id(B, 'Other'), 'creates', A, 7),
    e(id(A, 'Sub.f()'), id(A, 'Sub.helper()'), 'calls', A, 9),
    e(id(A, 'Sub.f()'), id(B, 'Other.g()'), 'calls', A, 9, { confidence: 'ambiguous', candidates: [id(B, 'Other.g()'), 'C.swift#Thing.g()'] }),
    e(id(A, 'Sub.f()'), id(A, 'Base'), 'uses', A, 9), // la capa rápida se equivocó: el índice no la confirma
    e(id(B, 'Other'), id(A, 'P'), 'implements', B, 4),
    e(id(B, 'Other.f()'), id(B, 'Other.g()'), 'calls', B, 5),
  ];
  const graphOf = (nodes: GraphNode[], edges = fastEdges): Graph => ({
    nodes: new Map([group, ...nodes].map((x) => [x.id, x])),
    edges: new Map(edges.map((x) => [x.id, x])),
    unresolved: [],
  });

  const sym = (usr: string, name: string, kind: string, file: string, line: number, extra: Partial<ExactSymbolEx> = {}): ExactSymbolEx =>
    ({ usr, name, kind, file, line, ...extra });
  const occ = (usr: string, file: string, line: number, roles: string[], extra: Partial<ExactOccurrence> = {}): ExactOccurrence =>
    ({ usr, file, line, roles, ...extra });
  const symbols: ExactSymbolEx[] = [
    sym('P', 'P', 'protocol', A, 1),
    sym('P.f', 'f()', 'instanceMethod', A, 2, { parentUsr: 'P' }),
    sym('Base.init', 'init()', 'constructor', A, 4, { parentUsr: 'Base', implicit: true }),
    sym('Base', 'Base', 'class', A, 4),
    sym('Sub', 'Sub', 'class', A, 5),
    sym('Sub.x', 'x', 'instanceProperty', A, 6, { parentUsr: 'Sub' }),
    sym('Sub.x.get', 'getter:x', 'instanceMethod', A, 6, { parentUsr: 'Sub.x' }),
    sym('Sub.other', 'other', 'instanceProperty', A, 7, { parentUsr: 'Sub' }),
    sym('Sub.init', 'init()', 'constructor', A, 8, { parentUsr: 'Sub' }),
    sym('Sub.f', 'f()', 'instanceMethod', A, 9, { parentUsr: 'Sub' }),
    sym('Sub.helper', 'helper()', 'instanceMethod', A, 10, { parentUsr: 'Sub' }),
    sym('Sub.k', 'k()', 'staticMethod', A, 11, { parentUsr: 'Sub' }),
    sym('Other.init', 'init()', 'constructor', B, 1, { parentUsr: 'Other', implicit: true }),
    sym('Other', 'Other', 'struct', B, 1),
    sym('Other.g', 'g()', 'instanceMethod', B, 2, { parentUsr: 'Other' }),
    sym('ext:Other', 'Other', 'extension', B, 4),
    sym('Other.f', 'f()', 'instanceMethod', B, 5, { parentUsr: 'ext:Other' }),
  ];
  const occurrences: ExactOccurrence[] = [
    occ('P', A, 1, ['definition']),
    occ('Sub', A, 5, ['definition']),
    occ('Base', A, 5, ['reference', 'baseOf'], { relatedUsr: 'Sub' }),
    occ('P', A, 5, ['reference', 'baseOf'], { relatedUsr: 'Sub' }),
    occ('Other', A, 7, ['reference', 'containedBy'], { containerUsr: 'Sub.other' }),
    occ('Other.init', A, 7, ['reference', 'call', 'containedBy'], { containerUsr: 'Sub.other' }),
    occ('Sub.init', A, 8, ['definition', 'childOf', 'overrideOf'], { relatedUsr: 'Base.init' }),
    occ('Base.init', A, 8, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.init' }),
    occ('Sub.x', A, 9, ['reference', 'read', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Sub.x.get', A, 9, ['reference', 'call', 'implicit', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Sub.helper', A, 9, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Sub.other', A, 9, ['reference', 'read', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Other.g', A, 9, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Sub', A, 9, ['reference', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Sub.k', A, 9, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('s:sdk', A, 9, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    occ('Other', B, 4, ['reference', 'extendedBy'], { relatedUsr: 'ext:Other' }),
    occ('P', B, 4, ['reference', 'baseOf'], { relatedUsr: 'ext:Other' }),
    occ('Other.g', B, 5, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Other.f' }),
  ];
  const T0 = 1_000_000;
  const factsWith = (unitDates: [string, number][]): ExactFacts => ({ symbols, occurrences, unitDates: new Map(unitDates) });
  const freshFacts = factsWith([[A, T0], [B, T0]]);
  const mtimes = (a = T0 - 5, b = T0 - 5) => new Map([[A, a], [B, b]]);
  const keys = (g: Graph) => [...g.edges.values()].map(key).sort();

  const CONFIRMED_A = [
    key({ from: id(A, 'Sub'), to: id(A, 'Base'), kind: 'inherits' }),
    key({ from: id(A, 'Sub'), to: id(A, 'P'), kind: 'implements' }),
    key({ from: id(A, 'Sub.other'), to: id(B, 'Other'), kind: 'creates' }),
    key({ from: id(A, 'Sub.f()'), to: id(A, 'Sub.helper()'), kind: 'calls' }),
    key({ from: id(A, 'Sub.f()'), to: id(B, 'Other.g()'), kind: 'calls' }),
    key({ from: id(A, 'Sub.f()'), to: id(A, 'Sub.k()'), kind: 'calls' }),
  ].sort();
  const CONFIRMED_B = [
    key({ from: id(B, 'Other'), to: id(A, 'P'), kind: 'implements' }),
    key({ from: id(B, 'Other.f()'), to: id(B, 'Other.g()'), kind: 'calls' }),
  ].sort();

  it('todo fresco: exactamente las aristas del índice, confirmadas y sin candidatos', async () => {
    const { graph, status } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect(keys(graph)).toEqual([...CONFIRMED_A, ...CONFIRMED_B].sort());
    for (const x of graph.edges.values()) {
      expect(x.confidence).toBe('confirmed');
      expect(x.candidates).toBeUndefined();
      expect(x.awaitingConfirmation).toBeUndefined();
    }
    expect(graph.edges.get(edgeId(id(A, 'Sub.f()'), id(A, 'Sub.helper()'), 'calls'))?.evidence).toEqual({ file: A, line: 9 });
    expect(status).toEqual({ available: true, indexedFiles: 2, staleFiles: 0 });
  });

  it('creates subsume a uses en el mismo (from, to)', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect(graph.edges.has(edgeId(id(A, 'Sub.other'), id(B, 'Other'), 'creates'))).toBe(true);
    expect(graph.edges.has(edgeId(id(A, 'Sub.other'), id(B, 'Other'), 'uses'))).toBe(false);
  });

  it('ronda real-app 1: `Other()` (referencia al tipo + llamada al init en la misma línea) es un solo uso', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    const c = graph.edges.get(edgeId(id(A, 'Sub.other'), id(B, 'Other'), 'creates'))!;
    expect(c.evidence).toEqual({ file: A, line: 7 });
    expect(c.moreEvidence).toBeUndefined();
  });

  it('ronda real-app 1: `let other: Other = Other()` son dos usos; cada ocurrencia extra cuenta', async () => {
    const extra = [
      occ('Other', A, 7, ['reference', 'containedBy'], { containerUsr: 'Sub.other' }),
      occ('Other.g', A, 9, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Sub.f' }),
    ];
    const facts: ExactFacts = { ...freshFacts, occurrences: [...occurrences, ...extra] };
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), facts, mtimes());
    expect(graph.edges.get(edgeId(id(A, 'Sub.other'), id(B, 'Other'), 'creates'))!.moreEvidence).toEqual([{ file: A, line: 7 }]);
    expect(graph.edges.get(edgeId(id(A, 'Sub.f()'), id(B, 'Other.g()'), 'calls'))!.moreEvidence).toEqual([{ file: A, line: 9 }]);
  });

  describe('fix 1 ronda real-app 1: un uso por mención con la capa exacta', () => {
    // Sub.k() ocupa las líneas 11-12 para poder poner usos en dos líneas del mismo origen.
    const nodesK = () => [...nodesA.filter((x) => x.id !== id(A, 'Sub.k()')), n(A, 'Sub.k()', 'function', 'function', 11, 12, id(A, 'Sub'), 11)];
    const k = { containerUsr: 'Sub.k' };
    const ref = (line: number) => occ('Other', A, line, ['reference', 'containedBy'], k);
    const call = (usr: string, line: number) => occ(usr, A, line, ['reference', 'call', 'calledBy', 'containedBy'], k);
    const withOcc = async (extra: ExactOccurrence[]) => {
      const facts: ExactFacts = { ...freshFacts, occurrences: [...occurrences, ...extra] };
      return (await mergeExact(graphOf([...nodesK(), ...nodesB()]), facts, mtimes())).graph;
    };
    const uses = edgeId(id(A, 'Sub.k()'), id(B, 'Other'), 'uses');
    const creates = edgeId(id(A, 'Sub.k()'), id(B, 'Other'), 'creates');
    const calls = edgeId(id(A, 'Sub.k()'), id(B, 'Other.g()'), 'calls');

    // Miembros estáticos de Other (línea 3 de B): `static func make()` y `static let shared`.
    const staticSyms = [
      sym('Other.make', 'make()', 'staticMethod', B, 3, { parentUsr: 'Other' }),
      sym('Other.shared', 'shared', 'staticProperty', B, 3, { parentUsr: 'Other' }),
    ];
    const withStatic = async (extra: ExactOccurrence[]) => {
      const facts: ExactFacts = { ...freshFacts, symbols: [...symbols, ...staticSyms], occurrences: [...occurrences, ...extra] };
      const nodes = [...nodesK(), ...nodesB(), n(B, 'Other.make()', 'function', 'function', 3, 3, id(B, 'Other'))];
      return (await mergeExact(graphOf(nodes), facts, mtimes())).graph;
    };
    const makeCalls = edgeId(id(A, 'Sub.k()'), id(B, 'Other.make()'), 'calls');
    const read = (usr: string, line: number) => occ(usr, A, line, ['reference', 'read', 'containedBy'], k);
    const total = (g: Graph) => [...g.edges.values()]
      .filter((e) => e.from === id(A, 'Sub.k()'))
      .reduce((sum, e) => sum + 1 + (e.moreEvidence?.length ?? 0), 0);

    it('`func f(_ r: Other) { r.g() }`: llamada de instancia, son dos usos y la arista uses se queda', async () => {
      const g = await withStatic([ref(11), call('Other.g', 11)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 11 } });
      expect(g.edges.has(calls)).toBe(true);
      expect(total(g)).toBe(2);
    });

    it('`let x: Other = other.g()`: dos usos', async () => {
      const g = await withStatic([ref(11), call('Other.g', 11)]);
      expect(g.edges.get(uses)!.moreEvidence).toBeUndefined();
      expect(total(g)).toBe(2);
    });

    it('`Other.make()`: un solo uso (la llamada estática)', async () => {
      const g = await withStatic([ref(11), call('Other.make', 11)]);
      expect(g.edges.has(uses)).toBe(false);
      expect(g.edges.has(makeCalls)).toBe(true);
      expect(total(g)).toBe(1);
    });

    it('`let r: Other = Other.make()`: dos usos', async () => {
      const g = await withStatic([ref(11), ref(11), call('Other.make', 11)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 11 } });
      expect(g.edges.get(uses)!.moreEvidence).toBeUndefined();
      expect(total(g)).toBe(2);
    });

    it('`let r = Other.shared`: un uso y la arista uses se queda (sin llamada que lleve la mención)', async () => {
      const g = await withStatic([ref(11), read('Other.shared', 11)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 11 } });
      expect(total(g)).toBe(1);
    });

    it('`_ = Other.shared.x` (se lee una propiedad, sin llamada): un uso y la arista uses se queda', async () => {
      const g = await withStatic([ref(11), read('Other.shared', 11), read('Sub.x', 11)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 11 } });
      expect(total(g)).toBe(1);
    });

    it('`Other.shared.g()`: un solo uso (la propiedad estática descuenta la referencia al tipo)', async () => {
      const g = await withStatic([ref(11), read('Other.shared', 11), call('Other.g', 11)]);
      expect(g.edges.has(uses)).toBe(false);
      expect(g.edges.has(calls)).toBe(true);
      expect(total(g)).toBe(1);
    });

    it('una llamada en otra línea no descuenta la referencia', async () => {
      const g = await withOcc([ref(12), call('Other.g', 11)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 12 } });
    });

    it('un uses en otra línea que el creates se suma a creates, sin descontarse', async () => {
      const g = await withOcc([ref(11), call('Other.init', 11), ref(12)]);
      expect(g.edges.has(uses)).toBe(false);
      expect(g.edges.get(creates)).toMatchObject({ evidence: { file: A, line: 11 }, moreEvidence: [{ file: A, line: 12 }] });
    });

    it('`[Other(), Other()]` son dos usos', async () => {
      const g = await withOcc([ref(11), call('Other.init', 11), ref(11), call('Other.init', 11)]);
      expect(g.edges.has(uses)).toBe(false);
      expect(g.edges.get(creates)).toMatchObject({ evidence: { file: A, line: 11 }, moreEvidence: [{ file: A, line: 11 }] });
    });

    it('referencias repetidas sin creates: todas cuentan y moreEvidence sale ordenada', async () => {
      const g = await withOcc([ref(12), ref(11), ref(12)]);
      expect(g.edges.get(uses)).toMatchObject({ evidence: { file: A, line: 12 }, moreEvidence: [{ file: A, line: 11 }, { file: A, line: 12 }] });
    });

    it('una arista esperando confirmación (archivo no fresco) conserva el moreEvidence de la capa rápida', async () => {
      const more = [{ file: A, line: 9 }, { file: A, line: 9 }];
      const fast = fastEdges.map((x) => (x.id === edgeId(id(A, 'Sub.f()'), id(A, 'Sub.helper()'), 'calls') ? { ...x, moreEvidence: more } : x));
      const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()], fast), freshFacts, mtimes(T0 + 5));
      const e = graph.edges.get(edgeId(id(A, 'Sub.f()'), id(A, 'Sub.helper()'), 'calls'))!;
      expect(e.awaitingConfirmation).toBe(true);
      expect(e.moreEvidence).toEqual(more);
    });
  });

  it('referencias a propiedades y getters implícitos no generan aristas', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect([...graph.edges.values()].some((x) => x.to === id(A, 'Sub.x') || x.to === id(A, 'Sub.other'))).toBe(false);
  });

  it('baseOf -> implements (protocolo) / inherits (clase), sin uses', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect(graph.edges.get(edgeId(id(A, 'Sub'), id(A, 'P'), 'implements'))?.confidence).toBe('confirmed');
    expect(graph.edges.get(edgeId(id(A, 'Sub'), id(A, 'Base'), 'inherits'))?.confidence).toBe('confirmed');
    expect(graph.edges.has(edgeId(id(A, 'Sub'), id(A, 'P'), 'uses'))).toBe(false);
    expect(graph.edges.has(edgeId(id(A, 'Sub'), id(A, 'Base'), 'uses'))).toBe(false);
  });

  it('conformance en extensión: se asocia al tipo extendido vía extendedBy', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect(graph.edges.get(edgeId(id(B, 'Other'), id(A, 'P'), 'implements'))).toMatchObject({
      confidence: 'confirmed', evidence: { file: B, line: 4 },
    });
  });

  it('super.init() no es creates; USR desconocido y referencia al propio tipo se omiten', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    expect(graph.edges.has(edgeId(id(A, 'Sub.init()'), id(A, 'Base'), 'creates'))).toBe(false);
    expect([...graph.edges.values()].some((x) => x.to === id(A, 'Sub'))).toBe(false);
    expect([...graph.edges.values()].some((x) => x.to.includes('sdk'))).toBe(false);
  });

  it('archivo no fresco: conserva las aristas rápidas con awaitingConfirmation e ignora su índice', async () => {
    const { graph, status } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes(T0 - 5, T0 + 5));
    const fromB = [...graph.edges.values()].filter((x) => x.evidence.file === B);
    expect(fromB.map(key).sort()).toEqual(CONFIRMED_B);
    expect(fromB.every((x) => x.confidence === 'probable' && x.awaitingConfirmation === true)).toBe(true);
    const fromA = [...graph.edges.values()].filter((x) => x.evidence.file === A);
    expect(fromA.map(key).sort()).toEqual(CONFIRMED_A);
    expect(fromA.every((x) => x.confidence === 'confirmed')).toBe(true);
    expect(status).toEqual({ available: true, indexedFiles: 1, staleFiles: 1 });
  });

  it('sin fecha de unidad o sin mtime: no fresco', async () => {
    const r1 = await mergeExact(graphOf([...nodesA, ...nodesB()]), factsWith([[A, T0]]), mtimes());
    expect(r1.status).toEqual({ available: true, indexedFiles: 1, staleFiles: 1 });
    const r2 = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, new Map([[A, T0 - 5]]));
    expect(r2.status).toEqual({ available: true, indexedFiles: 1, staleFiles: 1 });
    expect(r2.graph.edges.get(edgeId(id(B, 'Other.f()'), id(B, 'Other.g()'), 'calls'))?.awaitingConfirmation).toBe(true);
  });

  it('en archivos frescos la ambigua se reemplaza por la confirmada y la no confirmada se elimina', async () => {
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB()]), freshFacts, mtimes());
    const g = graph.edges.get(edgeId(id(A, 'Sub.f()'), id(B, 'Other.g()'), 'calls'));
    expect(g).toMatchObject({ confidence: 'confirmed' });
    expect(g?.candidates).toBeUndefined();
    expect(graph.edges.has(edgeId(id(A, 'Sub.f()'), id(A, 'Base'), 'uses'))).toBe(false);
  });

  it('destino en archivo no fresco con líneas corridas: se asocia por nombre, nunca al nodo equivocado', async () => {
    // B cambió: se agregaron 2 líneas arriba y en la línea 2 ahora vive otra función.
    const decoy = n(B, 'Other.zzz()', 'function', 'function', 2, 2, id(B, 'Other'));
    const { graph } = await mergeExact(graphOf([...nodesA, ...nodesB(2), decoy]), freshFacts, mtimes(T0 - 5, T0 + 5));
    expect(graph.edges.get(edgeId(id(A, 'Sub.f()'), id(B, 'Other.g()'), 'calls'))?.confidence).toBe('confirmed');
    expect(graph.edges.get(edgeId(id(A, 'Sub.other'), id(B, 'Other'), 'creates'))?.confidence).toBe('confirmed');
    expect([...graph.edges.values()].some((x) => x.to === decoy.id)).toBe(false);
  });

  it('tipos en una sola línea: el origen más interno se desempata con containerUsr', async () => {
    // 1 struct Outer { struct Inner {}; func m() { _ = Inner() } }
    const C = 'C.swift';
    const nodes = [
      n(C, 'Outer', 'type', 'struct', 1, 1, 'group:x'),
      n(C, 'Outer.Inner', 'type', 'struct', 1, 1, id(C, 'Outer')),
      n(C, 'Outer.m()', 'function', 'function', 1, 1, id(C, 'Outer')),
    ];
    const facts: ExactFacts = {
      symbols: [
        sym('Outer', 'Outer', 'struct', C, 1),
        sym('Inner.init', 'init()', 'constructor', C, 1, { parentUsr: 'Inner', implicit: true }),
        sym('Inner', 'Inner', 'struct', C, 1, { parentUsr: 'Outer' }),
        sym('Outer.m', 'm()', 'instanceMethod', C, 1, { parentUsr: 'Outer' }),
      ],
      occurrences: [
        occ('Inner', C, 1, ['reference', 'containedBy'], { containerUsr: 'Outer.m' }),
        occ('Inner.init', C, 1, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Outer.m' }),
      ],
      unitDates: new Map([[C, T0]]),
    };
    const { graph } = await mergeExact(graphOf(nodes, []), facts, new Map([[C, T0]]));
    expect(keys(graph)).toEqual([key({ from: id(C, 'Outer.m()'), to: id(C, 'Outer.Inner'), kind: 'creates' })]);
  });
});

describe('capa exacta no disponible', () => {
  it.skipIf(!mac)('si el ayudante falla, applyExact conserva el grafo rápido y explica por qué', async () => {
    const { graph } = await basicGraph();
    const before = structuredClone(graph);
    const dir = await mkdtemp(join(tmpdir(), 'vc-merge-'));
    try {
      const proj = join(dir, 'proj');
      await mkdir(join(proj, '.build/out/v5/units'), { recursive: true });
      const helper = join(dir, 'fake-helper');
      await writeFile(helper, '#!/bin/sh\necho "esto no es json"\n');
      await chmod(helper, 0o755);
      const loaded = await swiftExact.load(proj, [], { home: dir, lib: '/fake/lib.dylib', helper });
      const { graph: out, status } = await applyExact(graph, loaded, new Map());
      expect(out).toBe(graph);
      expect(graph).toEqual(before);
      expect(status.available).toBe(false);
      expect(status.reason).toMatch(/^El ayudante falló: salida no válida/);
      expect(status).toMatchObject({ indexedFiles: 0, staleFiles: 0 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('con hechos disponibles, applyExact es mergeExact', async () => {
    const node: GraphNode = { id: 'A.swift#T', kind: 'type', name: 'T', parent: null, symbolKind: 'struct', file: 'A.swift', range: { startLine: 1, endLine: 1 }, nameLine: 1, origin: 'production' };
    const g: Graph = { nodes: new Map([[node.id, node]]), edges: new Map(), unresolved: [] };
    const facts: ExactFacts = { symbols: [], occurrences: [], unitDates: new Map([['A.swift', 10]]) };
    const r = await applyExact(g, facts, new Map([['A.swift', 5]]));
    expect(r.status).toEqual({ available: true, indexedFiles: 1, staleFiles: 0 });
    expect(r.graph).not.toBe(g);
  });
});

describe('mergeExact (índice viejo o que no coincide)', () => {
  const A = 'A.swift';
  const B = 'B.swift';
  type K = GraphNode['kind'];
  type SK = GraphNode['symbolKind'];
  const N = (file: string, q: string, kind: K, sk: SK, s: number, e: number, parent: string | null, extra: Partial<GraphNode> = {}): GraphNode => ({
    id: `${file}#${q}`, kind, symbolKind: sk, name: q.slice(q.lastIndexOf('.', q.includes('(') ? q.indexOf('(') : q.length) + 1),
    parent, file, range: { startLine: s, endLine: e }, nameLine: s, origin: 'production', ...extra,
  });
  const G: GraphNode = { id: 'group:x', kind: 'group', name: 'x', parent: null, origin: 'production' };
  const graphOf = (nodes: GraphNode[], edges: GraphEdge[] = []): Graph => ({
    nodes: new Map([G, ...nodes].map((x) => [x.id, x])), edges: new Map(edges.map((x) => [x.id, x])), unresolved: [],
  });
  const S = (usr: string, name: string, kind: string, file: string, line: number, extra: Partial<ExactSymbolEx> = {}): ExactSymbolEx =>
    ({ usr, name, kind, file, line, ...extra });
  const O = (usr: string, file: string, line: number, roles: string[], extra: Partial<ExactOccurrence> = {}): ExactOccurrence =>
    ({ usr, file, line, roles, ...extra });
  const vm = [N(A, 'VM', 'type', 'class', 1, 3, 'group:x'), N(A, 'VM.go()', 'function', 'function', 2, 2, `${A}#VM`)];
  const vmSyms = [S('VM', 'VM', 'class', A, 1), S('VM.go', 'go()', 'instanceMethod', A, 2, { parentUsr: 'VM' })];
  const ids = (g: Graph) => [...g.edges.values()].map((x) => `${x.id} ${x.confidence}`).sort();
  // A fresco; B modificado después de indexar.
  const staleB = new Map([[A, 50], [B, 200]]);
  const units = new Map([[A, 100], [B, 100]]);

  it('método en archivo viejo: otro método con el mismo nombre en la línea vieja no recibe la flecha', async () => {
    // Al indexar B: Store{load} en 1-3, Cache{load} en 4-6. Ahora: Cache en 1-3, Store en 4-6.
    const nodes = [...vm,
      N(B, 'Cache', 'type', 'struct', 1, 3, 'group:x'), N(B, 'Cache.load()', 'function', 'function', 2, 2, `${B}#Cache`),
      N(B, 'Store', 'type', 'struct', 4, 6, 'group:x'), N(B, 'Store.load()', 'function', 'function', 5, 5, `${B}#Store`)];
    const facts: ExactFacts = {
      symbols: [...vmSyms,
        S('Store', 'Store', 'struct', B, 1), S('Store.load', 'load()', 'instanceMethod', B, 2, { parentUsr: 'Store' }),
        S('Cache', 'Cache', 'struct', B, 4), S('Cache.load', 'load()', 'instanceMethod', B, 5, { parentUsr: 'Cache' })],
      occurrences: [O('Cache.load', A, 2, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'VM.go' })],
      unitDates: units,
    };
    const { graph } = await mergeExact(graphOf(nodes), facts, staleB);
    expect(ids(graph)).toEqual([`${edgeId(`${A}#VM.go()`, `${B}#Cache.load()`, 'calls')} confirmed`]);
  });

  it('init en archivo viejo: el init de otro tipo en la línea vieja no recibe la flecha', async () => {
    // Al indexar B: Foo{init(id:)} en 1-3, Bar{init(name:)} en 4-6. Ahora al revés.
    const nodes = [...vm,
      N(B, 'Bar', 'type', 'struct', 1, 3, 'group:x'), N(B, 'Bar.init(name:)', 'function', 'initializer', 2, 2, `${B}#Bar`),
      N(B, 'Foo', 'type', 'struct', 4, 6, 'group:x'), N(B, 'Foo.init(id:)', 'function', 'initializer', 5, 5, `${B}#Foo`)];
    const facts: ExactFacts = {
      symbols: [...vmSyms,
        S('Foo', 'Foo', 'struct', B, 1), S('Foo.init', 'init(id:)', 'constructor', B, 2, { parentUsr: 'Foo' }),
        S('Bar', 'Bar', 'struct', B, 4), S('Bar.init', 'init(name:)', 'constructor', B, 5, { parentUsr: 'Bar' })],
      occurrences: [
        O('Foo', A, 2, ['reference', 'containedBy'], { containerUsr: 'VM.go' }),
        O('Foo.init', A, 2, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'VM.go' }),
      ],
      unitDates: units,
    };
    const { graph } = await mergeExact(graphOf(nodes), facts, staleB);
    expect(ids(graph)).toEqual([`${edgeId(`${A}#VM.go()`, `${B}#Foo`, 'creates')} confirmed`]);
  });

  it('tipos anidados con el mismo nombre en archivo viejo: se distinguen por nombre calificado', async () => {
    // Al indexar B: P1{Item} en 1-3, P2{Item} en 4-6. Ahora P2 arriba y P1 abajo.
    const nodes = [...vm,
      N(B, 'P2', 'type', 'struct', 1, 3, 'group:x'), N(B, 'P2.Item', 'type', 'struct', 2, 2, `${B}#P2`),
      N(B, 'P1', 'type', 'struct', 4, 6, 'group:x'), N(B, 'P1.Item', 'type', 'struct', 5, 5, `${B}#P1`)];
    const facts: ExactFacts = {
      symbols: [...vmSyms,
        S('P1', 'P1', 'struct', B, 1), S('P1.Item', 'Item', 'struct', B, 2, { parentUsr: 'P1' }),
        S('P2', 'P2', 'struct', B, 4), S('P2.Item', 'Item', 'struct', B, 5, { parentUsr: 'P2' })],
      occurrences: [O('P1.Item', A, 2, ['reference', 'containedBy'], { containerUsr: 'VM.go' })],
      unitDates: units,
    };
    const { graph } = await mergeExact(graphOf(nodes), facts, staleB);
    expect(ids(graph)).toEqual([`${edgeId(`${A}#VM.go()`, `${B}#P1.Item`, 'uses')} confirmed`]);
  });

  it('miembro de `extension Outer.Inner` en archivo viejo: nombre calificado Outer.Inner.f()', async () => {
    // B (viejo): 1 struct Outer { 2 struct Inner {} 3 }   C (viejo, f se movió de 2 a 4): extension Outer.Inner { func f() {} }
    const C = 'C.swift';
    const nodes = [...vm,
      N(B, 'Outer', 'type', 'struct', 1, 3, 'group:x'), N(B, 'Outer.Inner', 'type', 'struct', 2, 2, `${B}#Outer`),
      N(C, 'Outer.Inner.f()', 'function', 'function', 4, 4, `${B}#Outer.Inner`)];
    const facts: ExactFacts = {
      symbols: [...vmSyms,
        S('Outer', 'Outer', 'struct', B, 1), S('Inner', 'Inner', 'struct', B, 2, { parentUsr: 'Outer' }),
        S('ext', 'Inner', 'extension', C, 1), S('Inner.f', 'f()', 'instanceMethod', C, 2, { parentUsr: 'ext' })],
      occurrences: [
        O('Inner', C, 1, ['reference', 'extendedBy'], { relatedUsr: 'ext' }),
        O('Inner.f', A, 2, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'VM.go' }),
      ],
      unitDates: new Map([[A, 100], [B, 100], [C, 100]]),
    };
    const { graph } = await mergeExact(graphOf(nodes), facts, new Map([[A, 50], [B, 200], [C, 200]]));
    expect(ids(graph)).toEqual([`${edgeId(`${A}#VM.go()`, `${C}#Outer.Inner.f()`, 'calls')} confirmed`]);
  });

  it('archivo con solo `extension Foo: P {}` (sin nodos) también se evalúa como fresco', async () => {
    const nodes = [N(A, 'P', 'type', 'protocol', 1, 1, 'group:x'), N(A, 'Foo', 'type', 'struct', 2, 2, 'group:x')];
    const fastEdge: GraphEdge = {
      id: edgeId(`${A}#Foo`, `${A}#P`, 'implements'), from: `${A}#Foo`, to: `${A}#P`, kind: 'implements',
      confidence: 'probable', evidence: { file: B, line: 1 },
    };
    const facts: ExactFacts = {
      symbols: [S('P', 'P', 'protocol', A, 1), S('Foo', 'Foo', 'struct', A, 2), S('ext', 'Foo', 'extension', B, 1)],
      occurrences: [
        O('ext', B, 1, ['definition']),
        O('Foo', B, 1, ['reference', 'extendedBy'], { relatedUsr: 'ext' }),
        O('P', B, 1, ['reference', 'baseOf'], { relatedUsr: 'ext' }),
      ],
      unitDates: units,
    };
    const { graph, status } = await mergeExact(graphOf(nodes, [fastEdge]), facts, new Map([[A, 50], [B, 50]]));
    expect(status).toEqual({ available: true, indexedFiles: 2, staleFiles: 0 });
    expect(graph.edges.get(fastEdge.id)).toMatchObject({ confidence: 'confirmed', evidence: { file: B, line: 1 } });
    expect(graph.edges.get(fastEdge.id)?.awaitingConfirmation).toBeUndefined();
  });

  // A: 1 class VM { 2 func go() { helper() } 3 func helper() {} 4 }  (fast nodes VM 1-4, go 2, helper 3)
  const raceNodes = (helperLine: number, extra: Partial<GraphNode> = {}) => [
    N(A, 'VM', 'type', 'class', 1, 5, 'group:x'),
    N(A, 'VM.go()', 'function', 'function', 2, 2, `${A}#VM`),
    N(A, 'VM.helper()', 'function', 'function', helperLine, helperLine, `${A}#VM`, extra),
  ];
  const raceFast: GraphEdge = {
    id: edgeId(`${A}#VM.go()`, `${A}#VM.helper()`, 'calls'), from: `${A}#VM.go()`, to: `${A}#VM.helper()`, kind: 'calls',
    confidence: 'probable', evidence: { file: A, line: 2 },
  };
  const raceFacts: ExactFacts = {
    symbols: [...vmSyms, S('VM.helper', 'helper()', 'instanceMethod', A, 3, { parentUsr: 'VM' })],
    occurrences: [
      O('VM', A, 1, ['definition']),
      O('VM.go', A, 2, ['definition', 'childOf']),
      O('VM.helper', A, 2, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'VM.go' }),
      O('VM.helper', A, 3, ['definition', 'childOf']),
    ],
    unitDates: new Map([[A, 100]]),
  };

  it('R19: si una definición del índice no cae en un nodo con el mismo nombre en esa línea, el archivo no es fresco', async () => {
    const ok = await mergeExact(graphOf(raceNodes(3), [raceFast]), raceFacts, new Map([[A, 50]]));
    expect(ok.status).toEqual({ available: true, indexedFiles: 1, staleFiles: 0 });
    expect(ok.graph.edges.get(raceFast.id)?.confidence).toBe('confirmed');
    // El archivo se guardó con el mismo mtime pero helper() bajó a la línea 4: el índice es de otra versión.
    const moved = await mergeExact(graphOf(raceNodes(4), [raceFast]), raceFacts, new Map([[A, 50]]));
    expect(moved.status).toEqual({ available: true, indexedFiles: 0, staleFiles: 1 });
    expect(moved.graph.edges.get(raceFast.id)).toMatchObject({ confidence: 'probable', awaitingConfirmation: true });
  });

  it('R19: un archivo con parseError nunca es fresco', async () => {
    const r = await mergeExact(graphOf(raceNodes(3, { parseError: true }), [raceFast]), raceFacts, new Map([[A, 50]]));
    expect(r.status).toEqual({ available: true, indexedFiles: 0, staleFiles: 1 });
    expect(r.graph.edges.get(raceFast.id)).toMatchObject({ confidence: 'probable', awaitingConfirmation: true });
  });

  it('R19: accesores, implícitos, enum cases, typealias y extensiones no cuentan como definiciones a verificar', async () => {
    const facts: ExactFacts = {
      ...raceFacts,
      symbols: [...raceFacts.symbols,
        S('VM.init', 'init()', 'constructor', A, 1, { parentUsr: 'VM', implicit: true }),
        S('get', 'getter:x', 'instanceMethod', A, 4, { parentUsr: 'VM' }),
        S('sub', 'subscript(_:)', 'instanceProperty', A, 4, { parentUsr: 'VM' }),
        S('case', 'a', 'enumConstant', A, 4), S('alias', 'T', 'typealias', A, 1), S('e', 'VM', 'extension', A, 5)],
      occurrences: [...raceFacts.occurrences,
        O('VM.init', A, 1, ['definition', 'implicit', 'childOf']),
        O('get', A, 4, ['definition', 'childOf', 'accessorOf']),
        O('sub', A, 4, ['definition', 'childOf']),
        O('case', A, 4, ['definition', 'childOf']),
        O('alias', A, 1, ['definition', 'childOf']),
        O('e', A, 5, ['definition'])],
    };
    const r = await mergeExact(graphOf(raceNodes(3), [raceFast]), facts, new Map([[A, 50]]));
    expect(r.status).toEqual({ available: true, indexedFiles: 1, staleFiles: 0 });
  });

  it('más de 2 000 ocurrencias: cede el bucle de eventos y el resultado es completo', async () => {
    const n = 5000;
    const nodes = [N(A, 'VM', 'type', 'class', 1, n + 2, 'group:x'), N(A, 'VM.go()', 'function', 'function', 2, 2, `${A}#VM`)];
    const symbols = [...vmSyms];
    const occurrences: ExactOccurrence[] = [];
    for (let i = 0; i < n; i++) {
      nodes.push(N(A, `VM.f${i}()`, 'function', 'function', 3 + i, 3 + i, `${A}#VM`));
      symbols.push(S(`f${i}`, `f${i}()`, 'instanceMethod', A, 3 + i, { parentUsr: 'VM' }));
      occurrences.push(O(`f${i}`, A, 2, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'VM.go' }));
    }
    let ticked = false;
    setImmediate(() => { ticked = true; });
    const { graph } = await mergeExact(graphOf(nodes), { symbols, occurrences, unitDates: new Map([[A, 100]]) }, new Map([[A, 50]]));
    expect(ticked).toBe(true);
    expect(graph.edges.size).toBe(n);
  });
});

describe('mergeExact (tipo movido de archivo después del build)', () => {
  // A.swift no cambió (fresco) y usa T. T estaba en X.swift al indexar; ahora vive en Y.swift.
  const A = 'A.swift';
  const X = 'X.swift';
  const Y = 'Y.swift';
  const B = 'B.swift';
  const node = (file: string, name: string, kind: GraphNode['kind'], sk: GraphNode['symbolKind'], s: number, e: number, layer?: string): GraphNode => ({
    id: `${file}#${name}`, kind, name, parent: null, file, range: { startLine: s, endLine: e }, nameLine: s,
    origin: 'production', symbolKind: sk, ...(layer ? { layer } : {}),
  });
  const fastEdge = (from: string, to: string, line: number): GraphEdge => ({
    id: edgeId(from, to, 'uses'), from, to, kind: 'uses', confidence: 'probable', evidence: { file: A, line },
  });
  const nA = node(A, 'A', 'type', 'class', 1, 5, 'presentation');
  const nT = node(Y, 'T', 'type', 'struct', 1, 1, 'data');
  const facts = (extraSyms: ExactSymbolEx[] = [], extraOccs: ExactOccurrence[] = []): ExactFacts => ({
    symbols: [
      { usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 },
      { usr: 'sT', name: 'T', kind: 'struct', file: X, line: 1 },
      ...extraSyms,
    ],
    occurrences: [
      { usr: 'sA', file: A, line: 1, roles: ['definition'] },
      { usr: 'sT', file: X, line: 1, roles: ['definition'] },
      { usr: 'sT', file: A, line: 2, roles: ['reference'] },
      ...extraOccs,
    ],
    unitDates: new Map([[A, 100], [X, 100], [B, 100]]),
  });
  const mtimes = new Map([[A, 50], [Y, 200], [B, 50]]); // X.swift borrado; Y.swift nuevo

  it('la arista rápida al tipo movido se conserva como esperando confirmación (y su violación sigue visible)', async () => {
    const e = fastEdge(nA.id, nT.id, 2);
    const fast: Graph = { nodes: new Map([nA, nT].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
    const { graph } = await mergeExact(fast, facts(), mtimes);
    expect([...graph.edges.values()]).toEqual([{ ...e, awaitingConfirmation: true }]);
    const v = layerViolations(graph, defaultConfig());
    expect(v.map((x) => x.edgeId)).toEqual([e.id]);
  });

  it('nunca una arista confirmada hacia el nodo equivocado: otro tipo en la línea vieja de X no la recibe', async () => {
    const nU = node(X, 'U', 'type', 'struct', 1, 1, 'domain'); // X.swift ahora tiene otro tipo en la línea 1
    const xMtimes = new Map([...mtimes, [X, 300]]);
    const e = fastEdge(nA.id, nT.id, 2);
    const fast: Graph = { nodes: new Map([nA, nT, nU].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
    const { graph } = await mergeExact(fast, facts(), xMtimes);
    expect([...graph.edges.values()].filter((x) => x.confidence === 'confirmed')).toEqual([]);
    expect([...graph.edges.values()].map((x) => `${x.id} ${x.awaitingConfirmation ?? false}`)).toEqual([`${e.id} true`]);
  });

  it('regla estrecha: desde el mismo origen, una arista rápida a un destino fresco y asociado que el índice no confirma se elimina', async () => {
    const nQ = node(B, 'Q', 'type', 'struct', 1, 1, 'domain');
    const eT = fastEdge(nA.id, nT.id, 2);
    const eQ = fastEdge(nA.id, nQ.id, 3); // el índice no tiene referencia a Q desde A: la refuta
    const fast: Graph = {
      nodes: new Map([nA, nT, nQ].map((n) => [n.id, n])), edges: new Map([[eT.id, eT], [eQ.id, eQ]]), unresolved: [],
    };
    const { graph } = await mergeExact(
      fast,
      facts([{ usr: 'sQ', name: 'Q', kind: 'struct', file: B, line: 1 }], [{ usr: 'sQ', file: B, line: 1, roles: ['definition'] }]),
      mtimes,
    );
    expect([...graph.edges.keys()]).toEqual([eT.id]);
  });

  it('hechos realistas (X.swift borrado: el ayudante no emite sT ni la referencia): A→Y#T se conserva esperando, con su violación', async () => {
    // swift-helper solo registra definiciones de archivos en disco y solo emite ocurrencias de esos USR.
    const e = fastEdge(nA.id, nT.id, 2);
    const fast: Graph = { nodes: new Map([nA, nT].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
    const realistic: ExactFacts = {
      symbols: [{ usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 }],
      occurrences: [{ usr: 'sA', file: A, line: 1, roles: ['definition'] }],
      unitDates: new Map([[A, 100]]),
    };
    const { graph } = await mergeExact(fast, realistic, new Map([[A, 50], [Y, 200]]));
    expect([...graph.edges.values()]).toEqual([{ ...e, awaitingConfirmation: true }]);
    expect(graph.edges.get(e.id)!.confidence).toBe('probable');
    expect(layerViolations(graph, defaultConfig()).map((v) => v.edgeId)).toEqual([e.id]);
  });

  it('una candidata que el índice refutó no reaparece esperando junto a la confirmada (aunque otra referencia no se asocie)', async () => {
    const C = 'C.swift';
    const DEP = '.build/checkouts/Dep/Sources/Dep/Session.swift';
    const nWide = node(A, 'A', 'type', 'class', 1, 9);
    const fooB = node(B, 'Foo', 'type', 'struct', 1, 1);
    const fooC = node(C, 'Foo', 'type', 'struct', 1, 1);
    const amb = (to: string): GraphEdge => ({ ...fastEdge(nWide.id, to, 2), confidence: 'ambiguous' });
    const e1 = amb(fooB.id);
    const e2 = amb(fooC.id);
    const fast: Graph = {
      nodes: new Map([nWide, fooB, fooC].map((n) => [n.id, n])), edges: new Map([[e1.id, e1], [e2.id, e2]]), unresolved: [],
    };
    const f: ExactFacts = {
      symbols: [
        { usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 },
        { usr: 'sFoo', name: 'Foo', kind: 'struct', file: B, line: 1 },
        { usr: 'sCFoo', name: 'Foo', kind: 'struct', file: C, line: 1 },
        { usr: 'sDep', name: 'Session', kind: 'class', file: DEP, line: 3 },
      ],
      occurrences: [
        { usr: 'sA', file: A, line: 1, roles: ['definition'] },
        { usr: 'sFoo', file: A, line: 2, roles: ['reference'] },
        { usr: 'sDep', file: A, line: 4, roles: ['reference'] },
      ],
      unitDates: new Map([[A, 100], [B, 100], [C, 100], [DEP, 100]]),
    };
    const { graph } = await mergeExact(fast, f, new Map([[A, 50], [B, 200], [C, 200]]));
    expect([...graph.edges.values()].map((x) => `${x.id} ${x.confidence} ${x.awaitingConfirmation ?? false}`))
      .toEqual([`${e1.id} confirmed false`]);
  });

  it('destino en un archivo viejo que el índice conoce y no se referencia desde el origen: refutado, se elimina', async () => {
    const tInX = node(X, 'T', 'type', 'struct', 1, 1, 'data');
    const e = fastEdge(nA.id, tInX.id, 2);
    const fast: Graph = { nodes: new Map([nA, tInX].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
    const f = facts();
    f.occurrences = f.occurrences.filter((o) => o.file !== A || o.roles.includes('definition'));
    const { graph } = await mergeExact(fast, f, new Map([[A, 50], [X, 200]]));
    expect(graph.edges.size).toBe(0);
  });

  describe('refutación por línea de evidencia (archivos nunca compilados)', () => {
    const E = 'Examples/E.swift';
    const nWide = node(A, 'A', 'type', 'class', 1, 9, 'presentation');
    const fooB = node(B, 'Foo', 'type', 'struct', 1, 1, 'data');
    const fooE = node(E, 'Foo', 'type', 'struct', 1, 1, 'data');
    const base = (occs: ExactOccurrence[], syms: ExactSymbolEx[] = []): ExactFacts => ({
      symbols: [{ usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 }, ...syms],
      occurrences: [{ usr: 'sA', file: A, line: 1, roles: ['definition'] }, ...occs],
      unitDates: new Map([[A, 100], [B, 100]]),
    });
    /** Nodo con id calificado y nombre corto (como la capa rápida). */
    const q = (file: string, qn: string, kind: GraphNode['kind'], sk: GraphNode['symbolKind'], s0: number, e0: number, parent: string | null, layer?: string): GraphNode => {
      const head = qn.includes('(') ? qn.slice(0, qn.indexOf('(')) : qn;
      return { ...node(file, qn, kind, sk, s0, e0, layer), name: qn.slice(head.lastIndexOf('.') + 1), parent };
    };
    const show = (g: Graph) => [...g.edges.values()].map((x) => `${x.id} ${x.confidence} ${x.awaitingConfirmation ?? false}`).sort();

    it('P8: el índice registró otra ocurrencia (externa) en esa línea: la arista al archivo nunca compilado se refuta', async () => {
      const logger = node('Examples/L.swift', 'Logger', 'type', 'struct', 1, 1, 'data');
      const e = fastEdge(nWide.id, logger.id, 2);
      const fast: Graph = { nodes: new Map([nWide, logger].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
      const { graph } = await mergeExact(fast, base([{ usr: 's:2os6LoggerV', file: A, line: 2, roles: ['reference'] }]), new Map([[A, 50], ['Examples/L.swift', 10]]));
      expect(show(graph)).toEqual([]);
      expect(layerViolations(graph, defaultConfig())).toEqual([]);
    });

    it('P1: ambigua [B#Foo, E#Foo] con destino nunca indexado y el índice confirma B#Foo en esa línea: solo la confirmada', async () => {
      const e: GraphEdge = { ...fastEdge(nWide.id, fooE.id, 2), confidence: 'ambiguous', candidates: [fooB.id, fooE.id] };
      const fast: Graph = { nodes: new Map([nWide, fooB, fooE].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
      const f = base([{ usr: 'sFoo', file: B, line: 1, roles: ['definition'] }, { usr: 'sFoo', file: A, line: 2, roles: ['reference'] }],
        [{ usr: 'sFoo', name: 'Foo', kind: 'struct', file: B, line: 1 }]);
      const { graph } = await mergeExact(fast, f, new Map([[A, 50], [B, 50], [E, 10]]));
      expect(show(graph)).toEqual([`${edgeId(nWide.id, fooB.id, 'uses')} confirmed false`]);
      expect(layerViolations(graph, defaultConfig())).toHaveLength(1);
    });

    it('P5: lo mismo para llamadas', async () => {
      const run = q(A, 'A.run()', 'function', 'function', 2, 4, nWide.id);
      const w = node(B, 'W', 'type', 'struct', 1, 3);
      const wLoad = q(B, 'W.load(_:)', 'function', 'function', 2, 2, w.id);
      const v = node(E, 'V', 'type', 'struct', 1, 3);
      const vLoad = q(E, 'V.load(_:)', 'function', 'function', 2, 2, v.id);
      const e: GraphEdge = { id: edgeId(run.id, vLoad.id, 'calls'), from: run.id, to: vLoad.id, kind: 'calls', confidence: 'ambiguous',
        candidates: [vLoad.id, wLoad.id], evidence: { file: A, line: 3 } };
      const fast: Graph = { nodes: new Map([nWide, run, w, wLoad, v, vLoad].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
      const f = base([
        { usr: 'sRun', file: A, line: 2, roles: ['definition'] },
        { usr: 'sW', file: B, line: 1, roles: ['definition'] }, { usr: 'sWload', file: B, line: 2, roles: ['definition'] },
        { usr: 'sWload', file: A, line: 3, roles: ['call'], containerUsr: 'sRun' },
      ], [
        { usr: 'sRun', name: 'run()', kind: 'instanceMethod', file: A, line: 2, parentUsr: 'sA' },
        { usr: 'sW', name: 'W', kind: 'struct', file: B, line: 1 },
        { usr: 'sWload', name: 'load(_:)', kind: 'instanceMethod', file: B, line: 2, parentUsr: 'sW' },
      ]);
      const { graph } = await mergeExact(fast, f, new Map([[A, 50], [B, 50], [E, 10]]));
      expect(show(graph)).toEqual([`${edgeId(run.id, wLoad.id, 'calls')} confirmed false`]);
    });

    it('una referencia a una propiedad del proyecto en la misma línea no refuta (no modela una flecha)', async () => {
      const e = fastEdge(nWide.id, nT.id, 2);
      const fast: Graph = { nodes: new Map([nWide, nT].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
      const f = base([{ usr: 'sProp', file: A, line: 2, roles: ['reference'] }],
        [{ usr: 'sProp', name: 'items', kind: 'instanceProperty', file: A, line: 1, parentUsr: 'sA' }]);
      const { graph } = await mergeExact(fast, f, new Map([[A, 50], [Y, 200]]));
      expect(show(graph)).toEqual([`${e.id} probable true`]);
    });

    it('P2 (costo aceptado): un tipo movido que solo era candidata de una ambigua no se conserva hasta el próximo build', async () => {
      // La excepción del tipo movido es solo para referencias simples a tipos (sin candidatas): una
      // ambigua nunca se poda ni se conserva, porque las candidatas nunca compiladas dan falsos ⧖ (P9).
      const bT = q(B, 'B.T', 'type', 'struct', 2, 2, null, 'data');
      const zT = node('Zeta.swift', 'T', 'type', 'struct', 1, 1, 'data');
      const e: GraphEdge = { ...fastEdge(nWide.id, bT.id, 2), confidence: 'ambiguous', candidates: [bT.id, zT.id] };
      const fast: Graph = { nodes: new Map([nWide, bT, zT].map((n) => [n.id, n])), edges: new Map([[e.id, e]]), unresolved: [] };
      const f = base([{ usr: 'sBT', file: B, line: 2, roles: ['definition'] }], [{ usr: 'sBT', name: 'T', kind: 'struct', file: B, line: 2 }]);
      const { graph } = await mergeExact(fast, f, new Map([[A, 50], [B, 50], ['Zeta.swift', 200]]));
      expect(show(graph)).toEqual([]);
    });

    it('P9: llamada a la biblioteca estándar (el ayudante no emite nada) con candidatas [fresca, nunca indexada]: sin ⧖', async () => {
      const run = q(A, 'A.run()', 'function', 'function', 2, 4, nWide.id);
      const st = node('S.swift', 'Store', 'type', 'class', 1, 3, 'data');
      const stAppend = q('S.swift', 'Store.append(_:)', 'function', 'function', 2, 2, st.id, 'data');
      const mock = node('Tests/M.swift', 'Mock', 'type', 'class', 1, 3, 'data');
      const mockAppend = q('Tests/M.swift', 'Mock.append(_:)', 'function', 'function', 2, 2, mock.id, 'data');
      const amb: GraphEdge = { id: edgeId(run.id, stAppend.id, 'calls'), from: run.id, to: stAppend.id, kind: 'calls', confidence: 'ambiguous',
        candidates: [stAppend.id, mockAppend.id], evidence: { file: A, line: 3 } };
      const probable: GraphEdge = { id: edgeId(run.id, mockAppend.id, 'calls'), from: run.id, to: mockAppend.id, kind: 'calls', confidence: 'probable',
        evidence: { file: A, line: 3 } };
      const f: ExactFacts = {
        symbols: [{ usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 }, { usr: 'sRun', name: 'run()', kind: 'instanceMethod', file: A, line: 2, parentUsr: 'sA' },
          { usr: 'sS', name: 'Store', kind: 'class', file: 'S.swift', line: 1 }, { usr: 'sSa', name: 'append(_:)', kind: 'instanceMethod', file: 'S.swift', line: 2, parentUsr: 'sS' }],
        occurrences: [{ usr: 'sA', file: A, line: 1, roles: ['definition'] }, { usr: 'sRun', file: A, line: 2, roles: ['definition'] },
          { usr: 'sS', file: 'S.swift', line: 1, roles: ['definition'] }, { usr: 'sSa', file: 'S.swift', line: 2, roles: ['definition'] }],
        unitDates: new Map([[A, 100], ['S.swift', 100]]),
      };
      const nodes = new Map([nWide, run, st, stAppend, mock, mockAppend].map((n) => [n.id, n]));
      const mt = new Map([[A, 50], ['S.swift', 50], ['Tests/M.swift', 10]]);
      for (const e of [amb, probable]) {
        const { graph } = await mergeExact({ nodes, edges: new Map([[e.id, e]]), unresolved: [] }, f, mt);
        expect(show(graph)).toEqual([]);
        expect(layerViolations(graph, defaultConfig())).toEqual([]);
      }
    });

    it('P12x: la línea de `extension A: Foo` refuta con el subtipo como origen (ambigua o probable hacia un archivo nunca indexado)', async () => {
      const a = node(A, 'A', 'type', 'class', 1, 3, 'presentation');
      const fooB = { ...node(B, 'Foo', 'type', 'protocol', 1, 1, 'domain') };
      const fooAux = node('Aux/F.swift', 'Foo', 'type', 'protocol', 1, 1, 'data');
      const f: ExactFacts = {
        symbols: [{ usr: 'sA', name: 'A', kind: 'class', file: A, line: 1 }, { usr: 'sFoo', name: 'Foo', kind: 'protocol', file: B, line: 1 },
          { usr: 'sExt', name: 'A', kind: 'extension', file: 'E.swift', line: 1 }],
        occurrences: [{ usr: 'sA', file: A, line: 1, roles: ['definition'] }, { usr: 'sFoo', file: B, line: 1, roles: ['definition'] },
          { usr: 'sExt', file: 'E.swift', line: 1, roles: ['definition'] },
          { usr: 'sA', file: 'E.swift', line: 1, roles: ['reference', 'extendedBy'], relatedUsr: 'sExt' },
          { usr: 'sFoo', file: 'E.swift', line: 1, roles: ['reference', 'baseOf'], relatedUsr: 'sExt' }],
        unitDates: new Map([[A, 100], [B, 100], ['E.swift', 100]]),
      };
      const nodes = new Map([a, fooB, fooAux].map((n) => [n.id, n]));
      const mt = new Map([[A, 50], [B, 50], ['E.swift', 50], ['Aux/F.swift', 10]]);
      const base1: GraphEdge = { id: edgeId(a.id, fooAux.id, 'implements'), from: a.id, to: fooAux.id, kind: 'implements', confidence: 'ambiguous',
        candidates: [fooAux.id, fooB.id], evidence: { file: 'E.swift', line: 1 } };
      const { candidates: _c, ...plain } = base1;
      for (const e of [base1, { ...plain, confidence: 'probable' as const }]) {
        const { graph } = await mergeExact({ nodes, edges: new Map([[e.id, e]]), unresolved: [] }, f, mt);
        expect(show(graph)).toEqual([`${edgeId(a.id, fooB.id, 'implements')} confirmed false`]);
        expect(layerViolations(graph, defaultConfig())).toEqual([]);
      }
    });

    it('línea con dos referencias (una resuelta, otra al tipo movido): se refuta; vuelve con el próximo build', async () => {
      const e = fastEdge(nWide.id, nT.id, 2);
      const e2 = fastEdge(nWide.id, fooB.id, 2);
      const fast: Graph = { nodes: new Map([nWide, nT, fooB].map((n) => [n.id, n])), edges: new Map([[e.id, e], [e2.id, e2]]), unresolved: [] };
      const f = base([{ usr: 'sFoo', file: B, line: 1, roles: ['definition'] }, { usr: 'sFoo', file: A, line: 2, roles: ['reference'] }],
        [{ usr: 'sFoo', name: 'Foo', kind: 'struct', file: B, line: 1 }]);
      const { graph } = await mergeExact(fast, f, new Map([[A, 50], [B, 50], [Y, 200]]));
      expect(show(graph)).toEqual([`${e2.id} confirmed false`]);
    });
  });

  it('una llamada sin resolver en la línea de una ocurrencia pendiente se conserva esperando confirmación', async () => {
    const u = { from: nA.id, kind: 'uses' as const, name: 'T', candidateCount: 9, candidateLayers: ['data'], evidence: { file: A, line: 2 } };
    const other = { ...u, name: 'Z', evidence: { file: A, line: 4 } };
    const fast: Graph = { nodes: new Map([nA, nT].map((n) => [n.id, n])), edges: new Map(), unresolved: [u, other] };
    const { graph } = await mergeExact(fast, facts(), mtimes);
    expect(graph.unresolved).toEqual([{ ...u, awaitingConfirmation: true }]);
  });
});
