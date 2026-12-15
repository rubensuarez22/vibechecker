// Foto del proyecto que consume la web y las diferencias (patches) entre dos fotos.
// Sin dependencias de Node: la web usa applyPatch en el navegador.
import type { ExactStatus } from '../lang/analyzer.js';
import type { GraphEdge, GraphNode, NodeId, UnresolvedCall } from '../model/graph.js';
import { every, runSteps, type Steps } from '../model/steps.js';
import type { VibeConfig } from './config.js';
import type { NodeMetrics } from './metrics.js';
import type { Violation } from './rules.js';

export type ChangeKind = 'added' | 'removed' | 'modified';

/** Proyecto en la raíz: `none` = sin .xcodeproj/.xcworkspace/Package.swift (sin capa exacta ni targets). */
export type ProjectKind = 'xcodeproj' | 'xcworkspace' | 'swiftpm' | 'none';
export interface ProjectInfo {
  kind: ProjectKind;
  /** Targets de la raíz aplicados (pbxproj o Package.swift); si no, los orígenes se adivinan. */
  targets: boolean;
  /** Sin targets de la raíz, paquetes anidados deciden en su carpeta (fuera de ellos se adivina). */
  partial: boolean;
}

export interface ProjectSnapshot {
  root: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Llamadas con más candidatas que el tope: sin arista, anotadas en su nodo `from`. */
  unresolved: UnresolvedCall[];
  metrics: Record<NodeId, NodeMetrics>;
  violations: Violation[];
  cycles: NodeId[][];
  sessionChanges: Record<NodeId, ChangeKind>;
  exact: ExactStatus;
  branch: string | null;
  config: VibeConfig;
  skippedFiles: { file: string; reason: string }[];
  /** `.swift` que ningún target compila (sin manifiestos ni dependencias): no se analizan. */
  excludedSwiftFiles: number;
  project: ProjectInfo;
  /** Nodos de la línea base que ya no existen; parent = ancestro vivo más cercano. */
  ghosts: GraphNode[];
}

/**
 * Nodos, aristas y métricas van como diferencia; lo demás (pequeño) va completo.
 * `config` y `skippedFiles` solo vienen cuando cambiaron.
 */
export interface SnapshotPatch {
  upsertNodes: GraphNode[];
  removeNodes: NodeId[];
  upsertEdges: GraphEdge[];
  removeEdges: string[];
  /** Métricas nuevas o cambiadas; las de `removeNodes` se borran. */
  metrics: Record<NodeId, NodeMetrics>;
  /** Lista completa (como `violations`). */
  unresolved: UnresolvedCall[];
  violations: Violation[];
  cycles: NodeId[][];
  sessionChanges: Record<NodeId, ChangeKind>;
  exact: ExactStatus;
  branch: string | null;
  ghosts: GraphNode[];
  excludedSwiftFiles: number;
  project: ProjectInfo;
  config?: VibeConfig;
  skippedFiles?: { file: string; reason: string }[];
}

const keys = new WeakMap<readonly unknown[], string | null>();

/** Llave de una lista de cadenas (null si algún elemento no es cadena). Solo se guarda si está congelada. */
function stringsKey(a: readonly unknown[]): string | null {
  const cached = keys.get(a);
  if (cached !== undefined) return cached;
  const k = a.every((x) => typeof x === 'string') ? a.join('\u0000') : null;
  if (Object.isFrozen(a)) keys.set(a, k);
  return k;
}

/** Igualdad estructural de valores JSON; una propiedad `undefined` cuenta como ausente. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    if (a.length >= 8) {
      // listas largas de ids (candidatas): una comparación de cadenas, con la llave en caché
      const ka = stringsKey(a);
      const kb = ka === null ? null : stringsKey(b);
      if (ka !== null && kb !== null) return ka === kb;
    }
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const kx = Object.keys(x).filter((k) => x[k] !== undefined);
  const ky = Object.keys(y).filter((k) => y[k] !== undefined);
  if (kx.length !== ky.length) return false;
  return kx.every((k) => same(x[k], y[k]));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byId = <T extends { id: string }>(xs: Iterable<T>): T[] => [...xs].sort((a, b) => cmp(a.id, b.id));

const unresolvedKey = (u: UnresolvedCall): string =>
  [u.from, u.evidence.file, String(u.evidence.line).padStart(9, '0'), u.name, u.kind, ...(u.labels ?? [])].join('\u0000');

/** Llamadas sin resolver en orden canónico: from, archivo, línea, nombre, tipo, etiquetas. */
export function sortUnresolved(us: Iterable<UnresolvedCall>): UnresolvedCall[] {
  return [...us].map((u) => [unresolvedKey(u), u] as const).sort((a, b) => cmp(a[0], b[0])).map((x) => x[1]);
}

/** Orden canónico: nodos, aristas y fantasmas por id; llamadas sin resolver por `sortUnresolved`. */
export function normalizeSnapshot(s: ProjectSnapshot): ProjectSnapshot {
  return runSteps(normalizeSnapshotSteps(s));
}

