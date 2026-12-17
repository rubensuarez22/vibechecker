import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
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
  const cleanup: string[] = [];
  afterEach(async () => {
    for (const d of cleanup.splice(0)) await rm(d, { recursive: true, force: true });
  });
  const tmp = async (p: string) => {
    const d = await mkdtemp(join(tmpdir(), p));
    cleanup.push(d);
    return d;
  };
  /** Proyecto temporal con un almacén falso `.build/out/v5/units`. */
  const fakeProject = async () => {
    const proj = await tmp('vc-proj-');
    await mkdir(join(proj, '.build/out/v5/units'), { recursive: true });
    return proj;
  };
  const script = async (body: string) => {
    const dir = await tmp('vc-fake-');
    const helper = join(dir, 'fake-helper');
    await writeFile(helper, `#!/bin/sh\n${body}\n`);
    await chmod(helper, 0o755);
    return helper;
  };
  const failed = (r: unknown) => (r as { unavailable: string }).unavailable;

  it('sin DerivedData ni .build: índice no encontrado', async () => {
    const home = await tmp('vc-home-');
    const proj = await tmp('vc-proj-');
    const r = await swiftExact.load(proj, [], { home, platform: 'darwin' });
    expect(r).toEqual({ unavailable: 'No se encontró el índice: compila el proyecto en Xcode' });
  });

  it('plataforma no macOS', async () => {
    const r = await swiftExact.load(BASIC, [], { platform: 'linux' });
    expect(r).toEqual({ unavailable: 'Swift exacto solo en macOS' });
  });

  describe.skipIf(!mac)('ayudante falso', () => {
    const load = async (helper: string, extra: Record<string, unknown> = {}) => {
      const home = await tmp('vc-home-');
      return swiftExact.load(await fakeProject(), [], { home, lib: '/fake/lib.dylib', helper, ...extra });
    };

    it('línea que no es JSON', async () => {
      const r = await load(await script('echo "esto no es json"'));
      expect(failed(r)).toMatch(/^El ayudante falló: salida no válida/);
    });

    it('línea con campos inválidos', async () => {
      const r = await load(await script(`echo '{"t":"symbol","usr":"u","name":"n","kind":"k","file":"/x","line":"1"}'`));
      expect(failed(r)).toMatch(/^El ayudante falló: salida no válida/);
    });

    it('línea error + exit 1', async () => {
      const r = await load(await script(`echo '{"t":"error","message":"boom"}'\nexit 1`));
      expect(r).toEqual({ unavailable: 'El ayudante falló: boom' });
    });

    it('salida distinta de cero sin línea error: primera línea de stderr', async () => {
      const r = await load(await script('echo "primero" >&2\necho "segundo" >&2\nexit 3'));
      expect(r).toEqual({ unavailable: 'El ayudante falló: primero' });
    });

    it('salida distinta de cero sin stderr: código', async () => {
      const r = await load(await script('exit 7'));
      expect(r).toEqual({ unavailable: 'El ayudante falló: código de salida 7' });
    });

    it('terminado por señal', async () => {
      const r = await load(await script('kill -KILL $$'));
      expect(r).toEqual({ unavailable: 'El ayudante falló: terminó por la señal SIGKILL' });
    });

    it('timeout con mensaje explícito', async () => {
      const t0 = Date.now();
      const r = await load(await script('exec sleep 30'), { timeoutMs: 300 });
      expect(failed(r)).toMatch(/^El ayudante falló: tardó más de 0\.3 s$/);
      expect(Date.now() - t0).toBeLessThan(10_000);
    });

    it('salida parcial válida y luego exit 1: sin hechos parciales', async () => {
      const r = await load(
        await script(
          `echo '{"t":"unit","file":"/x/a.swift","indexedAt":1}'\necho '{"t":"symbol","usr":"u","name":"n","kind":"class","file":"/x/a.swift","line":1}'\nexit 1`,
        ),
      );
      expect(r).toEqual({ unavailable: 'El ayudante falló: código de salida 1' });
      expect(r).not.toHaveProperty('symbols');
    });

    it('línea demasiado larga', async () => {
      const r = await load(await script('head -c 5000 /dev/zero | tr "\\0" a'), { maxLineBytes: 1000 });
      expect(r).toEqual({ unavailable: 'El ayudante falló: línea de salida demasiado larga' });
    });

    it('error de arranque: ruta ejecutable pero no es un programa', async () => {
      const dir = await tmp('vc-dir-');
      const r = await load(dir); // un directorio pasa X_OK pero spawn falla con EACCES
      expect(failed(r)).toMatch(/^El ayudante falló: spawn .*EACCES/);
    });

    it('error de arranque: intérprete inexistente (ENOENT)', async () => {
      const dir = await tmp('vc-fake-');
      const helper = join(dir, 'h');
      await writeFile(helper, '#!/nonexistent/interp\n');
      await chmod(helper, 0o755);
      expect(failed(await load(helper))).toMatch(/^El ayudante falló: spawn .*ENOENT/);
    });

    it('helper explícito inexistente o no ejecutable: mensaje propio', async () => {
      expect(failed(await load('/nonexistent/helper'))).toBe(
        'El ayudante falló: no es ejecutable o no existe: /nonexistent/helper',
      );
    });

    it('el directorio temporal --db se elimina (éxito y fallo)', async () => {
      const parent = await tmp('vc-tmpparent-');
      const ok = await script(`echo '{"t":"unit","file":"/x/a.swift","indexedAt":1}'`);
      expect('unavailable' in (await load(ok, { tmpDir: parent }))).toBe(false);
      expect(await readdir(parent)).toEqual([]);
      const ko = await script('exit 1');
      expect('unavailable' in (await load(ko, { tmpDir: parent }))).toBe(true);
      expect(await readdir(parent)).toEqual([]);
    });

    it('pasa --store/--lib/--db/--root y convierte rutas a relativas', async () => {
      const proj = await fakeProject();
      const root = await realpath(proj);
      const home = await tmp('vc-home-');
      const helper = await script(
        `echo '{"t":"unit","file":"${root}/Sources/A.swift","indexedAt":5}'\necho '{"t":"unit","file":"/otro/B.swift","indexedAt":6}'`,
      );
      const r = await swiftExact.load(proj, [], { home, lib: '/fake/lib.dylib', helper });
      if ('unavailable' in r) throw new Error(r.unavailable);
      expect([...r.unitDates]).toEqual([['Sources/A.swift', 5]]);
    });
  });
});

