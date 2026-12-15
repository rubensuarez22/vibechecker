// Capa exacta (índice del compilador) sobre la capa rápida, con frescura por archivo (spec §5.2).
import type { ExactFacts, ExactOccurrence, ExactStatus, ExactSymbol } from '../lang/analyzer.js';
import type { EdgeKind, Graph, GraphEdge, GraphNode, NodeId } from '../model/graph.js';
import { edgeId, nodeId } from '../model/ids.js';
import { absorbEvidence, allEvidence, byEvidence } from '../model/evidence.js';

/** Cada cuántos elementos se cede el bucle de eventos (nunca bloquear > 50 ms). */
const BATCH = 2000;
const tick = () => new Promise<void>((r) => setImmediate(r));

const TYPE_KINDS = new Set(['class', 'struct', 'enum', 'protocol', 'union']);
const FUNCTION_KINDS = new Set(['function', 'instanceMethod', 'classMethod', 'staticMethod', 'conversionFunction']);
const STATIC_METHOD_KINDS = new Set(['staticMethod', 'classMethod']);
const STATIC_PROPERTY_KINDS = new Set(['staticProperty', 'classProperty']);
/** Aristas que son referencias a un tipo (la excepción del tipo movido solo vale para estas). */
const TYPE_REF_KINDS = new Set<EdgeKind>(['uses', 'creates', 'inherits', 'implements']);
const PROPERTY_KINDS = new Set(['instanceProperty', 'classProperty', 'staticProperty', 'variable', 'field']);

type Sym = ExactSymbol & { parentUsr?: string };

const baseName = (name: string): string => {
  const i = name.indexOf('(');
  return i < 0 ? name : name.slice(0, i);
};

export type MergeResult = { graph: Graph; status: ExactStatus };

/** Resultado de `ExactIndexer.load` aplicado al grafo: si no hay índice, el grafo rápido sigue tal cual. */
export async function applyExact(
  fast: Graph,
  loaded: ExactFacts | { unavailable: string },
  mtimes: Map<string, number>,
): Promise<MergeResult> {
  if ('unavailable' in loaded) {
    return { graph: fast, status: { available: false, reason: loaded.unavailable, indexedFiles: 0, staleFiles: 0 } };
  }
  return mergeExact(fast, loaded, mtimes);
}

/**
 * Fusiona los hechos del índice sobre el grafo rápido. No muta `fast`: devuelve un grafo nuevo
 * (los nodos se comparten).
 *
 * Un archivo es fresco (R19) si su unidad es al menos tan reciente como su mtime, cada definición
 * explícita del índice en ese archivo cae en un nodo rápido con el mismo nombre en esa misma línea
 * y ninguno de sus nodos tiene `parseError`.
 * - Aristas cuya evidencia está en un archivo fresco: se reemplazan por las del índice (`confirmed`).
 * - Aristas cuya evidencia está en un archivo no fresco: se conservan con `awaitingConfirmation`,
 *   y los hechos del índice de ese archivo se ignoran.
 * - Los símbolos de archivos no frescos solo se asocian por nombre calificado, nunca por línea.
 * - Llamadas sin resolver (tope de candidatas): en un archivo fresco se descartan (el índice dice
 *   la verdad); en uno no fresco se conservan con `awaitingConfirmation`.
 * - Excepción (tipo movido de archivo): una arista rápida desde un archivo fresco hacia un destino
 *   que el índice no puede refutar (su archivo no es fresco o nunca se indexó, y ningún símbolo del
 *   índice lo asocia) se conserva con `awaitingConfirmation`, nunca confirmada, salvo que el índice
 *   haya resuelto algo desde ese origen en la línea de la evidencia. Solo para referencias simples
 *   a tipos (uses/creates/inherits/implements, sin candidatas): nunca llamadas ni ambiguas. También la llamada
 *   sin resolver en la línea de una ocurrencia de un símbolo del proyecto sin nodo.
 */
