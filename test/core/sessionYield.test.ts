// Recálculo cooperativo: el bucle de eventos sigue libre, las corridas nunca se solapan y solo
// se publica el último estado coherente.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateProject } from '../../bench/generate.js';
import type { ProjectSnapshot, SnapshotPatch } from '../../src/core/snapshot.js';

// Cuenta corridas concurrentes de las métricas (una por recálculo).
const runs = vi.hoisted(() => ({ active: 0, maxActive: 0, started: 0 }));
vi.mock('../../src/core/metrics.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../../src/core/metrics.js')>();
  return {
    ...orig,
    computeMetricsSteps: function* (...args: Parameters<typeof orig.computeMetricsSteps>) {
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
const fileOf = (f: number) => `Sources/Bench/Feature${f}/Domain/F${f}Item2.swift`;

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
    const s = await ProjectSession.open(dir, { watch: false, exact: false });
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
      const changed = s.fileChanged(fileOf(9));
      await sleep(15);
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
      const changed = s.fileChanged(fileOf(5)).then(() => { recomputed = performance.now(); });
      await sleep(20); // el recálculo ya empezó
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
});
