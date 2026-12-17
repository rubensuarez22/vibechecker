// Modelo de vista del lienzo de Estructura: puro, sin DOM (lo cubren las pruebas de test/web).
import type { ChangeKind, ProjectSnapshot } from '../src/core/snapshot.js';
import type {
  Confidence, EdgeKind, GraphNode, HealthState, NodeId, NodeKind, Origin, SymbolKind,
} from '../src/model/graph.js';
import { layerOfFolder } from '../src/model/layers.js';
import { unresolvedCallKey } from '../src/core/rules.js';

export interface ViewState { expanded: Set<NodeId>; origins: Set<Origin>; selected: NodeId | null }

export interface ViewNode {
  id: NodeId;
  label: string;
  parent: NodeId | null;
  kind: NodeKind;
  layer?: string;
  health: HealthState;
  glyph: string;
  change?: ChangeKind;
  hasChildren: boolean;
  inCycle: boolean;
  violationOnNode: boolean;
  /** Llamadas sin resolver cuyo `from` es el nodo o, si está colapsado, un descendiente. */
  unresolved: number;
  /** Violaciones cuyo origen es el nodo o, si está colapsado, un descendiente. */
  violations: number;
  /** Pseudo-nodo de capa (franja) dentro de un grupo que no es la carpeta de esa capa. */
  isLane: boolean;
  /** Abierto: sus hijos están visibles. Las franjas siempre están abiertas. */
  expanded: boolean;
  symbolKind?: SymbolKind;
  layerName?: string;
  layerGuessed?: boolean;
  /** Grupos y franjas: tipos (vivos, que pasan el filtro) debajo, con su resumen de salud. */
  typeCount: number;
  healthCounts: Partial<Record<HealthState, number>>;
  /** Grupos: algún tipo debajo tiene la capa adivinada. */
  anyLayerGuessed: boolean;
  file?: string;
  line?: number;
}

export interface ViewEdge {
  id: string;
  from: NodeId;
  to: NodeId;
  kinds: EdgeKind[];
  confidence: Confidence;
  count: number;
  /** La flecha (o alguna de las que agrupa) rompe capas. */
  violation?: true;
  /** Línea de la evidencia, solo si la flecha es una única arista real que rompe capas. */
  violationLine?: number;
  inCycle: boolean;
  awaiting: boolean;
  /** Cuántas de las `count` aristas reales están confirmadas. */
  confirmedCount?: number;
  /** Aristas reales que representa (para el inspector). */
  edgeIds?: string[];
}

export const HEALTH_GLYPH: Record<HealthState, string> = { ok: '●', attention: '▲', risk: '✕', 'no-data': '◌', stale: '⧖' };
export const HEALTH_WORD: Record<HealthState, string> = {
  ok: 'sano', attention: 'atención', risk: 'riesgo', 'no-data': 'sin datos', stale: 'desactualizado',
};

const CONF_RANK: Record<Confidence, number> = { ambiguous: 0, probable: 1, confirmed: 2 };
const HEALTH_RANK: Record<HealthState, number> = { 'no-data': 0, ok: 1, stale: 2, attention: 3, risk: 4 };

export const DEFAULT_ORIGINS: readonly Origin[] = ['production'];

export function laneId(group: NodeId, layer: string): NodeId {
  return `layer:${group}:${layer}`;
}

const groupPath = (id: NodeId): string => (id.startsWith('group:') ? id.slice(6) : id);

