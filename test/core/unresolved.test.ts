// Llamadas sin resolver (decisión D1): configuración, contexto, capa exacta, foto/patch y sesión.
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExactFacts, ExactOccurrence, ExactSymbol } from '../../src/lang/analyzer.js';
import type { TargetMap } from '../../src/lang/swift/targets.js';
import { defaultConfig, loadConfig } from '../../src/core/config.js';
import { buildResolveContext } from '../../src/core/context.js';
import { mergeExact } from '../../src/core/merge.js';
import { layerViolations, unresolvedCallKey } from '../../src/core/rules.js';
import { livingUnresolved, ProjectSession } from '../../src/core/session.js';
import {
  applyPatch, diffSnapshots, isEmptyPatch, normalizeSnapshot, type ProjectSnapshot,
} from '../../src/core/snapshot.js';
import type { Graph, GraphNode, UnresolvedCall } from '../../src/model/graph.js';
import { edgeId } from '../../src/model/ids.js';
import { BASIC_ROOT } from '../helpers/basicGraph.js';

const temps: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const tempDir = async (): Promise<string> => {
  const d = await realpath(await mkdtemp(join(tmpdir(), 'vc-unres-')));
  temps.push(d);
  return d;
};

describe('config: maxAmbiguousCandidates', () => {
  it('por defecto 5', () => {
    expect(defaultConfig().maxAmbiguousCandidates).toBe(5);
  });
  it('un archivo sin el campo carga con 5; con 3 carga 3', async () => {
    const dir = await tempDir();
    const { maxAmbiguousCandidates: _drop, ...rest } = defaultConfig();
    await writeFile(join(dir, '.vibechecker.json'), JSON.stringify(rest));
    expect((await loadConfig(dir)).config.maxAmbiguousCandidates).toBe(5);
    await writeFile(join(dir, '.vibechecker.json'), JSON.stringify({ ...rest, maxAmbiguousCandidates: 3 }));
    const r = await loadConfig(dir);
    expect(r).toMatchObject({ fromFile: true });
    expect(r.config.maxAmbiguousCandidates).toBe(3);
  });
  it('0 o no entero: inválido, con aviso', async () => {
    const dir = await tempDir();
    for (const bad of [0, 2.5, '5']) {
      await writeFile(join(dir, '.vibechecker.json'), JSON.stringify({ ...defaultConfig(), maxAmbiguousCandidates: bad }));
      const r = await loadConfig(dir);
      expect(r.fromFile).toBe(false);
      expect(r.warning).toMatch(/maxAmbiguousCandidates/);
    }
  });
  it('buildResolveContext lo pasa a resolve', () => {
    const targets: TargetMap = { sourceRoots: [], originOf: () => 'production' };
    expect(buildResolveContext(targets, { ...defaultConfig(), maxAmbiguousCandidates: 7 }, new Map()).maxAmbiguousCandidates).toBe(7);
  });
});

