// Capa exacta (índice del compilador) sobre la capa rápida, con frescura por archivo (spec §5.2).
import type { ExactFacts, ExactOccurrence, ExactStatus, ExactSymbol } from '../lang/analyzer.js';
import type { EdgeKind, Graph, GraphEdge, GraphNode, NodeId } from '../model/graph.js';
import { edgeId, nodeId } from '../model/ids.js';

/** Cada cuántos elementos se cede el bucle de eventos (nunca bloquear > 50 ms). */
const BATCH = 2000;
const tick = () => new Promise<void>((r) => setImmediate(r));

const TYPE_KINDS = new Set(['class', 'struct', 'enum', 'protocol', 'union']);
const FUNCTION_KINDS = new Set(['function', 'instanceMethod', 'classMethod', 'staticMethod', 'conversionFunction']);
const PROPERTY_KINDS = new Set(['instanceProperty', 'classProperty', 'staticProperty', 'variable', 'field']);

type Sym = ExactSymbol & { parentUsr?: string };

const baseName = (name: string): string => {
  const i = name.indexOf('(');
  return i < 0 ? name : name.slice(0, i);
};

/**
 * Fusiona los hechos del índice sobre el grafo rápido. No muta `fast`: devuelve un grafo nuevo
 * (los nodos se comparten). Un archivo es fresco si su unidad es al menos tan reciente como su mtime.
 * - Aristas cuya evidencia está en un archivo fresco: se reemplazan por las del índice (`confirmed`).
 * - Aristas cuya evidencia está en un archivo no fresco: se conservan con `awaitingConfirmation`,
 *   y los hechos del índice de ese archivo se ignoran.
 */
