// Modelo del inspector (puro, sin DOM): cajetín, salud, violaciones, conexiones, funciones, flechas.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { VibeConfig } from '../src/core/config.js';
import type { NodeMetrics } from '../src/core/metrics.js';
import type { Confidence, EdgeKind, GraphEdge, GraphNode, HealthState, NodeId, UnresolvedCall } from '../src/model/graph.js';
import { layerOfFolder } from '../src/model/layers.js';
import { unresolvedCallKey } from '../src/core/rules.js';
import { HEALTH_GLYPH, HEALTH_WORD } from './view.js';
import { certaintyText, joinList, type Observation } from './observations.js';
import { displayName, layerNameOf, nodesById, typeIdOf, typeName, unresolvedName, VERB } from './names.js';

export { unresolvedName };

export interface HealthLine { label: string; glyph: string; text: string; state: HealthState; value: string; word: string }

export interface InspectorModel {
  id: NodeId;
  kind: GraphNode['kind'] | 'lane' | 'ghost' | 'unknown';
  /** Línea 1 del cajetín (rotulación): `class · presentation`. «Adivinada» va en la rotulación del lienzo. */
  kicker: string;
  title: string;
  /** símbolo · capa · grupo · cambio */
  subtitle: string;
  /** Grupo que lo contiene (línea de contexto del cajetín). */
  context: string;
  change: { text: string; changed: boolean };
  health: HealthLine[];
  /** usedBy/uses: tipos distintos fuera del nodo (como fan-in/fan-out en Salud); confirmed/probable/ambiguous: flechas salientes. */
  connections: { usedBy: number; uses: number; confirmed: number; probable: number; ambiguous: number };
  functions: { id: NodeId; label: string }[];
  violations: string[];
  /** En grupos la lista se corta en LIST_CAP: cuántas faltan («y N más»). */
  violationsMore: number;
  /** Llamadas/referencias sin resolver del nodo y sus descendientes (D1; el nodo que llama las lista todas). */
  unresolved: string[];
  unresolvedMore: number;
  canOpen: boolean;
  node: GraphNode | null;
}

const METRIC_NAMES: [keyof Omit<NodeMetrics, 'health'>, string][] = [
  ['lines', 'Líneas'],
  ['complexity', 'Complejidad'],
  ['fanIn', 'Usado por'],
  ['fanOut', 'Usa'],
  ['coverage', 'Cobertura'],
  ['crap', 'CRAP'],
  ['mutation', 'Mutación'],
];

/** Clase de arista como verbo corto (`llama · crea`). */
const KIND_WORD: Record<EdgeKind, string> = {
  calls: 'llama', uses: 'usa', creates: 'crea', implements: 'implementa', inherits: 'hereda',
};
export function kindsText(kinds: readonly EdgeKind[]): string {
  return kinds.map((k) => KIND_WORD[k]).join(' · ');
}

/** Tope de filas en las listas de un grupo. */
export const LIST_CAP = 50;

const CONF_WORD: Record<Confidence, string> = { confirmed: 'confirmada', probable: 'probable', ambiguous: 'ambigua' };

const CHANGE_TEXT = { added: 'agregado en la sesión', modified: 'modificado en la sesión', removed: 'eliminado en la sesión' } as const;

/** `run(x:) — llamada sin resolver, 6 candidatos (línea 15)`. */
export function unresolvedText(u: UnresolvedCall): string {
  const word = u.kind === 'calls' ? 'llamada' : 'referencia';
  const wait = u.awaitingConfirmation ? ' · ⧖ esperando confirmación' : '';
  return `${unresolvedName(u)} — ${word} sin resolver, ${u.candidateCount} candidatos (línea ${u.evidence.line})${wait}`;
}

/** El nodo y todos sus descendientes reales. */
function subtree(s: ProjectSnapshot, id: NodeId): Set<NodeId> {
  const kids = new Map<NodeId, NodeId[]>();
  for (const n of s.nodes) {
    if (n.parent === null) continue;
    let c = kids.get(n.parent);
    if (!c) kids.set(n.parent, (c = []));
    c.push(n.id);
  }
  const out = new Set<NodeId>([id]);
  const stack = [id];
  while (stack.length) for (const c of kids.get(stack.pop()!) ?? []) if (!out.has(c)) out.add(c), stack.push(c);
  return out;
}

function groupOf(byId: Map<NodeId, GraphNode>, n: GraphNode): GraphNode | undefined {
  let cur = n.parent === null ? undefined : byId.get(n.parent);
  while (cur && cur.kind !== 'group') cur = cur.parent === null ? undefined : byId.get(cur.parent);
  return cur;
}

