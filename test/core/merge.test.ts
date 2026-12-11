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
import { mergeExact } from '../../src/core/merge.js';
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
  it.skipIf(!mac)('si el ayudante falla, load da unavailable y el grafo rápido queda intacto', async () => {
    const { graph } = await basicGraph();
    const before = structuredClone(graph);
    const dir = await mkdtemp(join(tmpdir(), 'vc-merge-'));
    try {
      const proj = join(dir, 'proj');
      await mkdir(join(proj, '.build/out/v5/units'), { recursive: true });
      const helper = join(dir, 'fake-helper');
      await writeFile(helper, '#!/bin/sh\necho "esto no es json"\n');
      await chmod(helper, 0o755);
      const r = await swiftExact.load(proj, [], { home: dir, lib: '/fake/lib.dylib', helper });
      expect((r as { unavailable: string }).unavailable).toMatch(/^El ayudante falló/);
      expect(graph).toEqual(before);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
