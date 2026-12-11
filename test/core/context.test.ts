import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import type { FileFacts } from '../../src/lang/analyzer.js';
import type { GraphEdge } from '../../src/model/graph.js';
import type { TargetMap } from '../../src/lang/swift/targets.js';
import { defaultConfig } from '../../src/core/config.js';
import { buildResolveContext } from '../../src/core/context.js';
import { BASIC_ROOT, basicGraph } from '../helpers/basicGraph.js';

interface ExpectedEdge { from: string; to: string; kind: string; confidence: string; candidates?: string[] }
const expected = JSON.parse(readFileSync(join(BASIC_ROOT, 'expected.json'), 'utf8')) as {
  fast: ExpectedEdge[]; origins: Record<string, string>; layers: Record<string, string>;
};
const key = (e: ExpectedEdge): string => `${e.from} -> ${e.to} :${e.kind}`;
const shape = (edges: readonly (GraphEdge | ExpectedEdge)[]): ExpectedEdge[] =>
  edges
    .map((e) => ({
      from: e.from, to: e.to, kind: e.kind, confidence: e.confidence,
      ...(e.candidates ? { candidates: e.candidates } : {}),
    }))
    .sort((a, b) => key(a).localeCompare(key(b)));

const facts = (file: string, imports: string[] = []): FileFacts => ({
  file, decls: [], refs: [], stats: [], imports, debugRanges: [], parseError: false,
});

describe('buildResolveContext', () => {
  const targets: TargetMap = {
    sourceRoots: ['App', 'App/Sources', 'Tests'],
    originOf: (f) => (f.startsWith('Tests/') ? 'test' : 'production'),
  };
  const all = new Map([['App/Sources/Screens/Home.swift', facts('App/Sources/Screens/Home.swift', ['SwiftUI'])]]);
  const ctx = buildResolveContext(targets, defaultConfig(), all);

  it('sourceRootOf: el prefijo más largo; si no, la carpeta superior o ""', () => {
    expect(ctx.sourceRootOf('App/Sources/Screens/Home.swift')).toBe('App/Sources');
    expect(ctx.sourceRootOf('App/Main.swift')).toBe('App');
    expect(ctx.sourceRootOf('Tests/X/Y.swift')).toBe('Tests');
    expect(ctx.sourceRootOf('Scripts/tool.swift')).toBe('Scripts');
    expect(ctx.sourceRootOf('main.swift')).toBe('');
    expect(ctx.sourceRootOf('Apple/Thing.swift')).toBe('Apple');
  });

  it('place usa placeFile con la raíz y los imports del archivo', () => {
    expect(ctx.place('App/Sources/Screens/Home.swift')).toEqual({ groups: ['Screens'], layer: 'presentation', layerGuessed: true });
    expect(ctx.place('App/Sources/Utils/Str.swift')).toEqual({ groups: ['Utils'], layer: null, layerGuessed: false });
  });

  it('originOf delega en el TargetMap', () => {
    expect(ctx.originOf('Tests/X/Y.swift')).toBe('test');
    expect(ctx.originOf('App/Main.swift')).toBe('production');
  });
});

describe('grafo real de Basic (TargetMap + defaultConfig)', () => {
  it('las aristas desde Sources/ son exactamente expected.fast', async () => {
    const { graph } = await basicGraph();
    const fromSources = [...graph.edges.values()].filter((e) => e.from.startsWith('Sources/'));
    expect(shape(fromSources)).toEqual(shape(expected.fast));
  });

  it('incluye Tests/ y sus aristas hacia producción', async () => {
    const { graph, facts } = await basicGraph();
    expect([...facts.keys()]).toContain('Tests/BasicTests/PlaceOrderUseCaseTests.swift');
    expect([...facts.keys()].some((f) => f.endsWith('Package.swift'))).toBe(false);
    const from = 'Tests/BasicTests/PlaceOrderUseCaseTests.swift#PlaceOrderUseCaseTests.testEmpty()';
    const e = shape([...graph.edges.values()].filter((x) => x.from === from));
    expect(e).toEqual(shape([
      { from, to: 'Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase', kind: 'creates', confidence: 'probable' },
      { from, to: 'Sources/Basic/Data/OrderRepository.swift#OrderRepository', kind: 'creates', confidence: 'probable' },
      { from, to: 'Sources/Basic/Domain/PlaceOrderUseCase.swift#PlaceOrderUseCase.execute(items:)', kind: 'calls', confidence: 'probable' },
    ]));
  });

  it('la capa de los nodos de tipo coincide con expected.layers', async () => {
    const { graph } = await basicGraph();
    const types = [...graph.nodes.values()].filter((n) => n.kind === 'type');
    const byFile = Object.fromEntries(types.filter((n) => n.file!.startsWith('Sources/')).map((n) => [n.file!, n.layer]));
    expect(byFile).toEqual(expected.layers);
    for (const n of types.filter((t) => t.layer)) expect(n.layerGuessed).toBe(true);
  });

  it('los orígenes coinciden con expected.origins (FakeOrderRepository = debug)', async () => {
    const { graph } = await basicGraph();
    for (const [id, origin] of Object.entries(expected.origins)) {
      expect({ id, origin: graph.nodes.get(id)?.origin }).toEqual({ id, origin });
    }
    expect(graph.nodes.get('Sources/Basic/Data/FakeOrderRepository.swift#FakeOrderRepository')!.origin).toBe('debug');
  });

  it('grupos: raíces con su última carpeta y origen de sus descendientes; sin capa', async () => {
    const { graph } = await basicGraph();
    expect(graph.nodes.get('group:Sources/Basic')).toMatchObject({ kind: 'group', name: 'Basic', parent: null, origin: 'production' });
    expect(graph.nodes.get('group:Tests/BasicTests')).toMatchObject({ kind: 'group', name: 'BasicTests', parent: null, origin: 'test' });
    expect(graph.nodes.get('group:Sources/Basic/Domain')).toMatchObject({ name: 'Domain', parent: 'group:Sources/Basic' });
    expect(graph.nodes.get('Tests/BasicTests/PlaceOrderUseCaseTests.swift#PlaceOrderUseCaseTests')!.parent).toBe('group:Tests/BasicTests');
    for (const n of graph.nodes.values()) if (n.kind === 'group') expect(n.layer).toBeUndefined();
  });
});