function healthLines(m: NodeMetrics | undefined): HealthLine[] {
  if (!m) return [];
  const lines = METRIC_NAMES.map(([key, label]): HealthLine => {
    const metric = m[key];
    const value = metric.value === null ? '—' : String(metric.value);
    const glyph = HEALTH_GLYPH[metric.state];
    const word = HEALTH_WORD[metric.state];
    return { label, glyph, state: metric.state, value, word, text: `${glyph} ${label} ${value} · ${word}` };
  });
  // Las métricas sin datos van juntas en una línea: `◌ Cobertura, CRAP y mutación · sin datos`.
  const noData = lines.filter((l) => l.state === 'no-data');
  if (noData.length < 2) return lines;
  const names = noData.map((l, i) => (i === 0 || l.label === l.label.toUpperCase() ? l.label : l.label.toLowerCase()));
  const label = joinList(names);
  const glyph = HEALTH_GLYPH['no-data'];
  const word = HEALTH_WORD['no-data'];
  const grouped: HealthLine = { label, glyph, state: 'no-data', value: '', word, text: `${glyph} ${label} · ${word}` };
  return [...lines.filter((l) => l.state !== 'no-data'), grouped];
}

function emptyModel(id: NodeId, title: string, kind: InspectorModel['kind']): InspectorModel {
  return {
    id, kind, kicker: '', title, subtitle: '', context: '', change: { text: '', changed: false }, health: [],
    connections: { usedBy: 0, uses: 0, confirmed: 0, probable: 0, ambiguous: 0 },
    functions: [], violations: [], violationsMore: 0, unresolved: [], unresolvedMore: 0, canOpen: false, node: null,
  };
}

export function inspectorModel(s: ProjectSnapshot, id: NodeId): InspectorModel {
  const byId = nodesById(s);
  const n = byId.get(id);
  if (!n) {
    const ghost = s.ghosts.find((g) => g.id === id);
    if (ghost) {
      const m = emptyModel(id, ghost.name, 'ghost');
      m.kicker = `${ghost.symbolKind ?? ghost.kind} · eliminado`;
      m.change = { text: 'fantasma hasta reiniciar la línea base', changed: true };
      m.subtitle = `${m.kicker} · ${m.change.text}`;
      m.node = ghost;
      return m;
    }
    const lane = /^layer:(.+):([^:]+)$/.exec(id);
    if (lane) {
      const group = byId.get(lane[1]!);
      const m = emptyModel(id, layerNameOf(s, lane[2]!), 'lane');
      m.kicker = 'capa';
      m.context = group?.name ?? '';
      m.subtitle = `capa · ${m.context}`;
      return m;
    }
    return emptyModel(id, id, 'unknown');
  }

  const tree = subtree(s, id);
  // cajetín
  const symbol = n.kind === 'group' ? 'grupo' : n.symbolKind ?? n.kind;
  let layerPart = '';
  if (n.kind === 'group') {
    const c = layerChoice(s, id);
    if (c?.current) layerPart = c.current;
  } else if (n.layer) layerPart = n.layer;
  const kicker = layerPart ? `${symbol} · ${layerPart}` : symbol;
  const context = groupOf(byId, n)?.name ?? '';
  const ch = s.sessionChanges[id];
  const change = ch ? { text: CHANGE_TEXT[ch], changed: true } : { text: 'sin cambios en la sesión', changed: false };
  const subtitle = [kicker, context, change.text].filter((x) => x !== '').join(' · ');

  // conexiones: tipos distintos que lo usan / que usa (fuera de su subárbol); la confianza, por flecha saliente
  const connections = { usedBy: 0, uses: 0, confirmed: 0, probable: 0, ambiguous: 0 };
  const usedBy = new Set<NodeId>();
  const uses = new Set<NodeId>();
  const edgeById = new Map<string, GraphEdge>();
  const typeKey = (x: NodeId): NodeId => typeIdOf(byId, x);
  for (const e of s.edges) {
    edgeById.set(e.id, e);
    const fromIn = tree.has(e.from);
    const toIn = tree.has(e.to);
    if (fromIn && !toIn) {
      uses.add(typeKey(e.to));
      connections[e.confidence]++;
    } else if (!fromIn && toIn) usedBy.add(typeKey(e.from));
  }
  connections.usedBy = usedBy.size;
  connections.uses = uses.size;

  // violaciones (de aristas y de llamadas sin resolver) cuyo origen está en el subárbol
  const unresolvedByKey = new Map<string, UnresolvedCall>();
  for (const u of s.unresolved) unresolvedByKey.set(unresolvedCallKey(u), u);
  const violations: string[] = [];
  for (const v of s.violations) {
    const layer = layerNameOf(s, v.toLayer);
    if (v.unresolved !== undefined) {
      const u = unresolvedByKey.get(v.unresolved);
      if (!u || !tree.has(u.from)) continue;
      violations.push(`${VERB[u.kind]} ${unresolvedName(u)} — sin resolver, ${u.candidateCount} candidatos · ${layer}`);
      continue;
    }
    const e = edgeById.get(v.edgeId);
    if (!e || !tree.has(e.from)) continue;
    const amb = e.confidence === 'ambiguous' ? ` (ambigua, ${e.candidates?.length ?? 0} candidatos)` : '';
    violations.push(`${VERB[e.kind]} ${displayName(byId, e.to)}${amb} · ${layer}`);
  }

  const allUnresolved = s.unresolved.filter((u) => tree.has(u.from)).map(unresolvedText);
  // un grupo puede juntar miles: se cortan; el nodo que llama las lista todas (D1)
  const cap = n.kind === 'group' ? LIST_CAP : Infinity;
  const unresolved = allUnresolved.slice(0, cap);
  const unresolvedMore = allUnresolved.length - unresolved.length;
  const shownViolations = violations.slice(0, cap);
  const violationsMore = violations.length - shownViolations.length;

  const functions = s.nodes
    .filter((c) => c.parent === id && c.kind === 'function')
    .map((c) => ({ id: c.id, label: c.name }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));

  return {
    id,
    kind: n.kind,
    kicker,
    title: n.name,
    subtitle,
    context,
    change,
    health: healthLines(s.metrics[id]),
    connections,
    functions,
    violations: shownViolations,
    violationsMore,
    unresolved,
    unresolvedMore,
    canOpen: n.kind !== 'group' && n.file !== undefined,
    node: n,
  };
}

