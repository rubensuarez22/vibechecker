import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import { findHelper, findIndexStore, findIndexStoreLib, swiftExact } from '../../src/lang/swift/exactIndex.js';

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BASIC = resolve(REPO, 'fixtures/swift/Basic');
const HELPER_PKG = resolve(REPO, 'swift-helper');
const mac = process.platform === 'darwin';

describe('swiftExact (índice real de Basic)', () => {
  beforeAll(async () => {
    if (!mac) return;
    if (!(await findHelper())) {
      await run('swift', ['build', '-c', 'release'], { cwd: HELPER_PKG, maxBuffer: 1 << 26 });
    }
    if (!existsSync(join(BASIC, '.build/out/v5/units'))) {
      await run('swift', ['build', '--build-tests'], { cwd: BASIC, maxBuffer: 1 << 26 });
    }
  }, 900_000);

  it.skipIf(!mac)('lee símbolos, ocurrencias y fechas', async () => {
    const r = await swiftExact.load(BASIC, []);
    if ('unavailable' in r) throw new Error(r.unavailable);
    const sym = r.symbols.find((s) => s.name === 'PlaceOrderUseCase');
    expect(sym?.file).toBe('Sources/Basic/Domain/PlaceOrderUseCase.swift');
    expect(
      r.occurrences.some(
        (o) => o.file === 'Sources/Basic/Presentation/CheckoutViewModel.swift' && o.roles.includes('call'),
      ),
    ).toBe(true);
    expect(r.unitDates.size).toBe(9);
    expect([...r.unitDates.keys()].every((k) => !k.startsWith('/'))).toBe(true);
  }, 120_000);

  it.skipIf(!mac)('filtra por files si no está vacío', async () => {
    const f = 'Sources/Basic/Domain/Order.swift';
    const r = await swiftExact.load(BASIC, [f]);
    if ('unavailable' in r) throw new Error(r.unavailable);
    expect([...r.unitDates.keys()]).toEqual([f]);
    expect(r.symbols.every((s) => s.file === f)).toBe(true);
  }, 120_000);
});

describe('findIndexStore', () => {
  it.skipIf(!mac)('encuentra .build/out en Basic', async () => {
    const home = await mkdtemp(join(tmpdir(), 'vc-home-'));
    try {
      expect(await findIndexStore(BASIC, { home })).toBe(join(BASIC, '.build/out'));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it.skipIf(!mac)('localiza libIndexStore', async () => {
    const lib = await findIndexStoreLib();
    expect(lib).toMatch(/libIndexStore\.dylib$/);
  });
});

describe('swiftExact (fallos)', () => {
  it('sin DerivedData ni .build: índice no encontrado', async () => {
    const home = await mkdtemp(join(tmpdir(), 'vc-home-'));
    const proj = await mkdtemp(join(tmpdir(), 'vc-proj-'));
    try {
      const r = await swiftExact.load(proj, [], { home, platform: 'darwin' });
      expect(r).toEqual({ unavailable: 'No se encontró el índice: compila el proyecto en Xcode' });
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(proj, { recursive: true, force: true });
    }
  });

  it('plataforma no macOS', async () => {
    const r = await swiftExact.load(BASIC, [], { platform: 'linux' });
    expect(r).toEqual({ unavailable: 'Swift exacto solo en macOS' });
  });

  it.skipIf(!mac)('ayudante que imprime basura', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-fake-'));
    const helper = join(dir, 'fake-helper');
    await writeFile(helper, '#!/bin/sh\necho "esto no es json"\n');
    await chmod(helper, 0o755);
    try {
      const r = await swiftExact.load(BASIC, [], { helper });
      expect(r).toEqual({ unavailable: expect.stringMatching(/El ayudante falló/) });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!mac)('ayudante inexistente', async () => {
    const r = await swiftExact.load(BASIC, [], { helper: '/nonexistent/helper' });
    expect(r).toEqual({ unavailable: expect.stringMatching(/^El ayudante falló: /) });
  });

  it.skipIf(!mac)('ayudante con línea error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-fake-'));
    const helper = join(dir, 'fake-helper');
    await mkdir(dir, { recursive: true });
    await writeFile(helper, '#!/bin/sh\necho \'{"t":"error","message":"boom"}\'\nexit 1\n');
    await chmod(helper, 0o755);
    try {
      const r = await swiftExact.load(BASIC, [], { helper });
      expect(r).toEqual({ unavailable: 'El ayudante falló: boom' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