export function visibleGraph(s: ProjectSnapshot, v: ViewState): { nodes: ViewNode[]; edges: ViewEdge[] } {
  const real = new Map<NodeId, GraphNode>(s.nodes.map((n) => [n.id, n]));
  const ghostIds = new Set<NodeId>();
  const all = new Map<NodeId, GraphNode>(real);
  for (const g of s.ghosts) {
    if (real.has(g.id)) continue;
    ghostIds.add(g.id);
    all.set(g.id, g);
  }
  const layerName = new Map(s.config.layers.map((l) => [l.id, l]));

  // ¿La carpeta del grupo es la de esa capa? (diccionario o ruta de la config)
  const folderIsLayer = (group: NodeId, layer: string): boolean => {
    const path = groupPath(group);
    const last = path.split('/').pop() ?? '';
    if (layerOfFolder(last) === layer) return true;
    const paths = layerName.get(layer)?.paths ?? [];
    return paths.includes(`${path}/**`) || paths.includes(path);
  };

  // Padre de un fantasma: otro fantasma cuyo id es prefijo calificado (tipo borrado -> sus miembros).
  const ghostParent = (g: GraphNode): NodeId | null => {
    let best: NodeId | null = null;
    for (const o of ghostIds) {
      if (o !== g.id && g.id.startsWith(`${o}.`) && (best === null || o.length > best.length)) best = o;
    }
    return best;
  };

  // Jerarquía visible (con franjas de capa).
  const vparent = new Map<NodeId, NodeId | null>();
  const lanes = new Map<NodeId, { group: NodeId; layer: string }>();
  for (const n of all.values()) {
    let p: NodeId | null = ghostIds.has(n.id) ? (ghostParent(n) ?? n.parent) : n.parent;
    if (p !== null && !all.has(p)) p = null;
    const pn = p === null ? undefined : all.get(p);
    if (n.kind !== 'group' && n.layer && pn?.kind === 'group' && !folderIsLayer(pn.id, n.layer)) {
      const lid = laneId(pn.id, n.layer);
      lanes.set(lid, { group: pn.id, layer: n.layer });
      vparent.set(lid, pn.id);
      p = lid;
    }
    vparent.set(n.id, p);
  }
  const children = new Map<NodeId | null, NodeId[]>();
  for (const [id, p] of vparent) {
    let c = children.get(p);
    if (!c) children.set(p, (c = []));
    c.push(id);
  }
  for (const c of children.values()) c.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  // Filtro de origen (R10): un grupo o franja se ve si algún descendiente pasa; un tipo o miembro,
  // si su origen pasa y también su contenedor no-grupo (el tipo de un miembro).
  const isContainer = (id: NodeId): boolean => lanes.has(id) || all.get(id)?.kind === 'group';
  const passMemo = new Map<NodeId, boolean>();
  const passes = (id: NodeId): boolean => {
    const m = passMemo.get(id);
    if (m !== undefined) return m;
    passMemo.set(id, false); // corta ciclos de padres mal formados
    let r: boolean;
    if (isContainer(id)) r = (children.get(id) ?? []).some(passes);
    else {
      const n = all.get(id);
      const p = vparent.get(id) ?? null;
      r = n !== undefined && v.origins.has(n.origin) && (p === null || isContainer(p) || passes(p));
    }
    passMemo.set(id, r);
    return r;
  };
  const passingChildren = (id: NodeId): NodeId[] => {
    const c = (children.get(id) ?? []).filter(passes);
    // una franja sin hijos que pasen no se muestra
    return c.filter((x) => !lanes.has(x) || passingChildren(x).length > 0);
  };
  const isOpen = (id: NodeId): boolean => lanes.has(id) || v.expanded.has(id);

  // Representante visible de un nodo: el primer ancestro (desde la raíz) que está cerrado.
  const repMemo = new Map<NodeId, NodeId>();
  const rep = (id: NodeId): NodeId => {
    const m = repMemo.get(id);
    if (m !== undefined) return m;
    const p = vparent.get(id) ?? null;
    let r: NodeId;
    if (p === null) r = id;
    else {
      const pr = rep(p);
      r = pr === p && isOpen(p) ? id : pr;
    }
    repMemo.set(id, r);
    return r;
  };

  // Recorrido de lo visible.
  const order: NodeId[] = [];
  const visit = (id: NodeId): void => {
    order.push(id);
    if (isOpen(id)) for (const c of passingChildren(id)) visit(c);
  };
  for (const r of (children.get(null) ?? []).filter(passes)) {
    if (lanes.has(r) && passingChildren(r).length === 0) continue;
    visit(r);
  }
  const visible = new Set(order);

  // Datos agregados por representante.
  const cycleOf = new Map<NodeId, number>();
  s.cycles.forEach((c, i) => c.forEach((id) => cycleOf.set(id, i)));
  const cycleNodes = new Set(cycleOf.keys());

  const typeOfMemo = new Map<NodeId, NodeId | null>();
  const typeOf = (id: NodeId): NodeId | null => {
    if (typeOfMemo.has(id)) return typeOfMemo.get(id) ?? null;
    const n = real.get(id);
    const r = !n ? null : n.kind === 'type' ? n.id : n.parent ? typeOf(n.parent) : null;
    typeOfMemo.set(id, r);
    return r;
  };

  // Etiqueta con los nombres de capa de la config (`✕ Presentation → Data (rompe capas)`).
  const layerLabel = (id: string): string => layerName.get(id)?.name ?? id;
  const violationByEdge = new Map<string, { label: string; count: number }>();
  const unresolvedViolations: string[] = [];
  for (const viol of s.violations) {
    // las de llamadas sin resolver no tienen arista (edgeId sintético): cuentan en la insignia del nodo
    if (viol.unresolved !== undefined) {
      unresolvedViolations.push(viol.unresolved);
      continue;
    }
    const cur = violationByEdge.get(viol.edgeId);
    if (cur) cur.count++;
    else violationByEdge.set(viol.edgeId, { label: `✕ ${layerLabel(viol.fromLayer)} → ${layerLabel(viol.toLayer)} (rompe capas)`, count: 1 });
  }

  const unresolvedBy = new Map<NodeId, number>();
  const fromOfKey = new Map<string, NodeId>();
  for (const u of s.unresolved) {
    fromOfKey.set(unresolvedCallKey(u), u.from);
    if (!real.has(u.from) || !passes(u.from)) continue;
    const r = rep(u.from);
    unresolvedBy.set(r, (unresolvedBy.get(r) ?? 0) + 1);
  }

  interface Agg { e: ViewEdge; kinds: Set<EdgeKind> }
  const aggs = new Map<string, Agg>();
  const violationsBy = new Map<NodeId, number>();
  for (const e of s.edges) {
    if (!real.has(e.from) || !real.has(e.to) || !passes(e.from) || !passes(e.to)) continue;
    const viol = violationByEdge.get(e.id);
    const a = rep(e.from);
    const b = rep(e.to);
    if (viol !== undefined) violationsBy.set(a, (violationsBy.get(a) ?? 0) + viol.count);
    if (a === b) continue; // interna de un nodo colapsado
    const id = `${a}->${b}`;
    let g = aggs.get(id);
    if (!g) {
      g = {
        e: { id, from: a, to: b, kinds: [], confidence: 'confirmed', count: 0, inCycle: false, awaiting: false, confirmedCount: 0, edgeIds: [] },
        kinds: new Set(),
      };
      aggs.set(id, g);
    }
    const x = g.e;
    x.count++;
    g.kinds.add(e.kind);
    if (CONF_RANK[e.confidence] < CONF_RANK[x.confidence]) x.confidence = e.confidence;
    if (e.confidence === 'confirmed') x.confirmedCount = (x.confirmedCount ?? 0) + 1;
    if (viol !== undefined && x.violation === undefined) {
      x.violation = true;
      x.violationLine = e.evidence.line;
    }
    if (e.awaitingConfirmation) x.awaiting = true;
    const tf = typeOf(e.from);
    const tt = typeOf(e.to);
    if (tf !== null && tt !== null && tf !== tt && cycleOf.has(tf) && cycleOf.get(tf) === cycleOf.get(tt)) x.inCycle = true;
    x.edgeIds!.push(e.id);
  }
  for (const key of unresolvedViolations) {
    const from = fromOfKey.get(key);
    if (from === undefined || !real.has(from) || !passes(from)) continue;
    const a = rep(from);
    violationsBy.set(a, (violationsBy.get(a) ?? 0) + 1);
  }
  const edges = [...aggs.values()]
    .map((g) => {
      const e: ViewEdge = { ...g.e, kinds: [...g.kinds].sort() };
      if (e.count !== 1) delete e.violationLine;
      return e;
    })
    .filter((e) => visible.has(e.from) && visible.has(e.to))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Descendientes que pasan el filtro (para resumen, cambios y salud de franjas).
  const descendants = (id: NodeId): NodeId[] => {
    const out: NodeId[] = [];
    const stack = [...(children.get(id) ?? [])];
    while (stack.length) {
      const c = stack.pop()!;
      if (!passes(c)) continue;
      out.push(c);
      stack.push(...(children.get(c) ?? []));
    }
    return out;
  };

  const nodes: ViewNode[] = order.map((id) => {
    const n = all.get(id);
    const lane = lanes.get(id);
    const ghost = ghostIds.has(id);
    const open = isOpen(id);
    const desc = descendants(id);
    const types = desc.filter((d) => real.get(d)?.kind === 'type');
    const healthCounts: Partial<Record<HealthState, number>> = {};
    for (const t of types) {
      const h = s.metrics[t]?.health ?? 'no-data';
      healthCounts[h] = (healthCounts[h] ?? 0) + 1;
    }
    let health: HealthState;
    if (ghost) health = 'no-data';
    else if (n) health = s.metrics[id]?.health ?? 'no-data';
    else {
      health = 'no-data';
      for (const t of types) {
        const h = s.metrics[t]?.health ?? 'no-data';
        if (HEALTH_RANK[h] > HEALTH_RANK[health]) health = h;
      }
    }
    let change: ChangeKind | undefined = ghost ? 'removed' : s.sessionChanges[id];
    if (change === undefined && !open && desc.some((d) => ghostIds.has(d) || s.sessionChanges[d] !== undefined)) change = 'modified';

    const viols = violationsBy.get(id) ?? 0;
    const anyLayerGuessed = types.some((t) => real.get(t)?.layerGuessed === true);
    let layer: string | undefined;
    let layerGuessed: boolean | undefined;
    if (lane) {
      layer = lane.layer;
      layerGuessed = desc.some((d) => all.get(d)?.layerGuessed === true);
    } else if (n?.kind === 'group') {
      const ls = new Set(types.map((t) => real.get(t)?.layer).filter((l): l is string => typeof l === 'string'));
      const only = ls.size === 1 ? [...ls][0]! : undefined;
      if (only !== undefined && folderIsLayer(id, only)) {
        layer = only;
        layerGuessed = anyLayerGuessed;
      }
    } else if (n?.layer) {
      layer = n.layer;
      layerGuessed = n.layerGuessed;
    }

    const label = lane
      ? layerName.get(lane.layer)?.name ?? lane.layer
      : ghost ? `− eliminado · ${n!.name}` : n!.name;
    const vn: ViewNode = {
      id,
      label,
      parent: vparent.get(id) ?? null,
      kind: n?.kind ?? 'group',
      health,
      glyph: HEALTH_GLYPH[health],
      hasChildren: passingChildren(id).length > 0,
      // colapsado, representa los ciclos de sus tipos
      inCycle: cycleNodes.has(id) || (!open && desc.some((d) => cycleNodes.has(d))),
      violationOnNode: viols > 0,
      unresolved: unresolvedBy.get(id) ?? 0,
      violations: viols,
      isLane: lane !== undefined,
      expanded: open && passingChildren(id).length > 0,
      typeCount: types.length,
      healthCounts,
      anyLayerGuessed,
    };
    if (layer !== undefined) {
      vn.layer = layer;
      vn.layerName = layerName.get(layer)?.name ?? layer;
      if (layerGuessed !== undefined) vn.layerGuessed = layerGuessed;
    }
    if (change !== undefined) vn.change = change;
    if (n?.symbolKind) vn.symbolKind = n.symbolKind;
    if (n?.file) vn.file = n.file;
    const line = n?.nameLine ?? n?.range?.startLine;
    if (line !== undefined) vn.line = line;
    return vn;
  });

  return { nodes, edges };
}

