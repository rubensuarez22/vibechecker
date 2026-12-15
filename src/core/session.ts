// Sesión en vivo: capa rápida + capa exacta + reglas, línea base, patches y vigilancia (spec §5, §9.5).
import { watch, type FSWatcher } from 'chokidar';
import { createHash } from 'node:crypto';
import type { Dirent, Stats } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ExactFacts, ExactStatus, FastAnalyzer, FileFacts } from '../lang/analyzer.js';
import { findIndexStore, type ExactLoadOptions } from '../lang/swift/exactIndex.js';
import { loadSwiftFast, swiftExact } from '../lang/swift/index.js';
import { loadTargetMap, outsideTargets, type TargetMap } from '../lang/swift/targets.js';
import type { Graph, GraphEdge, GraphNode, NodeId, SourceRange, UnresolvedCall } from '../model/graph.js';
import { edgeId } from '../model/ids.js';
import { assignFolderToLayer, CONFIG_FILE, defaultConfig, loadConfig, readConfigFile, saveConfig, type VibeConfig } from './config.js';
import { buildResolveContext } from './context.js';
import { every, runSteps, type Steps } from '../model/steps.js';
import { runStepsAsync, StaleRun } from './cooperative.js';
import { findCyclesSteps } from './cycles.js';
import { applyExact } from './merge.js';
import { computeMetricsSteps, type NodeMetrics } from './metrics.js';
import { projectKindAt } from './projectRoot.js';
import { layerViolationsSteps, type Violation } from './rules.js';
import {
  diffSnapshotsSteps, isEmptyPatch, normalizeSnapshotSteps,
  type ChangeKind, type ProjectInfo, type ProjectSnapshot, type SnapshotPatch,
} from './snapshot.js';

/** Carpetas que ni se analizan ni se vigilan. */
const IGNORED_DIRS = new Set(['.git', '.build', 'DerivedData', 'node_modules', 'Pods']);
const WATCH_DEBOUNCE_MS = 100;
const INDEX_DEBOUNCE_MS = 2000;
/** Sin almacén de índice conocido, se vuelve a buscar cada tanto (también tras guardar). */
const INDEX_POLL_MS = 10_000;

/** Pasado este tiempo sin publicar, la corrida en curso ya no se descarta por cambios nuevos. */
const MAX_STALE_MS = 500;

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

/** Entradas de un recálculo, capturadas juntas (los mapas nunca se mutan después). */
interface Inputs {
  files: ReadonlyMap<string, FileEntry>;
  /** `.swift` fuera de todo target (no se analizan; solo se cuentan). */
  excluded: ReadonlySet<string>;
  config: VibeConfig;
  loaded: Loaded | undefined;
  branch: string | null;
}
/** Un cambio de entradas: si toca el grafo, si pide línea base, cuándo llegó y cómo quedaron. */
interface Bump { graph: boolean; baseline: boolean; at: number; inputs: Inputs }

/** Línea base tomada de un estado: sus nodos y los hashes de sus rangos. */
const baselineOf = (state: State): Baseline => ({ nodes: new Map(state.graph.nodes), hashes: new Map(state.hashes) });

type BranchEvent = { from: string | null; to: string | null };

export interface SessionOptions {
  watch?: boolean;
  exact?: boolean;
  /** Para pruebas: opciones de `swiftExact.load` y `findIndexStore` (home, helper, lib…). */
  exactOptions?: Omit<ExactLoadOptions, 'signal'>;
  /** Para pruebas: tiempos en ms. */
  timing?: { watchDebounceMs?: number; indexDebounceMs?: number; indexPollMs?: number; maxStaleMs?: number };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Hechos vacíos de un archivo que no se pudo analizar. */
const failedFacts = (file: string): FileFacts =>
  ({ file, decls: [], refs: [], stats: [], imports: [], debugRanges: [], parseError: true });

const toPosix = (p: string): string => p.split(sep).join('/');
/** Una misma regla para el recorrido, `fileChanged` y el vigilante: carpetas ignoradas y ocultas. */
const ignoredRel = (rel: string): boolean =>
  rel.split('/').some((seg) => IGNORED_DIRS.has(seg) || seg.startsWith('.'));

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
  /** Se reemplaza entero (nunca se muta): una corrida que lo captura ve un lote completo o nada. */
  private files = new Map<string, FileEntry>();
  /** Igual que `files`: se reemplaza entero junto con él. */
  private excluded: ReadonlySet<string> = new Set<string>();
  private config: VibeConfig;
  private loaded: Loaded | undefined;
  private branch: string | null = null;
  /** Proyecto en la raíz (fijo en la sesión). */
  private project: ProjectInfo = { kind: 'none', targets: false, partial: false };
  private state!: State;
  private baseline: Baseline = { nodes: new Map(), hashes: new Map() };
  private snap: ProjectSnapshot | undefined;

