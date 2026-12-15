import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import type { NodeId } from '../../src/model/graph.js';
import type { ViewEdge, ViewNode } from '../../web/view.js';
import { focusSet, isolatedView } from '../../web/focus.js';
import { observations } from '../../web/observations.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));
const CVM = 'Sources/Basic/Presentation/CheckoutViewModel.swift#CheckoutViewModel';
const ORDER_REPO = 'Sources/Basic/Data/OrderRepository.swift#OrderRepository';
const CACHE = 'Sources/Basic/Data/Cache.swift#Cache';
const STORE = 'Sources/Basic/Data/Store.swift#Store';

function vn(id: NodeId, parent: NodeId | null = null): ViewNode {
  return {
    id, label: id, parent, kind: 'type', health: 'ok', glyph: '●', hasChildren: false, inCycle: false,
    violationOnNode: false, unresolved: 0, violations: 0, isLane: false, expanded: false, typeCount: 0,
    healthCounts: {}, anyLayerGuessed: false,
  };
}
function ve(from: NodeId, to: NodeId, violation = false): ViewEdge {
  return { id: `${from}->${to}`, from, to, kinds: ['uses'], confidence: 'probable', count: 1, inCycle: false, awaiting: false, ...(violation ? { violation: true as const } : {}) };
}

// A -> B -> C, D aislado, B -> E violación; B y E dentro de franjas
const g = {
  nodes: [vn('lane:1'), vn('lane:2'), vn('A'), vn('B', 'lane:1'), vn('C'), vn('D'), vn('E', 'lane:2')],
  edges: [ve('A', 'B'), ve('B', 'C'), ve('B', 'E', true)],
};

describe('focusSet', () => {
  it('a selected node keeps itself, its direct neighbours, the edges between them and their parents', () => {
    expect(focusSet(g, { kind: 'node', id: 'B' })).toEqual({
      nodes: new Set(['A', 'B', 'C', 'E', 'lane:1', 'lane:2']), edges: new Set(['A->B', 'B->C', 'B->E']),
    });
  });
  it('a selected edge keeps its two ends and their parents', () => {
    expect(focusSet(g, { kind: 'edge', id: 'B->E' })).toEqual({ nodes: new Set(['B', 'E', 'lane:1', 'lane:2']), edges: new Set(['B->E']) });
  });
  it('a selected container keeps its children', () => {
    const r = focusSet(g, { kind: 'node', id: 'lane:2' })!;
    expect(r.nodes.has('E')).toBe(true);
    expect(r.nodes.has('D')).toBe(false);
  });
  it('no selection → null (nothing dimmed)', () => {
    expect(focusSet(g, null)).toBeNull();
  });
  it('unknown id → null', () => {
    expect(focusSet(g, { kind: 'node', id: 'nope' })).toBeNull();
  });
});

describe('isolatedView', () => {
  let session: ProjectSession;
  let snap: ProjectSnapshot;
  beforeAll(async () => {
    session = await ProjectSession.open(BASIC, { watch: false, exact: false });
    snap = session.snapshot();
  });
  afterAll(async () => { await session.close(); });

  it('keeps origin and target plus up to 2 context neighbours per side, marked as context', () => {
    const backdoor = observations(snap, new Set(['production']))[1]!;
    const v = isolatedView(snap, backdoor, new Set(['production']));
    expect(v.origin).toBe(CVM);
    expect(v.target).toBe(ORDER_REPO);
    expect(v.lanes).toEqual(['Presentation', 'Data']);
    expect(v.context.length).toBeLessThanOrEqual(4);
    expect(v.context).not.toContain(CVM);
    expect(v.context).not.toContain(ORDER_REPO);
    expect(v.nodes.find((n) => n.id === CVM)!.role).toBe('origin');
    expect(v.nodes.find((n) => n.id === ORDER_REPO)!.role).toBe('target');
    expect(v.nodes.filter((n) => n.role === 'context').map((n) => n.id).sort()).toEqual([...v.context].sort());
    const obsEdge = v.edges.find((e) => e.role === 'observation')!;
    expect(obsEdge).toMatchObject({ from: CVM, to: ORDER_REPO });
  });
  it('a cycle isolates exactly the cycle members', () => {
    const cyc = observations(snap, new Set(['production']))[2]!;
    const v = isolatedView(snap, cyc, new Set(['production']));
    expect(new Set(v.nodes.map((n) => n.id))).toEqual(new Set([CACHE, STORE]));
    expect(v.edges.every((e) => e.role === 'observation')).toBe(true);
    expect(v.edges.length).toBe(2);
  });
});

import { isolatedScene } from '../../web/focus.js';