/** % de aristas reales confirmadas entre las visibles (entero 0–100; sin aristas, null: no hay nada que confirmar). */
export function confirmedPercent(edges: ViewEdge[]): number | null {
  let total = 0;
  let ok = 0;
  for (const e of edges) {
    total += e.count;
    ok += e.confirmedCount ?? (e.confidence === 'confirmed' ? e.count : 0);
  }
  if (total === 0) return null;
  return ok === total ? 100 : Math.floor((ok * 100) / total);
}

export type Tone = 'text' | 'muted' | 'orange' | 'red';
export interface TextPart { text: string; tone: Tone }

/** Segunda línea del nodo (doc de estilo §6), en partes con su tono. */
export function nodeSubtitle(n: ViewNode): TextPart[] {
  if (n.change === 'removed') return [{ text: 'fantasma hasta reiniciar la línea base', tone: 'muted' }];
  const parts: TextPart[] = [];
  if (n.kind === 'group') {
    parts.push({ text: `${n.typeCount} ${n.typeCount === 1 ? 'tipo' : 'tipos'}`, tone: 'muted' });
    if (n.inCycle) parts.push({ text: ' · ↻ en ciclo', tone: 'muted' });
  } else {
    parts.push({ text: `${n.symbolKind ?? n.kind} · ${HEALTH_WORD[n.health]}`, tone: 'muted' });
    if (n.inCycle) parts.push({ text: ' · ↻ en ciclo', tone: 'muted' });
  }
  if (n.change === 'modified') parts.push({ text: ' · modificado', tone: 'orange' });
  if (n.change === 'added') parts.push({ text: ' · agregado', tone: 'orange' });
  if (n.unresolved > 0) parts.push({ text: ` · ${n.unresolved} sin resolver`, tone: 'muted' });
  return parts;
}

