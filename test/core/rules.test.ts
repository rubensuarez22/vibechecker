import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../../src/core/config.js';
import { layerViolations, typeOf } from '../../src/core/rules.js';
import type { Graph, GraphEdge, GraphNode } from '../../src/model/graph.js';
import { basicGraph } from '../helpers/basicGraph.js';

const P = 'Sources/Basic/Presentation/CheckoutViewModel.swift#CheckoutViewModel';

function node(id: string, layer: string | undefined, kind: GraphNode['kind'] = 'type', parent: string | null = null): GraphNode {
  return { id, kind, name: id, parent, layer, origin: 'production' };
}
function edge(id: string, from: string, to: string, extra: Partial<GraphEdge> = {}): GraphEdge {
  return { id, from, to, kind: 'uses', confidence: 'probable', evidence: { file: 'x', line: 1 }, ...extra };
}
function mk(nodes: GraphNode[], edges: GraphEdge[]): Graph {
  return { nodes: new Map(nodes.map((n) => [n.id, n])), edges: new Map(edges.map((e) => [e.id, e])) };
}

describe('typeOf', () => {
  it('returns the closest type ancestor, or itself, or null', async () => {
    const { graph } = await basicGraph();
    expect(typeOf(graph, `${P}.warm()`)).toBe(P);
    expect(typeOf(graph, P)).toBe(P);
    expect(typeOf(graph, 'group:Sources/Basic')).toBeNull();
    expect(typeOf(graph, 'nope')).toBeNull();
  });
});

describe('layerViolations', () => {
  it('finds exactly the 3 presentation -> data edges of Basic, sorted by edge id', async () => {
    const { graph } = await basicGraph();
    const v = layerViolations(graph, defaultConfig());
    expect(v.map((x) => graph.edges.get(x.edgeId)!.from + ' -> ' + graph.edges.get(x.edgeId)!.to)).toEqual([
      `${P}.backdoor -> Sources/Basic/Data/OrderRepository.swift#OrderRepository`,
      `${P}.caches -> Sources/Basic/Data/Cache.swift#Cache`,
      `${P}.warm() -> Sources/Basic/Data/Cache.swift#Cache.load()`,
    ]);
    expect(v.map((x) => x.edgeId)).toEqual([...v.map((x) => x.edgeId)].sort());
    expect(v[0]).toMatchObject({ rule: 'layer-dependency', fromLayer: 'presentation', toLayer: 'data', label: '✕ presentation → data (rompe capas)' });
  });

  it('ambiguous edge: violation only if every candidate violates', () => {
    const cfg = defaultConfig();
    const nodes = [node('a', 'presentation'), node('d1', 'data'), node('d2', 'data'), node('m', 'domain')];
    const bad = mk(nodes, [edge('e', 'a', 'd1', { confidence: 'ambiguous', candidates: ['d1', 'd2'] })]);
    expect(layerViolations(bad, cfg)).toHaveLength(1);
    const mixed = mk(nodes, [edge('e', 'a', 'd1', { confidence: 'ambiguous', candidates: ['d1', 'm'] })]);
    expect(layerViolations(mixed, cfg)).toEqual([]);
  });

  it("honours '*', same-layer and missing layers", () => {
    const cfg = defaultConfig();
    const g = mk(
      [node('app', 'app'), node('d', 'data'), node('d2', 'data'), node('nl', undefined), node('p', 'presentation')],
      [edge('1', 'app', 'd'), edge('2', 'd', 'd2'), edge('3', 'p', 'nl'), edge('4', 'nl', 'p')],
    );
    expect(layerViolations(g, cfg)).toEqual([]);
  });

  it('members carry their file layer; domain allows nothing else', () => {
    const cfg = defaultConfig();
    const g = mk(
      [node('T', 'domain'), node('T.f', 'domain', 'function', 'T'), node('U', 'data')],
      [edge('x', 'T.f', 'U')],
    );
    expect(layerViolations(g, cfg).map((v) => v.label)).toEqual(['✕ domain → data (rompe capas)']);
  });

  it('ambiguous candidate without a layer is not a violation', () => {
    const nodes = [node('a', 'presentation'), node('d1', 'data'), node('x', undefined)];
    const g = mk(nodes, [edge('e', 'a', 'd1', { confidence: 'ambiguous', candidates: ['d1', 'x'] })]);
    expect(layerViolations(g, defaultConfig())).toEqual([]);
  });
});