  // Recálculo cooperativo (una corrida a la vez). Cada cambio de entradas sube `version` y queda
  // en `history` con las entradas tal como quedaron. Una corrida calcula sobre las entradas de una
  // versión y publica solo un estado completo de esa versión. Mientras se pueda interrumpir, una
  // corrida vieja se descarta en su siguiente cesión (los cambios se juntan); deja de poder
  // interrumpirse si hay una línea base pendiente o si el cambio más viejo sin publicar pasó de
  // MAX_STALE_MS (así nunca se pasa hambre con guardados seguidos).
  private version = 0;
  /** Última versión atendida (publicada, o fallida y reportada a sus esperas). */
  private settled = 0;
  /** Cambios desde la última publicación correcta, por versión (en orden). */
  private readonly history = new Map<number, Bump>();
  /** Versión cuyas entradas de grafo produjeron `state.graph`. */
  private graphDone = 0;
  /** Última versión cuya línea base pedida ya se tomó. */
  private baselineDone = 0;
  private running = false;
  private runnerDone: Promise<void> = Promise.resolve();
  private waiters: { want: number; resolve: () => void; reject: (e: unknown) => void }[] = [];

  private chain: Promise<void> = Promise.resolve();
  private readonly dirty = new Set<string>();
  private readonly watchDirty = new Set<string>();
  private flushPending: Promise<void> | undefined;
  private exactRun: Promise<void> | undefined;
  private exactAgain = false;
  private readonly abort = new AbortController();

  private readonly watchers: FSWatcher[] = [];
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Almacén de índice vigilado (null = aún no hay). */
  private store: string | null = null;
  private indexWatcher: FSWatcher | undefined;
  private arming: Promise<void> | undefined;
  private lastLocate = 0;
  private poll: NodeJS.Timeout | undefined;
  private closed = false;
  /** Esperas que se sueltan al cerrar (p. ej. un vigilante que ya no llegará a 'ready'). */
  private readonly onClose: (() => void)[] = [];

  private constructor(
    private readonly root: string,
    private readonly fast: FastAnalyzer,
    private readonly targets: TargetMap,
    config: { config: VibeConfig; warning?: string },
    private readonly head: string | null,
    private readonly exactEnabled: boolean,
    private readonly watching: boolean,
    private readonly exactOptions: Omit<ExactLoadOptions, 'signal'>,
    private readonly timing: { watchDebounceMs: number; indexDebounceMs: number; indexPollMs: number; maxStaleMs: number },
  ) {
    this.config = config.config;
  }

  static async open(root: string, opts: SessionOptions = {}): Promise<ProjectSession> {
    const abs = resolve(root);
    const [fast, targets, cfg, head] = await Promise.all([loadSwiftFast(), loadTargetMap(abs), loadConfig(abs), locateHead(abs)]);
    if (cfg.warning) console.warn(`vibechecker: ${cfg.warning}`);
    const s = new ProjectSession(abs, fast, targets, cfg, head, opts.exact ?? true, opts.watch ?? true, opts.exactOptions ?? {}, {
      watchDebounceMs: opts.timing?.watchDebounceMs ?? WATCH_DEBOUNCE_MS,
      indexDebounceMs: opts.timing?.indexDebounceMs ?? INDEX_DEBOUNCE_MS,
      indexPollMs: opts.timing?.indexPollMs ?? INDEX_POLL_MS,
      maxStaleMs: opts.timing?.maxStaleMs ?? MAX_STALE_MS,
    });
    s.branch = await readBranch(head);
    s.project = { kind: projectKindAt(abs), targets: targets.applied, partial: targets.partial };
    const ready = s.watching ? s.startWatchers() : Promise.resolve();
    try {
      await s.enqueue(async () => {
        const work = new Map<string, FileEntry>();
        const excluded = new Set<string>();
        for (const f of await s.listSwift('', excluded)) await s.analyze(f, work);
        s.files = work;
        s.excluded = excluded;
        s.bump({ graph: true, baseline: true });
      });
      await s.settle();
      await ready;
    } catch (e) {
      await s.close();
      throw e;
    }
    if (s.exactEnabled) s.background(s.refreshExact(), 'no se pudo leer el índice'); // nunca rechaza; por si acaso
    return s;
  }

