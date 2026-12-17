// Nombres para mostrar (puro): verbos de arista, miembros como `Tipo.miembro`, capas por id.
// Los comparten el inspector y el panel de Observaciones.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { EdgeKind, GraphNode, NodeId, Origin, UnresolvedCall } from '../src/model/graph.js';

export const VERB: Record<EdgeKind, string> = {
  calls: 'llama a', uses: 'usa', creates: 'crea', implements: 'implementa', inherits: 'hereda de',
};

/** Una foto no cambia: el mapa se arma una vez por foto y lo comparten todos (solo lectura). */
const byIdMemo = new WeakMap<ProjectSnapshot, ReadonlyMap<NodeId, GraphNode>>();
export function nodesById(s: ProjectSnapshot): Map<NodeId, GraphNode> {
  let m = byIdMemo.get(s);
  if (!m) byIdMemo.set(s, (m = new Map(s.nodes.map((n) => [n.id, n]))));
  return m as Map<NodeId, GraphNode>;
}

/** `Cache.load()` para miembros; el nombre a secas para tipos y grupos. */
export function displayName(byId: Map<NodeId, GraphNode>, id: NodeId): string {
  const n = byId.get(id);
  if (!n) return id.slice(id.indexOf('#') + 1) || id;
  if (n.kind === 'function' || n.kind === 'property') {
    const p = n.parent === null ? undefined : byId.get(n.parent);
    if (p?.kind === 'type') return `${p.name}.${n.name}`;
  }
  return n.name;
}

/** Tipo (ancestro o él mismo) de un nodo; si no tiene, el propio id. */
export function typeIdOf(byId: Map<NodeId, GraphNode>, id: NodeId): NodeId {
  let cur = byId.get(id);
  const seen = new Set<NodeId>();
  while (cur && !seen.has(cur.id)) {
    if (cur.kind === 'type') return cur.id;
    seen.add(cur.id);
    cur = cur.parent === null ? undefined : byId.get(cur.parent);
  }
  return id;
}

export function typeName(byId: Map<NodeId, GraphNode>, id: NodeId): string {
  let cur = byId.get(id);
  const seen = new Set<NodeId>();
  while (cur && cur.kind !== 'type' && cur.kind !== 'group' && cur.parent !== null && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parent);
  }
  return cur?.name ?? id;
}

export const layerNameOf = (s: ProjectSnapshot, id: string): string => s.config.layers.find((l) => l.id === id)?.name ?? id;

/** `run(x:)` para llamadas (`*` = closure final); el nombre para las demás referencias. */
export function unresolvedName(u: UnresolvedCall): string {
  if (u.kind !== 'calls') return u.name;
  return `${u.name}(${(u.labels ?? []).map((l) => (l === '*' ? '{…}' : `${l}:`)).join('')})`;
}

/**
 * Filtro de origen de un nodo real: él y sus contenedores no-grupo (el tipo de un miembro)
 * tienen un origen visible. Misma regla que `visibleGraph` para tipos y miembros.
 */
export function originPasses(byId: Map<NodeId, GraphNode>, id: NodeId, origins: ReadonlySet<Origin>): boolean {
  let cur = byId.get(id);
  if (!cur) return false;
  const seen = new Set<NodeId>();
  while (cur && cur.kind !== 'group' && !seen.has(cur.id)) {
    if (!origins.has(cur.origin)) return false;
    seen.add(cur.id);
    cur = cur.parent === null ? undefined : byId.get(cur.parent);
  }
  return true;
}
