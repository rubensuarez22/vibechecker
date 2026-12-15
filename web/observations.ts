// Panel de Observaciones (puro, sin DOM): lo que hay que revisar, dicho con una frase.
// Violaciones de capa agrupadas por pareja de tipos, las de llamadas sin resolver y los ciclos.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { Confidence, GraphEdge, NodeId, Origin } from '../src/model/graph.js';
import { unresolvedCallKey } from '../src/core/rules.js';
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
  const edges = new Map(s.edges.map((e) => [e.id, e]));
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
      refs: g.edges.map((e) => ({ edgeId: e.id, file: e.evidence.file, line: e.evidence.line })).sort(byRef),
      candidates,
    });
  }

  // Violaciones de llamadas sin resolver (sin arista).
  const unresolvedByKey = new Map(s.unresolved.map((u) => [unresolvedCallKey(u), u]));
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

  // Ciclos: evidencia de la primera arista entre dos tipos del ciclo.
  for (const cyc of s.cycles) {
    if (!cyc.every(passes)) continue;
    const members = new Set(cyc);
    const inner = s.edges
      .filter((e) => {
        const a = typeIdOf(byId, e.from);
        const b = typeIdOf(byId, e.to);
        return a !== b && members.has(a) && members.has(b);
      })
      .map((e) => ({ e, ref: { edgeId: e.id, file: e.evidence.file, line: e.evidence.line } }))
      .sort((x, y) => byRef(x.ref, y.ref));
    let confidence: Confidence = 'confirmed';
    for (const { e } of inner) confidence = worst(confidence, e.confidence);
    const names = cyc.map((id) => displayName(byId, id));
    out.push({
      id: `cycle:${cyc.join('|')}`, kind: 'cycle', title: names.join(' ↻ '), fromName: names[0] ?? '', verb: '↻',
      toName: names[1] ?? '', fromId: cyc[0]!, toId: cyc[1] ?? cyc[0]!, subtitle: 'Ciclo', confidence,
      refs: inner.slice(0, 1).map((x) => x.ref), candidates: [], cycle: [...cyc],
    });
  }

  return out.sort((a, b) =>
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
    || b.refs.length - a.refs.length
    || (a.refs[0] && b.refs[0] ? byRef(a.refs[0], b.refs[0]) : 0)
    || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));
}