describe('mergeExact con llamadas sin resolver', () => {
  const A = 'A.swift';
  const B = 'B.swift';
  const node = (file: string, q: string, kind: GraphNode['kind'], symbolKind: GraphNode['symbolKind'], start: number, end: number, parent: string | null): GraphNode => ({
    id: `${file}#${q}`, kind, name: q.slice(q.lastIndexOf('.') + 1), parent, symbolKind, file,
    range: { startLine: start, endLine: end }, nameLine: start, origin: 'production',
  });
  // A.swift: struct Caller (1-5) { func go() (2-4) { make().run() en la línea 3 } }
  // B.swift: struct T3 (1-3) { func run() (2) }
  const group: GraphNode = { id: 'group:x', kind: 'group', name: 'x', parent: null, origin: 'production' };
  const nodes = [
    group,
    node(A, 'Caller', 'type', 'struct', 1, 5, 'group:x'),
    node(A, 'Caller.go()', 'function', 'function', 2, 4, `${A}#Caller`),
    node(B, 'T3', 'type', 'struct', 1, 3, 'group:x'),
    node(B, 'T3.run()', 'function', 'function', 2, 2, `${B}#T3`),
  ];
  const GO = `${A}#Caller.go()`;
  const RUN = `${B}#T3.run()`;
  const unresolvedA: UnresolvedCall = { from: GO, kind: 'calls', name: 'run', candidateCount: 6, evidence: { file: A, line: 3 } };
  const unresolvedB: UnresolvedCall = { from: `${B}#T3.run()`, kind: 'calls', name: 'stop', candidateCount: 9, evidence: { file: B, line: 2 } };
  const fast: Graph = {
    nodes: new Map(nodes.map((n) => [n.id, n])),
    edges: new Map(),
    unresolved: [unresolvedA, unresolvedB],
  };
  const sym = (usr: string, name: string, kind: string, file: string, line: number): ExactSymbol & { parentUsr?: string } =>
    ({ usr, name, kind, file, line });
  const occ = (usr: string, file: string, line: number, roles: string[], extra: Partial<ExactOccurrence> = {}): ExactOccurrence =>
    ({ usr, file, line, roles, ...extra });
  const T0 = 1_000_000;
  const facts = (unitA: number): ExactFacts => ({
    symbols: [
      sym('Caller', 'Caller', 'struct', A, 1),
      { ...sym('Caller.go', 'go()', 'instanceMethod', A, 2), parentUsr: 'Caller' },
      sym('T3', 'T3', 'struct', B, 1),
      { ...sym('T3.run', 'run()', 'instanceMethod', B, 2), parentUsr: 'T3' },
    ],
    occurrences: [
      occ('Caller', A, 1, ['definition']),
      occ('Caller.go', A, 2, ['definition', 'childOf']),
      occ('T3.run', A, 3, ['reference', 'call', 'calledBy', 'containedBy'], { containerUsr: 'Caller.go' }),
      occ('T3', B, 1, ['definition']),
      occ('T3.run', B, 2, ['definition', 'childOf']),
    ],
    unitDates: new Map([[A, unitA], [B, T0 - 100]]),
  });
  const mtimes = new Map([[A, T0 - 5], [B, T0]]); // B siempre viejo

  it('archivo fresco: la arista exacta queda confirmada y su llamada sin resolver desaparece', async () => {
    const { graph } = await mergeExact(fast, facts(T0), mtimes);
    expect(graph.edges.get(edgeId(GO, RUN, 'calls'))?.confidence).toBe('confirmed');
    expect(graph.unresolved.some((u) => u.evidence.file === A)).toBe(false);
  });

  it('archivo viejo: la llamada sin resolver se conserva, esperando confirmación', async () => {
    const { graph } = await mergeExact(fast, facts(T0), mtimes);
    expect(graph.unresolved).toEqual([{ ...unresolvedB, awaitingConfirmation: true }]);
    const stale = await mergeExact(fast, facts(T0 - 10), mtimes);
    expect(stale.graph.edges.size).toBe(0);
    expect(stale.graph.unresolved).toEqual([
      { ...unresolvedA, awaitingConfirmation: true },
      { ...unresolvedB, awaitingConfirmation: true },
    ]);
  });

  it('no muta el grafo rápido', async () => {
    await mergeExact(fast, facts(T0), mtimes);
    expect(fast.unresolved).toEqual([unresolvedA, unresolvedB]);
  });
});

describe('foto y patch con llamadas sin resolver', () => {
  const u = (from: string, line: number, extra: Partial<UnresolvedCall> = {}): UnresolvedCall =>
    ({ from, kind: 'calls', name: 'run', candidateCount: 6, evidence: { file: 'Z.swift', line }, ...extra });
  const base = (): ProjectSnapshot => ({
    root: '/tmp/x',
    nodes: [],
    edges: [],
    unresolved: [u('Z.swift#B.go()', 3), u('Z.swift#A.go()', 9)],
    metrics: {},
    violations: [],
    cycles: [],
    sessionChanges: {},
    exact: { available: false, reason: 'Capa exacta desactivada', indexedFiles: 0, staleFiles: 0 },
    branch: 'main',
    config: defaultConfig(),
    skippedFiles: [],
    ghosts: [],
  });

  it('normalizeSnapshot ordena las llamadas sin resolver (from, archivo, línea, nombre)', () => {
    expect(normalizeSnapshot(base()).unresolved.map((x) => x.from)).toEqual(['Z.swift#A.go()', 'Z.swift#B.go()']);
  });

  it('el patch lleva la lista completa y applyPatch(a, diff(a, b)) == b', () => {
    const a = normalizeSnapshot(base());
    const b = normalizeSnapshot({ ...base(), unresolved: [u('Z.swift#A.go()', 9, { candidateCount: 7 }), u('Z.swift#C.go()', 1, { labels: ['x'] })] });
    const p = diffSnapshots(a, b);
    expect(p.unresolved).toEqual(b.unresolved);
    expect(isEmptyPatch(a, p)).toBe(false);
    expect(applyPatch(a, p)).toEqual(b);
  });

  it('sin cambios en las llamadas sin resolver: patch vacío', () => {
    const a = normalizeSnapshot(base());
    expect(isEmptyPatch(a, diffSnapshots(a, normalizeSnapshot(base())))).toBe(true);
  });
});

