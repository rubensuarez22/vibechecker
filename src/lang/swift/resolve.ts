import type { FileFacts, RawDecl, RawRef, ResolveContext } from '../analyzer.js';
import type {
  EdgeKind, GraphEdge, GraphNode, NodeId, Origin, SourceRange, SymbolKind,
} from '../../model/graph.js';
import { edgeId, groupId, nodeId } from '../../model/ids.js';
import { TRAILING_LABEL } from './references.js';

interface TypeInfo { id: NodeId; qualified: string; symbolKind: SymbolKind }
interface Fn { id: NodeId; labels: string[] }

/** `execute(items:)` -> { base: 'execute', labels: ['items'] }. */
function splitSig(sig: string): { base: string; labels: string[] } {
  const i = sig.indexOf('(');
  if (i < 0) return { base: sig, labels: [] };
  return { base: sig.slice(0, i), labels: sig.slice(i + 1, sig.lastIndexOf(')')).split(':').filter((l) => l !== '') };
}

const labelsMatch = (ref: readonly string[], fn: readonly string[]): boolean =>
  ref.length === fn.length && ref.every((l, i) => l === TRAILING_LABEL || l === fn[i]);

const inside = (r: SourceRange, ranges: readonly SourceRange[]): boolean =>
  ranges.some((d) => d.startLine <= r.startLine && r.endLine <= d.endLine);

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
}

const ORIGIN_TIE_ORDER: Origin[] = ['test', 'debug', 'other-target'];

/**
 * Hechos de todos los archivos -> nodos (grupos, tipos, funciones, propiedades) y aristas
 * con confianza. Solo se enlazan símbolos del proyecto; lo externo se ignora.
 */
