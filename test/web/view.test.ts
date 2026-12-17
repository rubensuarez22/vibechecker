import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { defaultConfig } from '../../src/core/config.js';
import type { GraphNode, NodeId, Origin } from '../../src/model/graph.js';
import { unresolvedCallKey } from '../../src/core/rules.js';
import { confirmedPercent, edgeLabels, guessNotice, openLevel, HEALTH_GLYPH, laneTitle, openGroupLine, nodeSubtitle, visibleGraph, type ViewEdge, type ViewState } from '../../web/view.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));
const ALL_ORIGINS: Origin[] = ['production', 'test', 'debug', 'other-target'];

const BASIC_GROUP = 'group:Sources/Basic';
const PRESENTATION = 'group:Sources/Basic/Presentation';
const DATA = 'group:Sources/Basic/Data';
const DOMAIN = 'group:Sources/Basic/Domain';
const WARM = 'Sources/Basic/Presentation/CheckoutViewModel.swift#CheckoutViewModel.warm()';
const CACHE_LOAD = 'Sources/Basic/Data/Cache.swift#Cache.load()';
const FAKE = 'Sources/Basic/Data/FakeOrderRepository.swift#FakeOrderRepository';

let session: ProjectSession;
let snap: ProjectSnapshot;

beforeAll(async () => {
  session = await ProjectSession.open(BASIC, { watch: false, exact: false });
  snap = session.snapshot();
});
afterAll(async () => {
  await session.close();
});

const state = (expanded: NodeId[] = [], origins: Origin[] = ['production']): ViewState => ({
  expanded: new Set(expanded),
  origins: new Set(origins),
  selected: null,
});

/** Todo lo que tiene hijos (grupos y tipos) expandido. */
function allExpanded(s: ProjectSnapshot): NodeId[] {
  const parents = new Set(s.nodes.map((n) => n.parent).filter((p): p is NodeId => p !== null));
  return [...parents];
}

