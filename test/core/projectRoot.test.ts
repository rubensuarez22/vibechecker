// Descubrimiento del proyecto: la carpeta dada o, si no tiene proyecto, la primera carpeta superior
// que lo tenga, sin salir de la raíz git ni de $HOME.
import { chmod, cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findProjectRoot, projectKindAt, projectRootNotice } from '../../src/core/projectRoot.js';
import { ProjectSession } from '../../src/core/session.js';
import { findIndexStore } from '../../src/lang/swift/exactIndex.js';
import { topbarModel } from '../../web/topbarModel.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const XCODEPROJ = resolve(REPO, 'fixtures/swift/xcodeproj');
const mac = process.platform === 'darwin';

const temps: string[] = [];
const sessions: ProjectSession[] = [];

async function tmp(): Promise<string> {
  const d = await realpath(await mkdtemp(join(tmpdir(), 'vc-root-')));
  temps.push(d);
  return d;
}

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  for (const d of temps.splice(0)) await rm(d, { recursive: true, force: true });
});

/** Crea carpetas (rutas relativas) y archivos `name=contenido`. */
async function layout(root: string, dirs: string[], files: Record<string, string> = {}): Promise<void> {
  for (const d of dirs) await mkdir(join(root, d), { recursive: true });
  for (const [f, text] of Object.entries(files)) await writeFile(join(root, f), text);
}

describe('projectKindAt', () => {
  it('reconoce .xcodeproj, .xcworkspace y Package.swift; nada más es "none"', async () => {
    const t = await tmp();
    await layout(t, ['x/MiApp.xcodeproj', 'w/MiApp.xcworkspace', 's', 'n/Sources'], { 's/Package.swift': '// swift-tools-version:5.9\n' });
    expect(projectKindAt(join(t, 'x'))).toBe('xcodeproj');
    expect(projectKindAt(join(t, 'w'))).toBe('xcworkspace');
    expect(projectKindAt(join(t, 's'))).toBe('swiftpm');
    expect(projectKindAt(join(t, 'n'))).toBe('none');
  });

  it('con .xcodeproj y .xcworkspace juntos gana el .xcodeproj (de ahí salen los targets)', async () => {
    const t = await tmp();
    await layout(t, ['MiApp.xcodeproj', 'MiApp.xcworkspace']);
    expect(projectKindAt(t)).toBe('xcodeproj');
  });
});