export async function mergeExact(
  fast: Graph,
  exact: ExactFacts,
  mtimes: Map<string, number>,
): Promise<{ graph: Graph; status: ExactStatus }> {
  // ---- frescura por archivo
  const files = new Set<string>();
  const byFile = new Map<string, GraphNode[]>();
  const byLine = new Map<string, GraphNode[]>(); // `${file}\0${nameLine}`
  for (const n of fast.nodes.values()) {
    if (n.kind === 'group' || n.file === undefined) continue;
    files.add(n.file);
    if (n.range === undefined) continue;
    push(byFile, n.file, n);
    if (n.nameLine !== undefined) push(byLine, `${n.file}\0${n.nameLine}`, n);
  }
  const fresh = new Set<string>();
  for (const f of files) {
    const unit = exact.unitDates.get(f);
    const mtime = mtimes.get(f);
    if (unit !== undefined && mtime !== undefined && unit >= mtime) fresh.add(f);
  }

  // ---- utilidades sobre el grafo rápido
  const node = (id: NodeId | undefined): GraphNode | undefined => (id === undefined ? undefined : fast.nodes.get(id));
  const depthMemo = new Map<NodeId, number>();
  const depth = (id: NodeId): number => {
    let d = depthMemo.get(id);
    if (d === undefined) {
      const p = fast.nodes.get(id)?.parent ?? null;
      d = p === null ? 0 : depth(p) + 1;
      depthMemo.set(id, d);
    }
    return d;
  };
  const ownerType = (id: NodeId): NodeId | undefined => {
    for (let p = node(id)?.parent ?? null; p !== null; p = node(p)?.parent ?? null) {
      if (node(p)?.kind === 'type') return p;
    }
    return undefined;
  };
  const selfOrAncestor = (target: NodeId, from: NodeId): boolean => {
    for (let p: NodeId | null = from; p !== null; p = node(p)?.parent ?? null) if (p === target) return true;
    return false;
  };

  // ---- símbolos -> nodos
  const syms = new Map<string, Sym>();
  for (const s of exact.symbols) if (!syms.has(s.usr)) syms.set(s.usr, s);

  /** Nombre calificado como lo arma la capa rápida (`Tipo.miembro`); las extensiones cortan la cadena. */
  const qualifiedOf = (s: Sym): string => {
    const parts = [s.name];
    const seen = new Set([s.usr]);
    for (let p = s.parentUsr === undefined ? undefined : syms.get(s.parentUsr); p !== undefined; p = p.parentUsr === undefined ? undefined : syms.get(p.parentUsr)) {
      if (seen.has(p.usr)) break;
      seen.add(p.usr);
      parts.unshift(p.name);
      if (p.kind === 'extension') break;
    }
    return parts.join('.');
  };

  /**
   * Nodo rápido de un símbolo: mismo archivo y `nameLine == line` con tipo compatible y mismo nombre;
   * si no hay (archivo editado después de indexar), el nodo con el mismo nombre calificado.
   */
  const match = (s: Sym, ok: (n: GraphNode) => boolean): NodeId | undefined => {
    const onLine = (byLine.get(`${s.file}\0${s.line}`) ?? []).filter(ok);
    const exactName = onLine.find((n) => n.name === s.name);
    if (exactName) return exactName.id;
    const sameBase = onLine.filter((n) => baseName(n.name) === baseName(s.name));
    if (sameBase.length === 1) return sameBase[0]!.id;
    const byQualified = fast.nodes.get(nodeId(s.file, qualifiedOf(s)));
    return byQualified && ok(byQualified) ? byQualified.id : undefined;
  };

  const typeNode = new Map<string, NodeId>(); // usr de tipo -> nodo
  const fnNode = new Map<string, NodeId>(); // usr de función -> nodo
  const initType = new Map<string, NodeId>(); // usr de init -> nodo del tipo que crea
  let i = 0;
  for (const s of syms.values()) {
    if (++i % BATCH === 0) await tick();
    if (!TYPE_KINDS.has(s.kind)) continue;
    const id = match(s, (n) => n.kind === 'type' && n.symbolKind !== 'extension');
    if (id !== undefined) typeNode.set(s.usr, id);
  }
  for (const s of syms.values()) {
    if (++i % BATCH === 0) await tick();
    if (s.kind === 'constructor') {
      const explicit = match(s, (n) => n.kind === 'function' && n.symbolKind === 'initializer');
      const t = (explicit === undefined ? undefined : ownerType(explicit))
        ?? (s.parentUsr === undefined ? undefined : typeNode.get(s.parentUsr));
      if (t !== undefined) initType.set(s.usr, t);
    } else if (FUNCTION_KINDS.has(s.kind)) {
      // Accesores (`getter:x`) no tienen paréntesis o cuelgan de una propiedad: no son funciones del mapa.
      const parent = s.parentUsr === undefined ? undefined : syms.get(s.parentUsr);
      if (!s.name.includes('(') || (parent !== undefined && PROPERTY_KINDS.has(parent.kind))) continue;
      const id = match(s, (n) => n.kind === 'function' && n.symbolKind === 'function');
      if (id !== undefined) fnNode.set(s.usr, id);
    }
  }

  // ---- pre-pasada: extensiones -> tipo extendido, y supertipos (para reconocer super.init)
  const extType = new Map<string, NodeId>();
  const supers = new Map<NodeId, Set<NodeId>>();
  const baseOfs: ExactOccurrence[] = [];
  for (const o of exact.occurrences) {
    if (++i % BATCH === 0) await tick();
    if (o.relatedUsr === undefined) continue;
    if (o.roles.includes('extendedBy')) {
      const t = typeNode.get(o.usr);
      if (t !== undefined) extType.set(o.relatedUsr, t);
    } else if (o.roles.includes('baseOf')) {
      baseOfs.push(o);
    }
  }
  const subtypeOf = (o: ExactOccurrence): NodeId | undefined =>
    o.relatedUsr === undefined ? undefined : (typeNode.get(o.relatedUsr) ?? extType.get(o.relatedUsr));
  for (const o of baseOfs) {
    const sub = subtypeOf(o);
    const base = typeNode.get(o.usr);
    if (sub === undefined || base === undefined) continue;
    let s = supers.get(sub);
    if (!s) supers.set(sub, (s = new Set()));
    s.add(base);
  }

  // ---- origen: nodo más interno del archivo cuyo rango contiene la línea
  const originAt = (file: string, line: number, containerUsr: string | undefined): NodeId | undefined => {
    let best: GraphNode[] = [];
    let bestSpan = Infinity;
    for (const n of byFile.get(file) ?? []) {
      const r = n.range!;
      if (r.startLine > line || line > r.endLine) continue;
      const span = r.endLine - r.startLine;
      if (span < bestSpan) { bestSpan = span; best = [n]; } else if (span === bestSpan) best.push(n);
    }
    if (best.length <= 1) return best[0]?.id;
    const maxDepth = Math.max(...best.map((n) => depth(n.id)));
    const deepest = best.filter((n) => depth(n.id) === maxDepth);
    if (deepest.length === 1) return deepest[0]!.id;
    // Empate (declaraciones en una sola línea): desempata el contenedor del índice si es uno de ellos.
    const container = containerUsr === undefined ? undefined : (fnNode.get(containerUsr) ?? typeNode.get(containerUsr));
    return deepest.find((n) => n.id === container)?.id ?? deepest.sort((a, b) => a.id.localeCompare(b.id))[0]!.id;
  };

  // ---- aristas exactas desde archivos frescos
  const exactEdges = new Map<string, GraphEdge>();
  const add = (from: NodeId, to: NodeId, kind: EdgeKind, o: ExactOccurrence): void => {
    if (selfOrAncestor(to, from)) return;
    const id = edgeId(from, to, kind);
    if (exactEdges.has(id)) return; // la primera evidencia gana
    exactEdges.set(id, { id, from, to, kind, confidence: 'confirmed', evidence: { file: o.file, line: o.line } });
  };

  for (const o of exact.occurrences) {
    if (++i % BATCH === 0) await tick();
    if (!fresh.has(o.file)) continue;
    const roles = o.roles;
    if (roles.includes('definition') || roles.includes('declaration') || roles.includes('implicit')) continue;
    if (roles.includes('extendedBy')) continue;
    if (roles.includes('baseOf')) {
      const sub = subtypeOf(o);
      const base = typeNode.get(o.usr);
      if (sub !== undefined && base !== undefined) {
        add(sub, base, node(base)?.symbolKind === 'protocol' ? 'implements' : 'inherits', o);
      }
      continue;
    }
    if (roles.includes('call')) {
      const created = initType.get(o.usr) ?? typeNode.get(o.usr);
      const called = fnNode.get(o.usr);
      if (created === undefined && called === undefined) continue;
      const from = originAt(o.file, o.line, o.containerUsr);
      if (from === undefined) continue;
      if (called !== undefined) { add(from, called, 'calls', o); continue; }
      // super.init() desde un init de un subtipo no crea una instancia del supertipo.
      const own = ownerType(from);
      if (node(from)?.symbolKind === 'initializer' && own !== undefined && supers.get(own)?.has(created!)) continue;
      add(from, created!, 'creates', o);
      continue;
    }
    if (roles.includes('reference')) {
      const t = typeNode.get(o.usr);
      if (t === undefined) continue;
      const from = originAt(o.file, o.line, o.containerUsr);
      if (from !== undefined) add(from, t, 'uses', o);
    }
  }
  // creates subsume a uses en el mismo (from, to)
  for (const [id, e] of exactEdges) {
    if (e.kind === 'uses' && exactEdges.has(edgeId(e.from, e.to, 'creates'))) exactEdges.delete(id);
  }

  // ---- grafo resultante
  const edges = new Map<string, GraphEdge>();
  for (const [id, e] of fast.edges) {
    if (fresh.has(e.evidence.file)) continue; // el índice manda en archivos frescos
    edges.set(id, { ...e, awaitingConfirmation: true });
  }
  for (const [id, e] of exactEdges) edges.set(id, e);

  return {
    graph: { nodes: new Map(fast.nodes), edges },
    status: { available: true, indexedFiles: fresh.size, staleFiles: files.size - fresh.size },
  };
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
}
