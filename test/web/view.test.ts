import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { defaultConfig } from '../../src/core/config.js';
import type { GraphNode, NodeId, Origin } from '../../src/model/graph.js';
import { confirmedPercent, HEALTH_GLYPH, nodeSubtitle, visibleGraph, type ViewEdge, type ViewState } from '../../web/view.js';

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

  it('cada nodo lleva el glifo de su salud', () => {
    const g = visibleGraph(snap, state(allExpanded(snap)));
    for (const n of g.nodes) expect(n.glyph).toBe(HEALTH_GLYPH[n.health]);
  });
});

describe('confirmedPercent', () => {
  const edge = (id: string, confidence: ViewEdge['confidence']): ViewEdge => ({
    id, from: 'a', to: id, kinds: ['calls'], confidence, count: 1, inCycle: false, awaiting: false,
  });
  it('3 confirmadas de 4 -> 75', () => {
    expect(confirmedPercent([edge('1', 'confirmed'), edge('2', 'confirmed'), edge('3', 'confirmed'), edge('4', 'probable')])).toBe(75);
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
