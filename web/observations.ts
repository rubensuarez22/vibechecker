// Panel de Observaciones (puro, sin DOM): lo que hay que revisar, dicho con una frase.
// Violaciones de capa agrupadas por pareja de tipos, las de llamadas sin resolver y los ciclos.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { Confidence, GraphEdge, NodeId, Origin, UnresolvedCall } from '../src/model/graph.js';
import { unresolvedCallKey } from '../src/core/rules.js';
import { allEvidence } from '../src/model/evidence.js';
import { displayName, layerNameOf, nodesById, originPasses, typeIdOf, typeName, unresolvedName, VERB } from './names.js';

export type ObservationKind = 'layer' | 'unresolved-layer' | 'cycle';

export interface ObservationRef { edgeId?: string; file: string; line: number }

export interface Observation {
  id: string;
  kind: ObservationKind;
  /** Frase corta: `CheckoutViewModel.backdoor crea OrderRepository`, `Cache ↻ Store`. */
  title: string;
  fromName: string;
  verb: string;
  toName: string;
  /** Tipos (o el nodo si no tiene tipo) de origen y destino. */
  fromId: NodeId;
  toId: NodeId;
  /** Nombres de capa (de la config), solo en violaciones. */
  fromLayer?: string;
  toLayer?: string;
  subtitle: string;
  /** La peor del grupo: ambigua < probable < confirmada. */
  confidence: Confidence;
  refs: ObservationRef[];
  /** Candidatas de las referencias ambiguas, sin repetir. */
  candidates: string[];
  cycle?: NodeId[];
}

const CONF_RANK: Record<Confidence, number> = { ambiguous: 0, probable: 1, confirmed: 2 };
const KIND_ORDER: Record<ObservationKind, number> = { layer: 0, 'unresolved-layer': 1, cycle: 2 };

const worst = (a: Confidence, b: Confidence): Confidence => (CONF_RANK[b] < CONF_RANK[a] ? b : a);
const byRef = (a: ObservationRef, b: ObservationRef): number =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line;

