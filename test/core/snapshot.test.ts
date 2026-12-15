import { describe, expect, it } from 'vitest';
import { assignFolderToLayer, defaultConfig } from '../../src/core/config.js';
import { findCycles } from '../../src/core/cycles.js';
import { computeMetrics } from '../../src/core/metrics.js';
import { layerViolations } from '../../src/core/rules.js';
import { applyPatch, diffSnapshots, isEmptyPatch, same, type ProjectSnapshot } from '../../src/core/snapshot.js';
import type { GraphEdge, GraphNode } from '../../src/model/graph.js';
import { basicGraph } from '../helpers/basicGraph.js';

const STORE = 'Sources/Basic/Data/Store.swift#Store';
const STORE_LOAD = 'Sources/Basic/Data/Store.swift#Store.load()';

async function baseSnapshot(): Promise<ProjectSnapshot> {
  const { graph, facts } = await basicGraph();
  const config = defaultConfig();
  return {
    root: '/tmp/Basic',
    nodes: [...graph.nodes.values()],
    edges: [...graph.edges.values()],
    metrics: Object.fromEntries(computeMetrics(graph, facts, config)),
    violations: layerViolations(graph, config),
    cycles: findCycles(graph),
    sessionChanges: {},
    exact: { available: false, reason: 'Capa exacta desactivada', indexedFiles: 0, staleFiles: 0 },
    branch: 'main',
    config,
    skippedFiles: [],
    excludedSwiftFiles: 0,
    project: { kind: 'swiftpm', targets: true, partial: false },
    ghosts: [],
  };
}

const byId = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const norm = (s: ProjectSnapshot) => ({ ...s, nodes: byId(s.nodes), edges: byId(s.edges), ghosts: byId(s.ghosts) });

describe('diffSnapshots / applyPatch', () => {
  it('a snapshot diffed against itself is an empty patch', async () => {
    const a = await baseSnapshot();
    const p = diffSnapshots(a, a);
    expect(p.upsertNodes).toEqual([]);
    expect(p.removeNodes).toEqual([]);
    expect(p.upsertEdges).toEqual([]);
    expect(p.removeEdges).toEqual([]);
    expect(p.metrics).toEqual({});
    expect(p.config).toBeUndefined();
    expect(p.skippedFiles).toBeUndefined();
  });

  it('applyPatch(a, diffSnapshots(a, b)) equals b (normalized order)', async () => {
    const a = await baseSnapshot();
    const removed = new Set([STORE, STORE_LOAD, `${STORE}.cache`]);
    const added: GraphNode = { id: 'Sources/Basic/Domain/Order.swift#Order.total()', kind: 'function', name: 'total()', parent: 'Sources/Basic/Domain/Order.swift#Order', file: 'Sources/Basic/Domain/Order.swift', range: { startLine: 3, endLine: 3 }, nameLine: 3, origin: 'production' };
    const edges: GraphEdge[] = a.edges
      .filter((e) => !removed.has(e.from) && !removed.has(e.to))
      .map(({ candidates, ...e }) => (e.confidence === 'ambiguous' ? { ...e, confidence: 'probable' as const } : { ...e, ...(candidates ? { candidates } : {}) }));
    const metrics = { ...a.metrics };
    for (const id of removed) delete metrics[id];
    metrics[added.id] = metrics['Sources/Basic/Data/Cache.swift#Cache.load()']!;
    const b: ProjectSnapshot = {
      ...a,
      // orden distinto al de a
      nodes: [...a.nodes.filter((n) => !removed.has(n.id)).map((n) => (n.id.endsWith('#Order') ? { ...n, range: { startLine: 1, endLine: 4 } } : n)), added].reverse(),
      edges,
      metrics,
      violations: [],
      cycles: [],
      sessionChanges: { [added.id]: 'added', [STORE]: 'removed', [STORE_LOAD]: 'removed' },
      exact: { available: true, indexedFiles: 3, staleFiles: 6 },
      branch: 'feature/x',
      config: assignFolderToLayer(a.config, 'Sources/Basic/Data', 'domain'),
      skippedFiles: [{ file: 'Sources/Basic/Big.swift', reason: 'too-large' }],
      ghosts: a.nodes.filter((n) => removed.has(n.id)).map((n) => ({ ...n, parent: 'group:Sources/Basic/Data' })),
    };
    const p = diffSnapshots(a, b);
    expect(p.removeNodes.sort()).toEqual([...removed].sort());
    expect(p.upsertNodes.map((n) => n.id).sort()).toEqual([added.id, 'Sources/Basic/Domain/Order.swift#Order'].sort());
    expect(p.config).toEqual(b.config);
    expect(p.skippedFiles).toEqual(b.skippedFiles);
    expect(norm(applyPatch(a, p))).toEqual(norm(b));
    // ida y vuelta: también de b a a
    expect(norm(applyPatch(b, diffSnapshots(b, a)))).toEqual(norm(a));
  });

  it('project travels in the patch and a change is never an empty patch', async () => {
    const a = await baseSnapshot();
    const b: ProjectSnapshot = { ...a, project: { kind: 'none', targets: false, partial: false } };
    const p = diffSnapshots(a, b);
    expect(p.project).toEqual({ kind: 'none', targets: false, partial: false });
    expect(isEmptyPatch(a, p)).toBe(false);
    expect(applyPatch(a, p).project).toEqual({ kind: 'none', targets: false, partial: false });
    expect(isEmptyPatch(a, diffSnapshots(a, { ...a, project: { kind: 'swiftpm', targets: true, partial: false } }))).toBe(true);
  });

  it('excludedSwiftFiles travels in the patch and a change is never an empty patch', async () => {
    const a = await baseSnapshot();
    const b: ProjectSnapshot = { ...a, excludedSwiftFiles: 3 };
    const p = diffSnapshots(a, b);
    expect(p.excludedSwiftFiles).toBe(3);
    expect(isEmptyPatch(a, p)).toBe(false);
    expect(applyPatch(a, p).excludedSwiftFiles).toBe(3);
    expect(isEmptyPatch(a, diffSnapshots(a, a))).toBe(true);
  });

  it('survives a JSON round trip (what the WebSocket sends)', async () => {
    const a = await baseSnapshot();
    const b: ProjectSnapshot = { ...a, branch: null, edges: a.edges.slice(1) };
    const p = JSON.parse(JSON.stringify(diffSnapshots(a, b))) as ReturnType<typeof diffSnapshots>;
    expect(norm(applyPatch(a, p))).toEqual(norm(b));
  });
});

describe('same', () => {
  it('compares long frozen candidate arrays by content, not identity', () => {
    const ids = Array.from({ length: 500 }, (_, i) => `F.swift#T${i}.load()`);
    const a = Object.freeze([...ids]);
    const b = Object.freeze([...ids]);
    const c = Object.freeze([...ids.slice(0, 499), 'F.swift#Other.load()']);
    expect(same({ candidates: a }, { candidates: b })).toBe(true);
    expect(same({ candidates: a }, { candidates: c })).toBe(false);
    expect(same([...ids], [...ids.slice(0, 499), 'x'])).toBe(false);
    expect(same({ x: undefined, y: 1 }, { y: 1 })).toBe(true);
  });
});
