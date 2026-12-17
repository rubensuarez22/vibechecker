import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ExactFacts, ExactIndexer, ExactOccurrence, ExactSymbol } from '../analyzer.js';

const execFileP = promisify(execFile);

/** Símbolo exacto con los campos extra que emite el ayudante. */
export interface ExactSymbolEx extends ExactSymbol {
  parentUsr?: string;
  implicit?: boolean;
}

export interface ExactLoadOptions {
  home?: string;
  helper?: string;
  lib?: string;
  platform?: NodeJS.Platform;
  /** Tiempo máximo del ayudante (ms); por defecto 120 s. */
  timeoutMs?: number;
  /** Carpeta padre del directorio temporal `--db`; por defecto el tmp del sistema. */
  tmpDir?: string;
  /** Longitud máxima de una línea de salida (bytes); por defecto 8 MiB. */
  maxLineBytes?: number;
  /** Al abortarse, se mata al ayudante y la carga devuelve `unavailable`. */
  signal?: AbortSignal;
}

const HELPER_NAME = 'vibechecker-swift-index';
const HELPER_TIMEOUT_MS = 120_000;
const MAX_LINE_BYTES = 8 << 20;
const BATCH = 2000;
// src/lang/swift y dist/lang/swift están a tres niveles de la raíz del repo.
const REPO = fileURLToPath(new URL('../../../', import.meta.url));

const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const canExec = (p: string) => access(p, constants.X_OK).then(() => true, () => false);
const canRead = (p: string) => access(p, constants.R_OK).then(() => true, () => false);
const real = (p: string) => realpath(p).catch(() => resolve(p));