export async function mergeExact(
  fast: Graph,
  exact: ExactFacts,
  mtimes: Map<string, number>,
): Promise<MergeResult> {
  let i = 0;
  const step = async (): Promise<void> => {
    if (++i % BATCH === 0) await tick();
  };

  // ---- archivos del grafo y nodos por archivo/línea
  const files = new Set<string>(mtimes.keys());
  const byFile = new Map<string, GraphNode[]>();
  const byLine = new Map<string, GraphNode[]>(); // `${file}\0${nameLine}`
  const parseErrors = new Set<string>();
  for (const n of fast.nodes.values()) {
    if (n.kind === 'group' || n.file === undefined) continue;
    files.add(n.file);
    if (n.parseError) parseErrors.add(n.file);
    if (n.range === undefined) continue;
    push(byFile, n.file, n);
    if (n.nameLine !== undefined) push(byLine, `${n.file}\0${n.nameLine}`, n);
  }
  // Un archivo con solo `extension Foo: P {}` no tiene nodos, pero sí la evidencia de una arista.
  for (const e of fast.edges.values()) files.add(e.evidence.file);
  for (const u of fast.unresolved) files.add(u.evidence.file);

  const syms = new Map<string, Sym>();
  for (const s of exact.symbols) {
    await step();
    if (!syms.has(s.usr)) syms.set(s.usr, s);
  }
  const parentOf = (s: Sym): Sym | undefined => (s.parentUsr === undefined ? undefined : syms.get(s.parentUsr));
  const isAccessor = (s: Sym): boolean => {
    const p = parentOf(s);
    return !s.name.includes('(') || (p !== undefined && PROPERTY_KINDS.has(p.kind));
  };
  /** Definiciones que la capa rápida modela como nodo (tipos, funciones, inits explícitos, propiedades). */
  const modeled = (s: Sym, roles: string[]): boolean => {
    if (TYPE_KINDS.has(s.kind)) return true;
    if (s.kind === 'constructor') return true;
    if (FUNCTION_KINDS.has(s.kind)) return !roles.includes('accessorOf') && !isAccessor(s);
    if (PROPERTY_KINDS.has(s.kind)) return !s.name.includes('('); // subscript(_:) no es nodo
    return false;
  };

  // ---- pre-pasada: R19 (definiciones en su línea), extensiones y supertipos
  const mismatched = new Set<string>();
  const extNominal = new Map<string, string>(); // usr de extensión -> usr del tipo extendido
  const baseOfs: ExactOccurrence[] = [];
  for (const o of exact.occurrences) {
    await step();
    const r = o.roles;
    if (r.includes('definition') && !r.includes('implicit')) {
      if (!files.has(o.file) || mismatched.has(o.file)) continue;
      const s = syms.get(o.usr);
      if (s === undefined || !modeled(s, r)) continue;
      const here = byLine.get(`${o.file}\0${o.line}`) ?? [];
      if (!here.some((n) => baseName(n.name) === baseName(s.name))) mismatched.add(o.file);
    } else if (o.relatedUsr !== undefined && r.includes('extendedBy')) {
      extNominal.set(o.relatedUsr, o.usr);
    } else if (o.relatedUsr !== undefined && r.includes('baseOf')) {
      baseOfs.push(o);
    }
  }

  const fresh = new Set<string>();
  for (const f of files) {
    const unit = exact.unitDates.get(f);
    const mtime = mtimes.get(f);
    if (unit === undefined || mtime === undefined || unit < mtime) continue;
    if (mismatched.has(f) || parseErrors.has(f)) continue;
    fresh.add(f);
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
  /**
   * Nombre calificado como lo arma la capa rápida (`Outer.Inner.miembro`). Una extensión se
   * reemplaza por el nombre calificado del tipo que extiende.
   */
  const qualifiedOf = (s: Sym): string => {
    const parts = [s.name];
    const seen = new Set([s.usr]);
    for (let p = parentOf(s); p !== undefined && !seen.has(p.usr); p = parentOf(p)) {
      seen.add(p.usr);
      if (p.kind === 'extension') {
        const nominal = syms.get(extNominal.get(p.usr) ?? '');
        if (nominal === undefined || seen.has(nominal.usr)) { parts.unshift(p.name); break; }
        p = nominal;
        seen.add(p.usr);
      }
      parts.unshift(p.name);
    }
    return parts.join('.');
  };

  /**
   * Nodo rápido de un símbolo. En archivos frescos: misma línea (`nameLine == line`), tipo compatible
   * y mismo nombre. En archivos no frescos las líneas del índice ya no valen: solo el nombre calificado.
   */
  const match = (s: Sym, ok: (n: GraphNode) => boolean): NodeId | undefined => {
    if (fresh.has(s.file)) {
      const onLine = (byLine.get(`${s.file}\0${s.line}`) ?? []).filter(ok);
      const exactName = onLine.find((n) => n.name === s.name);
      if (exactName) return exactName.id;
      const sameBase = onLine.filter((n) => baseName(n.name) === baseName(s.name));
      if (sameBase.length === 1) return sameBase[0]!.id;
    }
    const byQualified = fast.nodes.get(nodeId(s.file, qualifiedOf(s)));
    return byQualified && ok(byQualified) ? byQualified.id : undefined;
  };

  const typeNode = new Map<string, NodeId>(); // usr de tipo -> nodo
  const fnNode = new Map<string, NodeId>(); // usr de función -> nodo
  const initType = new Map<string, NodeId>(); // usr de init -> nodo del tipo que crea
  for (const s of syms.values()) {
    await step();
    if (!TYPE_KINDS.has(s.kind)) continue;
    const id = match(s, (n) => n.kind === 'type' && n.symbolKind !== 'extension');
    if (id !== undefined) typeNode.set(s.usr, id);
  }
  for (const s of syms.values()) {
    await step();
    if (s.kind === 'constructor') {
      const declared = s.parentUsr === undefined ? undefined : typeNode.get(s.parentUsr);
      const explicit = match(s, (n) => n.kind === 'function' && n.symbolKind === 'initializer');
      const owner = explicit === undefined ? undefined : ownerType(explicit);
      // Si el init y su tipo dicen cosas distintas, no se confirma nada.
      if (owner !== undefined && declared !== undefined && owner !== declared) continue;
      const t = owner ?? declared;
      if (t !== undefined) initType.set(s.usr, t);
    } else if (FUNCTION_KINDS.has(s.kind)) {
      // Accesores (`getter:x`) no tienen paréntesis o cuelgan de una propiedad: no son funciones del mapa.
      if (isAccessor(s)) continue;
      const id = match(s, (n) => n.kind === 'function' && n.symbolKind === 'function');
      if (id !== undefined) fnNode.set(s.usr, id);
    }
  }

  const extType = new Map<string, NodeId>(); // usr de extensión -> nodo del tipo extendido
  for (const [ext, nominal] of extNominal) {
    const t = typeNode.get(nominal);
    if (t !== undefined) extType.set(ext, t);
  }
  const subtypeOf = (o: ExactOccurrence): NodeId | undefined =>
    o.relatedUsr === undefined ? undefined : (typeNode.get(o.relatedUsr) ?? extType.get(o.relatedUsr));
  const supers = new Map<NodeId, Set<NodeId>>();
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
    const prev = exactEdges.get(id);
    // la primera evidencia gana; los demás usos se guardan aparte
    if (prev) { (prev.moreEvidence ??= []).push({ file: o.file, line: o.line }); return; }
    exactEdges.set(id, { id, from, to, kind, confidence: 'confirmed', evidence: { file: o.file, line: o.line } });
  };

  // Ocurrencias de archivos frescos cuyo símbolo del proyecto no tiene nodo (p. ej. un tipo movido
  // de archivo después del build): la llamada sin resolver de esa misma línea sigue esperando.
  const pendingLine = new Set<string>(); // `${from}\0${file}\0${line}`
  const pending = (o: ExactOccurrence, from: NodeId | undefined, target: NodeId | undefined): void => {
    const s = syms.get(o.usr);
    if (s === undefined || from === undefined) return; // símbolo externo al proyecto
    if (target !== undefined) return;
    pendingLine.add(`${from}\0${o.file}\0${o.line}`);
  };
  const resolvedLine = new Set<string>(); // `${from}\0${file}\0${line}`
  const callable = (s: Sym | undefined): boolean =>
    s !== undefined && (TYPE_KINDS.has(s.kind) || s.kind === 'constructor' || (FUNCTION_KINDS.has(s.kind) && !isAccessor(s)));

  // Usos estáticos (`T.make()`, `T.shared`): el índice también registra una referencia a T en esa línea.
  // `${from}\0${T}\0${file}\0${line}` -> cuántos. Las llamadas de instancia (`r.load()`) no cuentan.
  const staticAt = new Map<string, number>(); // llamadas a métodos estáticos de T
  const staticPropAt = new Map<string, number>(); // referencias a propiedades estáticas de T
  const noteStatic = (o: ExactOccurrence, s: Sym | undefined): void => {
    if (s === undefined || s.parentUsr === undefined) return;
    const method = STATIC_METHOD_KINDS.has(s.kind) && o.roles.includes('call');
    const prop = STATIC_PROPERTY_KINDS.has(s.kind) && o.roles.includes('reference');
    if (!method && !prop) return;
    const t = typeNode.get(s.parentUsr) ?? extType.get(s.parentUsr);
    const from = t === undefined ? undefined : originAt(o.file, o.line, o.containerUsr);
    if (from === undefined) return;
    const k = `${from}\0${t}\0${o.file}\0${o.line}`;
    const m = method ? staticAt : staticPropAt;
    m.set(k, (m.get(k) ?? 0) + 1);
  };
  for (const o of exact.occurrences) {
    await step();
    if (!fresh.has(o.file)) continue;
    const roles = o.roles;
    if (roles.includes('definition') || roles.includes('declaration') || roles.includes('implicit')) continue;
    if (roles.includes('extendedBy')) continue;
    // El índice resolvió algo en esta línea: un símbolo externo, o uno del proyecto que modela una
    // flecha y tiene nodo. Entonces las flechas rápidas de este origen en esta línea quedan refutadas.
    const sym = syms.get(o.usr);
    if (sym === undefined || (callable(sym) && (typeNode.has(o.usr) || fnNode.has(o.usr) || initType.has(o.usr)))) {
      // En `extension A: P` no hay nodo que contenga la línea: el origen es el subtipo.
      const from = (roles.includes('baseOf') ? subtypeOf(o) : undefined) ?? originAt(o.file, o.line, o.containerUsr);
      if (from !== undefined) resolvedLine.add(`${from}\0${o.file}\0${o.line}`);
    }
    if (roles.includes('baseOf')) {
      const sub = subtypeOf(o);
      const base = typeNode.get(o.usr);
      if (TYPE_KINDS.has(syms.get(o.usr)?.kind ?? '')) pending(o, sub ?? originAt(o.file, o.line, o.containerUsr), base);
      if (sub !== undefined && base !== undefined) {
        add(sub, base, node(base)?.symbolKind === 'protocol' ? 'implements' : 'inherits', o);
      }
      continue;
    }
    noteStatic(o, sym);
    if (roles.includes('call')) {
      const called = fnNode.get(o.usr);
      const created = initType.get(o.usr) ?? typeNode.get(o.usr);
      if (called === undefined && created === undefined) {
        if (callable(syms.get(o.usr))) pending(o, originAt(o.file, o.line, o.containerUsr), undefined);
        continue;
      }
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
      if (TYPE_KINDS.has(syms.get(o.usr)?.kind ?? '')) pending(o, originAt(o.file, o.line, o.containerUsr), t);
      if (t === undefined) continue;
      const from = originAt(o.file, o.line, o.containerUsr);
      if (from !== undefined) add(from, t, 'uses', o);
    }
  }
  // Un uso por mención. El índice deja dos ocurrencias en la misma línea para `Foo()` (el tipo y la
  // llamada al init) y para `Foo.make()` / `Foo.shared.load()` (el tipo y el miembro estático): cada
  // evidencia de creates hacia T, o cada uso estático de T, descuenta una de uses hacia T desde el
  // mismo origen en su misma línea. creates subsume a uses en el mismo (from, to).
  const lineKey = (x: GraphEdge['evidence']): string => `${x.file}\0${x.line}`;
  // Llamadas a miembros de T por (origen, T, línea): con `T.shared.fetch()` la llamada ya lleva la
  // mención; con `let r = T.shared` o `T.shared.count` no hay otra arista y la referencia se queda.
  const memberCallsAt = new Map<string, number>();
  for (const e of exactEdges.values()) {
    await step();
    if (e.kind !== 'calls') continue;
    const t = ownerType(e.to);
    if (t === undefined) continue;
    for (const ev of allEvidence(e)) {
      const k = `${e.from}\0${t}\0${lineKey(ev)}`;
      memberCallsAt.set(k, (memberCallsAt.get(k) ?? 0) + 1);
    }
  }
  for (const [id, e] of exactEdges) {
    await step();
    if (e.kind !== 'uses') continue;
    const c = exactEdges.get(edgeId(e.from, e.to, 'creates'));
    const left = new Map<string, number>();
    if (c) for (const ev of allEvidence(c)) left.set(lineKey(ev), (left.get(lineKey(ev)) ?? 0) + 1);
    const lines = new Set(allEvidence(e).map(lineKey));
    for (const l of lines) {
      const k = `${e.from}\0${e.to}\0${l}`;
      const methods = staticAt.get(k) ?? 0;
      // una propiedad estática solo descuenta si una llamada (no estática) a un miembro de T lleva la mención
      const props = Math.min(staticPropAt.get(k) ?? 0, Math.max(0, (memberCallsAt.get(k) ?? 0) - methods));
      if (methods + props > 0) left.set(l, (left.get(l) ?? 0) + methods + props);
    }
    if (left.size === 0) continue;
    const all = allEvidence(e);
    const rest = all.filter((x) => {
      const n = left.get(lineKey(x)) ?? 0;
      if (n > 0) { left.set(lineKey(x), n - 1); return false; }
      return true;
    });
    if (c) {
      if (rest.length > 0) absorbEvidence(c, { ...e, evidence: rest[0]!, moreEvidence: rest.slice(1) });
      exactEdges.delete(id);
    } else if (rest.length === 0) {
      exactEdges.delete(id);
    } else if (rest.length < all.length) {
      e.evidence = rest[0]!;
      if (rest.length > 1) e.moreEvidence = rest.slice(1); else delete e.moreEvidence;
    }
  }
  for (const e of exactEdges.values()) {
    await step();
    e.moreEvidence?.sort(byEvidence);
  }

  // ---- grafo resultante
  const edges = new Map<string, GraphEdge>();
  const mapped = new Set<NodeId>([...typeNode.values(), ...fnNode.values(), ...initType.values()]);
  /**
   * Destino que el índice no puede refutar: su archivo no es fresco (o nunca se indexó) y ningún
   * símbolo del índice lo asocia. Si el índice conoce el destino y no lo confirmó, lo refutó.
   */
  const unrefutable = (to: NodeId): boolean => {
    const f = node(to)?.file;
    return f !== undefined && !fresh.has(f) && !mapped.has(to);
  };
  for (const [id, e] of fast.edges) {
    if (!fresh.has(e.evidence.file)) {
      edges.set(id, { ...e, awaitingConfirmation: true });
      continue;
    }
    // El índice manda en archivos frescos. Única excepción (I1: tipo movido a un archivo nuevo; el
    // ayudante no emite ni el símbolo viejo ni su referencia): una referencia simple a un tipo (sin
    // candidatas, nunca una llamada) hacia un destino que el índice no puede refutar, si el índice
    // no resolvió nada desde este origen en la línea de la evidencia.
    if (exactEdges.has(id) || e.candidates !== undefined || e.confidence === 'ambiguous' || !TYPE_REF_KINDS.has(e.kind)) continue;
    if (resolvedLine.has(`${e.from}\0${e.evidence.file}\0${e.evidence.line}`) || !unrefutable(e.to)) continue;
    edges.set(id, { ...e, awaitingConfirmation: true });
  }
  for (const [id, e] of exactEdges) edges.set(id, e);
  const unresolved = fast.unresolved
    .filter((u) => !fresh.has(u.evidence.file) || pendingLine.has(`${u.from}\0${u.evidence.file}\0${u.evidence.line}`))
    .map((u) => ({ ...u, awaitingConfirmation: true }));

  return {
    graph: { nodes: new Map(fast.nodes), edges, unresolved },
    status: { available: true, indexedFiles: fresh.size, staleFiles: files.size - fresh.size },
  };
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k);
  if (list) list.push(v); else m.set(k, [v]);
}
