import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import type { UnresolvedCall } from '../../src/model/graph.js';
import { unresolvedCallKey } from '../../src/core/rules.js';
import { breadcrumb, search, visibleGraph, type ViewState } from '../../web/view.js';
import { edgeInspectorModel, editorLabel, inspectorModel, layerChoice } from '../../web/inspectorModel.js';
import { branchText, exactNotice, liveText, topbarModel } from '../../web/topbarModel.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));
const F = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
const CVM = `${F}#CheckoutViewModel`;
const WARM = `${CVM}.warm()`;
const EXECUTE = 'Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase.execute(items:)';
const AMBIG = `${WARM}->Sources/Basic/Data/Cache.swift#Cache.load():calls`;

let session: ProjectSession;
let snap: ProjectSnapshot;

beforeAll(async () => {
  session = await ProjectSession.open(BASIC, { watch: false, exact: false });
  snap = session.snapshot();
});
afterAll(async () => {
  await session.close();
});

const allOpen = (s: ProjectSnapshot): ViewState => ({
  expanded: new Set(s.nodes.map((n) => n.parent).filter((p): p is string => p !== null)),
  origins: new Set(['production']),
  selected: null,
});

const call = (extra: Partial<UnresolvedCall> = {}): UnresolvedCall => ({
  from: WARM, kind: 'calls', name: 'run', labels: ['x'], candidateCount: 6, candidateLayers: ['data'],
  evidence: { file: F, line: 15 }, ...extra,
});

describe('breadcrumb y search (brief)', () => {
  it('breadcrumb de PlaceOrderUseCase.execute(items:) va de la raíz al nodo', () => {
    expect(breadcrumb(snap, EXECUTE).map((b) => b.label)).toEqual(['Basic', 'Domain', 'PlaceOrderUseCase', 'execute(items:)']);
    expect(breadcrumb(snap, EXECUTE).at(-1)!.id).toBe(EXECUTE);
    expect(breadcrumb(snap, null)).toEqual([]);
  });

  it("search(s, 'place')[0] es PlaceOrderUseCase; sin mayúsculas; máximo 20", () => {
    expect(search(snap, 'place')[0]).toBe('Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase');
    expect(search(snap, 'PLACE')[0]).toBe('Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase');
    expect(search(snap, 'e').length).toBeLessThanOrEqual(20);
    expect(search(snap, '   ')).toEqual([]);
  });

  it('prioriza las coincidencias al inicio del nombre', () => {
    const r = search(snap, 'order');
    const names = r.map((id) => snap.nodes.find((n) => n.id === id)!.name);
    const firstContains = names.findIndex((n) => !n.toLowerCase().startsWith('order'));
    const lastPrefix = names.map((n) => n.toLowerCase().startsWith('order')).lastIndexOf(true);
    expect(lastPrefix).toBeLessThan(firstContains);
  });
});

describe('inspectorModel de CheckoutViewModel (brief)', () => {
  it('subtítulo, violaciones, salud y conexiones', () => {
    const m = inspectorModel(snap, CVM);
    expect(m.title).toBe('CheckoutViewModel');
    expect(m.subtitle).toContain('presentation (adivinada)');
    expect(m.violations.length).toBe(3);
    expect(m.health.map((h) => h.text)).toContain('◌ Cobertura — · sin datos');
    expect(m.connections.ambiguous).toBe(1);
    expect(m.canOpen).toBe(true);
    expect(m.functions.map((f) => f.label)).toEqual(['confirm()', 'init(useCase:)', 'warm()']);
  });

  it('cada línea de salud tiene la forma `${glyph} ${nombre} ${valor} · ${estado}`', () => {
    const m = inspectorModel(snap, CVM);
    expect(m.health.map((h) => h.text)).toContain('● Líneas 17 · sano');
    for (const h of m.health) expect(h.text).toMatch(/^[●▲✕◌⧖] .+ · (sano|atención|riesgo|sin datos|desactualizado)$/);
  });

  it('las violaciones dicen qué usa y en qué capa', () => {
    const m = inspectorModel(snap, CVM);
    expect(m.violations).toContain('crea OrderRepository · Data');
    expect(m.violations.some((v) => v.startsWith('llama a Cache.load()') && v.endsWith('· Data'))).toBe(true);
  });

  it('un grupo no se abre en el editor y no tiene salud de tipo', () => {
    const m = inspectorModel(snap, 'group:Sources/Basic/Data');
    expect(m.title).toBe('Data');
    expect(m.canOpen).toBe(false);
    expect(m.kind).toBe('group');
  });
});

describe('llamadas sin resolver en el inspector (D1)', () => {
  it('se listan en el nodo que llama, redactadas según su tipo; el tipo las suma', () => {
    const s: ProjectSnapshot = {
      ...snap,
      unresolved: [call(), call({ kind: 'uses', name: 'Item', labels: undefined, candidateCount: 7, evidence: { file: F, line: 16 } })],
    };
    const warm = inspectorModel(s, WARM);
    expect(warm.unresolved).toEqual([
      'run(x:) — llamada sin resolver, 6 candidatos (línea 15)',
      'Item — referencia sin resolver, 7 candidatos (línea 16)',
    ]);
    expect(inspectorModel(s, CVM).unresolved.length).toBe(2);
  });

  it('las violaciones de llamadas sin resolver aparecen en Violaciones', () => {
    const u = call();
    const key = unresolvedCallKey(u);
    const s: ProjectSnapshot = {
      ...snap,
      unresolved: [u],
      violations: [...snap.violations, {
        edgeId: `unresolved:${key}`, unresolved: key, fromLayer: 'presentation', toLayer: 'data', rule: 'layer-dependency', label: 'x',
      }],
    };
    const m = inspectorModel(s, WARM);
    expect(m.violations).toContain('llama a run(x:) — sin resolver, 6 candidatos · Data');
    expect(inspectorModel(s, CVM).violations.length).toBe(4);
  });
});