function inside(root: string, p: string): boolean {
  return p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * `WorkspacePath` de un info.plist de DerivedData (XML o binario). Con `-extract … raw`, no con
 * `-convert json`: los plist reales llevan `LastAccessedDate` y un <date> no se convierte a JSON.
 */
async function readWorkspacePath(file: string): Promise<string | null> {
  try {
    const { stdout } = await execFileP('plutil', ['-extract', 'WorkspacePath', 'raw', '-o', '-', file], { maxBuffer: 1 << 22 });
    const ws = stdout.replace(/\r?\n$/, '');
    return ws === '' ? null : ws;
  } catch {
    return null;
  }
}

/** Localiza el almacén de índice: DerivedData de Xcode, SwiftPM clásico o `.build/out` (swiftbuild). */
export async function findIndexStore(projectRoot: string, opts: { home?: string } = {}): Promise<string | null> {
  const root = await real(projectRoot);
  const derived = join(opts.home ?? homedir(), 'Library/Developer/Xcode/DerivedData');
  let entries: string[] = [];
  try {
    entries = await readdir(derived);
  } catch {
    /* sin DerivedData */
  }
  // Varias carpetas pueden apuntar al mismo proyecto (clones, builds viejos): gana el almacén más
  // nuevo (fecha de `v5/units`, o de la carpeta DataStore si no la tiene); empate -> orden alfabético.
  let newest: { store: string; at: number } | null = null;
  for (const e of entries.sort()) {
    const plist = join(derived, e, 'info.plist');
    if (!(await canRead(plist))) continue;
    const ws = await readWorkspacePath(plist);
    if (ws === null) continue;
    if (!inside(root, await real(ws)) && !inside(resolve(projectRoot), resolve(ws))) continue;
    const store = join(derived, e, 'Index.noindex', 'DataStore');
    if (!(await isDir(store))) continue;
    const at = await stat(join(store, 'v5', 'units')).then((s) => s.mtimeMs, () => stat(store).then((s) => s.mtimeMs, () => 0));
    if (newest === null || at > newest.at) newest = { store, at };
  }
  if (newest) return newest.store;

  const build = join(projectRoot, '.build');
  try {
    for (const e of (await readdir(build)).sort()) {
      const store = join(build, e, 'debug', 'index', 'store');
      if (await isDir(store)) return store;
    }
  } catch {
    /* sin .build */
  }
  const plain = join(build, 'debug', 'index', 'store');
  if (await isDir(plain)) return plain;
  const out = join(build, 'out');
  if (await isDir(join(out, 'v5', 'units'))) return out;
  return null;
}

/** Ruta de libIndexStore.dylib del toolchain activo, o null. */
export async function findIndexStoreLib(): Promise<string | null> {
  const rel = 'lib/libIndexStore.dylib';
  try {
    const { stdout } = await execFileP('xcode-select', ['-p'], { timeout: 10_000 });
    const p = join(stdout.trim(), 'Toolchains/XcodeDefault.xctoolchain/usr', rel);
    if (await canRead(p)) return p;
  } catch {
    /* sin xcode-select */
  }
  try {
    const { stdout } = await execFileP('xcrun', ['--find', 'swift'], { timeout: 10_000 });
    const p = join(dirname(stdout.trim()), '..', rel);
    if (await canRead(p)) return resolve(p);
  } catch {
    /* sin xcrun */
  }
  return null;
}

/** Ejecutable del ayudante: opción, env VIBECHECKER_SWIFT_INDEX o los builds del repo. */
export async function findHelper(opts: { helper?: string } = {}): Promise<string | null> {
  const explicit = opts.helper ?? process.env['VIBECHECKER_SWIFT_INDEX'];
  if (explicit) return (await canExec(explicit)) ? explicit : null;
  const pkg = join(REPO, 'swift-helper');
  for (const c of [
    join(pkg, '.build/out/Products/Release', HELPER_NAME),
    join(pkg, '.build/release', HELPER_NAME),
    join(pkg, '.build/out/Products/Debug', HELPER_NAME),
    join(pkg, '.build/debug', HELPER_NAME),
  ]) {
    if (await canExec(c)) return c;
  }
  return null;
}

class HelperError extends Error {}

const tick = () => new Promise<void>((r) => setImmediate(r));
const bad = (line: string) => new HelperError(`salida no válida: ${line.slice(0, 80)}`);
const str = (v: unknown, line: string): string => {
  if (typeof v !== 'string') throw bad(line);
  return v;
};
const num = (v: unknown, line: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(line);
  return v;
};

/** Corre el ayudante y parsea su NDJSON por lotes sin bloquear el bucle de eventos. */
async function runHelper(
  helper: string,
  args: string[],
  toRel: (abs: string) => string | null,
  timeoutMs: number,
  maxLine: number,
  signal?: AbortSignal,
): Promise<ExactFacts> {
  const symbols: ExactSymbolEx[] = [];
  const occurrences: ExactOccurrence[] = [];
  const unitDates = new Map<string, number>();
  let errorMessage: string | undefined;

  const handle = (line: string): void => {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw bad(line);
    }
    if (typeof v !== 'object' || v === null) throw bad(line);
    const o = v as Record<string, unknown>;
    switch (o['t']) {
      case 'error':
        errorMessage = typeof o['message'] === 'string' ? o['message'] : 'error desconocido';
        return;
      case 'symbol': {
        const s: ExactSymbolEx = {
          usr: str(o['usr'], line),
          name: str(o['name'], line),
          kind: str(o['kind'], line),
          file: str(o['file'], line),
          line: num(o['line'], line),
        };
        const file = toRel(s.file);
        if (file === null) return;
        s.file = file;
        if (typeof o['parentUsr'] === 'string') s.parentUsr = o['parentUsr'];
        if (o['implicit'] === true) s.implicit = true;
        symbols.push(s);
        return;
      }
      case 'occ': {
        if (!Array.isArray(o['roles'])) throw bad(line);
        const occ: ExactOccurrence = {
          usr: str(o['usr'], line),
          file: str(o['file'], line),
          line: num(o['line'], line),
          roles: o['roles'].map((r) => str(r, line)),
        };
        const file = toRel(occ.file);
        if (file === null) return;
        occ.file = file;
        if (typeof o['containerUsr'] === 'string') occ.containerUsr = o['containerUsr'];
        if (typeof o['relatedUsr'] === 'string') occ.relatedUsr = o['relatedUsr'];
        occurrences.push(occ);
        return;
      }
      case 'unit': {
        const abs = str(o['file'], line);
        const at = num(o['indexedAt'], line);
        const file = toRel(abs);
        if (file !== null) unitDates.set(file, at);
        return;
      }
      default:
        throw bad(line);
    }
  };

  const child = spawn(helper, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let timedOut = false;
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    if (stderr.length < 4000) stderr += d;
  });
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, timeoutMs);
  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
    child.kill('SIGKILL');
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();

  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res, rej) => {
    child.once('error', rej);
    child.once('close', (code, signal) => res({ code, signal }));
  });
  exit.catch(() => undefined);

  try {
    let parseError: HelperError | undefined;
    try {
      child.stdout.setEncoding('utf8');
      let buf = '';
      let pending: string[] = [];
      const drain = async (): Promise<void> => {
        for (let i = 0; i < pending.length; i += BATCH) {
          for (const l of pending.slice(i, i + BATCH)) if (l.trim()) handle(l);
          await tick();
        }
        pending = [];
      };
      for await (const chunk of child.stdout as AsyncIterable<string>) {
        buf += chunk;
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        if (buf.length > maxLine || parts.some((l) => l.length > maxLine)) {
          throw new HelperError('línea de salida demasiado larga');
        }
        pending.push(...parts);
        if (pending.length >= BATCH) await drain();
      }
      if (buf.trim()) pending.push(buf);
      await drain();
    } catch (e) {
      if (!(e instanceof HelperError)) throw e;
      parseError = e;
      child.kill('SIGKILL');
    }

    let res: { code: number | null; signal: NodeJS.Signals | null };
    try {
      res = await exit;
    } catch (e) {
      throw new HelperError(e instanceof Error ? e.message : String(e));
    }
    if (aborted) throw new HelperError('cancelado');
    if (timedOut) throw new HelperError(`tardó más de ${Math.round(timeoutMs / 100) / 10} s`);
    if (parseError) throw parseError;
    if (errorMessage !== undefined) throw new HelperError(errorMessage);
    if (res.signal) throw new HelperError(`terminó por la señal ${res.signal}`);
    if (res.code !== 0) throw new HelperError(stderr.trim().split('\n')[0] || `código de salida ${res.code}`);
  } catch (e) {
    if (e instanceof HelperError) throw e;
    throw new HelperError(e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    child.kill('SIGKILL'); // no-op si ya terminó
  }
  return { symbols, occurrences, unitDates };
}