describe('findProjectRoot', () => {
  it('proyecto en la misma carpeta: se queda ahí, sin movedFrom', async () => {
    const t = await tmp();
    await layout(t, ['repo/.git', 'repo/MiApp.xcodeproj']);
    const r = findProjectRoot(join(t, 'repo'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo'), kind: 'xcodeproj' });
  });

  it('proyecto dos niveles arriba dentro de la raíz git: sube hasta él', async () => {
    const t = await tmp();
    await layout(t, ['repo/.git', 'repo/MiApp.xcodeproj', 'repo/App/Checkout']);
    const r = findProjectRoot(join(t, 'repo/App/Checkout'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo'), kind: 'xcodeproj', movedFrom: join(t, 'repo/App/Checkout') });
  });

  it('el primero hacia arriba gana (Package.swift en la carpeta intermedia)', async () => {
    const t = await tmp();
    await layout(t, ['repo/.git', 'repo/MiApp.xcodeproj', 'repo/Pkg/Sources'], { 'repo/Pkg/Package.swift': '' });
    const r = findProjectRoot(join(t, 'repo/Pkg/Sources'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo/Pkg'), kind: 'swiftpm', movedFrom: join(t, 'repo/Pkg/Sources') });
  });

  it('acepta un .git que es archivo (worktree o submódulo)', async () => {
    const t = await tmp();
    await layout(t, ['repo/MiApp.xcworkspace', 'repo/App'], { 'repo/.git': 'gitdir: /elsewhere\n' });
    const r = findProjectRoot(join(t, 'repo/App'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo'), kind: 'xcworkspace', movedFrom: join(t, 'repo/App') });
  });

  it('nunca pasa de la raíz git aunque haya un proyecto más arriba', async () => {
    const t = await tmp();
    await layout(t, ['MiApp.xcodeproj', 'repo/.git', 'repo/App']);
    const r = findProjectRoot(join(t, 'repo/App'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo/App'), kind: 'none' });
  });

  it('nada en la raíz git ni debajo: "none" con la carpeta dada', async () => {
    const t = await tmp();
    await layout(t, ['repo/.git', 'repo/App/Checkout']);
    const r = findProjectRoot(join(t, 'repo/App/Checkout'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'repo/App/Checkout'), kind: 'none' });
  });

  it('sin raíz git solo mira la carpeta dada', async () => {
    const t = await tmp();
    await layout(t, ['MiApp.xcodeproj', 'App']);
    const r = findProjectRoot(join(t, 'App'), { home: '/nonexistent-home' });
    expect(r).toEqual({ root: join(t, 'App'), kind: 'none' });
  });

  it('nunca pasa de $HOME buscando la raíz git', async () => {
    const t = await tmp();
    await layout(t, ['.git', 'MiApp.xcodeproj', 'home/App']);
    const r = findProjectRoot(join(t, 'home/App'), { home: join(t, 'home') });
    expect(r).toEqual({ root: join(t, 'home/App'), kind: 'none' });
  });
});

describe('findProjectRoot: rutas físicas y $HOME', () => {
  it('una carpeta enlazada sube por su padre físico, no por los padres del enlace', async () => {
    const t = await tmp();
    await layout(t, ['repo/.git', 'repo/MiApp.xcodeproj', 'repo/App/Checkout', 'outer/.git', 'outer/Otro.xcodeproj']);
    await symlink(join(t, 'repo/App'), join(t, 'outer/AppLink'));
    expect(findProjectRoot(join(t, 'outer/AppLink'), { home: '/nonexistent-home' }))
      .toEqual({ root: join(t, 'repo'), kind: 'xcodeproj', movedFrom: join(t, 'repo/App') });
    expect(findProjectRoot(join(t, 'outer/AppLink/Checkout'), { home: '/nonexistent-home' }))
      .toEqual({ root: join(t, 'repo'), kind: 'xcodeproj', movedFrom: join(t, 'repo/App/Checkout') });
  });

  it('$HOME enlazado se compara por su ruta física', async () => {
    const t = await tmp();
    await layout(t, ['.git', 'MiApp.xcodeproj', 'realhome/App']);
    await symlink(join(t, 'realhome'), join(t, 'homelink'));
    expect(findProjectRoot(join(t, 'realhome/App'), { home: join(t, 'homelink') }))
      .toEqual({ root: join(t, 'realhome/App'), kind: 'none' });
  });

  it('$HOME nunca es raíz candidata aunque sea la raíz git y tenga un proyecto', async () => {
    const t = await tmp();
    await layout(t, ['home/.git', 'home/MiApp.xcodeproj', 'home/App/Checkout']);
    expect(findProjectRoot(join(t, 'home/App/Checkout'), { home: join(t, 'home') }))
      .toEqual({ root: join(t, 'home/App/Checkout'), kind: 'none' });
  });
});

describe('projectRootNotice (texto de la CLI)', () => {
  it('subió: dice desde qué carpeta analiza, con ~ bajo $HOME', () => {
    expect(projectRootNotice({ root: '/Users/x/MiApp', kind: 'xcodeproj', movedFrom: '/Users/x/MiApp/App' }, { home: '/Users/x' }))
      .toEqual({ level: 'info', text: 'Proyecto Xcode encontrado en ~/MiApp; se analiza desde ahí.' });
    expect(projectRootNotice({ root: '/w/MiApp', kind: 'xcworkspace', movedFrom: '/w/MiApp/App' }, { home: '/Users/x' }))
      .toEqual({ level: 'info', text: 'Proyecto Xcode encontrado en /w/MiApp; se analiza desde ahí.' });
    expect(projectRootNotice({ root: '/Users/x/Pkg', kind: 'swiftpm', movedFrom: '/Users/x/Pkg/Sources' }, { home: '/Users/x' }))
      .toEqual({ level: 'info', text: 'Paquete Swift encontrado en ~/Pkg; se analiza desde ahí.' });
  });

  it('proyecto en la carpeta dada: nada que decir', () => {
    expect(projectRootNotice({ root: '/Users/x/MiApp', kind: 'xcodeproj' }, { home: '/Users/x' })).toBeNull();
  });

  it('sin proyecto: dice solo lo que se sabe al arrancar', () => {
    const n = projectRootNotice({ root: '/Users/x/App', kind: 'none' }, { home: '/Users/x' });
    expect(n?.level).toBe('warn');
    expect(n?.text).toBe('aviso: No hay .xcodeproj, .xcworkspace ni Package.swift en ~/App ni en sus carpetas superiores dentro del repositorio: los targets se adivinan y la capa exacta depende de encontrar un índice.');
  });
});

describe('sesión abierta desde la raíz encontrada (integración)', () => {
  it('desde una subcarpeta del .xcodeproj: targets, tipo de proyecto e índice de DerivedData', async () => {
    const t = await tmp();
    const repo = join(t, 'repo');
    await cp(XCODEPROJ, repo, { recursive: true });
    await mkdir(join(repo, '.git'));
    await writeFile(join(repo, '.git/HEAD'), 'ref: refs/heads/main\n');

    const found = findProjectRoot(join(repo, 'Demo'), { home: '/nonexistent-home' });
    expect(found).toEqual({ root: repo, kind: 'xcodeproj', movedFrom: join(repo, 'Demo') });

    const s = await ProjectSession.open(found.root, { watch: false, exact: false });
    sessions.push(s);
    const snap = s.snapshot();
    expect(snap.project).toEqual({ kind: 'xcodeproj', targets: mac, partial: false });
    if (mac) {
      // los targets del pbxproj: pruebas como `test`, el script fuera de todo target
      const origins = Object.fromEntries(snap.nodes.filter((n) => n.kind === 'type' && n.file).map((n) => [n.file!, n.origin]));
      expect(origins['DemoTests/ATests.swift']).toBe('test');
      expect(origins['Demo/Feature/A.swift']).toBe('production');
      expect(snap.excludedSwiftFiles).toBe(1);

      // DerivedData se empareja por la ruta del proyecto: solo desde la raíz encontrada
      const home = join(t, 'home');
      const dd = join(home, 'Library/Developer/Xcode/DerivedData/Demo-abc');
      await mkdir(join(dd, 'Index.noindex/DataStore/v5/units'), { recursive: true });
      await writeFile(join(dd, 'info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>WorkspacePath</key><string>${join(repo, 'Demo.xcodeproj')}</string></dict></plist>
`);
      expect(await findIndexStore(join(repo, 'Demo'), { home })).toBeNull();
      expect(await findIndexStore(found.root, { home })).toBe(join(dd, 'Index.noindex/DataStore'));
    }
  }, 30_000);

  it('sin proyecto: la foto dice kind "none" y si hubo targets', async () => {
    const t = await tmp();
    await layout(t, ['App', 'Root/Pkg/Sources/Core', 'Root/Pkg/Tests/CoreTests'], {
      'App/A.swift': 'struct A {}\n',
      'Root/Pkg/Package.swift': '// swift-tools-version:5.9\n',
      'Root/Pkg/Sources/Core/C.swift': 'struct C {}\n',
      'Root/Pkg/Tests/CoreTests/CTests.swift': 'struct CTests {}\n',
    });
    const a = await ProjectSession.open(join(t, 'App'), { watch: false, exact: false });
    sessions.push(a);
    expect(a.snapshot().project).toEqual({ kind: 'none', targets: false, partial: false });
    // un paquete anidado da targets en su carpeta aunque la raíz no tenga proyecto: parcial
    const b = await ProjectSession.open(join(t, 'Root'), { watch: false, exact: false });
    sessions.push(b);
    expect(b.snapshot().project).toEqual({ kind: 'none', targets: false, partial: true });
    const origin = (f: string) => b.snapshot().nodes.find((n) => n.kind === 'type' && n.file === f)?.origin;
    expect(origin('Pkg/Tests/CoreTests/CTests.swift')).toBe('test');
    expect(origin('Pkg/Sources/Core/C.swift')).toBe('production');
  });

  it('proyecto una carpeta abajo y paquetes locales: targets parciales y la nota lo dice', async () => {
    const t = await tmp();
    const repo = join(t, 'repo');
    await layout(repo, ['.git', 'MyApp/MyApp.xcodeproj', 'MyApp/MyAppTests', 'MyApp/Feature', 'Packages/Core/Sources/Core', 'Packages/Core/Tests/CoreTests'], {
      'MyApp/MyAppTests/T.swift': 'struct T {}\n',
      'MyApp/Feature/F.swift': 'struct F {}\n',
      'Packages/Core/Package.swift': '// swift-tools-version:5.9\n',
      'Packages/Core/Sources/Core/C.swift': 'struct C {}\n',
      'Packages/Core/Tests/CoreTests/CTests.swift': 'struct CTests {}\n',
    });
    expect(findProjectRoot(repo, { home: '/nonexistent-home' })).toEqual({ root: repo, kind: 'none' });
    const s = await ProjectSession.open(repo, { watch: false, exact: false });
    sessions.push(s);
    const snap = s.snapshot();
    const origin = (f: string) => snap.nodes.find((n) => n.kind === 'type' && n.file === f)?.origin;
    expect(origin('Packages/Core/Tests/CoreTests/CTests.swift')).toBe('test');
    // fuera de los paquetes se adivina: la prueba de la app cuenta como producción
    expect(origin('MyApp/MyAppTests/T.swift')).toBe('production');
    expect(snap.project).toEqual({ kind: 'none', targets: false, partial: true });
    const m = topbarModel(snap, { nodes: [], edges: [] });
    expect(m.guessedTargets).toBe('targets adivinados fuera de los paquetes');
    expect(m.noProject).toBe('sin proyecto Xcode: sin capa exacta');
  });

  it.skipIf(!mac)('raíz sin proyecto con DerivedData de un proyecto debajo: capa exacta y sin aviso', async () => {
    const t = await tmp();
    const root = join(t, 'repo');
    await layout(root, ['.git', 'MyApp/MyApp.xcodeproj', 'MyApp/Feature'], { 'MyApp/Feature/A.swift': 'struct A {}\n' });
    const home = join(t, 'home');
    const dd = join(home, 'Library/Developer/Xcode/DerivedData/MyApp-abc');
    await mkdir(join(dd, 'Index.noindex/DataStore/v5/units'), { recursive: true });
    await writeFile(join(dd, 'info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>WorkspacePath</key><string>${join(root, 'MyApp/MyApp.xcodeproj')}</string></dict></plist>
`);
    const helper = join(t, 'fake-helper');
    await writeFile(helper, `#!/bin/sh\necho '{"t":"unit","file":"${root}/MyApp/Feature/A.swift","indexedAt":1}'\n`);
    await chmod(helper, 0o755);

    expect(findProjectRoot(root, { home })).toEqual({ root, kind: 'none' });
    const s = await ProjectSession.open(root, { watch: false, exact: true, exactOptions: { home, lib: '/fake/lib.dylib', helper } });
    sessions.push(s);
    await s.refreshExact();
    const snap = s.snapshot();
    expect(snap.project.kind).toBe('none');
    expect(snap.exact.available).toBe(true);
    expect(topbarModel(snap, { nodes: [], edges: [] }).noProject).toBeNull();
  }, 30_000);
});
