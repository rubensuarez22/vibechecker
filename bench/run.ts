// `npm run bench`: compuerta de rendimiento de §5.1 sobre un proyecto sintético del tamaño del de referencia.
// Imprime `open`, `patch` (mediana) y `exact-merge-max-block`; sale con 1 si alguna meta falla.
// Los detalles (máximos, tiempos del build y del índice) van a stderr con prefijo `#`.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ProjectSession } from '../src/core/session.js';
import { findHelper } from '../src/lang/swift/exactIndex.js';
import { gateFailures, median, recordMaxDelay } from './gate.js';
import { generateProject } from './generate.js';

const execFileP = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const WORK = join(HERE, '.work'); // git-ignored
const PROJECT = join(WORK, 'project');
const PARAMS = join(WORK, 'params.json');
const BUILD_STAMP = join(WORK, 'build.json');
const FILES = 800;
const LINES = 80;
const EDITS = 7;
const EXACT_EDITS = 3;
const PERIOD_MS = 10;

const note = (s: string): void => { process.stderr.write(`# ${s}\n`); };
const ms = (v: number): string => `${Math.round(v)} ms`;

async function swiftFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await swiftFiles(p)));
    else if (e.name.endsWith('.swift')) out.push(p);
  }
  return out;
}

/** Hash del contenido de las fuentes (Package.swift + .swift), en orden estable. */
async function sourcesHash(): Promise<string> {
  const h = createHash('sha1');
  const files = [join(PROJECT, 'Package.swift'), ...(await swiftFiles(join(PROJECT, 'Sources'))).sort()];
  for (const f of files) h.update(relative(PROJECT, f)).update('\0').update(await readFile(f)).update('\0');
  return h.digest('hex');
}

const readJson = async (p: string): Promise<Record<string, unknown> | null> =>
  readFile(p, 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>, () => null);

/** Genera el proyecto, o reutiliza el anterior si el generador, los parámetros y las fuentes coinciden. */
async function ensureProject(): Promise<void> {
  await mkdir(WORK, { recursive: true });
  const generator = createHash('sha1').update(await readFile(join(HERE, 'generate.ts'))).digest('hex');
  const prev = await readJson(PARAMS);
  const marker = await stat(join(PROJECT, '.vibechecker-bench')).then(() => true, () => false);
  if (marker && prev?.['files'] === FILES && prev['lines'] === LINES && prev['generator'] === generator) {
    try {
      if ((await sourcesHash()) === prev['sources']) {
        note(`reusing ${relative(process.cwd(), PROJECT)}`);
        return;
      }
    } catch { /* se regenera */ }
  }
  const t = performance.now();
  await generateProject(PROJECT, FILES, LINES);
  await writeFile(PARAMS, JSON.stringify({ files: FILES, lines: LINES, generator, sources: await sourcesHash() }));
  note(`generated ${FILES} files x ${LINES} lines in ${ms(performance.now() - t)}`);
}

/** Un tipo a mitad del proyecto, para editarlo. */
function midFile(feature: number): string {
  return `Sources/Bench/Feature${feature}/Domain/F${feature}Item5.swift`;
}

/** Agrega un miembro al tipo (en una extensión al final del archivo) y mide fileChanged → onPatch. */
async function timedEdits(s: ProjectSession, rel: string, count: number, tag: string): Promise<number[]> {
  const abs = join(PROJECT, rel);
  const original = await readFile(abs, 'utf8');
  const before = await stat(abs);
  const type = /struct (\w+)/.exec(original)![1]!;
  const times: number[] = [];
  try {
    let text = original;
    for (let i = 0; i < count; i++) {
      text += `\nextension ${type} {\n    func ${tag}${i}() -> Int { id + ${i} }\n}\n`;
      await writeFile(abs, text);
      const patched = new Promise<number>((res) => {
        const off = s.onPatch(() => { off(); res(performance.now()); });
      });
      const t0 = performance.now();
      await s.fileChanged(rel);
      times.push((await Promise.race([patched, timeout(10_000, `no patch after editing ${rel}`)])) - t0);
    }
  } finally {
    await writeFile(abs, original);
    // mismo mtime de antes: el índice compilado de este archivo sigue fresco en la próxima corrida
    await utimes(abs, before.atime, before.mtime);
    await s.fileChanged(rel);
  }
  return times;
}

const timeout = (t: number, msg: string): Promise<never> =>
  new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), t).unref());

