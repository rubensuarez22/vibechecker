import type { FileFacts } from '../lang/analyzer.js';
import type { Graph, HealthState, NodeId } from '../model/graph.js';
import type { VibeConfig } from './config.js';
import { every, runSteps, type Steps } from '../model/steps.js';
import { makeTypeOf } from './rules.js';

export interface Metric { value: number | null; state: HealthState }
export interface NodeMetrics {
  lines: Metric; complexity: Metric; fanIn: Metric; fanOut: Metric;
  coverage: Metric; crap: Metric; mutation: Metric; health: HealthState;
}

const NO_DATA = (): Metric => ({ value: null, state: 'no-data' });
const RANK: Record<string, number> = { 'no-data': -1, ok: 0, attention: 1, risk: 2 };

/** value > risk -> risk; value > attention -> attention; else ok (so 10 ok, 11 attention, 21 risk). */
function stateOf(value: number, [attention, risk]: readonly [number, number]): HealthState {
  return value > risk ? 'risk' : value > attention ? 'attention' : 'ok';
}

function worst(states: Iterable<HealthState>): HealthState {
  let best: HealthState = 'no-data';
  for (const s of states) if ((RANK[s] ?? -1) > (RANK[best] ?? -1)) best = s;
  return best;
}

const measured = (value: number, thresholds: readonly [number, number]): Metric => ({ value, state: stateOf(value, thresholds) });

export function computeMetrics(
  graph: Graph,
  facts: ReadonlyMap<string, FileFacts>,
  config: VibeConfig,
): Map<NodeId, NodeMetrics> {
  return runSteps(computeMetricsSteps(graph, facts, config));
}

