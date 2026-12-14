// Capa exacta en la sesión con un ayudante falso: fallos, recálculos que truenan, índice que
// aparece o desaparece después de abrir, y close() que cancela al ayudante.
import { chmod, cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SnapshotPatch } from '../../src/core/snapshot.js';

const hooks = vi.hoisted(() => ({ throwNext: false }));
vi.mock('../../src/core/merge.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('../../src/core/merge.js')>();
  return {
    ...m,
    applyExact: async (...args: Parameters<typeof m.applyExact>) => {
      if (hooks.throwNext) {
        hooks.throwNext = false;
        throw new Error('boom');
      }
      return m.applyExact(...args);
    },
  };
});

const { ProjectSession } = await import('../../src/core/session.js');
type Session = InstanceType<typeof ProjectSession>;

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BASIC = resolve(REPO, 'fixtures/swift/Basic');
const mac = process.platform === 'darwin';
const ORDER_FILE = 'Sources/Basic/Domain/Order.swift';
const NOT_FOUND = 'No se encontró el índice: compila el proyecto en Xcode';

const temps: string[] = [];
const sessions: Session[] = [];

async function tmp(prefix: string): Promise<string> {
  const d = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
}

async function copyBasic(): Promise<string> {
  const dir = await tmp('vc-sx-');
  await cp(BASIC, dir, { recursive: true, filter: (src) => !src.split('/').includes('.build') });
  return dir;
}

/** Almacén falso `.build/out/v5/units` con una unidad. */
async function makeStore(root: string): Promise<void> {
  await mkdir(join(root, '.build/out/v5/units'), { recursive: true });
  await writeFile(join(root, '.build/out/v5/units/u1'), 'x');
}

/** Ayudante falso: unidades viejas (todo queda sin confirmar, pero la capa está disponible). */
async function helper(root: string, body?: string): Promise<string> {
  const dir = await tmp('vc-helper-');
  const p = join(dir, 'fake-helper');
  await writeFile(p, `#!/bin/sh\n${body ?? `echo '{"t":"unit","file":"${root}/${ORDER_FILE}","indexedAt":1}'`}\n`);
  await chmod(p, 0o755);
  return p;
}

async function open(root: string, helperPath: string, extra: { watch?: boolean } = {}): Promise<Session> {
  const home = await tmp('vc-home-');
  const s = await ProjectSession.open(root, {
    watch: extra.watch ?? false,
    exact: true,
    exactOptions: { home, lib: '/fake/lib.dylib', helper: helperPath },
    timing: { indexDebounceMs: 50, indexPollMs: 100 },
  });
  sessions.push(s);
  return s;
}

afterEach(async () => {
  hooks.throwNext = false;
  vi.restoreAllMocks();
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(!mac)('ProjectSession: capa exacta resistente', () => {
  it('helper that fails: exact unavailable with its reason, patches keep flowing', async () => {
    const root = await copyBasic();
    await makeStore(root);
    const s = await open(root, await helper(root, 'exit 1'));
    await s.refreshExact();
    expect(s.snapshot().exact).toEqual({ available: false, reason: 'El ayudante falló: código de salida 1', indexedFiles: 0, staleFiles: 0 });
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, ORDER_FILE), 'struct Order {\n    let items: [String]\n    func total() -> Int { 0 }\n}\n');
    await s.fileChanged(ORDER_FILE);
    expect(patches).toHaveLength(1);
  });

  it('a merge that throws in the background refresh after open neither crashes nor wedges the session', async () => {
    const root = await copyBasic();
    await makeStore(root);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    hooks.throwNext = true; // lo consume el refreshExact que lanza open()
    const s = await open(root, await helper(root));
    await vi.waitFor(() => expect(s.snapshot().exact.reason).toMatch(/^La capa exacta falló: boom$/), { timeout: 5000, interval: 20 });
    expect(s.snapshot().exact.available).toBe(false);
    expect(warn).toHaveBeenCalled();
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, ORDER_FILE), 'struct Order {\n    let items: [String]\n    func total() -> Int { 0 }\n}\n');
    await s.fileChanged(ORDER_FILE);
    expect(patches).toHaveLength(1);
    await s.refreshExact();
    expect(s.snapshot().exact.available).toBe(true);
  });

  it('a merge that throws once in an explicit refresh: refreshExact resolves, the next one recovers', async () => {
    const root = await copyBasic();
    await makeStore(root);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await open(root, await helper(root));
    await vi.waitFor(() => expect(s.snapshot().exact.available).toBe(true), { timeout: 5000, interval: 20 });
    hooks.throwNext = true;
    await expect(s.refreshExact()).resolves.toBeUndefined();
    expect(s.snapshot().exact.reason).toBe('La capa exacta falló: boom');
    // los recálculos siguientes no vuelven a tronar con los mismos hechos
    await writeFile(join(root, ORDER_FILE), 'struct Order {\n    let items: [String]\n    func total() -> Int { 0 }\n}\n');
    await expect(s.fileChanged(ORDER_FILE)).resolves.toBeUndefined();
    expect(s.snapshot().sessionChanges[`${ORDER_FILE}#Order.total()`]).toBe('added');
    await s.refreshExact();
    expect(s.snapshot().exact.available).toBe(true);
  });

  it('an index store that appears after open, disappears (clean build) and comes back is followed', async () => {
    const root = await copyBasic();
    const s = await open(root, await helper(root), { watch: true });
    await s.refreshExact();
    expect(s.snapshot().exact.reason).toBe(NOT_FOUND);
    await makeStore(root);
    await vi.waitFor(() => expect(s.snapshot().exact.available).toBe(true), { timeout: 5000, interval: 20 });
    await rm(join(root, '.build'), { recursive: true, force: true });
    await vi.waitFor(() => expect(s.snapshot().exact.reason).toBe(NOT_FOUND), { timeout: 5000, interval: 20 });
    await makeStore(root);
    await vi.waitFor(() => expect(s.snapshot().exact.available).toBe(true), { timeout: 5000, interval: 20 });
  }, 20_000);

  it('a new build in a known store triggers refreshExact', async () => {
    const root = await copyBasic();
    await makeStore(root);
    const s = await open(root, await helper(root), { watch: true });
    await vi.waitFor(() => expect(s.snapshot().exact.available).toBe(true), { timeout: 5000, interval: 20 });
    // la lectura inicial termina con el vigilante del almacén armado y listo
    await s.refreshExact();
    const spy = vi.spyOn(s, 'refreshExact');
    await writeFile(join(root, '.build/out/v5/units/u2'), 'y');
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { timeout: 3000, interval: 20 });
  });

  it('close() cancels a helper that is still running', async () => {
    const root = await copyBasic();
    await makeStore(root);
    const s = await open(root, await helper(root, 'exec sleep 30'));
    await new Promise((r) => setTimeout(r, 100)); // el ayudante ya arrancó
    const t0 = Date.now();
    await s.close();
    expect(Date.now() - t0).toBeLessThan(3000);
  }, 10_000);
});
