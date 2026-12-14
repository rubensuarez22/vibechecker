// Sesión en vivo: capa rápida + capa exacta + reglas, línea base, patches y vigilancia (spec §5, §9.5).
import { watch, type FSWatcher } from 'chokidar';
import { createHash } from 'node:crypto';
import type { Dirent, Stats } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ExactFacts, ExactStatus, FastAnalyzer, FileFacts } from '../lang/analyzer.js';
import { findIndexStore } from '../lang/swift/exactIndex.js';
import { loadSwiftFast, swiftExact } from '../lang/swift/index.js';
import { loadTargetMap, type TargetMap } from '../lang/swift/targets.js';
import type { Graph, GraphEdge, GraphNode, NodeId, SourceRange } from '../model/graph.js';
import { assignFolderToLayer, CONFIG_FILE, loadConfig, saveConfig, type VibeConfig } from './config.js';
import { buildResolveContext } from './context.js';
import { findCycles } from './cycles.js';
import { applyExact } from './merge.js';
import { computeMetrics, type NodeMetrics } from './metrics.js';
import { layerViolations, type Violation } from './rules.js';
import {
  diffSnapshots, isEmptyPatch, normalizeSnapshot,
  type ChangeKind, type ProjectSnapshot, type SnapshotPatch,
} from './snapshot.js';

/** Carpetas que ni se analizan ni se vigilan. */
const IGNORED_DIRS = new Set(['.git', '.build', 'DerivedData', 'node_modules', 'Pods']);
const WATCH_DEBOUNCE_MS = 100;
const INDEX_DEBOUNCE_MS = 2000;

const EXACT_DISABLED = 'Capa exacta desactivada';
const EXACT_PENDING = 'Leyendo el índice del compilador…';

type Loaded = ExactFacts | { unavailable: string };

interface FileEntry {
  facts: FileFacts;
  /** Texto (por líneas) del que salieron `facts`; con parseError, el de los últimos hechos buenos. */
  lines: string[];
  /** Hechos buenos conservados tras un parseError. */
  keptGood: boolean;
  mtimeMs: number;
  size: number;
  hashes: Map<string, string>; // `${start}:${end}` -> hash
}

interface State {
  graph: Graph;
  exact: ExactStatus;
  violations: Violation[];
  cycles: NodeId[][];
  metrics: Record<NodeId, NodeMetrics>;
  hashes: Map<NodeId, string>;
}

interface Baseline { nodes: Map<NodeId, GraphNode>; hashes: Map<NodeId, string> }

type BranchEvent = { from: string | null; to: string | null };

const toPosix = (p: string): string => p.split(sep).join('/');
const ignoredRel = (rel: string): boolean => rel.split('/').some((seg) => IGNORED_DIRS.has(seg));

function hashRange(e: FileEntry, r: SourceRange): string {
  const key = `${r.startLine}:${r.endLine}`;
  let h = e.hashes.get(key);
  if (h === undefined) {
    h = createHash('sha1').update(e.lines.slice(r.startLine - 1, r.endLine).join('\n')).digest('base64');
    e.hashes.set(key, h);
  }
  return h;
}

/** `.git/HEAD` del repositorio que contiene `root` (también worktrees con `.git` como archivo). */
async function locateHead(root: string): Promise<string | null> {
  for (let dir = root; ; dir = dirname(dir)) {
    const dotgit = join(dir, '.git');
    try {
      const st = await stat(dotgit);
      if (st.isDirectory()) return join(dotgit, 'HEAD');
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotgit, 'utf8'));
        if (m) return join(resolve(dir, m[1]!.trim()), 'HEAD');
      }
    } catch { /* sigue hacia arriba */ }
    if (dirname(dir) === dir) return null;
  }
}

/** Rama de HEAD; con HEAD separado, el sha corto. Sin ejecutar git. */
async function readBranch(head: string | null): Promise<string | null> {
  if (head === null) return null;
  try {
    const t = (await readFile(head, 'utf8')).trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(t);
    if (ref) return ref[1]!;
    return /^[0-9a-f]{40,64}$/i.test(t) ? t.slice(0, 7) : null;
  } catch {
    return null;
  }
}