/** `normalizeSnapshot` por pasos: cede entre un orden y otro; misma salida. */
export function* normalizeSnapshotSteps(s: ProjectSnapshot): Steps<ProjectSnapshot> {
  const nodes = byId(s.nodes);
  yield;
  const edges = byId(s.edges);
  yield;
  const unresolved = sortUnresolved(s.unresolved);
  yield;
  return { ...s, nodes, edges, unresolved, ghosts: byId(s.ghosts) };
}

function* diffById<T extends { id: string }>(
  a: readonly T[], b: readonly T[], due: () => boolean,
): Steps<{ upsert: T[]; remove: string[] }> {
  const before = new Map<string, T>();
  for (const x of a) {
    if (due()) yield;
    before.set(x.id, x);
  }
  const after = new Set<string>();
  const upsert: T[] = [];
  for (const x of b) {
    if (due()) yield;
    after.add(x.id);
    const old = before.get(x.id);
    if (old === undefined || !same(old, x)) upsert.push(x);
  }
  const remove = [...before.keys()].filter((id) => !after.has(id));
  return { upsert: byId(upsert), remove: remove.sort(cmp) };
}

export function diffSnapshots(a: ProjectSnapshot, b: ProjectSnapshot): SnapshotPatch {
  return runSteps(diffSnapshotsSteps(a, b));
}

/** `diffSnapshots` por pasos (cede cada tanto); misma salida. */
export function* diffSnapshotsSteps(a: ProjectSnapshot, b: ProjectSnapshot): Steps<SnapshotPatch> {
  const due = every(256);
  const nodes = yield* diffById(a.nodes, b.nodes, due);
  const edges = yield* diffById(a.edges, b.edges, due);
  const metrics: Record<NodeId, NodeMetrics> = {};
  for (const [id, m] of Object.entries(b.metrics)) {
    if (due()) yield;
    const old = a.metrics[id];
    if (old === undefined || !same(old, m)) metrics[id] = m;
  }
  const p: SnapshotPatch = {
    upsertNodes: nodes.upsert,
    removeNodes: nodes.remove,
    upsertEdges: edges.upsert,
    removeEdges: edges.remove,
    metrics,
    unresolved: b.unresolved,
    violations: b.violations,
    cycles: b.cycles,
    sessionChanges: b.sessionChanges,
    exact: b.exact,
    branch: b.branch,
    ghosts: byId(b.ghosts),
    excludedSwiftFiles: b.excludedSwiftFiles,
    project: b.project,
  };
  if (!same(a.config, b.config)) p.config = b.config;
  if (!same(a.skippedFiles, b.skippedFiles)) p.skippedFiles = b.skippedFiles;
  return p;
}

export function applyPatch(a: ProjectSnapshot, p: SnapshotPatch): ProjectSnapshot {
  const nodes = new Map(a.nodes.map((n) => [n.id, n]));
  for (const id of p.removeNodes) nodes.delete(id);
  for (const n of p.upsertNodes) nodes.set(n.id, n);
  const edges = new Map(a.edges.map((e) => [e.id, e]));
  for (const id of p.removeEdges) edges.delete(id);
  for (const e of p.upsertEdges) edges.set(e.id, e);
  const metrics: Record<NodeId, NodeMetrics> = { ...a.metrics };
  for (const id of p.removeNodes) delete metrics[id];
  Object.assign(metrics, p.metrics);
  return {
    root: a.root,
    nodes: byId(nodes.values()),
    edges: byId(edges.values()),
    unresolved: p.unresolved,
    metrics,
    violations: p.violations,
    cycles: p.cycles,
    sessionChanges: p.sessionChanges,
    exact: p.exact,
    branch: p.branch,
    config: p.config ?? a.config,
    skippedFiles: p.skippedFiles ?? a.skippedFiles,
    excludedSwiftFiles: p.excludedSwiftFiles,
    project: p.project,
    ghosts: byId(p.ghosts),
  };
}

/** Un patch que no cambia nada respecto de `a` (no hace falta emitirlo). */
export function isEmptyPatch(a: ProjectSnapshot, p: SnapshotPatch): boolean {
  return p.upsertNodes.length === 0 && p.removeNodes.length === 0
    && p.upsertEdges.length === 0 && p.removeEdges.length === 0
    && Object.keys(p.metrics).length === 0
    && p.config === undefined && p.skippedFiles === undefined
    && a.branch === p.branch
    && a.excludedSwiftFiles === p.excludedSwiftFiles
    && same(a.unresolved, p.unresolved)
    && same(a.violations, p.violations)
    && same(a.cycles, p.cycles)
    && same(a.sessionChanges, p.sessionChanges)
    && same(a.exact, p.exact)
    && same(a.project, p.project)
    && same(byId(a.ghosts), p.ghosts);
}
