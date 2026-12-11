import type { Graph, GraphEdge, NodeId } from '../model/graph.js';
import type { VibeConfig } from './config.js';

export interface Violation {
  edgeId: string;
  fromLayer: string;
  toLayer: string;
  rule: 'layer-dependency';
  label: string;
}

/** Closest ancestor-or-self of kind `type`; null if none (groups, orphans). */
export function typeOf(graph: Graph, id: NodeId): NodeId | null {
  let cur = graph.nodes.get(id);
  const seen = new Set<NodeId>();
  while (cur && !seen.has(cur.id)) {
    if (cur.kind === 'type') return cur.id;
    seen.add(cur.id);
    cur = cur.parent ? graph.nodes.get(cur.parent) : undefined;
  }
  return null;
}

/** Memoized typeOf for bulk use (linear over nodes+edges). */
export function makeTypeOf(graph: Graph): (id: NodeId) => NodeId | null {
  const memo = new Map<NodeId, NodeId | null>();
  return (id) => {
    if (memo.has(id)) return memo.get(id) ?? null;
    const r = typeOf(graph, id);
    memo.set(id, r);
    return r;
  };
}

function violates(config: VibeConfig, fromLayer: string, toLayer: string): boolean {
  if (fromLayer === toLayer) return false;
  const allowed = config.allow[fromLayer] ?? [];
  return !(allowed.includes('*') || allowed.includes(toLayer));
}

/**
 * Layer of each endpoint comes from the node's `layer`. Ambiguous edges violate only if
 * EVERY candidate violates (a single allowed candidate means no violation; a candidate without
 * layer does not count as violating). `toLayer` is always the layer of `e.to`, even for ambiguous
 * edges. Sorted by edgeId.
 */
export function layerViolations(graph: Graph, config: VibeConfig): Violation[] {
  const out: Violation[] = [];
  for (const e of graph.edges.values()) {
    const fromLayer = graph.nodes.get(e.from)?.layer;
    const toLayer = graph.nodes.get(e.to)?.layer;
    if (!fromLayer || !toLayer) continue;
    if (!violates(config, fromLayer, toLayer)) continue;
    if (!everyCandidateViolates(graph, config, e, fromLayer)) continue;
    out.push({
      edgeId: e.id,
      fromLayer,
      toLayer,
      rule: 'layer-dependency',
      label: `✕ ${fromLayer} → ${toLayer} (rompe capas)`,
    });
  }
  return out.sort((a, b) => (a.edgeId < b.edgeId ? -1 : a.edgeId > b.edgeId ? 1 : 0));
}

function everyCandidateViolates(graph: Graph, config: VibeConfig, e: GraphEdge, fromLayer: string): boolean {
  if (e.confidence !== 'ambiguous' || !e.candidates || e.candidates.length === 0) return true;
  return e.candidates.every((c) => {
    const l = graph.nodes.get(c)?.layer;
    return !!l && violates(config, fromLayer, l);
  });
}