/** Mide la capa rápida: primer mapa y guardar → patch. */
async function fastPhase(): Promise<{ open: number; patch: number; block: number }> {
  const t0 = performance.now();
  const s = await ProjectSession.open(PROJECT, { watch: false, exact: false });
  const open = performance.now() - t0;
  try {
    note(`first map: ${s.snapshot().nodes.length} nodes, ${s.snapshot().edges.length} edges`);
    // Referencia: bloqueo del bucle de eventos en los recálculos sin capa exacta (no es parte de la compuerta).
    const rec = recordMaxDelay(PERIOD_MS, performance.now());
    const timer = setInterval(() => rec.tick(performance.now()), PERIOD_MS);
    let times: number[];
    try {
      times = await timedEdits(s, midFile(20), EDITS, 'benchPatch');
    } finally {
      clearInterval(timer);
    }
    note(`patch samples: ${times.map(ms).join(', ')} (gate = median, max ${ms(Math.max(...times))})`);
    note(`max block during fast-only patches (reference, not gated): ${ms(rec.max())}`);
    return { open, patch: median(times), block: rec.max() };
  } finally {
    await s.close();
  }
}

async function hasSwift(): Promise<boolean> {
  try {
    await execFileP('swift', ['--version'], { timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

class BuildFailed extends Error {}

/** Compila el paquete generado una vez (para el índice); se omite si ya hay índice de estas fuentes. */
async function ensureIndex(): Promise<void> {
  const units = await stat(join(PROJECT, '.build/out/v5/units')).then((s) => s.isDirectory(), () => false);
  const sources = await sourcesHash();
  const stamp = await readJson(BUILD_STAMP);
  if (units && stamp?.['sources'] === sources) {
    note('reusing swift build index');
    return;
  }
  const t = performance.now();
  try {
    await execFileP('swift', ['build'], { cwd: PROJECT, timeout: 600_000, maxBuffer: 64 << 20 });
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const line = (err.stderr ?? '').split('\n').find((l) => /error:/.test(l)) ?? err.message ?? String(e);
    throw new BuildFailed(line.trim().slice(0, 160));
  }
  await writeFile(BUILD_STAMP, JSON.stringify({ sources }));
  note(`swift build in ${ms(performance.now() - t)}`);
}

/** Mayor bloqueo del bucle de eventos mientras corre la capa exacta (refresh + recálculos con hechos exactos). */
async function exactPhase(): Promise<number | string> {
  if (process.platform !== 'darwin') return `n/a (exact layer is macOS-only; platform ${process.platform})`;
  if (!(await hasSwift())) return 'n/a (swift not found)';
  if (!(await findHelper())) {
    note('warning: the index helper is not built (cd swift-helper && swift build -c release): the exact layer cannot load');
    return 'n/a (index helper not built)';
  }
  try {
    await ensureIndex();
  } catch (e) {
    if (e instanceof BuildFailed) return `n/a (swift build failed: ${e.message})`;
    throw e;
  }
  const s = await ProjectSession.open(PROJECT, { watch: false, exact: true });
  const rec = recordMaxDelay(PERIOD_MS, performance.now());
  const timer = setInterval(() => rec.tick(performance.now()), PERIOD_MS);
  try {
    // open ya lanzó la lectura del índice; esto espera esa lectura y una más.
    const t = performance.now();
    await s.refreshExact();
    const refresh = performance.now() - t;
    const ex = s.snapshot().exact;
    if (!ex.available) return `n/a (exact layer unavailable: ${ex.reason ?? 'unknown'})`;
    // sin archivos indexados la medida no ejercita la capa exacta: no se confía en ella
    if (ex.indexedFiles === 0) return 'n/a (exact layer loaded but indexed no files)';
    const afterRefresh = rec.max();
    note(`exact refresh: ${ms(refresh)}, indexed ${ex.indexedFiles}, stale ${ex.staleFiles}, max block ${ms(afterRefresh)}`);
    rec.reset(performance.now());
    const times = await timedEdits(s, midFile(21), EXACT_EDITS, 'benchExact');
    note(`patch with exact facts: ${times.map(ms).join(', ')}, max block ${ms(rec.max())}`);
    return Math.max(afterRefresh, rec.max());
  } finally {
    clearInterval(timer);
    await s.close();
  }
}

async function main(): Promise<void> {
  await ensureProject();
  const { open, patch, block: fastBlock } = await fastPhase();
  console.log(`open: ${Math.round(open)} ms`);
  console.log(`patch: ${Math.round(patch)} ms`);
  const block = await exactPhase();
  console.log(typeof block === 'number' ? `exact-merge-max-block: ${Math.round(block)} ms` : `exact-merge-max-block: ${block}`);
  if (typeof block === 'number') {
    note(`exact-phase max block ${ms(block)} vs fast-only ${ms(fastBlock)} (delta ${block - fastBlock >= 0 ? '+' : ''}${ms(block - fastBlock)})`);
  }
  const failures = gateFailures({ open, patch, block: typeof block === 'number' ? block : null });
  if (failures.length > 0) {
    note(`FAIL: ${failures.join('; ')}`);
    process.exitCode = 1;
  }
}

await main();
