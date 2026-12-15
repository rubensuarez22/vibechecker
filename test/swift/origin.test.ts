import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { debugRanges } from '../../src/lang/swift/debugRegions.js';
import { loadTargetMap, outsideTargets, targetMapFromObjects } from '../../src/lang/swift/targets.js';

const fxPath = (p: string): string => fileURLToPath(new URL(`../../fixtures/swift/${p}`, import.meta.url));
const darwin = process.platform === 'darwin';

describe('debugRanges', () => {
  it('FakeOrderRepository completo es una región DEBUG', () => {
    const src = readFileSync(fxPath('Basic/Sources/Basic/Data/FakeOrderRepository.swift'), 'utf8');
    expect(debugRanges(src)).toEqual([{ startLine: 1, endLine: 5 }]);
  });

  it('en #if DEBUG ... #else ... #endif solo cuenta la primera rama', () => {
    const src = ['let a = 1', '#if DEBUG', 'let b = 2', '#else', 'let c = 3', '#endif', 'let d = 4'].join('\n');
    expect(debugRanges(src)).toEqual([{ startLine: 2, endLine: 4 }]);
  });

  it('#if !DEBUG no cuenta, su #else sí es otra rama no-debug', () => {
    const src = ['#if !DEBUG', 'a', '#else', 'b', '#endif'].join('\n');
    expect(debugRanges(src)).toEqual([]);
  });

  it('#elseif DEBUG y condiciones compuestas', () => {
    const src = ['#if os(iOS)', 'a', '#elseif DEBUG', 'b', '#endif', '#if DEBUG && canImport(X)', 'c', '#endif'].join('\n');
    expect(debugRanges(src)).toEqual([{ startLine: 3, endLine: 5 }, { startLine: 6, endLine: 8 }]);
  });

  it('!(DEBUG) negado y comentario final en la directiva', () => {
    expect(debugRanges(['#if !(DEBUG || X)', 'a', '#endif'].join('\n'))).toEqual([]);
    expect(debugRanges(['#if DEBUG // solo dev', 'a', '#endif'].join('\n'))).toEqual([{ startLine: 1, endLine: 3 }]);
    expect(debugRanges(['#if os(iOS) // DEBUG', 'a', '#endif'].join('\n'))).toEqual([]);
  });

  it('#if DEBUG sin cerrar llega hasta la última línea', () => {
    expect(debugRanges('a\n#if DEBUG\nb\nc\n')).toEqual([{ startLine: 2, endLine: 4 }]);
  });

  it('bloques anidados', () => {
    const src = ['#if DEBUG', '#if os(iOS)', 'a', '#endif', 'b', '#endif'].join('\n');
    expect(debugRanges(src)).toEqual([{ startLine: 1, endLine: 6 }]);
  });
});

describe('loadTargetMap', () => {
  it('SwiftPM (Basic): test y excluded', async () => {
    const m = await loadTargetMap(fxPath('Basic'));
    expect(m.originOf('Tests/BasicTests/PlaceOrderUseCaseTests.swift')).toBe('test');
    expect(m.originOf('Package.swift')).toBe('excluded');
    expect(m.originOf('Sources/Basic/Domain/Order.swift')).toBe('production');
    expect(m.originOf('Pods/X/Y.swift')).toBe('excluded');
    expect(m.originOf('.build/x/Y.swift')).toBe('excluded');
    expect(m.sourceRoots).toEqual(expect.arrayContaining(['Sources/Basic', 'Tests/BasicTests']));
  });

  it.skipIf(!darwin)('xcodeproj con carpetas sincronizadas', async () => {
    const m = await loadTargetMap(fxPath('xcodeproj'));
    expect(m.originOf('Demo/Feature/A.swift')).toBe('production');
    expect(m.originOf('DemoTests/ATests.swift')).toBe('test');
    expect(m.originOf('Demo/Scripts/tool.swift')).toBe('excluded');
    expect(m.originOf('Other/Loose.swift')).toBe('excluded');
    expect(m.sourceRoots).toEqual(expect.arrayContaining(['Demo', 'DemoTests']));
  });
});

