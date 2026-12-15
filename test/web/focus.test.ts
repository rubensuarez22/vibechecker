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