  snapshot(): ProjectSnapshot {
    return this.snap!;
  }

  /** Archivos Swift analizados (dentro de algún target). */
  analyzedFileCount(): number {
    return this.files.size;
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
    if (rel === '..' || rel.startsWith('../')) return Promise.resolve();
    this.dirty.add(rel);
    return this.flush();
  }

  /** Un solo recálculo para todo lo que esté en `dirty` cuando arranque. */
  private flush(): Promise<void> {
    this.flushPending ??= this.enqueue(async () => {
      this.flushPending = undefined;
      const paths = [...this.dirty];
      this.dirty.clear();
      // El lote se prepara aparte y se aplica de una vez, junto con su versión.
      const work = new Map(this.files);
      const excluded = new Set(this.excluded);
      let changed = false;
      for (const p of paths) changed = (await this.sync(p, work, excluded)) || changed;
      if (changed) {
        this.files = work;
        this.excluded = excluded;
        this.bump({ graph: true });
      }
    });
    return this.flushPending.then(() => this.settle());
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
            loaded = await swiftExact.load(this.root, files, { ...this.exactOptions, signal: this.abort.signal });
          } catch (e) {
            loaded = { unavailable: `El ayudante falló: ${message(e)}` };
          }
          if (this.closed) return;
          try {
            await this.enqueue(async () => {
              this.loaded = loaded;
              this.bump({ graph: true });
            });
            await this.settle();
          } catch (e) {
            // p. ej. resolve tronó: se intenta de nuevo con el siguiente cambio
            if (!this.closed) console.warn(`vibechecker: no se pudo recalcular con la capa exacta: ${message(e)}`);
          }
          // Si el índice no se pudo usar, un almacén recién encontrado merece otra lectura.
          await this.armIndex('unavailable' in loaded);
        } while (this.exactAgain && !this.closed);
      } finally {
        this.exactRun = undefined;
      }
    })();
    return this.exactRun;
  }

  /** Toma la foto actual como nueva línea base. */
  resetBaseline(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.enqueue(async () => {
      this.bump({ baseline: true });
    }).then(() => this.settle());
  }

  /** Asigna una carpeta a una capa, guarda `.vibechecker.json` y recalcula. */
  assignLayer(folder: string, layerId: string): Promise<void> {
    if (this.closed) return Promise.reject(new Error('La sesión está cerrada: no se guardó la capa'));
    return this.enqueue(async () => {
      // Se relee del disco: el watcher ignora los dot-files y el archivo pudo cambiar desde la apertura.
      const disk = await readConfigFile(this.root);
      if (!disk.ok) {
        throw new Error(`No se guardó la capa: ${CONFIG_FILE} tiene un problema y no se va a sobrescribir. ${disk.error}`);
      }
      if (!disk.config.layers.some((l) => l.id === layerId)) throw new Error(`Capa desconocida: ${layerId}`);
      // Sobre el JSON crudo, para no perder claves desconocidas.
      const raw = disk.raw ?? (defaultConfig() as unknown as Record<string, unknown>);
      const next = assignFolderToLayer(raw as Record<string, unknown> & { layers: VibeConfig['layers'] }, toPosix(folder).replace(/\/+$/, ''), layerId);
      await saveConfig(this.root, next);
      const saved = await readConfigFile(this.root);
      if (!saved.ok) throw new Error(`No se guardó la capa: ${saved.error}`);
      this.config = saved.config;
      this.bump({ graph: true });
    }).then(() => this.settle());
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const r of this.onClose.splice(0)) r();
    this.abort.abort(); // corta al ayudante si está corriendo
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    if (this.poll) clearInterval(this.poll);
    this.poll = undefined;
    await Promise.all(this.watchers.splice(0).map((w) => w.close()));
    this.listeners.clear();
    this.branchListeners.clear();
    await this.chain;
    await this.runnerDone;
    this.rejectWaiters(); // las esperas pendientes terminan con la sesión
    await this.exactRun;
    await this.arming;
    // por si armIndex alcanzó a crear un vigilante mientras se cerraba
    await Promise.all(this.watchers.splice(0).map((w) => w.close()));
    this.indexWatcher = undefined;
  }

  // ---------------------------------------------------------------- cola

  /** Toda mutación pasa por aquí: nunca se intercalan. Un error no rompe la cola. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  // ---------------------------------------------------------------- archivos

  /** .swift dentro de algún target, bajo `rel` (posix, '' = raíz). Los de fuera van a `outside`. */
  private async listSwift(rel: string, outside?: Set<string>): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await readdir(join(this.root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (ignoredRel(e.name)) continue;
        if (e.isDirectory()) await walk(p);
        else if (e.isFile() && this.wanted(p)) out.push(p);
        else if (e.isFile() && outside && outsideTargets(this.targets, p)) outside.add(p);
      }
    };
    if (!ignoredRel(rel)) await walk(rel);
    return out.sort();
  }

  private wanted(rel: string): boolean {
    return rel.endsWith('.swift') && !ignoredRel(rel) && this.targets.originOf(rel) !== 'excluded';
  }

  /** Lee y analiza un archivo. Devuelve si sus hechos cambiaron. */
  private async analyze(rel: string, work: Map<string, FileEntry>, onlyIfTouched = false): Promise<boolean> {
    const abs = join(this.root, rel);
    let source: string;
    let st: Stats;
    try {
      st = await stat(abs);
      const prev = work.get(rel);
      if (onlyIfTouched && prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return false;
      source = await readFile(abs, 'utf8');
    } catch {
      return work.delete(rel);
    }
    let facts: FileFacts;
    try {
      facts = this.fast.analyzeFile(rel, source);
    } catch {
      facts = failedFacts(rel); // analyzeFile ya atrapa sus propios fallos; esto es por si acaso
    }
    const prev = work.get(rel);
    const meta = { mtimeMs: st.mtimeMs, size: st.size };
    if (facts.parseError && prev && (!prev.facts.parseError || prev.keptGood)) {
      // Se conservan los últimos hechos buenos, marcados con parseError.
      work.set(rel, { ...prev, ...meta, facts: { ...prev.facts, parseError: true }, keptGood: true });
    } else {
      work.set(rel, { facts, lines: source.split(/\r?\n/), keptGood: false, ...meta, hashes: new Map() });
    }
    return true;
  }

  /** Sincroniza un archivo o carpeta con el disco. Devuelve si algo cambió. */
  private async sync(rel: string, work: Map<string, FileEntry>, excluded: Set<string>): Promise<boolean> {
    if (ignoredRel(rel)) return false;
    const st = await stat(join(this.root, rel)).catch(() => null);
    let changed = false;
    // Los `.swift` fuera de todo target bajo `rel` se recalculan; cambiar su número también es un cambio.
    const under = (f: string): boolean => rel === '' || f === rel || f.startsWith(`${rel}/`);
    const outsideBefore = new Set([...excluded].filter(under));
    for (const f of outsideBefore) excluded.delete(f);
    const outsideChanged = (): boolean => {
      const now = [...excluded].filter(under);
      return now.length !== outsideBefore.size || now.some((f) => !outsideBefore.has(f));
    };
    if (st?.isDirectory()) {
      const found = await this.listSwift(rel, excluded);
      const keep = new Set(found);
      for (const f of [...work.keys()]) {
        if ((rel === '' || f.startsWith(`${rel}/`)) && !keep.has(f)) changed = work.delete(f) || changed;
      }
      for (const f of found) changed = (await this.analyze(f, work, true)) || changed;
      return changed || outsideChanged();
    }
    if (st?.isFile() && this.wanted(rel)) return (await this.analyze(rel, work)) || outsideChanged();
    if (st?.isFile() && outsideTargets(this.targets, rel)) excluded.add(rel);
    // borrado, o ya no cuenta: el archivo y todo lo que hubiera debajo
    for (const f of [...work.keys()]) {
      if (f === rel || f.startsWith(`${rel}/`)) changed = work.delete(f) || changed;
    }
    return changed || outsideChanged();
  }

  // ---------------------------------------------------------------- cálculo

  /**
   * Calcula el estado completo desde las entradas actuales, cediendo el bucle de eventos entre
   * etapas y dentro de ellas. Lanza `StaleRun` en cuanto `stale()` dice que hay algo más nuevo.
   * No muta la sesión: `dropLoaded` se aplica solo si el estado se publica.
   */
  private async computeState(inp: Inputs, stale: () => boolean): Promise<{ state: State; dropLoaded?: string }> {
    const run = <T>(g: Steps<T>): Promise<T> => runStepsAsync(g, stale);
    const check = (): void => { if (stale()) throw new StaleRun(); };
    const { config, loaded, files } = inp;
    const facts = new Map<string, FileFacts>();
    for (const [f, e] of files) facts.set(f, e.facts);
    const ctx = buildResolveContext(this.targets, config, facts);
    const r = this.fast.resolveSteps ? await run(this.fast.resolveSteps(facts, ctx)) : this.fast.resolve(facts, ctx);
    check();
    const fastGraph: Graph = {
      nodes: new Map(r.nodes.map((n) => [n.id, n])),
      edges: new Map(r.edges.map((e) => [e.id, e])),
      unresolved: r.unresolved,
    };

    let graph = fastGraph;
    let exact: ExactStatus;
    let dropLoaded: string | undefined;
    if (!this.exactEnabled) exact = { available: false, reason: EXACT_DISABLED, indexedFiles: 0, staleFiles: 0 };
    else if (loaded === undefined) exact = { available: false, reason: EXACT_PENDING, indexedFiles: 0, staleFiles: 0 };
    else {
      // Cada recálculo vuelve a aplicar el índice con los mtimes actuales: una arista confirmada
      // nunca sobrevive a un cambio del archivo.
      try {
        const merged = await applyExact(fastGraph, loaded, await this.mtimes(files));
        graph = merged.graph;
        exact = merged.status;
      } catch (e) {
        // Se descartan los hechos exactos: los recálculos siguientes no vuelven a tronar con ellos.
        const reason = `La capa exacta falló: ${message(e)}`;
        console.warn(`vibechecker: ${reason}`);
        dropLoaded = reason;
        exact = { available: false, reason, indexedFiles: 0, staleFiles: 0 };
      }
      check();
    }
    graph = {
      nodes: graph.nodes,
      edges: await run(livingEdgesSteps(graph)),
      unresolved: livingUnresolved(graph),
    };

    const hashes = await run(this.hashesSteps(graph, files));
    const violations = await run(layerViolationsSteps(graph, config));
    const cycles = await run(findCyclesSteps(graph));
    const metrics = Object.fromEntries(await run(computeMetricsSteps(graph, facts, config)));
    const state: State = { graph, exact, violations, cycles, metrics, hashes };
    return dropLoaded === undefined ? { state } : { state, dropLoaded };
  }

  private *hashesSteps(graph: Graph, files: ReadonlyMap<string, FileEntry>): Steps<Map<NodeId, string>> {
    const due = every(128);
    const hashes = new Map<NodeId, string>();
    for (const n of graph.nodes.values()) {
      if (due()) yield;
      if (n.kind === 'group' || n.file === undefined || n.range === undefined) continue;
      const e = files.get(n.file);
      if (e) hashes.set(n.id, hashRange(e, n.range));
    }
    return hashes;
  }

  /** mtimes actuales de los archivos analizados del proyecto (sin los omitidos). */
  private async mtimes(files: ReadonlyMap<string, FileEntry>): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    await Promise.all([...files].filter(([, e]) => !e.facts.skipped).map(async ([f]) => {
      try {
        out.set(f, (await stat(join(this.root, f))).mtimeMs);
      } catch { /* borrado justo ahora: queda sin mtime (no fresco) */ }
    }));
    return out;
  }

  // ---------------------------------------------------------------- corridas

  /** Las entradas cambiaron: nueva versión con las entradas tal como quedaron. */
  private bump(kind: { graph?: boolean; baseline?: boolean }): void {
    this.version++;
    this.history.set(this.version, {
      graph: kind.graph === true,
      baseline: kind.baseline === true,
      at: performance.now(),
      inputs: { files: this.files, excluded: this.excluded, config: this.config, loaded: this.loaded, branch: this.branch },
    });
  }

  /** Resuelve cuando se publicó un estado que incluye todo lo cambiado hasta ahora. */
  private settle(): Promise<void> {
    if (this.closed || this.settled >= this.version) return Promise.resolve();
    const want = this.version;
    const p = new Promise<void>((resolve, reject) => this.waiters.push({ want, resolve, reject }));
    if (!this.running) {
      this.running = true;
      this.runnerDone = (async () => {
        try {
          while (!this.closed && this.settled < this.version) await this.runOnce();
        } finally {
          this.running = false;
          if (this.closed) this.rejectWaiters();
        }
      })();
    }
    return p;
  }

  private rejectWaiters(): void {
    const err = new Error('La sesión está cerrada');
    for (const w of this.waiters.splice(0)) w.reject(err);
  }

  /** Primera versión > `v` que cambió el grafo. */
  private graphBumpAfter(v: number): number | undefined {
    for (const [k, b] of this.history) if (k > v && b.graph) return k;
    return undefined;
  }

  /** Primera línea base pedida y aún no tomada. */
  private pendingBaseline(): number | undefined {
    for (const [k, b] of this.history) if (k > this.baselineDone && b.baseline) return k;
    return undefined;
  }

  private graphDirtyAt(t: number): boolean {
    for (const [k, b] of this.history) if (k > this.graphDone && k <= t && b.graph) return true;
    return false;
  }

  /** El cambio más viejo sin publicar lleva demasiado esperando. */
  private overdue(): boolean {
    for (const [k, b] of this.history) if (k > this.settled) return performance.now() - b.at > this.timing.maxStaleMs;
    return false;
  }

  /** Se puede descartar la corrida en curso por un cambio nuevo. */
  private preemptible(): boolean {
    return this.pendingBaseline() === undefined && !this.overdue();
  }

  /**
   * Una corrida. Calcula el grafo con las entradas de `target0` y publica la foto de la última
   * versión que comparte ese grafo (cambios de rama o línea base no obligan a recalcularlo). Una
   * línea base pedida antes de un cambio del grafo se toma con el grafo de antes de ese cambio.
   */
  private async runOnce(): Promise<void> {
    const b = this.pendingBaseline();
    const pinned = b === undefined ? undefined : this.graphBumpAfter(b);
    const target0 = pinned === undefined ? this.version : pinned - 1;
    const inp = this.history.get(target0)!.inputs;
    const needGraph = this.graphDirtyAt(target0);
    let computed: { state: State; dropLoaded?: string } | undefined;
    try {
      if (needGraph) {
        const graphStale = (): boolean => this.closed || (this.graphBumpAfter(target0) !== undefined && this.preemptible());
        computed = await this.computeState(inp, graphStale);
      }
    } catch (e) {
      if (!(e instanceof StaleRun)) this.fail(target0, e);
      return;
    }
    const state = computed?.state ?? this.state;
    for (;;) {
      // la última versión con este mismo grafo
      const g = this.graphBumpAfter(target0);
      const target = pinned !== undefined ? target0 : g === undefined ? this.version : g - 1;
      const at = this.history.get(target)!.inputs;
      let takeBase = false;
      for (const [k, x] of this.history) if (k > this.baselineDone && k <= target && x.baseline) takeBase = true;
      const stale = (): boolean => this.closed || (this.version !== target && this.preemptible());
      try {
        const baseline = takeBase ? baselineOf(state) : this.baseline;
        const next = await runStepsAsync(this.buildSnapshotSteps(state, baseline, inp, at.branch), stale);
        const prev = this.snap;
        const patch = prev === undefined ? undefined : await runStepsAsync(diffSnapshotsSteps(prev, next), stale);
        if (stale()) throw new StaleRun();
        // ---- publicar (síncrono): estado, foto y patch de la misma versión
        this.state = state;
        this.baseline = baseline;
        if (needGraph) this.graphDone = target0;
        if (takeBase) this.baselineDone = target;
        if (computed?.dropLoaded !== undefined && this.loaded === inp.loaded) this.loaded = { unavailable: computed.dropLoaded };
        this.snap = next;
        this.settled = Math.max(this.settled, target);
        for (const k of [...this.history.keys()]) if (k <= target) this.history.delete(k);
        if (prev !== undefined && patch !== undefined && !isEmptyPatch(prev, patch)) this.emit(patch);
        this.finish(target);
        return;
      } catch (e) {
        if (!(e instanceof StaleRun)) {
          this.fail(target, e);
          return;
        }
        if (this.closed) return;
        // el grafo cambió: se empieza de nuevo; si no (rama o línea base), solo se rehace la foto
        if (this.graphBumpAfter(target0) !== undefined) return;
      }
    }
  }

  /**
   * La corrida falló: sus esperas reciben el error. El grafo sigue sucio (se reintenta con el
   * siguiente cambio); la línea base pedida hasta `target` se da por atendida (ya falló).
   */
  private fail(target: number, error: unknown): void {
    this.settled = Math.max(this.settled, target);
    this.baselineDone = Math.max(this.baselineDone, target);
    this.finish(target, error);
  }

  private finish(target: number, error?: unknown): void {
    const keep: typeof this.waiters = [];
    for (const w of this.waiters) {
      if (w.want > target) keep.push(w);
      else if (error === undefined) w.resolve();
      else w.reject(error);
    }
    this.waiters = keep;
  }

  private *buildSnapshotSteps(state: State, baseline: Baseline, inp: Inputs, branch: string | null): Steps<ProjectSnapshot> {
    const due = every(256);
    const { graph, hashes } = state;
    const sessionChanges: Record<NodeId, ChangeKind> = {};
    for (const [id, h] of hashes) {
      if (due()) yield;
      const base = baseline.hashes.get(id);
      if (base === undefined) sessionChanges[id] = 'added';
      else if (base !== h) sessionChanges[id] = 'modified';
    }
    const ghosts: GraphNode[] = [];
    for (const id of baseline.hashes.keys()) {
      if (due()) yield;
      if (graph.nodes.has(id)) continue;
      sessionChanges[id] = 'removed';
      const old = baseline.nodes.get(id)!;
      let parent = old.parent;
      while (parent !== null && !graph.nodes.has(parent)) parent = baseline.nodes.get(parent)?.parent ?? null;
      ghosts.push({ ...old, parent });
    }
    const skippedFiles = [...inp.files.values()]
      .filter((e) => e.facts.skipped)
      .map((e) => ({ file: e.facts.file, reason: e.facts.skipped! }))
      .sort((a, b) => (a.file < b.file ? -1 : 1));
    const nodes = [...graph.nodes.values()];
    yield;
    const edges = [...graph.edges.values()];
    yield;
    return yield* normalizeSnapshotSteps({
      root: this.root,
      nodes,
      edges,
      unresolved: graph.unresolved,
      metrics: state.metrics,
      violations: state.violations,
      cycles: state.cycles,
      sessionChanges,
      exact: state.exact,
      branch,
      config: inp.config,
      skippedFiles,
      excludedSwiftFiles: inp.excluded.size,
      project: this.project,
      ghosts,
    });
  }

  private emit(patch: SnapshotPatch): void {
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
    const onError = (e: unknown) => {
      if (!this.closed) console.warn(`vibechecker: error del vigilante: ${message(e)}`);
    };
    const project = watch(this.root, {
      ignoreInitial: true,
      ignored: (p: string) => ignoredRel(toPosix(relative(this.root, p))),
    });
    this.watchers.push(project);
    project.on('all', (event, p) => {
      const rel = toPosix(relative(this.root, p));
      const isDir = event === 'addDir' || event === 'unlinkDir';
      if (!isDir && !rel.endsWith('.swift')) return;
      // Un solo retraso para toda la ráfaga: un recálculo por ráfaga, no uno por archivo.
      this.watchDirty.add(rel);
      this.debounce('watch', this.timing.watchDebounceMs, () => {
        for (const f of this.watchDirty) this.dirty.add(f);
        this.watchDirty.clear();
        void this.flush().catch(onError);
        // Sin almacén conocido, guardar también es buen momento para volver a buscarlo.
        if (this.exactEnabled && this.store === null && Date.now() - this.lastLocate > 2000) this.background(this.armIndex(true), 'no se pudo buscar el índice');
      });
    });
    project.on('error', onError);

    if (this.head !== null) {
      const head = watch(this.head, { ignoreInitial: true });
      this.watchers.push(head);
      head.on('all', () => this.debounce('head', this.timing.watchDebounceMs, () => { void this.checkBranch().catch(onError); }));
      head.on('error', onError);
    }
    return new Promise((r) => project.once('ready', () => r()));
  }

  private checkBranch(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.enqueue(async () => {
      if (this.closed) return;
      const to = await readBranch(this.head);
      if (to === this.branch) return;
      const from = this.branch;
      this.branch = to;
      this.bump({});
      for (const l of [...this.branchListeners]) {
        try {
          l({ from, to });
        } catch (e) {
          console.error('vibechecker: un oyente de rama falló:', e);
        }
      }
    }).then(() => this.settle());
  }

  /**
   * Localiza el almacén del índice (como findIndexStore) y mueve el vigilante si cambió.
   * Mientras no haya almacén, se reintenta cada `indexPollMs`. Un build nuevo, o un almacén que
   * aparece o desaparece (Clean Build Folder), dispara refreshExact tras `indexDebounceMs`.
   * `refreshOnChange`: si el almacén cambió, pedir otra lectura del índice.
   */
  private armIndex(refreshOnChange: boolean): Promise<void> {
    if (!this.watching || !this.exactEnabled || this.closed) return Promise.resolve();
    this.arming ??= (async () => {
      this.lastLocate = Date.now();
      const home = this.exactOptions.home;
      const store = await findIndexStore(this.root, home === undefined ? {} : { home }).catch(() => null);
      if (this.closed) return;
      if (store !== this.store) {
        const old = this.indexWatcher;
        this.indexWatcher = undefined;
        this.store = store;
        if (old) {
          this.watchers.splice(this.watchers.indexOf(old), 1);
          await old.close();
        }
        if (store !== null && !this.closed) {
          // depth 2: <store>/v5/units/* (los records quedan fuera)
          const w = watch(store, { ignoreInitial: true, depth: 2 });
          this.indexWatcher = w;
          this.watchers.push(w);
          w.on('all', () => this.indexChanged());
          w.on('error', () => this.indexChanged()); // p. ej. el almacén se borró
          // Listo antes de seguir: un build que llegue antes de 'ready' contaría como archivo inicial.
          await new Promise<void>((r) => {
            const done = (): void => {
              const i = this.onClose.indexOf(done);
              if (i >= 0) this.onClose.splice(i, 1);
              r();
            };
            this.onClose.push(done);
            w.once('ready', done);
          });
        }
        if (refreshOnChange && store !== null) this.indexChanged();
      }
      if (this.store === null && this.poll === undefined && !this.closed) {
        this.poll = setInterval(() => { this.background(this.armIndex(true), 'no se pudo buscar el índice'); }, this.timing.indexPollMs);
        this.poll.unref();
      } else if (this.store !== null && this.poll !== undefined) {
        clearInterval(this.poll);
        this.poll = undefined;
      }
    })().finally(() => { this.arming = undefined; });
    return this.arming;
  }

  private indexChanged(): void {
    this.debounce('index', this.timing.indexDebounceMs, () => {
      this.background(this.refreshExact(), 'no se pudo releer el índice');
    });
  }

  /** Tarea en segundo plano: un fallo se avisa (como los demás de la sesión), nunca queda sin atrapar. */
  private background(p: Promise<unknown>, what: string): void {
    p.catch((e: unknown) => {
      if (!this.closed) console.warn(`vibechecker: ${what}: ${message(e)}`);
    });
  }
}

