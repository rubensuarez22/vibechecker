// Enfoque al seleccionar («Corte») y vista aislada de una observación (puros, sin DOM).
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { Confidence, NodeId, Origin } from '../src/model/graph.js';
import type { ViewEdge, ViewNode } from './view.js';
import { certaintyText, ruleText, type Observation } from './observations.js';
import { nodesById, originPasses, typeIdOf, typeName } from './names.js';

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
  const passCache = new Map<NodeId, boolean>();
  const passes = (id: NodeId): boolean => {
    let ok = passCache.get(id);
    if (ok === undefined) passCache.set(id, (ok = originPasses(byId, id, origins)));
    return ok;
  };
  // aristas reales entre tipos (sin las internas de un tipo); el tipo de cada extremo, en caché
  const typeCache = new Map<NodeId, NodeId>();
  const tid = (id: NodeId): NodeId => {
    let t = typeCache.get(id);
    if (t === undefined) typeCache.set(id, (t = typeIdOf(byId, id)));
    return t;
  };
  const typeEdges = new Map<string, { from: NodeId; to: NodeId; edgeIds: string[] }>();
  for (const e of s.edges) {
    if (!passes(e.from) || !passes(e.to)) continue;
    const a = tid(e.from);
    const b = tid(e.to);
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

  // una llamada sin resolver no tiene tipo de destino: el destino es un hueco con el nombre de la llamada
  const target = o.kind === 'unresolved-layer' || o.toId === o.fromId ? `?:${o.id}` : o.toId;
  const core = new Set([o.fromId, target]);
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
  const context = [...new Set([...neighbours(o.fromId), ...(target === o.toId ? neighbours(o.toId) : [])])];
  const keep = new Set([...core, ...context]);
  const obsKey = `${o.fromId}->${target}`;
  const edges = [...typeEdges.entries()]
    .filter(([, t]) => keep.has(t.from) && keep.has(t.to))
    .map(([k, t]) => ({ ...t, role: k === obsKey ? 'observation' as const : 'context' as const }));
  if (target !== o.toId) edges.push({ from: o.fromId, to: target, edgeIds: [], role: 'observation' });
  return {
    origin: o.fromId,
    target,
    context,
    lanes: [o.fromLayer ?? '', o.toLayer ?? ''],
    nodes: [
      { id: o.fromId, role: 'origin' },
      { id: target, role: 'target' },
      ...context.map((id) => ({ id, role: 'context' as const })),
    ],
    edges,
  };
}

export interface SceneNode { id: NodeId; name: string; sub: string; role: IsolatedRole; x: number; y: number; lane?: number }
export interface SceneEdge {
  id: string; from: NodeId; to: NodeId; role: 'observation' | 'context';
  confidence: Confidence; violation: boolean; sourceLabel: string; midLabel: string;
}
/** Lo que el lienzo dibuja en la vista aislada (estilo-elegido §12.3), ya colocado. */
export interface IsolatedScene {
  lettering: string;
  rule: string;
  /** Franjas de las dos capas implicadas (origen a la izquierda); vacío en un ciclo. */
  lanes: { name: string; layer: string }[];
  nodes: SceneNode[];
  edges: SceneEdge[];
}

const COL_GAP = 380;
const ROW_GAP = 140;
const CONF_RANK: Record<Confidence, number> = { ambiguous: 0, probable: 1, confirmed: 2 };