describe('sesión: el tope del config llega a la foto', () => {
  interface Expected { from: string; confidence: string; candidates?: string[] }
  const expected = JSON.parse(readFileSync(join(BASIC_ROOT, 'expected.json'), 'utf8')) as { fast: Expected[] };

  it('con maxAmbiguousCandidates 1 no quedan ambiguas: cada una pasa a sin resolver en su nodo', async () => {
    const dir = await tempDir();
    await cp(BASIC_ROOT, dir, { recursive: true, filter: (src) => !src.split('/').includes('.build') });
    await writeFile(join(dir, '.vibechecker.json'), JSON.stringify({ ...defaultConfig(), maxAmbiguousCandidates: 1 }));
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    sessions.push(s);
    const snap = s.snapshot();
    expect(snap.edges.filter((e) => e.confidence === 'ambiguous')).toEqual([]);
    const amb = expected.fast.filter((e) => e.confidence === 'ambiguous');
    expect(amb.length).toBeGreaterThan(0);
    for (const e of amb) {
      expect(snap.unresolved.some((x) => x.from === e.from && x.candidateCount === e.candidates!.length), e.from).toBe(true);
    }
  });

  it('con el tope por defecto (Basic no pasa de 2 candidatas) no hay llamadas sin resolver', async () => {
    const dir = await tempDir();
    await cp(BASIC_ROOT, dir, { recursive: true, filter: (src) => !src.split('/').includes('.build') });
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    sessions.push(s);
    expect(s.snapshot().unresolved).toEqual([]);
  });
});

describe('capas: llamadas sin resolver con violación segura', () => {
  const FROM = 'P.swift#V.go()';
  const from: GraphNode = { id: FROM, kind: 'function', name: 'go()', parent: null, layer: 'presentation', origin: 'production' };
  const entry = (candidateLayers: string[], extra: Partial<UnresolvedCall> = {}): UnresolvedCall => ({
    from: FROM, kind: 'calls', name: 'run', candidateCount: 6, candidateLayers, evidence: { file: 'P.swift', line: 4 }, ...extra,
  });
  const graphWith = (...unresolved: UnresolvedCall[]): Graph => ({ nodes: new Map([[FROM, from]]), edges: new Map(), unresolved });

  it('6 candidatas, todas en una capa prohibida: una violación con la llave `unresolved`', () => {
    const u = entry(['data']);
    const key = unresolvedCallKey(u);
    expect(key).toBe('P.swift#V.go()|calls|run|P.swift:4');
    expect(layerViolations(graphWith(u), defaultConfig())).toEqual([{
      edgeId: `unresolved:${key}`, unresolved: key, fromLayer: 'presentation', toLayer: 'data',
      rule: 'layer-dependency', label: '✕ presentation → data (rompe capas)',
    }]);
  });

  it('varias capas, todas prohibidas: toLayer es la primera (orden alfabético)', () => {
    const v = layerViolations(graphWith(entry(['app', 'data'])), defaultConfig());
    expect(v.map((x) => [x.toLayer, x.label])).toEqual([['app', '✕ presentation → app (rompe capas)']]);
  });

  it('mezcla con una capa permitida, misma capa, o candidatas sin capa: ninguna violación', () => {
    expect(layerViolations(graphWith(entry(['data', 'domain'])), defaultConfig())).toEqual([]);
    expect(layerViolations(graphWith(entry(['data', 'presentation'])), defaultConfig())).toEqual([]);
    expect(layerViolations(graphWith(entry(['data'], { unlayeredCandidates: 1 })), defaultConfig())).toEqual([]);
    expect(layerViolations(graphWith(entry([])), defaultConfig())).toEqual([]);
  });

  it('las etiquetas entran en la llave', () => {
    expect(unresolvedCallKey(entry([], { labels: ['x', '*'] }))).toBe('P.swift#V.go()|calls|run(x:*:)|P.swift:4');
  });
});

describe('sesión: llamadas sin resolver de nodos que ya no existen', () => {
  it('livingUnresolved descarta las entradas cuyo `from` no está en el grafo', () => {
    const alive: GraphNode = { id: 'A.swift#A.go()', kind: 'function', name: 'go()', parent: null, origin: 'production' };
    const u = (f: string): UnresolvedCall => ({ from: f, kind: 'calls', name: 'run', candidateCount: 6, candidateLayers: [], evidence: { file: 'A.swift', line: 1 } });
    const g: Graph = { nodes: new Map([[alive.id, alive]]), edges: new Map(), unresolved: [u(alive.id), u('Gone.swift#G.go()')] };
    expect(livingUnresolved(g)).toEqual([u(alive.id)]);
  });

  it('borrar el archivo que llama quita sus llamadas sin resolver de la foto', async () => {
    const dir = await tempDir();
    await cp(BASIC_ROOT, dir, { recursive: true, filter: (src) => !src.split('/').includes('.build') });
    await writeFile(join(dir, '.vibechecker.json'), JSON.stringify({ ...defaultConfig(), maxAmbiguousCandidates: 1 }));
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    sessions.push(s);
    const victim = s.snapshot().unresolved[0]!.evidence.file;
    await unlink(join(dir, victim));
    await s.fileChanged(victim);
    const snap = s.snapshot();
    const ids = new Set(snap.nodes.map((n) => n.id));
    expect(snap.unresolved.some((x) => x.evidence.file === victim)).toBe(false);
    for (const x of snap.unresolved) expect(ids.has(x.from)).toBe(true);
  });
});