describe('targetMapFromObjects', () => {
  const tgt = (productType: string, phase: string, synced: string[] = []) =>
    ({ isa: 'PBXNativeTarget', productType, buildPhases: [phase], fileSystemSynchronizedGroups: synced });
  const objects = {
    app: tgt('com.apple.product-type.application', 'phApp'),
    ui: tgt('com.apple.product-type.bundle.ui-testing', 'phUi'),
    ext: tgt('com.apple.product-type.app-extension', 'phExt'),
    unit: tgt('com.apple.product-type.bundle.unit-test', 'phUnit', ['sync']),
    phApp: { isa: 'PBXSourcesBuildPhase', files: ['bfShared', 'bfClassic'] },
    phUi: { isa: 'PBXSourcesBuildPhase', files: ['bfShared', 'bfUi'] },
    phExt: { isa: 'PBXSourcesBuildPhase', files: ['bfExt', 'bfSharedExt'] },
    phUnit: { isa: 'PBXSourcesBuildPhase', files: ['bfSharedExt'] },
    bfShared: { isa: 'PBXBuildFile', fileRef: 'rShared' },
    bfClassic: { isa: 'PBXBuildFile', fileRef: 'rClassic' },
    bfUi: { isa: 'PBXBuildFile', fileRef: 'rUi' },
    bfExt: { isa: 'PBXBuildFile', fileRef: 'rExt' },
    bfSharedExt: { isa: 'PBXBuildFile', fileRef: 'rSharedExt' },
    rShared: { isa: 'PBXFileReference', path: 'Shared.swift', sourceTree: '<group>' },
    rClassic: { isa: 'PBXFileReference', path: 'Classic.swift', sourceTree: '<group>' },
    rUi: { isa: 'PBXFileReference', path: 'UITests.swift', sourceTree: '<group>' },
    rExt: { isa: 'PBXFileReference', path: 'Ext.swift', sourceTree: '<group>' },
    rSharedExt: { isa: 'PBXFileReference', path: 'ExtShared.swift', sourceTree: '<group>' },
    main: { isa: 'PBXGroup', children: ['gApp', 'gTools'], sourceTree: '<group>' },
    gApp: { isa: 'PBXGroup', path: 'App', children: ['gSub', 'rShared', 'rUi'], sourceTree: '<group>' },
    gSub: { isa: 'PBXGroup', path: 'Sub', children: ['rClassic'], sourceTree: '<group>' },
    gTools: { isa: 'PBXGroup', path: 'Tools', children: ['rExt', 'rSharedExt'], sourceTree: '<group>' },
    sync: { isa: 'PBXFileSystemSynchronizedRootGroup', path: 'Synced', sourceTree: '<group>' },
  };
  const m = targetMapFromObjects(objects as never);

  it('referencia clásica con cadena de grupos <group>', () => {
    expect(m.originOf('App/Sub/Classic.swift')).toBe('production');
    expect(m.sourceRoots).toEqual(expect.arrayContaining(['App/Sub', 'Synced']));
  });

  it('archivo en varios targets: gana production > other-target > test', () => {
    expect(m.originOf('App/Shared.swift')).toBe('production'); // app + ui-testing
    expect(m.originOf('Tools/ExtShared.swift')).toBe('other-target'); // extension + unit-test
  });

  it('ui-testing y otros productos', () => {
    expect(m.originOf('App/UITests.swift')).toBe('test');
    expect(m.originOf('Tools/Ext.swift')).toBe('other-target');
    expect(m.originOf('Synced/X.swift')).toBe('test');
    expect(m.originOf('Nope/X.swift')).toBe('excluded');
  });

  it('manifiestos Package@swift-*.swift excluidos', () => {
    expect(m.originOf('Package@swift-5.9.swift')).toBe('excluded');
  });
});