describe('isolatedScene', () => {
  let session: ProjectSession;
  let snap: ProjectSnapshot;
  beforeAll(async () => {
    session = await ProjectSession.open(BASIC, { watch: false, exact: false });
    snap = session.snapshot();
  });
  afterAll(async () => { await session.close(); });

  it('a violation: two lanes side by side, origin left and target right on the same row', () => {
    const o = observations(snap, new Set(['production']))[1]!;
    const sc = isolatedScene(snap, o, isolatedView(snap, o, new Set(['production'])), 2, 3);
    expect(sc.lettering).toBe('Vista aislada · observación 2 de 3');
    expect(sc.rule).toBe('Presentation no puede depender de Data. Capas adivinadas por carpeta: Sources/Basic/Presentation y Sources/Basic/Data.');
    expect(sc.lanes.map((l) => [l.name, l.layer])).toEqual([['Presentation', 'presentation'], ['Data', 'data']]);
    const origin = sc.nodes.find((n) => n.role === 'origin')!;
    const target = sc.nodes.find((n) => n.role === 'target')!;
    expect(origin).toMatchObject({ id: CVM, name: 'CheckoutViewModel', sub: 'origen', lane: 0 });
    expect(target).toMatchObject({ id: ORDER_REPO, name: 'OrderRepository', sub: 'destino', lane: 1 });
    expect(origin.y).toBe(target.y);
    expect(origin.x).toBeLessThan(target.x);
    for (const c of sc.nodes.filter((n) => n.role === 'context')) {
      expect(c.lane).toBeUndefined();
      expect(c.y).not.toBe(origin.y);
    }
    const obs = sc.edges.find((e) => e.role === 'observation')!;
    expect(obs).toMatchObject({ from: CVM, to: ORDER_REPO, violation: true, sourceLabel: 'crea · línea 3', confidence: 'probable' });
  });
  it('several refs say «usa · N refs»; a cycle is one row with «↻ ciclo» on each arrow', () => {
    const [grouped, , cyc] = observations(snap, new Set(['production']));
    const g = isolatedScene(snap, grouped!, isolatedView(snap, grouped!, new Set(['production'])), 1, 3);
    expect(g.edges.find((e) => e.role === 'observation')!.sourceLabel).toBe('usa · 2 refs');
    const c = isolatedScene(snap, cyc!, isolatedView(snap, cyc!, new Set(['production'])), 3, 3);
    expect(c.lanes).toEqual([]);
    expect(new Set(c.nodes.map((n) => n.y)).size).toBe(1);
    expect(c.edges.every((e) => e.midLabel === '↻ ciclo' && !e.violation)).toBe(true);
  });
});

import { focusNote } from '../../web/focus.js';

describe('focusNote', () => {
  let session: ProjectSession;
  let snap: ProjectSnapshot;
  beforeAll(async () => {
    session = await ProjectSession.open(BASIC, { watch: false, exact: false });
    snap = session.snapshot();
  });
  afterAll(async () => { await session.close(); });

  it('one note for the first violation in focus, and how many more there are', () => {
    const obs = observations(snap, new Set(['production']));
    const backdoorEdge = obs[1]!.refs[0]!.edgeId!;
    const n = focusNote(obs, [[backdoorEdge]])!;
    expect(n).toEqual({
      title: '✕ Rompe capas: Presentation usa Data',
      what: 'CheckoutViewModel.backdoor crea OrderRepository, que está declarado en Data.',
      file: 'CheckoutViewModel.swift', path: 'Sources/Basic/Presentation/CheckoutViewModel.swift', line: 3,
      word: 'probable',
      short: 'Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada.',
      more: 0,
    });
    const all = obs.flatMap((o) => o.refs.map((r) => r.edgeId!)).filter(Boolean);
    expect(focusNote(obs, [all])!.more).toBe(1);
  });
  it('no violation in focus → no note', () => {
    expect(focusNote(observations(snap, new Set(['production'])), [])).toBeNull();
    expect(focusNote(observations(snap, new Set(['production'])), [['nope']])).toBeNull();
  });
});

describe('isolatedScene de una llamada sin resolver', () => {
  let session: ProjectSession;
  let snap: ProjectSnapshot;
  beforeAll(async () => {
    session = await ProjectSession.open(BASIC, { watch: false, exact: false });
    snap = session.snapshot();
  });
  afterAll(async () => { await session.close(); });

  it('the target is a placeholder named after the call, and every scene id is unique', () => {
    const base = observations(snap, new Set(['production']))[1]!;
    const o = {
      ...base, id: 'unresolved:x', kind: 'unresolved-layer' as const, toId: base.fromId, toName: 'load()', verb: 'llama a',
      refs: [{ file: base.refs[0]!.file, line: 9 }],
    };
    const sc = isolatedScene(snap, o, isolatedView(snap, o, new Set(['production'])), 1, 1);
    const ids = sc.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(sc.edges.map((e) => e.id)).size).toBe(sc.edges.length);
    const target = sc.nodes.find((n) => n.role === 'target')!;
    expect(target.id).not.toBe(base.fromId);
    expect(target.name).toBe('load()');
    expect(sc.edges.find((e) => e.role === 'observation')).toMatchObject({ from: base.fromId, to: target.id, sourceLabel: 'llama a · línea 9' });
  });
});