/** `computeMetrics` por pasos (cede cada tanto); misma salida. */
export function* computeMetricsSteps(
  graph: Graph,
  facts: ReadonlyMap<string, FileFacts>,
  config: VibeConfig,
): Steps<Map<NodeId, NodeMetrics>> {
  const due = every(128);
  const typeOf = makeTypeOf(graph);
  const th = config.thresholds;

  const statsByFile = new Map<string, Map<string, { lines: number; complexity: number }>>();
  const statsFor = (file: string, qualified: string) => {
    let m = statsByFile.get(file);
    if (!m) {
      m = new Map((facts.get(file)?.stats ?? []).map((s) => [s.qualified, s]));
      statsByFile.set(file, m);
    }
    return m.get(qualified);
  };

  // Ancestor chain (self first), memoized.
  const chains = new Map<NodeId, NodeId[]>();
  const chainOf = (id: NodeId): NodeId[] => {
    let c = chains.get(id);
    if (c) return c;
    c = [];
    const seen = new Set<NodeId>();
    let cur = graph.nodes.get(id);
    while (cur && !seen.has(cur.id)) {
      c.push(cur.id);
      seen.add(cur.id);
      cur = cur.parent ? graph.nodes.get(cur.parent) : undefined;
    }
    chains.set(id, c);
    return c;
  };

  // Per-node own measurements.
  const ownLines = new Map<NodeId, Metric>();
  const ownComplexity = new Map<NodeId, Metric>();
  for (const n of graph.nodes.values()) {
    if (due()) yield;
    if (n.kind === 'function') {
      const file = n.file ?? n.id.slice(0, Math.max(0, n.id.indexOf('#')));
      const s = statsFor(file, n.id.slice(n.id.indexOf('#') + 1));
      ownLines.set(n.id, s ? measured(s.lines, th.functionLines) : NO_DATA());
      ownComplexity.set(n.id, s ? measured(s.complexity, th.complexity) : NO_DATA());
    } else if (n.kind === 'type') {
      ownLines.set(n.id, n.range ? measured(n.range.endLine - n.range.startLine + 1, th.typeLines) : NO_DATA());
    }
  }

  // Roll up descendants: type complexity = max of descendant functions; group aggregates.
  const maxComplexity = new Map<NodeId, number>(); // for types and groups
  const groupLines = new Map<NodeId, number>();
  const groupHealthStates = new Map<NodeId, HealthState[]>();
  const functionComplexity = (id: NodeId) => ownComplexity.get(id)?.value ?? null;
  const healthOf = (id: NodeId): HealthState => worst([ownLines.get(id)?.state ?? 'no-data', ownComplexity.get(id)?.state ?? 'no-data']);

  for (const n of graph.nodes.values()) {
    if (due()) yield;
    if (n.kind !== 'function') continue;
    const c = functionComplexity(n.id);
    const chain = chainOf(n.id);
    if (c !== null) {
      for (const a of chain) {
        const k = graph.nodes.get(a)?.kind;
        if (k === 'type' || k === 'group') maxComplexity.set(a, Math.max(maxComplexity.get(a) ?? -Infinity, c));
      }
    }
  }
  // Type complexity metric needs to exist before health of types.
  for (const n of graph.nodes.values()) {
    if (due()) yield;
    if (n.kind !== 'type') continue;
    const m = maxComplexity.get(n.id);
    ownComplexity.set(n.id, m === undefined ? NO_DATA() : measured(m, th.complexity));
  }
  for (const n of graph.nodes.values()) {
    if (due()) yield;
    if (n.kind !== 'type' && n.kind !== 'function') continue;
    const h = healthOf(n.id);
    const chain = chainOf(n.id);
    let outermostType = n.kind === 'type';
    for (let i = 1; i < chain.length; i++) {
      const a = graph.nodes.get(chain[i]!);
      if (!a) continue;
      if (a.kind === 'type') outermostType = false;
      if (a.kind === 'group') {
        let hs = groupHealthStates.get(a.id);
        if (!hs) groupHealthStates.set(a.id, (hs = []));
        hs.push(h);
        // nested types are already inside their outer type's range: count outermost only
        if (n.kind === 'type' && outermostType && ownLines.get(n.id)?.value != null) {
          groupLines.set(a.id, (groupLines.get(a.id) ?? 0) + (ownLines.get(n.id)?.value ?? 0));
        }
      }
    }
  }

  // fanIn / fanOut: distinct other types, accumulated on every ancestor of the endpoint.
  const fanIn = new Map<NodeId, Set<NodeId>>();
  const fanOut = new Map<NodeId, Set<NodeId>>();
  const add = (m: Map<NodeId, Set<NodeId>>, k: NodeId, v: NodeId) => {
    let s = m.get(k);
    if (!s) m.set(k, (s = new Set()));
    s.add(v);
  };
  for (const e of graph.edges.values()) {
    if (due()) yield;
    const ft = typeOf(e.from);
    const tt = typeOf(e.to);
    if (!ft || !tt || ft === tt) continue;
    const fromChain = new Set(chainOf(ft));
    const toChain = new Set(chainOf(tt));
    for (const a of chainOf(e.to)) if (!fromChain.has(a) && typeOf(a) !== ft) add(fanIn, a, ft);
    for (const a of chainOf(e.from)) if (!toChain.has(a) && typeOf(a) !== tt) add(fanOut, a, tt);
  }

  const result = new Map<NodeId, NodeMetrics>();
  for (const n of graph.nodes.values()) {
    if (due()) yield;
    let lines: Metric = ownLines.get(n.id) ?? NO_DATA();
    let complexity: Metric = ownComplexity.get(n.id) ?? NO_DATA();
    let health: HealthState;
    if (n.kind === 'group') {
      const hs = groupHealthStates.get(n.id);
      const gl = groupLines.get(n.id); // set only when at least one type has a measured range
      lines = gl === undefined ? NO_DATA() : { value: gl, state: 'ok' };
      const mc = maxComplexity.get(n.id);
      complexity = mc === undefined ? NO_DATA() : { value: mc, state: 'ok' };
      health = hs ? worst(hs) : 'no-data';
    } else if (n.kind === 'property') {
      health = 'no-data';
    } else {
      health = worst([lines.state, complexity.state]);
    }
    result.set(n.id, {
      lines,
      complexity,
      fanIn: { value: fanIn.get(n.id)?.size ?? 0, state: 'ok' },
      fanOut: { value: fanOut.get(n.id)?.size ?? 0, state: 'ok' },
      coverage: NO_DATA(),
      crap: NO_DATA(),
      mutation: NO_DATA(),
      health,
    });
  }
  return result;
}
