// Recálculo cooperativo: el bucle de eventos sigue libre, las corridas nunca se solapan y solo
// se publica el último estado coherente.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateProject } from '../../bench/generate.js';
import type { ProjectSnapshot, SnapshotPatch } from '../../src/core/snapshot.js';

// Cuenta corridas concurrentes de las métricas (una por recálculo), cuándo empieza cada resolve
// (inicio de un recálculo) y permite hacer fallar una corrida.
const runs = vi.hoisted(() => ({
  active: 0, maxActive: 0, started: 0, resolves: 0, fail: false,
  /** Retrasos de E/S por sufijo de ruta (para abrir ventanas de carrera a voluntad). */
  slowStat: new Map<string, number>(), slowRead: new Map<string, number>(), statHits: 0,
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const orig = await importOriginal<typeof import('node:fs/promises')>();
  const delay = (m: Map<string, number>, p: unknown) => {
    for (const [suffix, ms] of m) if (String(p).endsWith(suffix)) return new Promise((r) => setTimeout(r, ms));
    return undefined;
  };
  return {
    ...orig,
    stat: (async (p: string, ...rest: unknown[]) => {
      const wait = delay(runs.slowStat, p);
      if (wait) {
        runs.statHits++;
        runs.slowStat.clear(); // una sola vez
        await wait;
      }
      return (orig.stat as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof orig.stat,
    readFile: (async (p: string, ...rest: unknown[]) => {
      await delay(runs.slowRead, p);
      return (orig.readFile as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof orig.readFile,
  };
});
vi.mock('../../src/lang/swift/resolve.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/lang/swift/resolve.js')>();
  return {
    ...orig,
    resolveSteps: function* (...args: Parameters<typeof orig.resolveSteps>) {
      runs.resolves++;
      return yield* orig.resolveSteps(...args);
    },
  };
});
vi.mock('../../src/core/metrics.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/core/metrics.js')>();
  return {
    ...orig,
    computeMetricsSteps: function* (...args: Parameters<typeof orig.computeMetricsSteps>) {
      if (runs.fail) throw new Error('fallo de prueba');
      runs.started++;
      runs.active++;
      runs.maxActive = Math.max(runs.maxActive, runs.active);
      try {
        return yield* orig.computeMetricsSteps(...args);
      } finally {
        runs.active--;
      }
    },
  };
});

const { ProjectSession } = await import('../../src/core/session.js');
const { startServer } = await import('../../src/server/server.js');

const FILES = 400;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fileOf = (f: number, i = 2) => `Sources/Bench/Feature${f}/Domain/F${f}Item${i}.swift`;
/** Espera a que empiece un recálculo nuevo (un resolve después de `since`). */
const recomputeStarted = (since: number) =>
  vi.waitFor(() => expect(runs.resolves).toBeGreaterThan(since), { timeout: 10_000, interval: 1 });
async function restore(): Promise<void> {
  for (const [rel, text] of originals) await writeFile(join(dir, rel), text);
  originals.clear();
}

/** Lo que depende solo del código (sin línea base ni rama). */
const content = (s: ProjectSnapshot) => JSON.stringify({
  nodes: s.nodes, edges: s.edges, unresolved: s.unresolved, metrics: s.metrics,
  violations: s.violations, cycles: s.cycles, exact: s.exact, config: s.config, skippedFiles: s.skippedFiles,
});

let dir: string;
const originals = new Map<string, string>();

async function edit(rel: string, member: string): Promise<void> {
  const abs = join(dir, rel);
  const text = originals.get(rel) ?? (await readFile(abs, 'utf8'));
  originals.set(rel, text);
  const type = /struct (\w+)/.exec(text)![1]!;
  await writeFile(abs, `${text}\nextension ${type} {\n    func ${member}() -> Int { id }\n}\n`);
}

beforeAll(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'vc-yield-')), 'p');
  await mkdir(dir);
  await generateProject(dir, FILES, 80);
}, 60_000);
afterAll(() => rm(join(dir, '..'), { recursive: true, force: true }));