export function resolve(
  all: ReadonlyMap<string, FileFacts>,
  ctx: ResolveContext,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const files = [...all.keys()].sort();
  const nodes = new Map<NodeId, GraphNode>();

  // ---- grupos (perezosos: solo los que tienen algún nodo debajo)
  interface FileInfo { file: string; facts: FileFacts; root: string; groups: string[]; layer: string | null; layerGuessed: boolean; origin: Origin }
  const info = new Map<string, FileInfo>();
  for (const f of files) {
    const facts = all.get(f)!;
    if (facts.skipped) continue;
    const p = ctx.place(f);
    info.set(f, { file: f, facts, root: ctx.sourceRootOf(f).replace(/^\/+|\/+$/g, ''), groups: p.groups, layer: p.layer, layerGuessed: p.layerGuessed, origin: ctx.originOf(f) });
  }

  const leafGroup = (fi: FileInfo): NodeId | null => {
    let parent: NodeId | null = null;
    const ensure = (path: string, name: string): void => {
      const id = groupId(path);
      if (!nodes.has(id)) nodes.set(id, { id, kind: 'group', name, parent, origin: 'production' });
      parent = id;
    };
    if (fi.root) ensure(fi.root, fi.root.slice(fi.root.lastIndexOf('/') + 1));
    let path = fi.root;
    for (const g of fi.groups) {
      path = path ? `${path}/${g}` : g;
      ensure(path, g);
    }
    return parent;
  };

  const mkNode = (fi: FileInfo, d: RawDecl, parent: NodeId | null): GraphNode => {
    const n: GraphNode = {
      id: nodeId(fi.file, d.qualified),
      kind: d.kind,
      name: d.name,
      parent,
      symbolKind: d.symbolKind,
      file: fi.file,
      range: d.range,
      nameLine: d.nameLine,
      origin: inside(d.range, fi.facts.debugRanges) ? 'debug' : fi.origin,
    };
    if (fi.layer !== null) { n.layer = fi.layer; n.layerGuessed = fi.layerGuessed; }
    if (fi.facts.parseError) n.parseError = true;
    return n;
  };

  // ---- pasada 1: tipos (no extensiones) e índices por nombre
  const typesByName = new Map<string, TypeInfo[]>();
  const typesByQualified = new Map<string, TypeInfo[]>();
  const inherits = new Map<NodeId, string[]>(); // nombres de supertipos (tipo + sus extensiones)
  const typeDecls: [string, RawDecl][] = [];
  for (const [f, fi] of info) {
    for (const d of fi.facts.decls) {
      if (d.kind !== 'type' || d.symbolKind === 'extension') continue;
      const id = nodeId(f, d.qualified);
      if (!nodes.has(id)) {
        nodes.set(id, mkNode(fi, d, null));
        typeDecls.push([f, d]);
        const t = { id, qualified: d.qualified, symbolKind: d.symbolKind };
        push(typesByName, d.name, t);
        push(typesByQualified, d.qualified, t);
      }
      for (const name of d.inherits) push(inherits, id, name);
    }
  }

  /**
   * Tipos del proyecto con ese nombre. Sin punto: por nombre simple. Con punto (`A.B`): solo los
   * cuyo nombre completo es `A.B` o termina en `.A.B`; `UIButton.Configuration` o `Foundation.Data`
   * no caen en un `Configuration`/`Data` del proyecto.
   */
  const typesNamed = (name: string): TypeInfo[] => {
    const dot = name.lastIndexOf('.');
    if (dot < 0) return typesByName.get(name) ?? [];
    return (typesByName.get(name.slice(dot + 1)) ?? []).filter((t) => t.qualified === name || t.qualified.endsWith(`.${name}`));
  };

  const isType = (id: NodeId): boolean => nodes.get(id)?.kind === 'type';
  /** Nodo del tipo extendido: el del mismo archivo, o el único del proyecto con ese nombre. */
  const extended = (f: string, q: string): NodeId | null => {
    const local = nodeId(f, q);
    if (isType(local)) return local;
    const byQ = typesByQualified.get(q);
    if (byQ) return byQ.length === 1 ? byQ[0]!.id : null;
    const byName = typesNamed(q);
    return byName.length === 1 ? byName[0]!.id : null;
  };
  /** Dueño de un miembro: el nodo del tipo si se conoce; si no, `ext:<tipo extendido>`. */
  const ownerKey = (f: string, parentQ: string | null): string | null =>
    parentQ === null ? null : (extended(f, parentQ) ?? `ext:${parentQ}`);

  /** Cadena de ancestros (sin el propio nodo), protegida contra ciclos. */
  const ancestors = (id: NodeId): NodeId[] => {
    const out: NodeId[] = [];
    const seen = new Set<NodeId>([id]);
    for (let p = nodes.get(id)?.parent ?? null; p !== null && !seen.has(p); p = nodes.get(p)?.parent ?? null) {
      seen.add(p);
      out.push(p);
    }
    return out;
  };

  // ---- pasada 2: padres de los tipos, extensiones y miembros
  for (const [f, d] of typeDecls) {
    const fi = info.get(f)!;
    const id = nodeId(f, d.qualified);
    let owner = d.parentQualified === null ? null : extended(f, d.parentQualified);
    // Extensiones anidadas mutuas (`extension B { struct A }` + `extension A { struct B }`):
    // un padre que ya desciende del nodo crearía un ciclo; entonces cuelga del grupo.
    if (owner !== null && (owner === id || ancestors(owner).includes(id))) owner = null;
    nodes.get(id)!.parent = owner ?? leafGroup(fi);
  }

  const ownerOf = new Map<NodeId, string | null>();
  const memberIndex = new Map<string, Fn[]>(); // `${ownerKey}\0${base}`
  const methodsByBase = new Map<string, Fn[]>();
  const freeFns = new Map<string, Fn[]>();
  const extFrom = new Map<string, NodeId>(); // `${file}\0${qualified}` de una extensión -> tipo extendido
  for (const [f, fi] of info) {
    for (const d of fi.facts.decls) {
      if (d.kind === 'type') {
        if (d.symbolKind !== 'extension') { ownerOf.set(nodeId(f, d.qualified), nodeId(f, d.qualified)); continue; }
        const target = extended(f, d.qualified);
        if (target === null) continue;
        extFrom.set(`${f}\0${d.qualified}`, target);
        for (const name of d.inherits) push(inherits, target, name);
        continue;
      }
      const id = nodeId(f, d.qualified);
      if (nodes.has(id)) continue; // sobrecarga con el mismo id: un solo nodo
      const owner = ownerKey(f, d.parentQualified);
      const parent = owner !== null && !owner.startsWith('ext:') ? owner : leafGroup(fi);
      nodes.set(id, mkNode(fi, d, parent));
      ownerOf.set(id, owner);
      if (d.symbolKind !== 'function') continue;
      const { base, labels } = splitSig(d.name);
      const fn = { id, labels };
      if (owner === null) push(freeFns, base, fn);
      else { push(memberIndex, `${owner}\0${base}`, fn); push(methodsByBase, base, fn); }
    }
  }

  // ---- aristas
  const edges = new Map<string, GraphEdge>();
  const add = (from: NodeId, targets: NodeId[], kind: EdgeKind, file: string, line: number): void => {
    const uniq = [...new Set(targets)].sort();
    if (uniq.length === 0) return;
    const to = uniq[0]!;
    const id = edgeId(from, to, kind);
    const ambiguous = uniq.length > 1;
    const prev = edges.get(id);
    if (prev) {
      // mismo id: si alguna es ambigua, se unen los candidatos; la primera evidencia se queda
      if (prev.confidence !== 'ambiguous' && !ambiguous) return;
      const merged = [...new Set([...(prev.candidates ?? [prev.to]), ...uniq])].sort();
      if (merged.length > 1) { prev.confidence = 'ambiguous'; prev.candidates = merged; }
      return;
    }
    edges.set(id, {
      id, from, to, kind,
      confidence: ambiguous ? 'ambiguous' : 'probable',
      ...(ambiguous ? { candidates: uniq } : {}),
      evidence: { file, line },
    });
  };

  const selfOrAncestor = (target: NodeId, from: NodeId): boolean => {
    return from === target || ancestors(from).includes(target);
  };

  const supers = new Map<NodeId, NodeId[]>();
  const supersOf = (t: NodeId): NodeId[] => {
    let s = supers.get(t);
    if (!s) {
      s = (inherits.get(t) ?? []).flatMap((name) => typesNamed(name).map((x) => x.id));
      supers.set(t, s);
    }
    return s;
  };
  const matching = (key: string, labels: readonly string[]): NodeId[] =>
    (memberIndex.get(key) ?? []).filter((fn) => labelsMatch(labels, fn.labels)).map((fn) => fn.id);
  /** Miembro `base(labels)` del tipo o, si no lo tiene, del primer supertipo del proyecto que lo tenga. */
  const memberOf = (owner: string, base: string, labels: readonly string[]): NodeId[] => {
    if (owner.startsWith('ext:')) return matching(`${owner}\0${base}`, labels);
    const seen = new Set<NodeId>([owner]);
    for (let queue = [owner]; queue.length > 0;) {
      const next: NodeId[] = [];
      for (const t of queue) {
        const hit = matching(`${t}\0${base}`, labels);
        if (hit.length > 0) return hit;
        for (const s of supersOf(t)) if (!seen.has(s)) { seen.add(s); next.push(s); }
      }
      queue = next;
    }
    return [];
  };

  const resolveRef = (from: NodeId, r: RawRef, file: string): void => {
    if (r.kind === 'type' || r.kind === 'construct') {
      const ids = typesNamed(r.name).map((t) => t.id);
      if (ids.some((t) => selfOrAncestor(t, from))) return;
      add(from, ids, r.kind === 'type' ? 'uses' : 'creates', file, r.line);
      return;
    }
    const labels = r.labels ?? [];
    let cands: NodeId[];
    if (r.kind === 'member-call') {
      if (r.receiver === undefined) {
        cands = (methodsByBase.get(r.name) ?? []).filter((fn) => labelsMatch(labels, fn.labels)).map((fn) => fn.id);
      } else {
        cands = typesNamed(r.receiver).flatMap((t) => memberOf(t.id, r.name, labels));
        if (cands.length === 0) cands = memberOf(`ext:${r.receiver}`, r.name, labels);
      }
    } else {
      // llamada libre: método del propio tipo; si no hay, función global única
      const owner = ownerOf.get(from) ?? null;
      const own = owner === null ? [] : memberOf(owner, r.name, labels);
      if (own.length > 0) cands = own;
      else {
        const free = (freeFns.get(r.name) ?? []).filter((fn) => labelsMatch(labels, fn.labels)).map((fn) => fn.id);
        cands = free.length === 1 ? free : [];
      }
    }
    add(from, cands.filter((c) => c !== from), 'calls', file, r.line);
  };

  for (const [f, fi] of info) {
    // herencia y conformances declaradas en este archivo (tipos y extensiones)
    for (const d of fi.facts.decls) {
      if (d.kind !== 'type' || d.inherits.length === 0) continue;
      const from = d.symbolKind === 'extension' ? extFrom.get(`${f}\0${d.qualified}`) : nodeId(f, d.qualified);
      if (from === undefined) continue;
      for (const name of d.inherits) {
        const ids = typesNamed(name).map((t) => t.id).filter((t) => t !== from).sort();
        if (ids.length === 0) continue;
        const kind: EdgeKind = nodes.get(ids[0]!)!.symbolKind === 'protocol' ? 'implements' : 'inherits';
        add(from, ids, kind, f, d.nameLine);
      }
    }
    for (const r of fi.facts.refs) {
      const own = nodeId(f, r.fromQualified);
      const from = nodes.has(own) ? own : extFrom.get(`${f}\0${r.fromQualified}`);
      if (from !== undefined) resolveRef(from, r, f);
    }
  }

  // creates subsume a uses en el mismo (from, to)
  for (const [id, e] of edges) {
    if (e.kind === 'uses' && edges.has(edgeId(e.from, e.to, 'creates'))) edges.delete(id);
  }

  // ---- origen de los grupos: production si algún descendiente lo es; si no, el más común
  const counts = new Map<NodeId, Map<Origin, number>>();
  for (const n of nodes.values()) {
    if (n.kind === 'group') continue;
    for (const p of ancestors(n.id)) {
      if (nodes.get(p)?.kind !== 'group') continue;
      let c = counts.get(p);
      if (!c) { c = new Map(); counts.set(p, c); }
      c.set(n.origin, (c.get(n.origin) ?? 0) + 1);
    }
  }
  for (const [g, c] of counts) {
    let origin: Origin = 'production';
    if (!c.has('production')) {
      let best = -1;
      for (const o of ORIGIN_TIE_ORDER) if ((c.get(o) ?? 0) > best) { best = c.get(o) ?? 0; origin = o; }
    }
    nodes.get(g)!.origin = origin;
  }

  // cada padre aparece antes que sus hijos: orden estable por profundidad
  const depth = new Map<NodeId, number>();
  const depthOf = (id: NodeId): number => {
    const chain: NodeId[] = [];
    let d = 0;
    const seen = new Set<NodeId>();
    for (let p: NodeId | null = id; p !== null && !seen.has(p); p = nodes.get(p)?.parent ?? null) {
      const known = depth.get(p);
      if (known !== undefined) { d = known + 1; break; }
      seen.add(p);
      chain.push(p);
    }
    for (let i = chain.length - 1; i >= 0; i--) depth.set(chain[i]!, d++);
    return depth.get(id)!;
  };
  const ordered = [...nodes.values()].map((n, i) => ({ n, i, d: depthOf(n.id) }));
  ordered.sort((a, b) => a.d - b.d || a.i - b.i);
  return { nodes: ordered.map((x) => x.n), edges: [...edges.values()] };
}
