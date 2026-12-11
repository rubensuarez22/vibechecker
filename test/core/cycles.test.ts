import { describe, expect, it } from 'vitest';
import { findCycles } from '../../src/core/cycles.js';
import type { EdgeKind, Graph, GraphNode } from '../../src/model/graph.js';
import { basicGraph } from '../helpers/basicGraph.js';

function build(types: string[], edges: [string, string, EdgeKind?][]): Graph {
  const nodes: GraphNode[] = types.map((t) => ({ id: t, kind: 'type', name: t, parent: null, origin: 'production' }));
  nodes.push({ id: 'z.f', kind: 'function', name: 'f', parent: types[0]!, origin: 'production' });
  return {
    nodes: new Map(nodes.map((n) => [n.id, n])),
    edges: new Map(edges.map(([from, to, kind = 'uses'], i) => [`e${i}`, { id: `e${i}`, from, to, kind, confidence: 'probable' as const, evidence: { file: 'x', line: 1 } }])),
  };
}

describe('findCycles', () => {
  it('Basic has exactly the Cache <-> Store cycle', async () => {
    const { graph } = await basicGraph();
    expect(findCycles(graph)).toEqual([['Sources/Basic/Data/Cache.swift#Cache', 'Sources/Basic/Data/Store.swift#Store']]);
  });

  it('finds several SCCs, sorted, ignoring self-loops and acyclic parts', () => {
    const g = build(['A', 'B', 'C', 'D', 'E', 'F'], [
      ['A', 'B'], ['B', 'A'], ['C', 'D'], ['D', 'E'], ['E', 'C'], ['E', 'F'], ['F', 'F'], ['A', 'A'],
    ]);
    expect(findCycles(g)).toEqual([['A', 'B'], ['C', 'D', 'E']]);
  });

  it('projects members to types and ignores implements/inherits', () => {
    const g = build(['A', 'B'], [['z.f', 'B'], ['B', 'A', 'implements']]);
    expect(findCycles(g)).toEqual([]);
    g.edges.set('back', { id: 'back', from: 'B', to: 'z.f', kind: 'calls', confidence: 'probable', evidence: { file: 'x', line: 1 } });
    expect(findCycles(g)).toEqual([['A', 'B']]);
  });

  it('ambiguous edges only count through `to`, not their candidates', () => {
    const g = build(['A', 'B', 'C'], [['B', 'A']]);
    g.edges.set('amb', { id: 'amb', from: 'A', to: 'C', kind: 'calls', confidence: 'ambiguous', candidates: ['B', 'C'], evidence: { file: 'x', line: 1 } });
    expect(findCycles(g)).toEqual([]);
  });

  it('handles a long chain without recursion limits', () => {
    const ids = Array.from({ length: 20000 }, (_, i) => `T${String(i).padStart(5, '0')}`);
    const edges: [string, string][] = ids.slice(1).map((id, i) => [ids[i]!, id]);
    edges.push([ids[ids.length - 1]!, ids[0]!]);
    const cycles = findCycles(build(ids, edges));
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toHaveLength(20000);
  });
});