describe('visibleGraph sobre Basic', () => {
  it('sin nada expandido aparece solo Basic; al expandirlo, Domain, Data y Presentation sin pseudo-nodos de capa', () => {
    const top = visibleGraph(snap, state());
    expect(top.nodes.map((n) => n.label)).toEqual(['Basic']);
    expect(top.nodes[0]!.id).toBe(BASIC_GROUP);

    const open = visibleGraph(snap, state([BASIC_GROUP]));
    const labels = open.nodes.map((n) => n.label).sort();
    expect(labels).toEqual(['Basic', 'Data', 'Domain', 'Presentation']);
    expect(open.nodes.some((n) => n.id.startsWith('layer:'))).toBe(false);
    for (const id of [PRESENTATION, DATA, DOMAIN]) {
      expect(open.nodes.find((n) => n.id === id)?.parent).toBe(BASIC_GROUP);
    }
  });

  it('con Presentation y Data colapsados: Presentation → Data agregada, con violación, count 3 y la peor confianza', () => {
    const g = visibleGraph(snap, state([BASIC_GROUP]));
    const e = g.edges.find((x) => x.from === PRESENTATION && x.to === DATA);
    expect(e).toBeDefined();
    expect(e!.violation).toBeTruthy();
    expect(e!.count).toBe(3);
    expect(e!.confidence).toBe('ambiguous');
    // las aristas internas de un nodo colapsado no se dibujan
    expect(g.edges.some((x) => x.from === x.to)).toBe(false);
  });

  it('todo expandido: warm() → Cache.load() es ambigua; sin debug, FakeOrderRepository no aparece', () => {
    const expanded = allExpanded(snap);
    const all = visibleGraph(snap, state(expanded, ALL_ORIGINS));
    const warm = all.edges.find((x) => x.from === WARM && x.to === CACHE_LOAD);
    expect(warm?.confidence).toBe('ambiguous');
    expect(all.nodes.some((n) => n.id === FAKE)).toBe(true);

    const noDebug = visibleGraph(snap, state(expanded, ALL_ORIGINS.filter((o) => o !== 'debug')));
    expect(noDebug.nodes.some((n) => n.id === FAKE)).toBe(false);
    expect(noDebug.edges.some((x) => x.from.startsWith(FAKE) || x.to.startsWith(FAKE))).toBe(false);
  });

  it('la etiqueta de violación es corta y va anclada al origen', () => {
    const g = visibleGraph(snap, state([BASIC_GROUP]));
    const e = g.edges.find((x) => x.from === PRESENTATION && x.to === DATA)!;
    expect(e.violation).toBe(true);
    expect(edgeLabels(e)).toEqual({ source: '✕ 3 refs', mid: ' ? ' });
  });

  it('una violación de una sola arista dice el verbo y la línea', () => {
    const g = visibleGraph(snap, state(allExpanded(snap)));
    const e = g.edges.find((x) => x.from.endsWith('#CheckoutViewModel.backdoor'))!;
    expect(e.violationLine).toBe(3);
    expect(edgeLabels(e)).toEqual({ source: '✕ crea · línea 3', mid: '' });
  });

  it('×N pasa a «N refs» y el «?» solo conserva su objetivo de 20 × 20', () => {
    const base: ViewEdge = { id: 'a->b', from: 'a', to: 'b', kinds: ['uses'], confidence: 'probable', count: 3, inCycle: false, awaiting: false };
    expect(edgeLabels(base)).toEqual({ source: '', mid: '3 refs' });
    expect(edgeLabels({ ...base, confidence: 'ambiguous' })).toEqual({ source: '', mid: '? · 3 refs' });
    expect(edgeLabels({ ...base, count: 1, confidence: 'ambiguous' })).toEqual({ source: '', mid: ' ? ' });
    expect(edgeLabels({ ...base, count: 1, inCycle: true, awaiting: true })).toEqual({ source: '', mid: '↻ ciclo · ⧖ esperando confirmación' });
  });

  it('dos flechas opuestas del mismo ciclo dicen «↻ ciclo» una sola vez', () => {
    const ab: ViewEdge = { id: 'a->b', from: 'a', to: 'b', kinds: ['uses'], confidence: 'probable', count: 1, inCycle: true, awaiting: false };
    const ba: ViewEdge = { ...ab, id: 'b->a', from: 'b', to: 'a' };
    expect(edgeLabels(ab, ba).mid).toBe('↻ ciclo');
    expect(edgeLabels(ba, ab).mid).toBe('');
    // lo demás de la segunda flecha se queda
    expect(edgeLabels({ ...ba, count: 2 }, ab).mid).toBe('2 refs');
    // sin la opuesta en el ciclo, cada una lleva el suyo
    expect(edgeLabels(ba, { ...ab, inCycle: false }).mid).toBe('↻ ciclo');
  });

  it('«adivinada» una sola vez: en la rotulación del lienzo, no en franjas ni grupos abiertos', () => {
    const g = visibleGraph(snap, state([BASIC_GROUP, PRESENTATION, DATA]));
    expect(guessNotice(snap, g, ['MiApp', 'Basic'])).toBe('MiApp › Basic · capas adivinadas por carpeta');
    for (const n of g.nodes.filter((x) => x.expanded)) {
      expect(laneTitle(n)).not.toMatch(/adivinada/i);
      expect(openGroupLine(n)).not.toMatch(/adivinada/i);
    }
    const data = g.nodes.find((n) => n.id === DATA)!;
    expect(openGroupLine(data)).toBe('Grupo · 3 tipos · capa Data');
  });

  it('el nivel abierto es el grupo más profundo, o lo común a los que empatan', () => {
    expect(openLevel(snap, []).map((c) => c.label)).toEqual([]);
    expect(openLevel(snap, [BASIC_GROUP]).map((c) => c.label)).toEqual(['Basic']);
    expect(openLevel(snap, [BASIC_GROUP, PRESENTATION]).map((c) => c.label)).toEqual(['Basic', 'Presentation']);
    expect(openLevel(snap, [BASIC_GROUP, PRESENTATION, DATA]).map((c) => c.label)).toEqual(['Basic']);
  });

  it('sin capas adivinadas visibles no hay aviso', () => {
    const confirmed = { ...snap, config: { ...snap.config, layers: snap.config.layers.map((l) => ({ ...l, confirmed: true })) } };
    const nodes = snap.nodes.map((n) => ({ ...n, layerGuessed: false }));
    const c = { ...confirmed, nodes };
    expect(guessNotice(c, visibleGraph(c, state([BASIC_GROUP])), ['MiApp'])).toBe('MiApp');
  });

  it('glifos concretos: Cache sano es ●', () => {
    const g = visibleGraph(snap, state([BASIC_GROUP, DATA]));
    const cache = g.nodes.find((n) => n.id === 'Sources/Basic/Data/Cache.swift#Cache')!;
    expect(cache.health).toBe('ok');
    expect(cache.glyph).toBe('●');
    expect(HEALTH_GLYPH).toEqual({ ok: '●', attention: '▲', risk: '✕', 'no-data': '◌', stale: '⧖' });
  });

  it('un grupo colapsado que contiene un ciclo dice ↻ en ciclo', () => {
    const g = visibleGraph(snap, state([BASIC_GROUP]));
    const data = g.nodes.find((n) => n.id === DATA)!;
    expect(data.inCycle).toBe(true);
    expect(nodeSubtitle(data).map((p) => p.text).join('')).toContain('↻ en ciclo');
    const domain = g.nodes.find((n) => n.id === DOMAIN)!;
    expect(domain.inCycle).toBe(false);
  });
});