export class ProjectSession {
  private readonly listeners = new Set<(p: SnapshotPatch) => void>();
  private readonly branchListeners = new Set<(e: BranchEvent) => void>();
  private readonly files = new Map<string, FileEntry>();
  private config: VibeConfig;
  private configError: string | undefined;
  private loaded: Loaded | undefined;
  private branch: string | null = null;
  private state!: State;
  private baseline: Baseline = { nodes: new Map(), hashes: new Map() };
  private snap!: ProjectSnapshot;

  private chain: Promise<void> = Promise.resolve();
  private readonly dirty = new Set<string>();
  private flushPending: Promise<void> | undefined;
  private exactRun: Promise<void> | undefined;
  private exactAgain = false;

  private readonly watchers: FSWatcher[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private indexWatched = false;
  private closed = false;

  private constructor(
    private readonly root: string,
    private readonly fast: FastAnalyzer,
    private readonly targets: TargetMap,
    config: { config: VibeConfig; warning?: string },
    private readonly head: string | null,
    private readonly exactEnabled: boolean,
    private readonly watching: boolean,
  ) {
    this.config = config.config;
    this.configError = config.warning;
  }

  static async open(root: string, opts: { watch?: boolean; exact?: boolean } = {}): Promise<ProjectSession> {
    const abs = resolve(root);
    const [fast, targets, cfg, head] = await Promise.all([loadSwiftFast(), loadTargetMap(abs), loadConfig(abs), locateHead(abs)]);
    if (cfg.warning) console.warn(`vibechecker: ${cfg.warning}`);
    const s = new ProjectSession(abs, fast, targets, cfg, head, opts.exact ?? true, opts.watch ?? true);
    s.branch = await readBranch(head);
    const ready = s.watching ? s.startWatchers() : Promise.resolve();
    try {
      await s.enqueue(async () => {
        for (const f of await s.listSwift('')) await s.analyze(f);
        await s.recompute();
        s.takeBaseline();
        s.snap = s.buildSnapshot();
      });
      await ready;
    } catch (e) {
      await s.close();
      throw e;
    }
    if (s.exactEnabled) void s.refreshExact();
    return s;
  }

  snapshot(): ProjectSnapshot {
    return this.snap;
  }

  onPatch(l: (p: SnapshotPatch) => void): () => void {
    this.listeners.add(l);
    return () => { this.listeners.delete(l); };
  }

  onBranchChanged(l: (e: BranchEvent) => void): () => void {
    this.branchListeners.add(l);
    return () => { this.branchListeners.delete(l); };
  }

  /** Archivo (o carpeta) creado, cambiado o borrado. Las ráfagas se juntan en un solo recálculo. */
  fileChanged(relFile: string): Promise<void> {
    if (this.closed) return Promise.resolve();
    const rel = toPosix(isAbsolute(relFile) ? relative(this.root, relFile) : relFile).replace(/^\.\/|\/+$/g, '');
    if (rel.startsWith('..')) return Promise.resolve();
    this.dirty.add(rel);
    this.flushPending ??= this.enqueue(async () => {
      this.flushPending = undefined;
      const paths = [...this.dirty];
      this.dirty.clear();
      let changed = false;
      for (const p of paths) changed = (await this.sync(p)) || changed;
      if (changed) await this.recomputeAndPublish();
    });
    return this.flushPending;
  }

  /** Vuelve a leer el índice del compilador (fuera de la cola) y recalcula con él. */
  refreshExact(): Promise<void> {
    if (!this.exactEnabled || this.closed) return Promise.resolve();
    if (this.exactRun) {
      this.exactAgain = true;
      return this.exactRun;
    }
    this.exactRun = (async () => {
      try {
        do {
          this.exactAgain = false;
          const files = [...this.files].filter(([, e]) => !e.facts.skipped).map(([f]) => f);
          let loaded: Loaded;
          try {
            loaded = await swiftExact.load(this.root, files);
          } catch (e) {
            loaded = { unavailable: `El ayudante falló: ${e instanceof Error ? e.message : String(e)}` };
          }
          if (this.closed) return;
          await this.enqueue(async () => {
            this.loaded = loaded;
            await this.recomputeAndPublish();
          });
          if (this.watching && !this.indexWatched && !this.closed) await this.watchIndex();
        } while (this.exactAgain && !this.closed);
      } finally {
        this.exactRun = undefined;
      }
    })();
    return this.exactRun;
  }

  /** Toma la foto actual como nueva línea base. */
  resetBaseline(): Promise<void> {
    return this.enqueue(async () => {
      this.takeBaseline();
      this.publish();
    });
  }

  /** Asigna una carpeta a una capa, guarda `.vibechecker.json` y recalcula. */
  assignLayer(folder: string, layerId: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.configError !== undefined) {
        throw new Error(`No se guardó la capa: ${CONFIG_FILE} tiene un problema y no se va a sobrescribir. ${this.configError}`);
      }
      if (!this.config.layers.some((l) => l.id === layerId)) throw new Error(`Capa desconocida: ${layerId}`);
      const next = assignFolderToLayer(this.config, toPosix(folder).replace(/\/+$/, ''), layerId);
      await saveConfig(this.root, next);
      this.config = next;
      await this.recomputeAndPublish();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    await Promise.all(this.watchers.splice(0).map((w) => w.close()));
    this.listeners.clear();
    this.branchListeners.clear();
    await this.chain;
    await this.exactRun;
    // por si watchIndex alcanzó a crear un vigilante mientras se cerraba
    await Promise.all(this.watchers.splice(0).map((w) => w.close()));
  }