/** Resumen de salud de un grupo: `● 16  ▲ 2` (del peor al mejor). */
export function healthSummary(n: ViewNode): { state: HealthState; glyph: string; count: number }[] {
  const order: HealthState[] = ['risk', 'attention', 'stale', 'ok', 'no-data'];
  return order
    .filter((h) => (n.healthCounts[h] ?? 0) > 0)
    .map((h) => ({ state: h, glyph: HEALTH_GLYPH[h], count: n.healthCounts[h]! }));
}

/** Ruta de la raíz al nodo (padres reales; los fantasmas también). Vacía si no hay nodo. */
export function breadcrumb(s: ProjectSnapshot, id: NodeId | null): { id: NodeId; label: string }[] {
  if (id === null) return [];
  const byId = new Map<NodeId, GraphNode>(s.nodes.map((n) => [n.id, n]));
  for (const g of s.ghosts) if (!byId.has(g.id)) byId.set(g.id, g);
  const out: { id: NodeId; label: string }[] = [];
  const seen = new Set<NodeId>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push({ id: cur.id, label: cur.name });
    cur = cur.parent === null ? undefined : byId.get(cur.parent);
  }
  return out.reverse();
}

export const SEARCH_LIMIT = 20;
const KIND_RANK: Record<NodeKind, number> = { type: 0, group: 1, function: 2, property: 3 };

