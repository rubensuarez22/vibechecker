import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { debugRanges } from '../../src/lang/swift/debugRegions.js';
import { loadTargetMap } from '../../src/lang/swift/targets.js';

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
