import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import type { UnresolvedCall } from '../../src/model/graph.js';
import { unresolvedCallKey } from '../../src/core/rules.js';
import { breadcrumb, search, visibleGraph, type ViewState } from '../../web/view.js';
import { edgeInspectorModel, editorLabel, inspectorModel, observationInspectorModel, kindsText, layerChoice, LIST_CAP, whereRowText } from '../../web/inspectorModel.js';
import { isTextEntry } from '../../web/dom.js';
import { branchText, certaintyChip, exactNotice, filtersLabel, liveStatus, topbarModel } from '../../web/topbarModel.js';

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
    expect(m.subtitle).toContain('class · presentation');
    expect(m.subtitle).not.toMatch(/adivinada/);
    expect(m.violations.length).toBe(3);
    expect(m.health.map((h) => h.text)).toContain('◌ Cobertura, CRAP y mutación · sin datos');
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

  it('sin flechas visibles: "— confirmado" (conserva "· N sin resolver")', () => {
    const empty = { nodes: [], edges: [] };
    const m = topbarModel(snap, empty);
    expect(m.percent).toBeNull();
    expect(m.confirmedText).toBe('— confirmado');
    const withCalls = visibleGraph({ ...snap, unresolved: [call()] }, allOpen(snap));
    const u = topbarModel({ ...snap, unresolved: [call()] }, { nodes: withCalls.nodes, edges: [] });
    expect(u.confirmedText).toBe(`— confirmado · ${u.unresolved} sin resolver`);
    expect(u.unresolved).toBeGreaterThan(0);
  });

  it('aviso apagado de archivos Swift fuera de todo target', () => {
    const g = visibleGraph(snap, allOpen(snap));
    expect(topbarModel({ ...snap, excludedSwiftFiles: 0 }, g).outside).toBeNull();
    expect(topbarModel({ ...snap, excludedSwiftFiles: 1 }, g).outside).toBe('1 archivo Swift fuera de todo target');
    expect(topbarModel({ ...snap, excludedSwiftFiles: 7 }, g).outside).toBe('7 archivos Swift fuera de todo target');
  });

  it('aviso apagado sin proyecto Xcode, solo con lo que es cierto', () => {
    const g = visibleGraph(snap, allOpen(snap));
    const off = { available: false, reason: 'No se encontró el índice', indexedFiles: 0, staleFiles: 0 };
    const on = { available: true, indexedFiles: 3, staleFiles: 0 };
    const m = (project: ProjectSnapshot['project'], exact = off) => topbarModel({ ...snap, project, exact }, g).noProject;
    expect(m({ kind: 'none', targets: false, partial: false })).toBe('sin proyecto Xcode: sin capa exacta ni targets');
    // paquetes anidados dieron targets: no se dice "ni targets"
    expect(m({ kind: 'none', targets: true, partial: false })).toBe('sin proyecto Xcode: sin capa exacta');
    // paquetes locales dan targets solo en su carpeta: tampoco es cierto "ni targets"
    expect(m({ kind: 'none', targets: false, partial: true })).toBe('sin proyecto Xcode: sin capa exacta');
    // la capa exacta funciona (DerivedData de un proyecto debajo de la raíz): nada que avisar
    expect(m({ kind: 'none', targets: false, partial: false }, on)).toBeNull();
    expect(m({ kind: 'xcodeproj', targets: true, partial: false })).toBeNull();
    expect(m({ kind: 'swiftpm', targets: true, partial: false })).toBeNull();
  });

  it('nota apagada "targets adivinados" sin targets aplicados, sin repetir el "ni targets" de la cápsula', () => {
    const g = visibleGraph(snap, allOpen(snap));
    const off = { available: false, reason: 'No se encontró el índice', indexedFiles: 0, staleFiles: 0 };
    const on = { available: true, indexedFiles: 3, staleFiles: 0 };
    const m = (project: ProjectSnapshot['project'], exact = off) => topbarModel({ ...snap, project, exact }, g).guessedTargets;
    // la capa exacta funciona pero los targets se adivinan
    expect(m({ kind: 'none', targets: false, partial: false }, on)).toBe('targets adivinados');
    // la cápsula ya dice "ni targets"
    expect(m({ kind: 'none', targets: false, partial: false }, off)).toBeNull();
    expect(m({ kind: 'none', targets: true, partial: false }, on)).toBeNull();
    expect(m({ kind: 'none', targets: true, partial: false }, off)).toBeNull();
    expect(m({ kind: 'xcodeproj', targets: true, partial: false }, on)).toBeNull();
    // un .xcworkspace sin .xcodeproj al lado: hay proyecto pero los targets se adivinan
    expect(m({ kind: 'xcworkspace', targets: false, partial: false }, off)).toBe('targets adivinados');
    // parcial: se dice que se adivina fuera de los paquetes, con o sin capa exacta
    expect(m({ kind: 'none', targets: false, partial: true }, on)).toBe('targets adivinados fuera de los paquetes');
    expect(m({ kind: 'none', targets: false, partial: true }, off)).toBe('targets adivinados fuera de los paquetes');
    expect(m({ kind: 'xcworkspace', targets: false, partial: true }, off)).toBe('targets adivinados fuera de los paquetes');
  });

  it('cambios de la sesión y estado en vivo', () => {
    const s: ProjectSnapshot = { ...snap, sessionChanges: { [CVM]: 'modified', [WARM]: 'added', x: 'removed' } };
    expect(topbarModel(s, visibleGraph(s, allOpen(s))).changes).toBe(3);
    expect(liveStatus(3, { connected: true, paused: false })).toEqual({ glyph: '●', text: 'En vivo: 3 cambios en la sesión', live: true });
    expect(liveStatus(1, { connected: true, paused: false }).text).toBe('En vivo: 1 cambio en la sesión');
    expect(liveStatus(3, { connected: false, paused: false })).toEqual({ glyph: '◌', text: 'Sin conexión: reconectando…', live: false });
    // tras un fallo de la foto, el mapa no está al día aunque el socket siga abierto
    expect(liveStatus(3, { connected: true, paused: true })).toEqual({ glyph: '◌', text: 'En pausa…', live: false });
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

describe('ronda de arreglos 1', () => {
  it('Conexiones cuenta tipos distintos (como Salud) y las filas por confianza son flechas', () => {
    const c = inspectorModel(snap, CVM).connections;
    expect(c.uses).toBe(3); // OrderRepository, Cache, PlaceOrderUseCase
    expect(c.usedBy).toBe(0);
    expect(c.probable + c.ambiguous + c.confirmed).toBe(6);
    const usecase = inspectorModel(snap, 'Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase');
    expect(usecase.connections.usedBy).toBe(snap.metrics['Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase']!.fanIn.value);
  });

  it('layerChoice de un grupo anidado bajo un glob padre toma la capa de sus nodos', () => {
    const config = {
      ...snap.config,
      layers: snap.config.layers.map((l) => (l.id === 'presentation' ? { ...l, paths: ['Sources/Basic/**'], confirmed: true } : l)),
    };
    const nodes = snap.nodes.map((n) => (n.id.startsWith('Sources/Basic/Data/') ? { ...n, layer: 'presentation', layerGuessed: false } : n));
    const c = layerChoice({ ...snap, config, nodes }, 'group:Sources/Basic/Data')!;
    expect(c.current).toBe('presentation');
    expect(c.confirmed).toBe(true);
  });

  it('en un grupo, Sin resolver y Violaciones se cortan en LIST_CAP con "y N más"; el nodo que llama los lista todos', () => {
    const many = Array.from({ length: LIST_CAP + 10 }, (_, i) => call({ evidence: { file: F, line: 100 + i } }));
    const s: ProjectSnapshot = { ...snap, unresolved: many };
    const g = inspectorModel(s, 'group:Sources/Basic/Presentation');
    expect(g.unresolved).toHaveLength(LIST_CAP);
    expect(g.unresolvedMore).toBe(10);
    const w = inspectorModel(s, WARM);
    expect(w.unresolved).toHaveLength(LIST_CAP + 10);
    expect(w.unresolvedMore).toBe(0);
    expect(g.violationsMore).toBe(0);
  });

  it('las clases de arista se dicen con verbos', () => {
    expect(kindsText(['calls', 'creates', 'uses'])).toBe('llama · crea · usa');
  });

  it('solo los campos de texto cuentan como escribir', () => {
    expect(isTextEntry('INPUT', 'search', false)).toBe(true);
    expect(isTextEntry('INPUT', '', false)).toBe(true);
    expect(isTextEntry('INPUT', 'checkbox', false)).toBe(false);
    expect(isTextEntry('BUTTON', '', false)).toBe(false);
    expect(isTextEntry('TEXTAREA', '', false)).toBe(true);
    expect(isTextEntry('SELECT', '', false)).toBe(true);
    expect(isTextEntry('DIV', '', true)).toBe(true);
  });
});

import { observations } from '../../web/observations.js';

describe('observationInspectorModel', () => {
  it('cajetín, qué, dónde y certeza de una violación', () => {
    const [, backdoor] = observations(snap, new Set(['production']));
    const m = observationInspectorModel(snap, backdoor!, 2, 3);
    expect(m.kindLine).toBe('Observación 2 · rompe capas');
    expect(m.title).toBe('Presentation usa Data');
    expect(m.subtitle).toBe('Regla de capas de VibeChecker · flecha probable');
    expect(m.what).toBe('CheckoutViewModel.backdoor crea OrderRepository, que está declarado en Data.');
    expect(m.where).toEqual([{ file: 'Sources/Basic/Presentation/CheckoutViewModel.swift', line: 3, refIndex: 0, uses: 1 }]);
    expect(m.more).toBe(0);
    expect(m.editor).toEqual({ file: 'Sources/Basic/Presentation/CheckoutViewModel.swift', line: 3 });
    expect(m.certainty.word).toBe('probable');
    expect(m.next).toBe(3);
  });
  it('más de 3 referencias → 3 extractos y «y N más»', () => {
    const o = { ...observations(snap, new Set(['production']))[0]!, refs: Array.from({ length: 5 }, (_, i) => ({ file: 'X.swift', line: i + 1 })) };
    const m = observationInspectorModel(snap, o, 1, 3);
    expect(m.where).toHaveLength(3);
    expect(m.more).toBe(2);
  });
  it('usos en la misma línea: una sola fila «línea N · K usos»; el total se conserva', () => {
    const lines = [3, 5, 18, 18, 20, 20, 20, 22];
    const o = { ...observations(snap, new Set(['production']))[0]!, refs: lines.map((line) => ({ file: 'X.swift', line })) };
    const m = observationInspectorModel(snap, o, 1, 3);
    expect(m.where).toEqual([
      { file: 'X.swift', line: 3, refIndex: 0, uses: 1 },
      { file: 'X.swift', line: 5, refIndex: 1, uses: 1 },
      { file: 'X.swift', line: 18, refIndex: 2, uses: 2 },
    ]);
    expect(m.rest).toEqual([{ file: 'X.swift', line: 20, refIndex: 4, uses: 3 }, { file: 'X.swift', line: 22, refIndex: 7, uses: 1 }]);
    expect(m.more).toBe(4);
    expect(m.where.reduce((n, r) => n + r.uses, 0) + m.more).toBe(o.refs.length);
    expect(whereRowText(m.where[2]!)).toBe('línea 18 · 2 usos');
    expect(whereRowText(m.where[0]!)).toBe('línea 3');
  });
  it('un ciclo', () => {
    const cyc = observations(snap, new Set(['production']))[2]!;
    const m = observationInspectorModel(snap, cyc, 3, 3);
    expect(m.kindLine).toBe('Observación 3 · ciclo');
    expect(m.title).toBe('Cache ↻ Store');
    expect(m.what).toBe('Cache y Store se usan entre sí.');
    expect(m.next).toBe(1);
  });
});

describe('salud agrupada', () => {
  it('las métricas sin datos van en una sola línea', () => {
    const m = inspectorModel(snap, CVM);
    const nd = m.health.filter((h) => h.state === 'no-data');
    expect(nd).toHaveLength(1);
    expect(nd[0]!.label).toBe('Cobertura, CRAP y mutación');
    expect(nd[0]!.text).toBe('◌ Cobertura, CRAP y mutación · sin datos');
  });
});

describe('barra en una fila', () => {
  const off = { available: false, reason: 'No se encontró el índice', indexedFiles: 0, staleFiles: 0 };
  it('la cápsula de certeza junta el % y el estado del índice', () => {
    expect(certaintyChip(0, off)).toEqual({ pct: '0 %', glyph: '◌', text: 'sin índice de Xcode' });
    expect(certaintyChip(94, { available: true, indexedFiles: 10, staleFiles: 2 })).toEqual({ pct: '94 %', glyph: '⧖', text: '2 archivos esperando índice' });
    expect(certaintyChip(94, { available: true, indexedFiles: 10, staleFiles: 1 })).toEqual({ pct: '94 %', glyph: '⧖', text: '1 archivo esperando índice' });
    expect(certaintyChip(100, { available: true, indexedFiles: 10, staleFiles: 0 })).toEqual({ pct: '100 %', glyph: '', text: '' });
    expect(certaintyChip(null, off)).toEqual({ pct: '—', glyph: '◌', text: 'sin índice de Xcode' });
    // sin proyecto, la cápsula dice por qué no hay capa exacta
    expect(certaintyChip(0, off, { kind: 'none', targets: false, partial: false })).toEqual({ pct: '0 %', glyph: '◌', text: 'sin proyecto Xcode: sin capa exacta ni targets' });
    expect(certaintyChip(0, off, { kind: 'none', targets: true, partial: false })).toEqual({ pct: '0 %', glyph: '◌', text: 'sin proyecto Xcode: sin capa exacta' });
    expect(certaintyChip(0, off, { kind: 'none', targets: false, partial: true })).toEqual({ pct: '0 %', glyph: '◌', text: 'sin proyecto Xcode: sin capa exacta' });
    expect(certaintyChip(0, off, { kind: 'xcodeproj', targets: true, partial: false })).toEqual({ pct: '0 %', glyph: '◌', text: 'sin índice de Xcode' });
    expect(certaintyChip(100, { available: true, indexedFiles: 10, staleFiles: 0 }, { kind: 'none', targets: false, partial: false })).toEqual({ pct: '100 %', glyph: '', text: '' });
  });
  it('el botón Filtros cuenta los orígenes extra activos', () => {
    expect(filtersLabel(new Set(['production']))).toBe('Filtros');
    expect(filtersLabel(new Set(['production', 'test', 'debug']))).toBe('Filtros · 2');
  });
});