export interface EdgeRow { id: string; text: string; confidence: Confidence; candidates: string[]; violation?: string; awaiting: boolean }
export interface EdgeInspectorModel { title: string; rows: EdgeRow[] }

/** Flecha seleccionada (posiblemente agregada): una fila por arista real, con sus candidatas. */
export function edgeInspectorModel(
  s: ProjectSnapshot,
  edgeIds: readonly string[],
  labels?: { from: string; to: string },
): EdgeInspectorModel {
  const byId = nodesById(s);
  const edges = new Map(s.edges.map((e) => [e.id, e]));
  const viol = new Map(s.violations.filter((v) => v.unresolved === undefined).map((v) => [v.edgeId, v]));
  const rows: EdgeRow[] = [];
  for (const eid of edgeIds) {
    const e = edges.get(eid);
    if (!e) continue;
    const from = byId.get(e.from)?.name ?? e.from;
    const row: EdgeRow = {
      id: e.id,
      text: `${from} ${VERB[e.kind]} ${displayName(byId, e.to)} · ${CONF_WORD[e.confidence]} (línea ${e.evidence.line})`,
      confidence: e.confidence,
      candidates: e.confidence === 'ambiguous' ? (e.candidates ?? []).map((c) => displayName(byId, c)) : [],
      awaiting: e.awaitingConfirmation === true,
    };
    const v = viol.get(e.id);
    if (v) row.violation = `rompe capas: ${layerNameOf(s, v.fromLayer)} → ${layerNameOf(s, v.toLayer)}`;
    rows.push(row);
  }
  const first = edges.get(edgeIds[0] ?? '');
  const title = labels
    ? `${labels.from} → ${labels.to}`
    : first ? `${typeName(byId, first.from)} → ${typeName(byId, first.to)}` : 'Flecha';
  return { title, rows };
}

/**
 * Texto del botón del editor, espejo de `editorCommand` (src/server/openInEditor.ts):
 * `config.editor` manda; si no, Swift en darwin → xed (Xcode); si no → code.
 */
export function editorLabel(node: GraphNode, config: Pick<VibeConfig, 'editor'>, platform: string): string {
  const line = node.nameLine ?? node.range?.startLine ?? 1;
  const editor = config.editor ?? (platform === 'darwin' && (node.file ?? '').endsWith('.swift') ? 'xed' : 'code');
  return editor === 'xed' ? `Abrir en Xcode (línea ${line})` : `Abrir en el editor (línea ${line})`;
}