describe('ProjectSession: recálculo cooperativo', () => {
  it('rapid saves during a recompute: no overlapping runs, one patch, same result as a fresh open', async () => {
    // sin el tope de espera (bounded staleness), para que la carga de la máquina no lo active
    const s = await ProjectSession.open(dir, { watch: false, exact: false, timing: { maxStaleMs: 60_000 } });
    const before = s.snapshot();
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    runs.started = 0;
    runs.maxActive = 0;
    try {
      const files = [3, 7, 11].map(fileOf);
      for (const [i, f] of files.entries()) await edit(f, `rapid${i}`);
      const done: Promise<void>[] = [];
      for (const f of files) {
        const started = runs.started;
        done.push(s.fileChanged(f));
        // el siguiente guardado llega con el recálculo de este ya en marcha
        if (f !== files.at(-1)) await vi.waitFor(() => expect(runs.started).toBeGreaterThan(started), { timeout: 10_000, interval: 1 });
      }
      await Promise.all(done);
      expect(runs.maxActive).toBe(1);
      expect(runs.started).toBeGreaterThanOrEqual(2); // hubo al menos una corrida descartada
      expect(patches).toHaveLength(1); // solo el estado final
      const fresh = await ProjectSession.open(dir, { watch: false, exact: false });
      try {
        expect(content(s.snapshot())).toBe(content(fresh.snapshot()));
      } finally {
        await fresh.close();
      }
      expect(s.snapshot().nodes.length).toBeGreaterThan(before.nodes.length);
    } finally {
      await s.close();
      for (const [rel, text] of originals) await writeFile(join(dir, rel), text);
      originals.clear();
    }
  }, 60_000);

  it('a baseline reset that arrives mid-recompute resolves only after a state that includes it', async () => {
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    try {
      await edit(fileOf(9), 'baseline');
      const since = runs.resolves;
      const changed = s.fileChanged(fileOf(9));
      await recomputeStarted(since);
      await s.resetBaseline();
      // el estado publicado ya tiene la edición y la línea base nueva
      expect(s.snapshot().nodes.some((n) => n.name === 'baseline()')).toBe(true);
      expect(s.snapshot().sessionChanges).toEqual({});
      await changed;
      expect(patches).toHaveLength(1);
    } finally {
      await s.close();
      for (const [rel, text] of originals) await writeFile(join(dir, rel), text);
      originals.clear();
    }
  }, 60_000);

  it('serves an HTTP request while a long recompute runs', async () => {
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    const web = join(dir, '..', 'web');
    await mkdir(web, { recursive: true });
    await writeFile(join(web, 'index.html'), '<!doctype html><title>vc</title>');
    const server = await startServer(s, { port: 0, webDir: web, exec: async () => {} });
    try {
      await (await fetch(server.url)).arrayBuffer(); // calienta fetch (carga perezosa del cliente)
      await edit(fileOf(5), 'served');
      let recomputed = 0;
      const since = runs.resolves;
      const changed = s.fileChanged(fileOf(5)).then(() => { recomputed = performance.now(); });
      await recomputeStarted(since);
      // una ruta con llave barata de servir: lo que se mide es si el servidor atiende, no el JSON
      const res = await fetch(server.url);
      const answered = performance.now();
      expect(res.status).toBe(200);
      await res.arrayBuffer();
      expect(recomputed).toBe(0); // la respuesta llegó antes de que terminara el recálculo
      await changed;
      expect(recomputed).toBeGreaterThan(answered);
    } finally {
      await server.close();
      await s.close();
      for (const [rel, text] of originals) await writeFile(join(dir, rel), text);
      originals.clear();
    }
  }, 60_000);

  it('a baseline reset enqueued before a multi-file flush takes none of that flush\'s edits', async () => {
    // Capa exacta sin ayudante: cada recálculo pasa por mtimes(). Un stat lento ahí deja la corrida
    // esperando mientras llegan la línea base y el lote; cada archivo del lote se lee lento, así
    // que una corrida que empiece a media ráfaga lo vería a medias.
    const s = await ProjectSession.open(dir, { watch: false, exact: true, exactOptions: { helper: '/nonexistent-helper' } });
    await s.refreshExact();
    const uniq: string[] = [];
    for (let f = 2; f < 8; f++) uniq.push(fileOf(f, 3)); // 6 archivos
    try {

      const visible: number[] = [];
      s.onPatch(() => visible.push(s.snapshot().nodes.filter((n) => n.name.startsWith('batch')).length));
      await edit(fileOf(1), 'trigger');
      for (const [i, f] of uniq.entries()) await edit(f, `batch${i}`);
      const since = runs.resolves;
      runs.slowStat.set(fileOf(12, 5), 300); // solo lo toca mtimes() (no está en el lote)
      for (const f of uniq) runs.slowRead.set(f, 100);
      const hits = runs.statHits;
      const p1 = s.fileChanged(fileOf(1)); // el grafo queda sucio: hay un recálculo en marcha
      await recomputeStarted(since);
      // la corrida espera dentro de mtimes(): ahí llegan la línea base y el lote
      await vi.waitFor(() => expect(runs.statHits).toBeGreaterThan(hits), { timeout: 10_000, interval: 1 });
      const p2 = s.resetBaseline(); // pedida antes del lote
      const p3 = Promise.all(uniq.map((f) => s.fileChanged(f))); // un solo flush de muchos archivos
      let atReset = -1;
      void p2.then(() => { atReset = s.snapshot().nodes.filter((n) => n.name.startsWith('batch')).length; });
      await Promise.all([p1, p2, p3]);
      expect(atReset).toBe(0); // la foto de la línea base no vio nada del lote
      for (const v of visible) expect([0, uniq.length]).toContain(v); // nunca un lote a medias
      const changes = s.snapshot().sessionChanges;
      const added = s.snapshot().nodes.filter((n) => n.name.startsWith('batch'));
      expect(added).toHaveLength(uniq.length);
      for (const n of added) expect(changes[n.id], n.id).toBe('added'); // todo el lote quedó fuera de la base
      expect(s.snapshot().nodes.some((n) => n.name === 'trigger()')).toBe(true);
      expect(Object.values(changes).filter((c) => c === 'added')).toHaveLength(uniq.length); // trigger() ya está en la base
    } finally {
      runs.slowStat.clear();
      runs.slowRead.clear();
      await s.close();
      await restore();
    }
  }, 60_000);

  it('saves spaced at half a recompute still publish: bounded staleness', async () => {
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    try {
      await edit(fileOf(1), 'warm');
      const t = performance.now();
      await s.fileChanged(fileOf(1));
      const runMs = performance.now() - t;
      const patches: number[] = [];
      s.onPatch(() => patches.push(performance.now()));
      const start = performance.now();
      let firstAt = 0;
      const waits: Promise<void>[] = [];
      for (let i = 0; performance.now() - start < 3000; i++) {
        await edit(fileOf(2 + (i % 5)), `save${i}`);
        const p = s.fileChanged(fileOf(2 + (i % 5)));
        if (i === 0) void p.then(() => { firstAt = performance.now(); });
        waits.push(p);
        await sleep(runMs / 2);
      }
      const burstEnd = performance.now();
      // nunca más de ~1 s sin publicar durante la ráfaga, y la primera espera no se queda colgada
      const points = [start, ...patches.filter((x) => x < burstEnd), burstEnd];
      const gaps = points.slice(1).map((x, i) => x - points[i]!);
      expect(Math.max(...gaps)).toBeLessThan(1000 + runMs);
      expect(firstAt).toBeGreaterThan(0);
      expect(firstAt - start).toBeLessThan(1000 + runMs);
      await Promise.all(waits);
    } finally {
      await s.close();
      await restore();
    }
  }, 60_000);

  it('an error inside a run rejects its waiters and the next change recovers', async () => {
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    try {
      await edit(fileOf(4), 'broken');
      runs.fail = true;
      await expect(s.fileChanged(fileOf(4))).rejects.toThrow('fallo de prueba');
      runs.fail = false;
      await edit(fileOf(6), 'fixed');
      await s.fileChanged(fileOf(6));
      const names = s.snapshot().nodes.map((n) => n.name);
      expect(names).toContain('broken()');
      expect(names).toContain('fixed()');
    } finally {
      runs.fail = false;
      await s.close();
      await restore();
    }
  }, 60_000);

  it('close during a run rejects pending waiters with a closed-session error', async () => {
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
    try {
      await edit(fileOf(8), 'closing');
      const since = runs.resolves;
      const pending = s.fileChanged(fileOf(8));
      const settled = pending.then(() => 'resolved', (e: Error) => e.message);
      await recomputeStarted(since);
      await s.close();
      expect(await settled).toMatch(/cerrada/);
      await expect(s.resetBaseline()).resolves.toBeUndefined();
    } finally {
      await s.close();
      await restore();
    }
  }, 60_000);
});