describe('loadTargetMap fallback', () => {
  it('pbxproj roto: no lanza y usa reglas de disposición', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-bad-'));
    try {
      mkdirSync(join(dir, 'Bad.xcodeproj'));
      writeFileSync(join(dir, 'Bad.xcodeproj', 'project.pbxproj'), 'not a plist {{{');
      mkdirSync(join(dir, 'Pods'));
      const m = await loadTargetMap(dir);
      expect(m.originOf('Foo/A.swift')).toBe('production');
      expect(m.originOf('Pods/B.swift')).toBe('excluded');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('paquetes locales anidados (Package.swift junto al .xcodeproj)', () => {
  it.skipIf(!darwin)('Sources -> production, Tests -> test, el resto sigue excluido', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-nested-'));
    try {
      cpSync(fxPath('xcodeproj'), dir, { recursive: true });
      const pkg = join(dir, 'Packages', 'Core');
      mkdirSync(join(pkg, 'Sources', 'Core'), { recursive: true });
      mkdirSync(join(pkg, 'Tests', 'CoreTests'), { recursive: true });
      mkdirSync(join(pkg, 'Plugins'), { recursive: true });
      writeFileSync(join(pkg, 'Package.swift'), '// swift-tools-version:5.9\n');
      const m = await loadTargetMap(dir);
      expect(m.originOf('Packages/Core/Sources/Core/Model.swift')).toBe('production');
      expect(m.originOf('Packages/Core/Tests/CoreTests/ModelTests.swift')).toBe('test');
      expect(m.originOf('Packages/Core/Plugins/Gen.swift')).toBe('excluded');
      expect(m.originOf('Packages/Core/Package.swift')).toBe('excluded');
      expect(m.originOf('Demo/Scripts/tool.swift')).toBe('excluded');
      expect(m.originOf('Demo/Feature/A.swift')).toBe('production');
      expect(m.sourceRoots).toEqual(expect.arrayContaining(['Packages/Core/Sources/Core', 'Packages/Core/Tests/CoreTests', 'Demo']));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('loadTargetMap sin proyecto en la raíz', () => {
  it('un paquete anidado decide el origen de sus archivos; lo demás queda adivinado como producción', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-nested-'));
    try {
      mkdirSync(join(dir, 'Pkg', 'Sources', 'Feat'), { recursive: true });
      mkdirSync(join(dir, 'Pkg', 'Tests', 'FeatTests'), { recursive: true });
      mkdirSync(join(dir, 'Pkg', 'Plugins'), { recursive: true });
      mkdirSync(join(dir, 'Loose'), { recursive: true });
      writeFileSync(join(dir, 'Pkg', 'Package.swift'), '// swift-tools-version:5.9\n');
      const m = await loadTargetMap(dir);
      expect(m.originOf('Pkg/Tests/FeatTests/A.swift')).toBe('test');
      expect(m.originOf('Pkg/Sources/Feat/A.swift')).toBe('production');
      expect(m.originOf('Pkg/Plugins/Gen.swift')).toBe('excluded');
      expect(m.originOf('Loose/B.swift')).toBe('production');
      // fuera de los paquetes se sigue adivinando: parcial, no aplicado
      expect(m.applied).toBe(false);
      expect(m.partial).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('sin proyecto ni paquetes: ningún target aplicado', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-loose-'));
    try {
      mkdirSync(join(dir, 'Loose'), { recursive: true });
      const m = await loadTargetMap(dir);
      expect(m.originOf('Loose/B.swift')).toBe('production');
      expect(m.applied).toBe(false);
      expect(m.partial).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('con Package.swift en la raíz o un .xcodeproj, los targets se aplican', async () => {
    expect((await loadTargetMap(fxPath('Basic'))).applied).toBe(true);
    expect((await loadTargetMap(fxPath('Basic'))).partial).toBe(false);
    if (darwin) expect((await loadTargetMap(fxPath('xcodeproj'))).applied).toBe(true);
  });
});

describe('outsideTargets', () => {
  it('solo cuenta .swift fuera de todo target que no sean manifiestos ni dependencias', async () => {
    const m = await loadTargetMap(fxPath('Basic'));
    expect(outsideTargets(m, 'Scripts/gen.swift')).toBe(true);
    expect(outsideTargets(m, 'Package.swift')).toBe(false);
    expect(outsideTargets(m, 'Pods/X/Y.swift')).toBe(false);
    expect(outsideTargets(m, 'Sources/Basic/Domain/Order.swift')).toBe(false);
    expect(outsideTargets(m, 'Scripts/notes.txt')).toBe(false);
  });
});
