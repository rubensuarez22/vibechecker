import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { defaultConfig, assignFolderToLayer } from '../../src/core/config.js';
import { placeFile } from '../../src/core/grouping.js';
import { layerOfFolder } from '../../src/model/layers.js';

const cfg = defaultConfig();

describe('placeFile', () => {
  it('feature-organised: groups are the folders before the layer folder', () => {
    const p = placeFile('Features/Main/_Orders/_History/Presentation/ViewModels/HistoryViewModel.swift', '', cfg);
    expect(p).toEqual({ groups: ['Features', 'Main', '_Orders', '_History'], layer: 'presentation', layerGuessed: true });
  });
  it('layer-organised: layer folder plus one more', () => {
    const p = placeFile('Domain/Orders/PlaceOrder.swift', '', cfg);
    expect(p.groups).toEqual(['Domain', 'Orders']);
    expect(p.layer).toBe('domain');
  });
  it('no match: all folders, null layer', () => {
    expect(placeFile('Utils/Strings.swift', '', cfg)).toEqual({ groups: ['Utils'], layer: null, layerGuessed: false });
  });
  it('strips sourceRoot', () => {
    const p = placeFile('Sources/Basic/Domain/Order.swift', 'Sources/Basic', cfg);
    expect(p.groups).toEqual(['Domain']);
    expect(p.layer).toBe('domain');
  });
  it('mode folders ignores the dictionary', () => {
    const c = { ...cfg, grouping: { mode: 'folders' as const } };
    const p = placeFile('Features/Main/_Orders/_History/Presentation/ViewModels/HistoryViewModel.swift', '', c);
    expect(p.groups).toEqual(['Features', 'Main', '_Orders', '_History', 'Presentation', 'ViewModels']);
    expect(p.layer).toBeNull();
  });
  it('mode feature forces i>0 rule even at i == 0', () => {
    const c = { ...cfg, grouping: { mode: 'feature' as const } };
    const p = placeFile('Domain/Orders/PlaceOrder.swift', '', c);
    expect(p.groups).toEqual([]);
    expect(p.layer).toBe('domain');
  });
  it('mode layer forces the layer-folder rule', () => {
    const c = { ...cfg, grouping: { mode: 'layer' as const } };
    const p = placeFile('Features/Orders/Domain/Impl/PlaceOrder.swift', '', c);
    expect(p.groups).toEqual(['Domain', 'Impl']);
    expect(p.layer).toBe('domain');
  });
  it('mode layer without dictionary match falls back to no-match rule', () => {
    const c = { ...cfg, grouping: { mode: 'layer' as const } };
    expect(placeFile('Utils/Strings.swift', '', c).groups).toEqual(['Utils']);
  });
  it('guesses presentation from SwiftUI/UIKit imports', () => {
    expect(placeFile('Utils/Badge.swift', '', cfg, ['SwiftUI'])).toEqual({ groups: ['Utils'], layer: 'presentation', layerGuessed: true });
    expect(placeFile('Utils/Badge.swift', '', cfg, ['UIKit']).layer).toBe('presentation');
    expect(placeFile('Utils/Badge.swift', '', cfg, ['Foundation']).layer).toBeNull();
  });
  it('assignFolderToLayer makes the layer confirmed and wins over the dictionary', () => {
    const c = assignFolderToLayer(cfg, 'Utils', 'domain');
    const p = placeFile('Utils/Strings.swift', '', c);
    expect(p.layer).toBe('domain');
    expect(p.layerGuessed).toBe(false);
    const q = placeFile('Presentation/Utils/X.swift', '', assignFolderToLayer(cfg, 'Presentation/Utils', 'data'));
    expect(q.layer).toBe('data');
  });
  it('unconfirmed configured layer yields layerGuessed true', () => {
    const c = { ...cfg, layers: cfg.layers.map((l) => (l.id === 'data' ? { ...l, paths: ['Utils/**'] } : l)) };
    expect(placeFile('Utils/Strings.swift', '', c)).toMatchObject({ layer: 'data', layerGuessed: true });
  });
  it('Basic example layers match expected.layers', () => {
    const expected = JSON.parse(readFileSync('fixtures/swift/Basic/expected.json', 'utf8')) as { layers: Record<string, string> };
    for (const [file, layer] of Object.entries(expected.layers)) {
      expect(placeFile(file, 'Sources/Basic', cfg).layer, file).toBe(layer);
    }
  });
  it('layerOfFolder is case-insensitive', () => {
    expect(layerOfFolder('ViewModels')).toBe('presentation');
    expect(layerOfFolder('Nope')).toBeNull();
  });
});