describe('confirmedPercent', () => {
  const edge = (id: string, confidence: ViewEdge['confidence']): ViewEdge => ({
    id, from: 'a', to: id, kinds: ['calls'], confidence, count: 1, inCycle: false, awaiting: false,
  });
  it('3 confirmadas de 4 -> 75', () => {
    expect(confirmedPercent([edge('1', 'confirmed'), edge('2', 'confirmed'), edge('3', 'confirmed'), edge('4', 'probable')])).toBe(75);
  });
  it('sin flechas visibles -> null (nunca "100 %" sin nada que confirmar)', () => {
    expect(confirmedPercent([])).toBeNull();
  });
});

describe('llamadas sin resolver en el nodo', () => {
  const F = 'Sources/App/Run.swift';
  const node = (id: NodeId, kind: GraphNode['kind'], name: string, parent: NodeId | null): GraphNode => ({
    id, kind, name, parent, origin: 'production', ...(kind === 'group' ? {} : { file: F }),
  });
  const synthetic: ProjectSnapshot = {
    root: '/tmp/x',
    nodes: [
      node('group:Sources/App', 'group', 'App', null),
      node(`${F}#Runner`, 'type', 'Runner', 'group:Sources/App'),
      node(`${F}#Runner.go()`, 'function', 'go()', `${F}#Runner`),
      node(`${F}#Runner.stop()`, 'function', 'stop()', `${F}#Runner`),
    ],
    edges: [],
    unresolved: [
      { from: `${F}#Runner.go()`, kind: 'calls', name: 'run', candidateCount: 6, candidateLayers: [], evidence: { file: F, line: 3 } },
      { from: `${F}#Runner.go()`, kind: 'calls', name: 'load', candidateCount: 9, candidateLayers: [], evidence: { file: F, line: 4 } },
    ],
    metrics: {},
    violations: [],
    cycles: [],
    sessionChanges: {},
    exact: { available: false, reason: 'Capa exacta desactivada', indexedFiles: 0, staleFiles: 0 },
    branch: null,
    config: defaultConfig(),
    skippedFiles: [],
    ghosts: [],
  };

  it('colapsado, el tipo cuenta las de sus descendientes; expandido, cada función las suyas', () => {
    const collapsed = visibleGraph(synthetic, state(['group:Sources/App']));
    const runner = collapsed.nodes.find((n) => n.id === `${F}#Runner`)!;
    expect(runner.unresolved).toBe(2);
    expect(nodeSubtitle(runner).map((p) => p.text).join('')).toContain('· 2 sin resolver');
    expect(nodeSubtitle(runner).find((p) => p.text.includes('sin resolver'))?.tone).toBe('muted');

    const open = visibleGraph(synthetic, state(['group:Sources/App', `${F}#Runner`]));
    expect(open.nodes.find((n) => n.id === `${F}#Runner`)!.unresolved).toBe(0);
    expect(open.nodes.find((n) => n.id === `${F}#Runner.go()`)!.unresolved).toBe(2);
    const stop = open.nodes.find((n) => n.id === `${F}#Runner.stop()`)!;
    expect(stop.unresolved).toBe(0);
    expect(nodeSubtitle(stop).map((p) => p.text).join('')).not.toContain('sin resolver');
  });

  it('un fantasma se muestra como eliminado, con el signo menos', () => {
    const withGhost: ProjectSnapshot = {
      ...synthetic,
      ghosts: [node(`${F}#Runner.old()`, 'function', 'old()', `${F}#Runner`)],
      sessionChanges: { [`${F}#Runner.old()`]: 'removed' },
    };
    const g = visibleGraph(withGhost, state(['group:Sources/App', `${F}#Runner`]));
    const ghost = g.nodes.find((n) => n.id === `${F}#Runner.old()`)!;
    expect(ghost.change).toBe('removed');
    expect(ghost.label).toBe('− eliminado · old()');
    // colapsado, el tipo representa el cambio de su descendiente
    const c = visibleGraph(withGhost, state(['group:Sources/App']));
    expect(c.nodes.find((n) => n.id === `${F}#Runner`)!.change).toBe('modified');
  });
});