export const swiftExact: ExactIndexer & {
  load(root: string, files: string[], opts?: ExactLoadOptions): Promise<ExactFacts | { unavailable: string }>;
} = {
  language: 'swift',
  async load(projectRoot: string, files: string[], opts: ExactLoadOptions = {}) {
    if ((opts.platform ?? process.platform) !== 'darwin') return { unavailable: 'Swift exacto solo en macOS' };
    const store = await findIndexStore(projectRoot, opts.home === undefined ? {} : { home: opts.home });
    if (!store) return { unavailable: 'No se encontró el índice: compila el proyecto en Xcode' };
    const lib = opts.lib ?? (await findIndexStoreLib());
    if (!lib) return { unavailable: 'No se encontró libIndexStore (¿Xcode instalado?)' };
    const explicit = opts.helper ?? process.env['VIBECHECKER_SWIFT_INDEX'];
    const helper = await findHelper(explicit === undefined ? {} : { helper: explicit });
    if (!helper) {
      return {
        unavailable: explicit
          ? `El ayudante falló: no es ejecutable o no existe: ${explicit}`
          : 'El ayudante falló: no está compilado (swift build -c release en swift-helper)',
      };
    }

    const root = await real(projectRoot);
    const wanted = files.length > 0 ? new Set(files.map((f) => f.split(sep).join('/'))) : null;
    const toRel = (abs: string): string | null => {
      const r = relative(root, abs).split(sep).join('/');
      if (r === '' || r === '..' || r.startsWith('../')) return null;
      return wanted && !wanted.has(r) ? null : r;
    };

    const db = await mkdtemp(join(opts.tmpDir ?? tmpdir(), 'vibechecker-idx-'));
    try {
      return await runHelper(
        helper,
        ['--store', store, '--lib', lib, '--db', db, '--root', root],
        toRel,
        opts.timeoutMs ?? HELPER_TIMEOUT_MS,
        opts.maxLineBytes ?? MAX_LINE_BYTES,
        opts.signal,
      );
    } catch (e) {
      return { unavailable: `El ayudante falló: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      await rm(db, { recursive: true, force: true });
    }
  },
};