describe('ronda real-app 1: capa app e infrastructure', () => {
  it('infrastructure sigue siendo Data', () => {
    expect(layerOfFolder('Infrastructure')).toBe('data');
    expect(placeFile('Core/Infrastructure/Http.swift', '', cfg)).toMatchObject({ layer: 'data', layerGuessed: true });
  });
  it('compositionroot, di y dependencyinjection son de la capa app; root y composition no (fix 1)', () => {
    for (const f of ['CompositionRoot', 'DI', 'DependencyInjection']) expect(layerOfFolder(f), f).toBe('app');
    for (const f of ['Root', 'Composition']) expect(layerOfFolder(f), f).toBeNull();
    // una pantalla raíz o un coordinador raíz no se vuelven app (permitido todo)
    expect(placeFile('Features/Root/RootView.swift', '', cfg, ['SwiftUI'])).toEqual({
      groups: ['Features', 'Root'], layer: 'presentation', layerGuessed: true,
    });
    expect(placeFile('Presentation/Root/RootView.swift', '', cfg)).toEqual({
      groups: ['Presentation', 'Root'], layer: 'presentation', layerGuessed: true,
    });
    expect(placeFile('Shared/Composition/Assembler.swift', '', cfg).layer).toBeNull();
    expect(placeFile('App/CompositionRoot/Container.swift', '', cfg).layer).toBe('app');
  });
  it('una carpeta de la capa app solo cuenta si ninguna otra carpeta de la ruta es presentation/domain/data', () => {
    expect(placeFile('App/Features/Checkout/Domain/PlaceOrderUseCase.swift', '', cfg)).toEqual({
      groups: ['App', 'Features', 'Checkout'], layer: 'domain', layerGuessed: true,
    });
    expect(placeFile('App/Features/Checkout/Presentation/CheckoutView.swift', '', cfg).layer).toBe('presentation');
    expect(placeFile('App/Root/Data/Store.swift', '', cfg).layer).toBe('data');
    expect(placeFile('App/AppDelegate.swift', '', cfg)).toEqual({ groups: ['App'], layer: 'app', layerGuessed: true });
    expect(placeFile('App/Root/Container.swift', '', cfg)).toEqual({ groups: ['App', 'Root'], layer: 'app', layerGuessed: true });
    expect(placeFile('Features/Checkout/DI/CheckoutAssembly.swift', '', cfg)).toEqual({
      groups: ['Features', 'Checkout'], layer: 'app', layerGuessed: true,
    });
  });
  it('los modos de agrupación usan la carpeta de capa elegida (no la de app)', () => {
    const mode = (m: 'feature' | 'layer' | 'auto') => ({ ...cfg, grouping: { mode: m } });
    const f = 'App/Features/Checkout/Domain/UseCases/PlaceOrderUseCase.swift';
    expect(placeFile(f, '', mode('auto')).groups).toEqual(['App', 'Features', 'Checkout']);
    expect(placeFile(f, '', mode('feature')).groups).toEqual(['App', 'Features', 'Checkout']);
    expect(placeFile(f, '', mode('layer')).groups).toEqual(['Domain', 'UseCases']);
    // un archivo de app sin otras capas: igual que antes en los tres modos
    expect(placeFile('App/Root/Container.swift', '', mode('feature')).groups).toEqual([]);
    expect(placeFile('App/Root/Container.swift', '', mode('layer')).groups).toEqual(['App', 'Root']);
    expect(placeFile('Features/Checkout/DI/CheckoutAssembly.swift', '', mode('layer')).groups).toEqual(['DI']);
  });
});

describe('assignFolderToLayer', () => {
  it('is pure, confirms target and removes the path elsewhere', () => {
    const a = assignFolderToLayer(cfg, 'Utils', 'domain');
    const b = assignFolderToLayer(a, 'Utils', 'data');
    expect(cfg.layers.every((l) => l.paths.length === 0)).toBe(true);
    expect(b.layers.find((l) => l.id === 'domain')!.paths).toEqual([]);
    expect(b.layers.find((l) => l.id === 'data')).toMatchObject({ paths: ['Utils/**'], confirmed: true });
  });
  it('throws on unknown layer', () => {
    expect(() => assignFolderToLayer(cfg, 'Utils', 'nope')).toThrow();
  });
});

describe('placeFile: el glob de capa más específico gana', () => {
  const withPaths = (paths: Record<string, string[]>) => ({
    ...cfg,
    layers: cfg.layers.map((l) => (paths[l.id] ? { ...l, paths: paths[l.id]!, confirmed: true } : l)),
  });
  it('carpeta anidada asignada a domain dentro de una carpeta padre presentation', () => {
    const c = withPaths({ presentation: ['Sources/App/Presentation/**'], domain: ['Sources/App/Presentation/Checkout/**'] });
    expect(placeFile('Sources/App/Presentation/Checkout/CheckoutRules.swift', '', c).layer).toBe('domain');
    expect(placeFile('Sources/App/Presentation/Checkout/Deep/X.swift', '', c).layer).toBe('domain');
    expect(placeFile('Sources/App/Presentation/Home/HomeView.swift', '', c).layer).toBe('presentation');
  });
  it('sin importar el orden de la config', () => {
    const c = withPaths({ domain: ['Sources/App/**'], data: ['Sources/App/Data/Remote/**'] });
    expect(placeFile('Sources/App/Data/Remote/Api.swift', '', c).layer).toBe('data');
    expect(placeFile('Sources/App/Other/Y.swift', '', c).layer).toBe('domain');
  });
  it('empate: manda el orden de la config', () => {
    const c = withPaths({ presentation: ['Sources/App/**'], domain: ['Sources/App/**'] });
    expect(placeFile('Sources/App/Z.swift', '', c).layer).toBe('presentation');
  });
  it('tras assignFolderToLayer la carpeta anidada cambia de capa', () => {
    let c = assignFolderToLayer(cfg, 'Sources/App/Presentation', 'presentation');
    c = assignFolderToLayer(c, 'Sources/App/Presentation/Checkout', 'domain');
    expect(placeFile('Sources/App/Presentation/Checkout/A.swift', '', c).layer).toBe('domain');
    expect(placeFile('Sources/App/Presentation/B.swift', '', c).layer).toBe('presentation');
  });
});
