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
}

const HELPER_NAME = 'vibechecker-swift-index';
const HELPER_TIMEOUT_MS = 120_000;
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

async function readPlistJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const { stdout } = await execFileP('plutil', ['-convert', 'json', '-o', '-', file], { maxBuffer: 1 << 22 });
    const v: unknown = JSON.parse(stdout);
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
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
  for (const e of entries.sort()) {
    const plist = join(derived, e, 'info.plist');
    if (!(await canRead(plist))) continue;
    const info = await readPlistJson(plist);
    const ws = info?.['WorkspacePath'];
    if (typeof ws !== 'string') continue;
    if (!inside(root, await real(ws)) && !inside(resolve(projectRoot), resolve(ws))) continue;
    const store = join(derived, e, 'Index.noindex', 'DataStore');
    if (await isDir(store)) return store;
  }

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
    const { stdout } = await execFileP('xcode-select', ['-p']);
    const p = join(stdout.trim(), 'Toolchains/XcodeDefault.xctoolchain/usr', rel);
    if (await canRead(p)) return p;
  } catch {
    /* sin xcode-select */
  }
  try {
    const { stdout } = await execFileP('xcrun', ['--find', 'swift']);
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

/** Corre el ayudante y parsea su NDJSON por lotes sin bloquear el bucle de eventos. */
async function runHelper(
  helper: string,
  args: string[],
  toRel: (abs: string) => string | null,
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
      throw new HelperError(`salida no válida: ${line.slice(0, 80)}`);
    }
    if (typeof v !== 'object' || v === null) throw new HelperError(`salida no válida: ${line.slice(0, 80)}`);
    const o = v as Record<string, unknown>;
    switch (o['t']) {
      case 'error':
        errorMessage = String(o['message'] ?? 'error desconocido');
        return;
      case 'symbol': {
        const file = toRel(String(o['file']));
        if (file === null) return;
        const s: ExactSymbolEx = {
          usr: String(o['usr']),
          name: String(o['name']),
          kind: String(o['kind']),
          file,
          line: Number(o['line']),
        };
        if (typeof o['parentUsr'] === 'string') s.parentUsr = o['parentUsr'];
        if (o['implicit'] === true) s.implicit = true;
        symbols.push(s);
        return;
      }
      case 'occ': {
        const file = toRel(String(o['file']));
        if (file === null) return;
        const occ: ExactOccurrence = {
          usr: String(o['usr']),
          file,
          line: Number(o['line']),
          roles: Array.isArray(o['roles']) ? o['roles'].map(String) : [],
        };
        if (typeof o['containerUsr'] === 'string') occ.containerUsr = o['containerUsr'];
        if (typeof o['relatedUsr'] === 'string') occ.relatedUsr = o['relatedUsr'];
        occurrences.push(occ);
        return;
      }
      case 'unit': {
        const file = toRel(String(o['file']));
        if (file !== null) unitDates.set(file, Number(o['indexedAt']));
        return;
      }
      default:
        throw new HelperError(`salida no válida: ${line.slice(0, 80)}`);
    }
  };

  const child = spawn(helper, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    if (stderr.length < 4000) stderr += d;
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), HELPER_TIMEOUT_MS);

  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res, rej) => {
    child.once('error', rej);
    child.once('close', (code, signal) => res({ code, signal }));
  });
  exit.catch(() => undefined);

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
      pending.push(...parts);
      if (pending.length >= BATCH) await drain();
    }
    if (buf.trim()) pending.push(buf);
    await drain();
  } catch (e) {
    if (e instanceof HelperError) {
      parseError = e;
      child.kill('SIGKILL');
    } else throw e;
  }

  try {
    const { code, signal } = await exit;
    if (parseError) throw parseError;
    if (errorMessage !== undefined) throw new HelperError(errorMessage);
    if (signal) throw new HelperError(`terminó por la señal ${signal}`);
    if (code !== 0) throw new HelperError(stderr.trim().split('\n')[0] || `código de salida ${code}`);
  } catch (e) {
    if (e instanceof HelperError) throw e;
    throw new HelperError(e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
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
    const helper = await findHelper(opts.helper === undefined ? {} : { helper: opts.helper });
    if (!helper) {
      return { unavailable: 'El ayudante falló: no está compilado (swift build -c release en swift-helper)' };
    }

    const root = await real(projectRoot);
    const wanted = files.length > 0 ? new Set(files.map((f) => f.split(sep).join('/'))) : null;
    const toRel = (abs: string): string | null => {
      const r = relative(root, abs).split(sep).join('/');
      if (r.startsWith('..') || r === '') return null;
      return wanted && !wanted.has(r) ? null : r;
    };

    const db = await mkdtemp(join(tmpdir(), 'vibechecker-idx-'));
    try {
      return await runHelper(helper, ['--store', store, '--lib', lib, '--db', db, '--root', root], toRel);
    } catch (e) {
      return { unavailable: `El ayudante falló: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      await rm(db, { recursive: true, force: true });
    }
  },
};
