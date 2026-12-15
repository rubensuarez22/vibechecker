// Enfoque al seleccionar («Corte») y vista aislada de una observación (puros, sin DOM).
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { NodeId, Origin } from '../src/model/graph.js';
import type { ViewEdge, ViewNode } from './view.js';
import type { Observation } from './observations.js';
import { nodesById, originPasses, typeIdOf } from './names.js';

export type FocusTarget = { kind: 'node' | 'edge'; id: string } | null;

/**
 * Lo que queda a tinta completa con una selección: el nodo (o los extremos de la flecha), sus
 * vecinos directos, las flechas entre ellos, los hijos de un contenedor seleccionado y los
 * ancestros de todo lo anterior. `null` = no se atenúa nada.
 */
export function focusSet(
  g: { nodes: ViewNode[]; edges: ViewEdge[] },
  sel: FocusTarget,
): { nodes: Set<NodeId>; edges: Set<string> } | null {
  if (sel === null) return null;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const nodes = new Set<NodeId>();
  const edges = new Set<string>();
  if (sel.kind === 'edge') {
    const e = g.edges.find((x) => x.id === sel.id);
    if (!e) return null;
    edges.add(e.id);
    nodes.add(e.from);
    nodes.add(e.to);
  } else {
    if (!byId.has(sel.id)) return null;
    // el nodo y sus descendientes visibles
    const inside = new Set<NodeId>([sel.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const n of g.nodes) {
        if (n.parent !== null && inside.has(n.parent) && !inside.has(n.id)) {
          inside.add(n.id);
          grew = true;
        }
      }
    }
    for (const id of inside) nodes.add(id);
    for (const e of g.edges) {
      if (inside.has(e.from) || inside.has(e.to)) {
        edges.add(e.id);
        nodes.add(e.from);
        nodes.add(e.to);
      }
    }
  }
  for (const id of [...nodes]) {
    let p = byId.get(id)?.parent ?? null;
    while (p !== null && !nodes.has(p)) {
      nodes.add(p);
      p = byId.get(p)?.parent ?? null;
    }
  }
  return { nodes, edges };
}

export type IsolatedRole = 'origin' | 'target' | 'context';

export interface IsolatedView {
  origin: NodeId;
  target: NodeId;
  /** Hasta 2 vecinos por lado, ordenados por aristas compartidas y después por id. */
  context: NodeId[];
  /** Capas de origen y destino (nombres); vacío en un ciclo. */
  lanes: string[];
  nodes: { id: NodeId; role: IsolatedRole }[];
  /** Flechas entre tipos: `observation` (la de la observación o las del ciclo) o `context`. */
  edges: { from: NodeId; to: NodeId; edgeIds: string[]; role: 'observation' | 'context' }[];
}

const CONTEXT_PER_SIDE = 2;

export function isolatedView(s: ProjectSnapshot, o: Observation, origins: ReadonlySet<Origin>): IsolatedView {
  const byId = nodesById(s);
  const passes = (id: NodeId): boolean => originPasses(byId, id, origins);
  // aristas reales entre tipos (sin las internas de un tipo)
  const typeEdges = new Map<string, { from: NodeId; to: NodeId; edgeIds: string[] }>();
  for (const e of s.edges) {
    if (!passes(e.from) || !passes(e.to)) continue;
    const a = typeIdOf(byId, e.from);
    const b = typeIdOf(byId, e.to);
    if (a === b) continue;
    const k = `${a}->${b}`;
    let t = typeEdges.get(k);
    if (!t) typeEdges.set(k, (t = { from: a, to: b, edgeIds: [] }));
    t.edgeIds.push(e.id);
  }

  if (o.kind === 'cycle') {
    const members = new Set(o.cycle ?? []);
    return {
      origin: o.fromId, target: o.toId, context: [], lanes: [],
      nodes: [...members].map((id, i) => ({ id, role: i === 0 ? 'origin' : 'target' })),
      edges: [...typeEdges.values()].filter((t) => members.has(t.from) && members.has(t.to)).map((t) => ({ ...t, role: 'observation' })),
    };
  }

  const core = new Set([o.fromId, o.toId]);
  const neighbours = (side: NodeId): NodeId[] => {
    const count = new Map<NodeId, number>();
    for (const t of typeEdges.values()) {
      const other = t.from === side ? t.to : t.to === side ? t.from : null;
      if (other === null || core.has(other)) continue;
      count.set(other, (count.get(other) ?? 0) + t.edgeIds.length);
    }
    return [...count.entries()]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .slice(0, CONTEXT_PER_SIDE)
      .map(([id]) => id);
  };
  const context = [...new Set([...neighbours(o.fromId), ...neighbours(o.toId)])];
  const keep = new Set([...core, ...context]);
  const obsKey = `${o.fromId}->${o.toId}`;
  return {
    origin: o.fromId,
    target: o.toId,
    context,
    lanes: [o.fromLayer ?? '', o.toLayer ?? ''],
    nodes: [
      { id: o.fromId, role: 'origin' },
      { id: o.toId, role: 'target' },
      ...context.map((id) => ({ id, role: 'context' as const })),
    ],
    edges: [...typeEdges.entries()]
      .filter(([, t]) => keep.has(t.from) && keep.has(t.to))
      .map(([k, t]) => ({ ...t, role: k === obsKey ? 'observation' as const : 'context' as const })),
  };
}