// ---------------------------------------------------------------------------------------------
const EMPTY: Omit<ProjectSnapshot, 'nodes' | 'edges'> = {
  root: '/x', unresolved: [], metrics: {}, violations: [], cycles: [], sessionChanges: {},
  exact: { available: false, reason: '', indexedFiles: 0, staleFiles: 0 },
  branch: null, config: defaultConfig(), skippedFiles: [], ghosts: [],
};
const n = (id: NodeId, kind: GraphNode['kind'], name: string, parent: NodeId | null, extra: Partial<GraphNode> = {}): GraphNode => ({
  id, kind, name, parent, origin: 'production', ...extra,
});

describe('franjas de capa', () => {
  const A = 'Sources/App/Feature/A.swift';
  const V = 'Sources/App/Feature/Views/V.swift';
  const s: ProjectSnapshot = {
    ...EMPTY,
    nodes: [
      n('group:Sources/App', 'group', 'App', null),
      n('group:Sources/App/Feature', 'group', 'Feature', 'group:Sources/App'),
      n('group:Sources/App/Feature/Views', 'group', 'Views', 'group:Sources/App/Feature'),
      n(`${A}#VM`, 'type', 'VM', 'group:Sources/App/Feature', { file: A, layer: 'presentation', layerGuessed: true }),
      n(`${A}#VM.go()`, 'function', 'go()', `${A}#VM`, { file: A, layer: 'presentation', layerGuessed: true }),
      n(`${A}#Repo`, 'type', 'Repo', 'group:Sources/App/Feature', { file: A, layer: 'data', layerGuessed: true }),
      n(`${A}#Repo.load()`, 'function', 'load()', `${A}#Repo`, { file: A, layer: 'data', layerGuessed: true }),
      n(`${V}#V`, 'type', 'V', 'group:Sources/App/Feature/Views', { file: V, layer: 'presentation', layerGuessed: true }),
    ],
    edges: [
      { id: 'e1', from: `${A}#VM.go()`, to: `${A}#Repo.load()`, kind: 'calls', confidence: 'probable', evidence: { file: A, line: 3 } },
    ],
  };
  const PL = 'layer:group:Sources/App/Feature:presentation';
  const DL = 'layer:group:Sources/App/Feature:data';

  it('un grupo que no es carpeta de capa lleva una franja por capa; la carpeta de capa no', () => {
    const g = visibleGraph(s, state(['group:Sources/App', 'group:Sources/App/Feature', 'group:Sources/App/Feature/Views']));
    const by = new Map(g.nodes.map((x) => [x.id, x]));
    expect(by.get(PL)?.isLane).toBe(true);
    expect(by.get(PL)?.parent).toBe('group:Sources/App/Feature');
    expect(by.get(PL)?.label).toBe('Presentation');
    expect(by.get(PL)?.layerGuessed).toBe(true);
    expect(by.get(DL)?.isLane).toBe(true);
    expect(by.get(`${A}#VM`)?.parent).toBe(PL);
    expect(by.get(`${A}#Repo`)?.parent).toBe(DL);
    expect(by.get(`${V}#V`)?.parent).toBe('group:Sources/App/Feature/Views');
    expect(g.nodes.filter((x) => x.isLane)).toHaveLength(2);
    expect(g.edges.map((e) => [e.from, e.to])).toEqual([[`${A}#VM`, `${A}#Repo`]]);
  });

  it('con el grupo cerrado no hay franjas y la arista queda interna', () => {
    const g = visibleGraph(s, state(['group:Sources/App']));
    expect(g.nodes.some((x) => x.isLane)).toBe(false);
    expect(g.edges).toEqual([]);
  });
});