/**
 * Busca por nombre (y por archivo) sin distinguir mayúsculas: primero los nombres que empiezan por la
 * consulta, luego los que la contienen, luego los de archivo que la contiene. Máximo 20.
 * `origins` (opcional) limita a los orígenes visibles.
 */
export function search(s: ProjectSnapshot, q: string, origins?: ReadonlySet<Origin>): NodeId[] {
  const query = q.trim().toLowerCase();
  if (query === '') return [];
  const hits: { id: NodeId; rank: number; kind: number; len: number }[] = [];
  for (const n of s.nodes) {
    if (origins && !origins.has(n.origin)) continue;
    const name = n.name.toLowerCase();
    let rank: number;
    if (name.startsWith(query)) rank = 0;
    else if (name.includes(query)) rank = 1;
    else if (n.kind === 'type' && n.file?.toLowerCase().includes(query)) rank = 2;
    else continue;
    hits.push({ id: n.id, rank, kind: KIND_RANK[n.kind], len: n.name.length });
  }
  hits.sort((a, b) => a.rank - b.rank || a.kind - b.kind || a.len - b.len || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return hits.slice(0, SEARCH_LIMIT).map((h) => h.id);
}

const KIND_WORD: Record<EdgeKind, string> = {
  calls: 'llama', uses: 'usa', creates: 'crea', implements: 'implementa', inherits: 'hereda',
};

/**
 * Etiquetas de una flecha (estilo-elegido §12.6). `source` va anclada al origen y solo existe en
 * violaciones: `✕ crea · línea 3` o `✕ 3 refs`. `mid` lleva `?`, `↻ ciclo`, `⧖ esperando
 * confirmación` y `N refs` (este último, solo si no lo dice ya `source`). `reverse`: la flecha opuesta,
 * si se ve; cuando las dos están en el ciclo, «↻ ciclo» va solo en la de id menor (no se enciman).
 */
export function edgeLabels(e: ViewEdge, reverse?: ViewEdge): { source: string; mid: string } {
  let source = '';
  if (e.violation) {
    source = e.count > 1 ? `✕ ${e.count} refs`
      : `✕ ${e.kinds.map((k) => KIND_WORD[k]).join(' · ')}${e.violationLine !== undefined ? ` · línea ${e.violationLine}` : ''}`;
  }
  const parts: string[] = [];
  if (e.confidence === 'ambiguous') parts.push('?');
  if (e.inCycle && !(reverse?.inCycle && reverse.id < e.id)) parts.push('↻ ciclo');
  if (e.awaiting) parts.push('⧖ esperando confirmación');
  if (e.count > 1 && !e.violation) parts.push(`${e.count} refs`);
  // «?» solo: espacios finos para que el objetivo de clic mida al menos 20 × 20 px
  if (parts.length === 1 && parts[0] === '?') return { source, mid: ' ? ' };
  return { source, mid: parts.join(' · ') };
}

/** Rótulo de una franja de capa: solo el nombre; «adivinada» va una vez, en `guessNotice`. */
export function laneTitle(n: ViewNode): string {
  return n.label;
}

/** Segunda línea de la rotulación de un grupo abierto: `Grupo · 3 tipos · capa Data`. */
export function openGroupLine(n: ViewNode): string {
  const capa = n.layer !== undefined ? `capa ${n.layerName ?? n.layer}` : '';
  return ['Grupo', `${n.typeCount} ${n.typeCount === 1 ? 'tipo' : 'tipos'}`, capa].filter(Boolean).join(' · ');
}

/**
 * Rotulación del lienzo (arriba a la izquierda): la ruta y, si alguna capa visible es adivinada,
 * ` · capas adivinadas por carpeta`. Es el único sitio de la pantalla que dice «adivinada».
 */
export function guessNotice(_s: ProjectSnapshot, g: { nodes: ViewNode[] }, crumbs: readonly string[]): string {
  const path = crumbs.join(' › ');
  const guessed = g.nodes.some((n) => n.layerGuessed === true || n.anyLayerGuessed);
  return guessed ? `${path} · capas adivinadas por carpeta` : path;
}

/**
 * Nivel abierto (rotulación del lienzo y cabecera del panel): la ruta del grupo abierto más profundo;
 * si varios empatan en profundidad, la parte común de sus rutas.
 */
export function openLevel(s: ProjectSnapshot, expanded: Iterable<NodeId>): { id: NodeId; label: string }[] {
  const paths = [...expanded].map((id) => breadcrumb(s, id)).filter((p) => p.length > 0);
  if (paths.length === 0) return [];
  const max = Math.max(...paths.map((p) => p.length));
  const deepest = paths.filter((p) => p.length === max);
  const common: { id: NodeId; label: string }[] = [];
  for (let i = 0; i < max; i++) {
    const c = deepest[0]![i]!;
    if (!deepest.every((p) => p[i]?.id === c.id)) break;
    common.push(c);
  }
  return common;
}