/**
 * Llamadas sin resolver cuyo nodo `from` sigue vivo. Respaldo: resolve solo las emite desde nodos
 * existentes, pero un grafo fusionado no debe mostrar nunca una llamada de un nodo que ya no está.
 */
export function livingUnresolved(g: Graph): UnresolvedCall[] {
  return g.unresolved.filter((u) => g.nodes.has(u.from));
}

/**
 * Sin aristas colgantes: ambos extremos vivos y candidatas solo entre nodos vivos. Una ambigua
 * con una sola candidata viva pasa a probable hacia ella; sin candidatas vivas, se descarta.
 * Las listas de candidatas se comparten (y están congeladas): se revisan una vez por lista.
 */
export function livingEdges(g: Graph): Map<string, GraphEdge> {
  return runSteps(livingEdgesSteps(g));
}

/** `livingEdges` por pasos (cede cada tanto); misma salida. */
export function* livingEdgesSteps(g: Graph): Steps<Map<string, GraphEdge>> {
  const due = every(256);
  const alive = new Map<readonly NodeId[], NodeId[] | null>(); // null = todas vivas
  const out = new Map<string, GraphEdge>();
  for (const [id, e] of g.edges) {
    if (due()) yield;
    if (!g.nodes.has(e.from)) continue;
    const cands = e.candidates;
    if (cands === undefined) {
      if (g.nodes.has(e.to)) out.set(id, e);
      continue;
    }
    let living = alive.get(cands);
    if (living === undefined) {
      living = cands.every((c) => g.nodes.has(c)) ? null : cands.filter((c) => g.nodes.has(c));
      alive.set(cands, living);
    }
    if (living === null && g.nodes.has(e.to)) {
      out.set(id, e);
      continue;
    }
    const list = living ?? cands;
    if (list.length === 0) continue;
    const to = list.includes(e.to) ? e.to : list[0]!;
    const { candidates: _drop, ...rest } = e;
    const next: GraphEdge = list.length === 1
      ? { ...rest, id: edgeId(e.from, to, e.kind), to, confidence: e.confidence === 'ambiguous' ? 'probable' : e.confidence }
      : { ...rest, id: edgeId(e.from, to, e.kind), to, candidates: [...list] };
    // si ya hay una arista con ese id, se queda la que existe
    if (next.id !== id && (g.edges.has(next.id) || out.has(next.id))) continue;
    out.set(next.id, next);
  }
  return out;
}