export interface LayerChoice {
  /** Carpeta relativa a la raíz, como la espera POST /api/layers (`assignFolderToLayer`). */
  folder: string;
  current: string | null;
  confirmed: boolean;
  options: { id: string; name: string }[];
}

/** Selector «Esta carpeta es la capa…» de un grupo; null si no es un grupo. */
export function layerChoice(s: ProjectSnapshot, id: NodeId): LayerChoice | null {
  const n = s.nodes.find((x) => x.id === id);
  if (!n || n.kind !== 'group' || !id.startsWith('group:')) return null;
  const folder = id.slice('group:'.length);
  const options = s.config.layers.map((l) => ({ id: l.id, name: l.name }));
  const set = s.config.layers.find((l) => l.paths.includes(`${folder}/**`) || l.paths.includes(folder));
  if (set) return { folder, current: set.id, confirmed: set.confirmed, options };
  // carpeta anidada bajo un glob padre: la capa que ya tienen sus tipos, si es una sola
  const types = s.nodes.filter((x) => x.kind === 'type' && x.file !== undefined && x.file.startsWith(`${folder}/`) && x.layer !== undefined);
  const layers = new Set(types.map((x) => x.layer!));
  if (layers.size === 1) {
    const only = [...layers][0]!;
    if (options.some((o) => o.id === only)) return { folder, current: only, confirmed: types.every((x) => x.layerGuessed !== true), options };
  }
  const guess = layerOfFolder(folder.split('/').pop() ?? '');
  return { folder, current: guess !== null && options.some((o) => o.id === guess) ? guess : null, confirmed: false, options };
}

export interface ObservationInspectorModel {
  /** Rotulación del cajetín: `Observación 2 · rompe capas`. */
  kindLine: string;
  title: string;
  subtitle: string;
  what: string;
  /**
   * Hasta 3 filas con extracto; los usos en el mismo archivo y línea van en una fila (`uses`).
   * `refIndex`: la primera referencia de la fila en `o.refs` (para abrir el editor).
   */
  where: WhereRow[];
  /** Las demás filas, sin extracto. */
  rest: WhereRow[];
  /** Cuántos usos faltan («y N más»): los de `where` más estos suman el total de referencias. */
  more: number;
  certainty: { word: string; long: string; short: string };
  editor: { file: string; line: number } | null;
  /** Número (1-based) de la siguiente observación, en círculo. */
  next: number;
}

export const WHERE_CAP = 3;

export interface WhereRow { file: string; line: number; refIndex: number; uses: number }

/** `línea 18 · 2 usos`; `línea 3` si hay uno solo. */
export const whereRowText = (r: WhereRow): string => (r.uses > 1 ? `línea ${r.line} · ${r.uses} usos` : `línea ${r.line}`);

/** Junta las referencias con el mismo archivo y línea en una fila, en el orden de la primera. */
function whereRows(refs: readonly { file: string; line: number }[]): WhereRow[] {
  const rows = new Map<string, WhereRow>();
  refs.forEach((r, i) => {
    const k = `${r.file}\0${r.line}`;
    const row = rows.get(k);
    if (row) row.uses++; else rows.set(k, { file: r.file, line: r.line, refIndex: i, uses: 1 });
  });
  return [...rows.values()];
}

/** Inspector de una observación (estilo-elegido §12.4). */
export function observationInspectorModel(_s: ProjectSnapshot, o: Observation, index: number, total: number): ObservationInspectorModel {
  const certainty = certaintyText(o.confidence, o.candidates);
  const refs = o.refs.map((r) => ({ file: r.file, line: r.line }));
  const rows = whereRows(refs);
  const rest = rows.slice(WHERE_CAP);
  const cycle = o.kind === 'cycle';
  const names = cycle ? o.title.split(' ↻ ') : [];
  return {
    kindLine: `Observación ${index} · ${cycle ? 'ciclo' : 'rompe capas'}`,
    title: cycle ? o.title : `${o.fromLayer} usa ${o.toLayer}`,
    subtitle: `Regla ${cycle ? 'de ciclos' : 'de capas'} de VibeChecker · flecha ${certainty.word}`,
    what: cycle ? `${joinList(names)} se usan entre sí.` : `${o.fromName} ${o.verb} ${o.toName}, que está declarado en ${o.toLayer}.`,
    where: rows.slice(0, WHERE_CAP),
    rest,
    more: rest.reduce((n, r) => n + r.uses, 0),
    certainty,
    editor: refs[0] ?? null,
    next: total > 0 ? (index % total) + 1 : 1,
  };
}