export function isolatedScene(s: ProjectSnapshot, o: Observation, v: IsolatedView, index: number, total: number): IsolatedScene {
  const byId = nodesById(s);
  const wanted = new Set(v.edges.flatMap((e) => e.edgeIds));
  const edgeConf = new Map(s.edges.filter((e) => wanted.has(e.id)).map((e) => [e.id, e.confidence]));
  const confOf = (ids: string[]): Confidence =>
    ids.map((id) => edgeConf.get(id) ?? 'probable').reduce((a, b) => (CONF_RANK[b] < CONF_RANK[a] ? b : a), 'confirmed' as Confidence);
  const lettering = `Vista aislada · observación ${index} de ${total}`;
  const rule = ruleText(s, o);
  const name = (id: NodeId): string => (id === v.target && !byId.has(id) ? o.toName : typeName(byId, id));

  if (o.kind === 'cycle') {
    return {
      lettering, rule, lanes: [],
      nodes: v.nodes.map((n, i) => ({ id: n.id, name: name(n.id), sub: '', role: n.role, x: i * (COL_GAP - 60), y: 0 })),
      edges: v.edges.map((e) => ({
        id: `iso:${e.from}->${e.to}`, from: e.from, to: e.to, role: 'observation' as const,
        confidence: confOf(e.edgeIds), violation: false, sourceLabel: '', midLabel: '↻ ciclo',
      })),
    };
  }

  const layerId = (n: string | undefined): string => s.config.layers.find((l) => l.name === n)?.id ?? '';
  const lanes = [{ name: o.fromLayer ?? '', layer: layerId(o.fromLayer) }, { name: o.toLayer ?? '', layer: layerId(o.toLayer) }];
  const nodes: SceneNode[] = [
    { id: v.origin, name: name(v.origin), sub: 'origen', role: 'origin', x: 0, y: 0, lane: 0 },
    { id: v.target, name: name(v.target), sub: 'destino', role: 'target', x: COL_GAP, y: 0, lane: 1 },
  ];
  // contexto: en la columna del lado con el que comparte flecha, primero arriba y luego abajo
  const touches = (a: NodeId, b: NodeId): boolean => v.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
  const used = [0, 0];
  for (const id of v.context) {
    const col = touches(id, v.origin) ? 0 : 1;
    const k = used[col]!++;
    const y = (k % 2 === 0 ? -1 : 1) * ROW_GAP * (Math.floor(k / 2) + 1);
    nodes.push({ id, name: name(id), sub: '', role: 'context', x: col * COL_GAP, y });
  }
  const refs = o.refs.length;
  const edges: SceneEdge[] = v.edges.map((e) => {
    const isObs = e.role === 'observation';
    return {
      id: `iso:${e.from}->${e.to}`, from: e.from, to: e.to, role: e.role,
      confidence: isObs ? o.confidence : confOf(e.edgeIds),
      violation: isObs,
      sourceLabel: isObs ? (refs === 1 ? `${o.verb} · línea ${o.refs[0]!.line}` : `${o.verb} · ${refs} refs`) : '',
      midLabel: isObs && o.confidence === 'ambiguous' ? ' ? ' : '',
    };
  });
  return { lettering, rule, lanes, nodes, edges };
}

export interface FocusNote {
  title: string; what: string;
  /** Nombre del archivo (`CheckoutViewModel.swift`) y su ruta en el proyecto. */
  file: string; path: string; line: number;
  word: string; short: string;
  /** Otras violaciones en el enfoque («+N más en el inspector»). */
  more: number;
}

/**
 * Nota anclada al origen (estilo-elegido §12.5): la primera violación cuyas aristas están en el enfoque.
 * `edgeGroups`: los `edgeIds` de cada flecha que rompe capas y queda enfocada, en orden.
 */
export function focusNote(obs: readonly Observation[], edgeGroups: readonly (readonly string[])[]): FocusNote | null {
  const matched: Observation[] = [];
  for (const ids of edgeGroups) {
    const set = new Set(ids);
    for (const o of obs) {
      if (o.kind === 'cycle' || matched.includes(o)) continue;
      if (o.refs.some((r) => r.edgeId !== undefined && set.has(r.edgeId))) matched.push(o);
    }
  }
  const o = matched[0];
  if (!o) return null;
  const ref = o.refs[0]!;
  const c = certaintyText(o.confidence, o.candidates);
  return {
    title: `✕ Rompe capas: ${o.fromLayer} usa ${o.toLayer}`,
    what: `${o.fromName} ${o.verb} ${o.toName}, que está declarado en ${o.toLayer}.`,
    file: ref.file.slice(ref.file.lastIndexOf('/') + 1), path: ref.file, line: ref.line,
    word: c.word, short: c.short,
    more: matched.length - 1,
  };
}