describe('grupos con orígenes mezclados (R10)', () => {
  const A = 'Sources/App/A.swift';
  const s: ProjectSnapshot = {
    ...EMPTY,
    nodes: [
      n('group:Sources/App', 'group', 'App', null),
      n(`${A}#Prod`, 'type', 'Prod', 'group:Sources/App', { file: A }),
      n('group:Sources/App/Dbg', 'group', 'Dbg', 'group:Sources/App', { origin: 'debug' }),
      n('Sources/App/Dbg/D1.swift#D1', 'type', 'D1', 'group:Sources/App/Dbg', { origin: 'debug' }),
      n('Sources/App/Dbg/D2.swift#D2', 'type', 'D2', 'group:Sources/App/Dbg', { origin: 'debug' }),
      n('Sources/App/Dbg/T.swift#T', 'type', 'T', 'group:Sources/App/Dbg', { origin: 'test' }),
    ],
    edges: [
      { id: 'e1', from: 'Sources/App/Dbg/T.swift#T', to: `${A}#Prod`, kind: 'uses', confidence: 'probable', evidence: { file: 'x', line: 1 } },
      { id: 'e2', from: 'Sources/App/Dbg/D1.swift#D1', to: `${A}#Prod`, kind: 'uses', confidence: 'confirmed', evidence: { file: 'x', line: 1 } },
    ],
  };

  it('un grupo se ve si algún descendiente pasa el filtro, aunque su propio origen no pase', () => {
    const g = visibleGraph(s, state(['group:Sources/App', 'group:Sources/App/Dbg'], ['production', 'test']));
    const ids = g.nodes.map((x) => x.id);
    expect(ids).toContain('group:Sources/App/Dbg');
    expect(ids).toContain('Sources/App/Dbg/T.swift#T');
    expect(ids).not.toContain('Sources/App/Dbg/D1.swift#D1');
    expect(g.edges.map((e) => e.id)).toEqual([`Sources/App/Dbg/T.swift#T->${A}#Prod`]);
  });

  it('colapsado, el grupo recibe solo las aristas de los descendientes que pasan', () => {
    const g = visibleGraph(s, state(['group:Sources/App'], ['production', 'test']));
    const e = g.edges.find((x) => x.from === 'group:Sources/App/Dbg')!;
    expect(e.count).toBe(1);
    expect(e.confidence).toBe('probable');
  });

  it('sin descendientes que pasen, el grupo no se ve', () => {
    const g = visibleGraph(s, state(['group:Sources/App']));
    expect(g.nodes.map((x) => x.id)).toEqual(['group:Sources/App', `${A}#Prod`]);
  });
});