export function observations(s: ProjectSnapshot, origins: ReadonlySet<Origin>): Observation[] {
  const byId = nodesById(s);
  // solo las aristas que rompen capas (decenas), no todas (miles)
  const violating = new Set(s.violations.map((v) => v.edgeId));
  const edges = new Map(s.edges.filter((e) => violating.has(e.id)).map((e) => [e.id, e]));
  const passes = (id: NodeId): boolean => originPasses(byId, id, origins);
  const out: Observation[] = [];

  // Violaciones con arista, agrupadas por pareja de tipos.
  const groups = new Map<string, { edges: GraphEdge[]; fromLayer: string; toLayer: string }>();
  for (const v of s.violations) {
    if (v.unresolved !== undefined) continue;
    const e = edges.get(v.edgeId);
    if (!e || !passes(e.from) || !passes(e.to)) continue;
    const key = `${typeIdOf(byId, e.from)}->${typeIdOf(byId, e.to)}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { edges: [], fromLayer: v.fromLayer, toLayer: v.toLayer }));
    g.edges.push(e);
  }
  for (const [key, g] of groups) {
    const one = g.edges.length === 1 ? g.edges[0]! : null;
    const first = g.edges[0]!;
    const fromName = one ? displayName(byId, one.from) : typeName(byId, first.from);
    const toName = one ? displayName(byId, one.to) : typeName(byId, first.to);
    const verb = one ? VERB[one.kind] : VERB.uses;
    const fromLayer = layerNameOf(s, g.fromLayer);
    const toLayer = layerNameOf(s, g.toLayer);
    const candidates: string[] = [];
    let confidence: Confidence = 'confirmed';
    for (const e of g.edges) {
      confidence = worst(confidence, e.confidence);
      if (e.confidence === 'ambiguous') {
        for (const c of e.candidates ?? []) {
          const n = displayName(byId, c);
          if (!candidates.includes(n)) candidates.push(n);
        }
      }
    }
    out.push({
      id: `layer:${key}`, kind: 'layer', title: `${fromName} ${verb} ${toName}`, fromName, verb, toName,
      fromId: typeIdOf(byId, first.from), toId: typeIdOf(byId, first.to), fromLayer, toLayer,
      subtitle: `Rompe capas: ${fromLayer} usa ${toLayer}`, confidence,
      // una referencia por uso: cada arista resume todos los de su origen (evidence + moreEvidence)
      refs: g.edges.flatMap((e) => allEvidence(e).map((x) => ({ edgeId: e.id, file: x.file, line: x.line }))).sort(byRef),
      candidates,
    });
  }

  // Violaciones de llamadas sin resolver (sin arista).
  const unresolvedByKey = s.violations.some((v) => v.unresolved !== undefined)
    ? new Map(s.unresolved.map((u) => [unresolvedCallKey(u), u]))
    : new Map<string, UnresolvedCall>();
  for (const v of s.violations) {
    if (v.unresolved === undefined) continue;
    const u = unresolvedByKey.get(v.unresolved);
    if (!u || !passes(u.from)) continue;
    const fromName = displayName(byId, u.from);
    const toName = unresolvedName(u);
    const fromLayer = layerNameOf(s, v.fromLayer);
    const toLayer = layerNameOf(s, v.toLayer);
    out.push({
      id: `unresolved:${v.unresolved}`, kind: 'unresolved-layer', title: `${fromName} ${VERB[u.kind]} ${toName}`,
      fromName, verb: VERB[u.kind], toName, fromId: typeIdOf(byId, u.from), toId: typeIdOf(byId, u.from),
      fromLayer, toLayer, subtitle: `Rompe capas: ${fromLayer} usa ${toLayer}`, confidence: 'ambiguous',
      refs: [{ file: u.evidence.file, line: u.evidence.line }], candidates: [],
    });
  }

  // Ciclos: evidencia de la primera arista entre dos tipos del ciclo. Una sola pasada por las aristas
  // (con el tipo de cada extremo en caché): con miles de aristas, una por ciclo no cabe en un patch.
  const shown = s.cycles.filter((cyc) => cyc.every(passes));
  const cyclesOf = new Map<NodeId, number[]>();
  shown.forEach((cyc, i) => {
    for (const id of cyc) cyclesOf.set(id, [...(cyclesOf.get(id) ?? []), i]);
  });
  const inner: GraphEdge[][] = shown.map(() => []);
  if (shown.length > 0) {
    const typeCache = new Map<NodeId, NodeId>();
    const tid = (id: NodeId): NodeId => {
      let t = typeCache.get(id);
      if (t === undefined) typeCache.set(id, (t = typeIdOf(byId, id)));
      return t;
    };
    for (const e of s.edges) {
      const a = tid(e.from);
      const ia = cyclesOf.get(a);
      if (!ia) continue;
      const b = tid(e.to);
      if (a === b) continue;
      const ib = cyclesOf.get(b);
      if (!ib) continue;
      for (const i of ia) if (ib.includes(i)) inner[i]!.push(e);
    }
  }
  shown.forEach((cyc, i) => {
    const refs = inner[i]!
      .map((e) => ({ e, ref: { edgeId: e.id, file: e.evidence.file, line: e.evidence.line } }))
      .sort((x, y) => byRef(x.ref, y.ref));
    let confidence: Confidence = 'confirmed';
    for (const { e } of refs) confidence = worst(confidence, e.confidence);
    const names = cyc.map((id) => displayName(byId, id));
    out.push({
      id: `cycle:${cyc.join('|')}`, kind: 'cycle', title: names.join(' ↻ '), fromName: names[0] ?? '', verb: '↻',
      toName: names[1] ?? '', fromId: cyc[0]!, toId: cyc[1] ?? cyc[0]!, subtitle: 'Ciclo', confidence,
      refs: refs.slice(0, 1).map((x) => x.ref), candidates: [], cycle: [...cyc],
    });
  });

  return out.sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || b.refs.length - a.refs.length
    || (a.refs[0] && b.refs[0] ? byRef(a.refs[0], b.refs[0]) : 0)
    || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
}

const CONF_WORD: Record<Confidence, string> = { confirmed: 'confirmada', probable: 'probable', ambiguous: 'ambigua' };

/** `A`, `A y B`, `A, B y C`. */
export function joinList(xs: readonly string[]): string {
  if (xs.length <= 1) return xs[0] ?? '';
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`;
}

/**
 * Qué significa la certeza de la flecha. Las reglas de capas son de VibeChecker: el índice de
 * Xcode solo confirma a qué tipo apunta un nombre, nunca revisa capas.
 */
export function certaintyText(c: Confidence, candidates: readonly string[] = []): { word: string; long: string; short: string } {
  const word = CONF_WORD[c];
  if (c === 'confirmed') {
    return { word, long: 'Confirmada con el índice de Xcode.', short: 'Regla de VibeChecker. Flecha confirmada con el índice de Xcode.' };
  }
  if (c === 'probable') {
    return {
      word,
      long: 'Se resolvió por nombre: coincide con un solo tipo del proyecto. El índice que Xcode genera al compilar confirmaría la referencia. La regla de capas siempre la revisa VibeChecker.',
      short: 'Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada.',
    };
  }
  const which = candidates.length > 0 ? `${candidates.length} tipos: ${joinList(candidates)}` : 'varios tipos';
  return {
    word,
    long: `El nombre coincide con ${which}. El índice de Xcode diría cuál es.`,
    short: `Regla de VibeChecker. La flecha es ambigua: el nombre coincide con ${candidates.length > 0 ? `${candidates.length} tipos` : 'varios tipos'}; el índice de Xcode diría cuál es.`,
  };
}

/** Carpeta (grupo) más cercana de un nodo: `Sources/Basic/Data`. */
function folderOf(s: ProjectSnapshot, id: NodeId): string | undefined {
  const byId = nodesById(s);
  let cur = byId.get(id);
  const seen = new Set<NodeId>();
  while (cur && cur.kind !== 'group' && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = cur.parent === null ? undefined : byId.get(cur.parent);
  }
  return cur?.id.startsWith('group:') ? cur.id.slice('group:'.length) : undefined;
}

/** La regla que se rompe (caja «Regla» de la vista aislada). */
export function ruleText(s: ProjectSnapshot, o: Observation): string {
  if (o.kind === 'cycle') return 'Estos tipos se usan entre sí; ninguno se puede probar ni cambiar por separado.';
  const head = `${o.fromLayer} no puede depender de ${o.toLayer}.`;
  const layers = [o.fromLayer, o.toLayer].map((n) => s.config.layers.find((l) => l.name === n));
  if (layers.every((l) => l?.confirmed)) return `${head} Capas definidas en .vibechecker.json.`;
  const folders = [folderOf(s, o.fromId), folderOf(s, o.toId)].filter((f): f is string => f !== undefined);
  return folders.length > 0 ? `${head} Capas adivinadas por carpeta: ${joinList(folders)}.` : `${head} Capas adivinadas por carpeta.`;
}