  // ---------------------------------------------------------------- cola

  /** Toda mutación pasa por aquí: nunca se intercalan. Un error no rompe la cola. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  // ---------------------------------------------------------------- archivos

  /** .swift dentro de algún target, bajo `rel` (posix, '' = raíz). */
  private async listSwift(rel: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(join(this.root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || IGNORED_DIRS.has(e.name)) continue;
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(p);
        else if (e.isFile() && this.wanted(p)) out.push(p);
      }
    };
    await walk(rel);
    return out.sort();
  }

  private wanted(rel: string): boolean {
    return rel.endsWith('.swift') && !ignoredRel(rel) && this.targets.originOf(rel) !== 'excluded';
  }

  /** Lee y analiza un archivo. Devuelve si sus hechos cambiaron. */
  private async analyze(rel: string, onlyIfTouched = false): Promise<boolean> {
    const abs = join(this.root, rel);
    let source: string;
    let st: Stats;
    try {
      st = await stat(abs);
      const prev = this.files.get(rel);
      if (onlyIfTouched && prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return false;
      source = await readFile(abs, 'utf8');
    } catch {
      return this.files.delete(rel);
    }
    let facts: FileFacts;
    try {
      facts = this.fast.analyzeFile(rel, source);
    } catch {
      facts = { file: rel, decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: true };
    }
    const prev = this.files.get(rel);
    const meta = { mtimeMs: st.mtimeMs, size: st.size };
    if (facts.parseError && prev && (!prev.facts.parseError || prev.keptGood)) {
      // Se conservan los últimos hechos buenos, marcados con parseError.
      this.files.set(rel, { ...prev, ...meta, facts: { ...prev.facts, parseError: true }, keptGood: true });
    } else {
      this.files.set(rel, { facts, lines: source.split(/\r?\n/), keptGood: false, ...meta, hashes: new Map() });
    }
    return true;
  }

  /** Sincroniza un archivo o carpeta con el disco. Devuelve si algo cambió. */
  private async sync(rel: string): Promise<boolean> {
    if (ignoredRel(rel) || rel.split('/').some((s) => s === '..')) return false;
    const st = await stat(join(this.root, rel)).catch(() => null);
    let changed = false;
    if (st?.isDirectory()) {
      const found = await this.listSwift(rel);
      const keep = new Set(found);
      for (const f of [...this.files.keys()]) {
        if ((rel === '' || f.startsWith(`${rel}/`)) && !keep.has(f)) changed = this.files.delete(f) || changed;
      }
      for (const f of found) changed = (await this.analyze(f, true)) || changed;
      return changed;
    }
    if (st?.isFile() && this.wanted(rel)) return this.analyze(rel);
    // borrado, o ya no cuenta: el archivo y todo lo que hubiera debajo
    for (const f of [...this.files.keys()]) {
      if (f === rel || f.startsWith(`${rel}/`)) changed = this.files.delete(f) || changed;
    }
    return changed;
  }

  // ---------------------------------------------------------------- cálculo

  private async recompute(): Promise<void> {
    const facts = new Map<string, FileFacts>();
    for (const [f, e] of this.files) facts.set(f, e.facts);
    const ctx = buildResolveContext(this.targets, this.config, facts);
    const r = this.fast.resolve(facts, ctx);
    const fastGraph: Graph = { nodes: new Map(r.nodes.map((n) => [n.id, n])), edges: new Map(r.edges.map((e) => [e.id, e])) };

    let graph = fastGraph;
    let exact: ExactStatus;
    if (!this.exactEnabled) exact = { available: false, reason: EXACT_DISABLED, indexedFiles: 0, staleFiles: 0 };
    else if (this.loaded === undefined) exact = { available: false, reason: EXACT_PENDING, indexedFiles: 0, staleFiles: 0 };
    else {
      // Cada recálculo vuelve a aplicar el índice con los mtimes actuales: una arista confirmada
      // nunca sobrevive a un cambio del archivo.
      const merged = await applyExact(fastGraph, this.loaded, await this.mtimes());
      graph = merged.graph;
      exact = merged.status;
    }
    graph = { nodes: graph.nodes, edges: livingEdges(graph) };

    const hashes = new Map<NodeId, string>();
    for (const n of graph.nodes.values()) {
      if (n.kind === 'group' || n.file === undefined || n.range === undefined) continue;
      const e = this.files.get(n.file);
      if (e) hashes.set(n.id, hashRange(e, n.range));
    }
    this.state = {
      graph,
      exact,
      violations: layerViolations(graph, this.config),
      cycles: findCycles(graph),
      metrics: Object.fromEntries(computeMetrics(graph, facts, this.config)),
      hashes,
    };
  }

  /** mtimes actuales de los archivos analizados del proyecto (sin los omitidos). */
  private async mtimes(): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    await Promise.all([...this.files].filter(([, e]) => !e.facts.skipped).map(async ([f]) => {
      try {
        out.set(f, (await stat(join(this.root, f))).mtimeMs);
      } catch { /* borrado justo ahora: queda sin mtime (no fresco) */ }
    }));
    return out;
  }

  private takeBaseline(): void {
    this.baseline = {
      nodes: new Map(this.state.graph.nodes),
      hashes: new Map(this.state.hashes),
    };
  }

  private buildSnapshot(): ProjectSnapshot {
    const { graph, hashes } = this.state;
    const sessionChanges: Record<NodeId, ChangeKind> = {};
    for (const [id, h] of hashes) {
      const base = this.baseline.hashes.get(id);
      if (base === undefined) sessionChanges[id] = 'added';
      else if (base !== h) sessionChanges[id] = 'modified';
    }
    const ghosts: GraphNode[] = [];
    for (const id of this.baseline.hashes.keys()) {
      if (graph.nodes.has(id)) continue;
      sessionChanges[id] = 'removed';
      const old = this.baseline.nodes.get(id)!;
      let parent = old.parent;
      while (parent !== null && !graph.nodes.has(parent)) parent = this.baseline.nodes.get(parent)?.parent ?? null;
      ghosts.push({ ...old, parent });
    }
    const skippedFiles = [...this.files.values()]
      .filter((e) => e.facts.skipped)
      .map((e) => ({ file: e.facts.file, reason: e.facts.skipped! }))
      .sort((a, b) => (a.file < b.file ? -1 : 1));
    return normalizeSnapshot({
      root: this.root,
      nodes: [...graph.nodes.values()],
      edges: [...graph.edges.values()],
      metrics: this.state.metrics,
      violations: this.state.violations,
      cycles: this.state.cycles,
      sessionChanges,
      exact: this.state.exact,
      branch: this.branch,
      config: this.config,
      skippedFiles,
      ghosts,
    });
  }

  private async recomputeAndPublish(): Promise<void> {
    await this.recompute();
    this.publish();
  }

  /** Arma la foto nueva y emite el patch si algo cambió. */
  private publish(): void {
    const prev = this.snap;
    const next = this.buildSnapshot();
    this.snap = next;
    const patch = diffSnapshots(prev, next);
    if (isEmptyPatch(prev, patch)) return;
    for (const l of [...this.listeners]) {
      try {
        l(patch);
      } catch (e) {
        console.error('vibechecker: un oyente de patches falló:', e);
      }
    }
  }

  // ---------------------------------------------------------------- vigilancia

  private debounce(key: string, ms: number, fn: () => void): void {
    if (this.closed) return;
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      if (!this.closed) fn();
    }, ms));
  }

  /** Vigila el proyecto y `.git/HEAD`. Resuelve cuando el vigilante del proyecto está listo. */
  private startWatchers(): Promise<void> {
    const onError = (e: unknown) => console.warn(`vibechecker: error del vigilante: ${e instanceof Error ? e.message : String(e)}`);
    const project = watch(this.root, {
      ignoreInitial: true,
      ignored: (p: string) => ignoredRel(toPosix(relative(this.root, p))),
    });
    this.watchers.push(project);
    project.on('all', (event, p) => {
      const rel = toPosix(relative(this.root, p));
      const isDir = event === 'addDir' || event === 'unlinkDir';
      if (!isDir && !rel.endsWith('.swift')) return;
      this.debounce(`file:${rel}`, WATCH_DEBOUNCE_MS, () => { void this.fileChanged(rel).catch(onError); });
    });
    project.on('error', onError);

    if (this.head !== null) {
      const head = watch(this.head, { ignoreInitial: true });
      this.watchers.push(head);
      head.on('all', () => this.debounce('head', WATCH_DEBOUNCE_MS, () => { void this.checkBranch().catch(onError); }));
      head.on('error', onError);
    }
    return new Promise((r) => project.once('ready', () => r()));
  }

  private checkBranch(): Promise<void> {
    return this.enqueue(async () => {
      const to = await readBranch(this.head);
      if (to === this.branch) return;
      const from = this.branch;
      this.branch = to;
      for (const l of [...this.branchListeners]) {
        try {
          l({ from, to });
        } catch (e) {
          console.error('vibechecker: un oyente de rama falló:', e);
        }
      }
      this.publish();
    });
  }

  /** Vigila las unidades del índice; un build nuevo dispara refreshExact (2 s después). */
  private async watchIndex(): Promise<void> {
    const store = await findIndexStore(this.root).catch(() => null);
    if (store === null || this.closed || this.indexWatched) return;
    const units = join(store, 'v5', 'units');
    const target = (await stat(units).then((s) => s.isDirectory(), () => false)) ? units : store;
    if (this.closed || this.indexWatched) return;
    this.indexWatched = true;
    const w = watch(target, { ignoreInitial: true, depth: 0 });
    this.watchers.push(w);
    w.on('all', () => this.debounce('index', INDEX_DEBOUNCE_MS, () => { void this.refreshExact(); }));
    w.on('error', () => { /* el índice puede desaparecer al limpiar el build */ });
  }
}

/** Sin aristas colgantes: ambos extremos vivos y candidatas solo entre nodos vivos. */
function livingEdges(g: Graph): Map<string, GraphEdge> {
  const out = new Map<string, GraphEdge>();
  for (const [id, e] of g.edges) {
    if (!g.nodes.has(e.from) || !g.nodes.has(e.to)) continue;
    if (e.candidates && !e.candidates.every((c) => g.nodes.has(c))) {
      out.set(id, { ...e, candidates: e.candidates.filter((c) => g.nodes.has(c)) });
    } else out.set(id, e);
  }
  return out;
}
