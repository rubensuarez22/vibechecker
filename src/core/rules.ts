import type { Graph, GraphEdge, NodeId, UnresolvedCall } from '../model/graph.js';
import { every, runSteps, type Steps } from '../model/steps.js';
import type { VibeConfig } from './config.js';

export interface Violation {
  edgeId: string;
  fromLayer: string;
  toLayer: string;
  rule: 'layer-dependency';
  label: string;
  /**
   * Solo en violaciones de una llamada sin resolver: su llave (`unresolvedCallKey`). Entonces
   * `edgeId` es `unresolved:<llave>` (nunca coincide con el id de una arista).
   */
  unresolved?: string;
}

/** Llave estable de una llamada sin resolver: `${from}|${kind}|${name}(labels)|${file}:${line}`. */
export function unresolvedCallKey(u: UnresolvedCall): string {
  const labels = u.labels && u.labels.length > 0 ? `(${u.labels.map((l) => `${l}:`).join('')})` : '';
  return `${u.from}|${u.kind}|${u.name}${labels}|${u.evidence.file}:${u.evidence.line}`;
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
 * edges. Unresolved calls (see the loop below) also count. Sorted by edgeId.
 */
export function layerViolations(graph: Graph, config: VibeConfig): Violation[] {
  return runSteps(layerViolationsSteps(graph, config));
}

/** `layerViolations` por pasos (cede cada tanto); misma salida. */
export function* layerViolationsSteps(graph: Graph, config: VibeConfig): Steps<Violation[]> {
  const due = every(256);
  const out: Violation[] = [];
  for (const e of graph.edges.values()) {
    if (due()) yield;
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
  // Llamadas sin resolver: violación segura solo si TODAS sus candidatas tienen capa y la violan.
  // toLayer = la primera capa de `candidateLayers` (la única si todas comparten capa).
  for (const u of graph.unresolved ?? []) {
    if (due()) yield;
    const fromLayer = graph.nodes.get(u.from)?.layer;
    const toLayer = u.candidateLayers[0];
    if (!fromLayer || toLayer === undefined || (u.unlayeredCandidates ?? 0) > 0) continue;
    if (!u.candidateLayers.every((l) => violates(config, fromLayer, l))) continue;
    const key = unresolvedCallKey(u);
    out.push({
      edgeId: `unresolved:${key}`,
      fromLayer,
      toLayer,
      rule: 'layer-dependency',
      label: `✕ ${fromLayer} → ${toLayer} (rompe capas)`,
      unresolved: key,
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