describe.skipIf(!mac)('findIndexStore (DerivedData)', () => {
  const plist = (ws: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>WorkspacePath</key><string>${ws}</string></dict></plist>\n`;

  it('usa el DerivedData cuyo WorkspacePath está dentro del proyecto e ignora el resto', async () => {
    const home = await mkdtemp(join(tmpdir(), 'vc-home-'));
    const proj = await mkdtemp(join(tmpdir(), 'vc-proj-'));
    try {
      const dd = join(home, 'Library/Developer/Xcode/DerivedData');
      for (const [name, ws] of [
        ['Aout-111', '/somewhere/else/App.xcodeproj'],
        ['Zin-222', join(proj, 'App.xcodeproj')],
      ] as const) {
        await mkdir(join(dd, name, 'Index.noindex/DataStore'), { recursive: true });
        await writeFile(join(dd, name, 'info.plist'), plist(ws));
      }
      expect(await findIndexStore(proj, { home })).toBe(join(dd, 'Zin-222', 'Index.noindex', 'DataStore'));
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(proj, { recursive: true, force: true });
    }
  });

  it('con varias carpetas del mismo proyecto gana el almacén más nuevo, no el primero alfabético', async () => {
    const home = await mkdtemp(join(tmpdir(), 'vc-home-'));
    const proj = await mkdtemp(join(tmpdir(), 'vc-proj-'));
    try {
      const dd = join(home, 'Library/Developer/Xcode/DerivedData');
      const ws = join(proj, 'App.xcodeproj');
      const old = new Date('2026-01-01T00:00:00Z');
      const recent = new Date('2026-06-01T00:00:00Z');
      for (const [name, when] of [['App-aaa', old], ['App-zzz', recent], ['App-mmm', old]] as const) {
        const units = join(dd, name, 'Index.noindex/DataStore/v5/units');
        await mkdir(units, { recursive: true });
        await writeFile(join(dd, name, 'info.plist'), plist(ws));
        await utimes(units, when, when);
      }
      expect(await findIndexStore(proj, { home })).toBe(join(dd, 'App-zzz', 'Index.noindex', 'DataStore'));
      // Sin v5/units se usa la fecha de la carpeta DataStore.
      const bare = join(dd, 'App-bbb', 'Index.noindex/DataStore');
      await mkdir(bare, { recursive: true });
      await writeFile(join(dd, 'App-bbb', 'info.plist'), plist(ws));
      const newer = new Date('2026-09-01T00:00:00Z');
      await utimes(bare, newer, newer);
      expect(await findIndexStore(proj, { home })).toBe(bare);
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(proj, { recursive: true, force: true });
    }
  });

  // Los info.plist reales de Xcode llevan LastAccessedDate (<date>): `plutil -convert json` no los acepta.
  const realisticPlist = (ws: string) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n\t<key>LastAccessedDate</key>\n\t<date>2026-12-01T10:20:30Z</date>\n\t<key>WorkspacePath</key>\n\t<string>${ws}</string>\n</dict>\n</plist>\n`;

  it('lee WorkspacePath de un info.plist con fecha (XML y binario), en la raíz y debajo de ella', async () => {
    const home = await realpath(await mkdtemp(join(tmpdir(), 'vc-home-')));
    const proj = await realpath(await mkdtemp(join(tmpdir(), 'vc-proj-')));
    try {
      const dd = join(home, 'Library/Developer/Xcode/DerivedData');
      // proyecto en la raíz, plist XML con fecha
      const xml = join(dd, 'MiApp-xml');
      await mkdir(join(xml, 'Index.noindex/DataStore/v5/units'), { recursive: true });
      await writeFile(join(xml, 'info.plist'), realisticPlist(join(proj, 'MiApp.xcodeproj')));
      expect(await findIndexStore(proj, { home })).toBe(join(xml, 'Index.noindex', 'DataStore'));

      // proyecto debajo de la raíz, plist binario con fecha
      const other = await realpath(await mkdtemp(join(tmpdir(), 'vc-proj-')));
      try {
        const bin = join(dd, 'Checkout-bin');
        await mkdir(join(bin, 'Index.noindex/DataStore/v5/units'), { recursive: true });
        await writeFile(join(bin, 'info.plist'), realisticPlist(join(other, 'Checkout/Checkout.xcworkspace')));
        await run('plutil', ['-convert', 'binary1', join(bin, 'info.plist')]);
        expect(await findIndexStore(other, { home })).toBe(join(bin, 'Index.noindex', 'DataStore'));
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(proj, { recursive: true, force: true });
    }
  });

  it('ignora un DerivedData fuera del proyecto', async () => {
    const home = await mkdtemp(join(tmpdir(), 'vc-home-'));
    const proj = await mkdtemp(join(tmpdir(), 'vc-proj-'));
    try {
      const dd = join(home, 'Library/Developer/Xcode/DerivedData/Out-1');
      await mkdir(join(dd, 'Index.noindex/DataStore'), { recursive: true });
      await writeFile(join(dd, 'info.plist'), plist('/somewhere/else/App.xcodeproj'));
      expect(await findIndexStore(proj, { home })).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
      await rm(proj, { recursive: true, force: true });
    }
  });
});