describe('edgeInspectorModel: flecha ambigua seleccionada', () => {
  it('muestra sus candidatas', () => {
    const m = edgeInspectorModel(snap, [AMBIG]);
    expect(m.rows).toHaveLength(1);
    expect(m.rows[0]!.confidence).toBe('ambiguous');
    expect(m.rows[0]!.candidates).toEqual(['Cache.load()', 'Store.load()']);
    expect(m.rows[0]!.text).toBe('warm() llama a Cache.load() · ambigua (línea 15)');
    expect(m.title).toBe('CheckoutViewModel → Cache');
  });
});

describe('editorLabel (espejo de openInEditor)', () => {
  it('Swift en macOS sin editor en la config: Xcode; si no, el editor', () => {
    const n = snap.nodes.find((x) => x.id === CVM)!;
    expect(editorLabel(n, snap.config, 'darwin')).toBe('Abrir en Xcode (línea 1)');
    expect(editorLabel(n, snap.config, 'linux')).toBe('Abrir en el editor (línea 1)');
    expect(editorLabel(n, { ...snap.config, editor: 'code' }, 'darwin')).toBe('Abrir en el editor (línea 1)');
    expect(editorLabel(n, { ...snap.config, editor: 'xed' }, 'linux')).toBe('Abrir en Xcode (línea 1)');
    const w = snap.nodes.find((x) => x.id === WARM)!;
    expect(editorLabel(w, snap.config, 'darwin')).toBe('Abrir en Xcode (línea 14)');
  });
});

describe('layerChoice: selector de capa de un grupo', () => {
  it('carpeta = ruta del grupo; capa adivinada por el nombre; opciones de la config', () => {
    const c = layerChoice(snap, 'group:Sources/Basic/Data')!;
    expect(c.folder).toBe('Sources/Basic/Data');
    expect(c.current).toBe('data');
    expect(c.confirmed).toBe(false);
    expect(c.options.map((o) => o.id)).toEqual(['presentation', 'domain', 'data', 'app']);
    expect(layerChoice(snap, CVM)).toBeNull();
  });

  it('una carpeta asignada en la config es la capa confirmada', () => {
    const config = {
      ...snap.config,
      layers: snap.config.layers.map((l) => (l.id === 'domain' ? { ...l, paths: ['Sources/Basic/Data/**'], confirmed: true } : l)),
    };
    const c = layerChoice({ ...snap, config }, 'group:Sources/Basic/Data')!;
    expect(c.current).toBe('domain');
    expect(c.confirmed).toBe(true);
  });
});

describe('barra superior (modelo puro)', () => {
  it('% confirmado lleva el número de llamadas sin resolver', () => {
    const s: ProjectSnapshot = { ...snap, unresolved: [call(), call({ evidence: { file: F, line: 16 } })] };
    const m = topbarModel(s, visibleGraph(s, allOpen(s)));
    expect(m.confirmedText).toBe(`${m.percent} % confirmado · 2 sin resolver`);
    const none = topbarModel(snap, visibleGraph(snap, allOpen(snap)));
    expect(none.confirmedText).toBe(`${none.percent} % confirmado`);
  });

  it('cambios de la sesión y estado en vivo', () => {
    const s: ProjectSnapshot = { ...snap, sessionChanges: { [CVM]: 'modified', [WARM]: 'added', x: 'removed' } };
    expect(topbarModel(s, visibleGraph(s, allOpen(s))).changes).toBe(3);
    expect(liveText(3, true)).toBe('En vivo: 3 cambios en la sesión');
    expect(liveText(1, true)).toBe('En vivo: 1 cambio en la sesión');
    expect(liveText(3, false)).toBe('Sin conexión: reconectando…');
  });

  it('aviso de capa exacta', () => {
    expect(exactNotice({ available: true, indexedFiles: 9, staleFiles: 2 })).toEqual({
      glyph: '⧖', text: '2 archivos esperando confirmación (recompila en Xcode)',
    });
    expect(exactNotice({ available: true, indexedFiles: 9, staleFiles: 1 })!.text).toBe('1 archivo esperando confirmación (recompila en Xcode)');
    expect(exactNotice({ available: false, reason: 'Sin índice de Xcode', indexedFiles: 0, staleFiles: 0 })).toEqual({
      glyph: '◌', text: 'Sin índice de Xcode',
    });
    expect(exactNotice({ available: true, indexedFiles: 9, staleFiles: 0 })).toBeNull();
  });

  it('banner de cambio de rama', () => {
    expect(branchText('etapa-1', 'main')).toBe('La rama cambió de etapa-1 a main. Los cambios resaltados se comparan con la foto de etapa-1.');
  });
});