describe('ciclos, espera y violaciones', () => {
  const A = 'Sources/App/A.swift';
  const B = 'Sources/App/B.swift';
  const C = 'Sources/App/C.swift';
  const call = { from: `${C}#C.run()`, kind: 'calls' as const, name: 'load', candidateCount: 7, candidateLayers: ['data'], evidence: { file: C, line: 2 } };
  const s: ProjectSnapshot = {
    ...EMPTY,
    nodes: [
      n('group:Sources/App', 'group', 'App', null),
      n(`${A}#A`, 'type', 'A', 'group:Sources/App', { file: A }),
      n(`${A}#A.f()`, 'function', 'f()', `${A}#A`, { file: A }),
      n(`${B}#B`, 'type', 'B', 'group:Sources/App', { file: B }),
      n(`${C}#C`, 'type', 'C', 'group:Sources/App', { file: C }),
      n(`${C}#C.run()`, 'function', 'run()', `${C}#C`, { file: C }),
    ],
    edges: [
      { id: 'ab', from: `${A}#A.f()`, to: `${B}#B`, kind: 'uses', confidence: 'probable', evidence: { file: A, line: 2 }, awaitingConfirmation: true },
      { id: 'ba', from: `${B}#B`, to: `${A}#A`, kind: 'uses', confidence: 'confirmed', evidence: { file: B, line: 2 } },
      { id: 'cb', from: `${C}#C.run()`, to: `${B}#B`, kind: 'uses', confidence: 'confirmed', evidence: { file: C, line: 3 } },
    ],
    unresolved: [call],
    cycles: [[`${A}#A`, `${B}#B`]],
    violations: [
      { edgeId: 'cb', fromLayer: 'presentation', toLayer: 'data', rule: 'layer-dependency', label: 'x' },
      { edgeId: `unresolved:${unresolvedCallKey(call)}`, unresolved: unresolvedCallKey(call), fromLayer: 'presentation', toLayer: 'data', rule: 'layer-dependency', label: 'x' },
    ],
  };

  it('las aristas de un ciclo llevan inCycle; awaiting sube a la agregada', () => {
    const g = visibleGraph(s, state(['group:Sources/App']));
    const ab = g.edges.find((e) => e.from === `${A}#A` && e.to === `${B}#B`)!;
    const ba = g.edges.find((e) => e.from === `${B}#B` && e.to === `${A}#A`)!;
    const cb = g.edges.find((e) => e.from === `${C}#C`)!;
    expect(ab.inCycle).toBe(true);
    expect(ab.awaiting).toBe(true);
    expect(ba.inCycle).toBe(true);
    expect(ba.awaiting).toBe(false);
    expect(cb.inCycle).toBe(false);
  });

  it('la violación de una llamada sin resolver cuenta en la insignia del nodo y no en una arista', () => {
    const g = visibleGraph(s, state(['group:Sources/App']));
    const c = g.nodes.find((x) => x.id === `${C}#C`)!;
    expect(c.violations).toBe(2); // la de la arista cb + la de la llamada sin resolver
    expect(g.edges.filter((e) => e.violation !== undefined).map((e) => e.from)).toEqual([`${C}#C`]);
    const open = visibleGraph(s, state(['group:Sources/App', `${C}#C`]));
    expect(open.nodes.find((x) => x.id === `${C}#C.run()`)!.violations).toBe(2);
    expect(open.nodes.find((x) => x.id === `${C}#C`)!.violations).toBe(0);
  });

  it('la insignia cuenta violaciones, no aristas con violación', () => {
    const twice: ProjectSnapshot = {
      ...s,
      violations: [
        { edgeId: 'cb', fromLayer: 'presentation', toLayer: 'data', rule: 'layer-dependency', label: 'x' },
        { edgeId: 'cb', fromLayer: 'presentation', toLayer: 'domain', rule: 'layer-dependency', label: 'y' },
      ],
    };
    const g = visibleGraph(twice, state(['group:Sources/App']));
    expect(g.nodes.find((x) => x.id === `${C}#C`)!.violations).toBe(2);
  });

  it('glifos concretos de métricas: atención ▲, riesgo ✕, sin métricas ◌', () => {
    const m = (health: 'attention' | 'risk') => ({
      lines: { value: 1, state: health }, complexity: { value: 1, state: health }, fanIn: { value: 0, state: 'ok' as const },
      fanOut: { value: 0, state: 'ok' as const }, coverage: { value: null, state: 'no-data' as const },
      crap: { value: null, state: 'no-data' as const }, mutation: { value: null, state: 'no-data' as const }, health,
    });
    const g = visibleGraph({ ...s, metrics: { [`${A}#A`]: m('attention'), [`${B}#B`]: m('risk') } }, state(['group:Sources/App']));
    const glyph = (id: NodeId) => g.nodes.find((x) => x.id === id)!.glyph;
    expect(glyph(`${A}#A`)).toBe('▲');
    expect(glyph(`${B}#B`)).toBe('✕');
    expect(glyph(`${C}#C`)).toBe('◌');
  });
});
