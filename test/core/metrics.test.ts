import { describe, expect, it } from 'vitest';
import type { FileFacts } from '../../src/lang/analyzer.js';
import { defaultConfig } from '../../src/core/config.js';
import { computeMetrics } from '../../src/core/metrics.js';
import type { Graph, GraphNode } from '../../src/model/graph.js';
import { basicGraph } from '../helpers/basicGraph.js';

const cfg = defaultConfig();
const EXEC = 'Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase.execute(items:)';
const CACHE = 'Sources/Basic/Data/Cache.swift#Cache';
const STORE = 'Sources/Basic/Data/Store.swift#Store';

describe('computeMetrics on Basic', () => {
  it('execute(items:) has complexity 2 and is ok', async () => {
    const { graph, facts } = await basicGraph();
    const m = computeMetrics(graph, facts, cfg).get(EXEC)!;
    expect(m.complexity).toEqual({ value: 2, state: 'ok' });
    expect(m.lines).toEqual({ value: 5, state: 'ok' });
    expect(m.health).toBe('ok');
  });

  it('coverage, crap and mutation are no-data everywhere; every node has metrics', async () => {
    const { graph, facts } = await basicGraph();
    const all = computeMetrics(graph, facts, cfg);
    expect(all.size).toBe(graph.nodes.size);
    for (const m of all.values()) {
      for (const k of ['coverage', 'crap', 'mutation'] as const) expect(m[k]).toEqual({ value: null, state: 'no-data' });
    }
  });

  it('fan-in/out count distinct other types', async () => {
    const { graph, facts } = await basicGraph();
    const all = computeMetrics(graph, facts, cfg);
    // Cache <- Store, CheckoutViewModel (x2 edges, one type), Cache -> Store
    expect(all.get(CACHE)!.fanIn.value).toBe(2);
    expect(all.get(CACHE)!.fanOut.value).toBe(1);
    expect(all.get(STORE)!.fanIn.value).toBe(1);
    const vm = all.get('Sources/Basic/Presentation/CheckoutViewModel.swift#CheckoutViewModel')!;
    expect(vm.fanOut.value).toBe(3); // PlaceOrderUseCase, OrderRepository, Cache (+ Cache.load ambiguous -> Cache)
    expect(vm.fanIn.value).toBe(0);
    // member level: Cache.load() is called by warm() from another type
    expect(all.get(`${CACHE}.load()`)!.fanIn.value).toBe(1);
  });

  it('type lines come from range, complexity is max of its functions, properties are no-data', async () => {
    const { graph, facts } = await basicGraph();
    const all = computeMetrics(graph, facts, cfg);
    const t = all.get('Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase')!;
    expect(t.lines).toEqual({ value: 9, state: 'ok' });
    expect(t.complexity).toEqual({ value: 2, state: 'ok' });
    const prop = all.get('Sources/Basic/Domain/Order.swift#Order.items')!;
    expect(prop.health).toBe('no-data');
    const noFns = all.get('Sources/Basic/Domain/Order.swift#Order')!;
    expect(noFns.complexity).toEqual({ value: null, state: 'no-data' });
    expect(noFns.health).toBe('ok'); // lines measured
  });

  it('groups aggregate descendant types', async () => {
    const { graph, facts } = await basicGraph();
    const g = computeMetrics(graph, facts, cfg).get('group:Sources/Basic/Domain')!;
    expect(g.lines).toEqual({ value: 3 + 3 + 9, state: 'ok' });
    expect(g.complexity).toEqual({ value: 2, state: 'ok' });
    expect(g.health).toBe('ok');
  });
});

describe('thresholds', () => {
  function synth(complexity: number | null, lines: number): { graph: Graph; facts: Map<string, FileFacts> } {
    const nodes: GraphNode[] = [
      { id: 'g', kind: 'group', name: 'g', parent: null, origin: 'production' },
      { id: 'f.swift#T', kind: 'type', name: 'T', parent: 'g', file: 'f.swift', range: { startLine: 1, endLine: 5 }, origin: 'production' },
      { id: 'f.swift#T.run()', kind: 'function', name: 'run()', parent: 'f.swift#T', file: 'f.swift', origin: 'production' },
    ];
    const stats = complexity === null ? [] : [{ qualified: 'T.run()', lines, complexity }];
    const facts = new Map([['f.swift', { file: 'f.swift', decls: [], refs: [], stats, imports: [], debugRanges: [], parseError: false } as FileFacts]]);
    return { graph: { nodes: new Map(nodes.map((n) => [n.id, n])), edges: new Map() }, facts };
  }

  it.each([
    [10, 'ok'], [11, 'attention'], [20, 'attention'], [21, 'risk'],
  ] as const)('complexity %i -> %s (propagates to type, group and health)', (c, state) => {
    const { graph, facts } = synth(c, 1);
    const m = computeMetrics(graph, facts, cfg);
    expect(m.get('f.swift#T.run()')!.complexity).toEqual({ value: c, state });
    expect(m.get('f.swift#T.run()')!.health).toBe(state);
    expect(m.get('f.swift#T')!.complexity).toEqual({ value: c, state });
    expect(m.get('g')!.health).toBe(state);
  });

  it('function lines use functionLines thresholds; health is the worst of both', () => {
    const { graph, facts } = synth(1, 81);
    const f = computeMetrics(graph, facts, cfg).get('f.swift#T.run()')!;
    expect(f.lines).toEqual({ value: 81, state: 'risk' });
    expect(f.complexity.state).toBe('ok');
    expect(f.health).toBe('risk');
  });

  it('type lines use typeLines thresholds', () => {
    const { graph, facts } = synth(1, 1);
    graph.nodes.get('f.swift#T')!.range = { startLine: 1, endLine: 301 };
    expect(computeMetrics(graph, facts, cfg).get('f.swift#T')!.lines).toEqual({ value: 301, state: 'attention' });
  });

  it('missing stats -> no-data, and a type with no measured function keeps lines-only health', () => {
    const { graph, facts } = synth(null, 0);
    const m = computeMetrics(graph, facts, cfg);
    expect(m.get('f.swift#T.run()')!.lines).toEqual({ value: null, state: 'no-data' });
    expect(m.get('f.swift#T.run()')!.health).toBe('no-data');
    expect(m.get('f.swift#T')!.health).toBe('ok');
  });
});

describe('group with nothing measured', () => {
  it('does not fabricate lines (0, ok) for rangeless types or stat-less free functions', () => {
    const nodes: GraphNode[] = [
      { id: 'g', kind: 'group', name: 'g', parent: null, origin: 'production' },
      { id: 'f.swift#T', kind: 'type', name: 'T', parent: 'g', file: 'f.swift', origin: 'production' },
      { id: 'f.swift#free()', kind: 'function', name: 'free()', parent: 'g', file: 'f.swift', origin: 'production' },
    ];
    const graph: Graph = { nodes: new Map(nodes.map((n) => [n.id, n])), edges: new Map() };
    const m = computeMetrics(graph, new Map(), cfg).get('g')!;
    expect(m.lines).toEqual({ value: null, state: 'no-data' });
    expect(m.complexity).toEqual({ value: null, state: 'no-data' });
    expect(m.health).toBe('no-data');
  });
});

