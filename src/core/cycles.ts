import type { Graph, NodeId } from '../model/graph.js';
import { every, runSteps, type Steps } from '../model/steps.js';
import { makeTypeOf } from './rules.js';

/**
 * SCCs (Tarjan, iterative) of size >= 2 over the type-level graph.
 * Edges are projected with typeOf on both ends; implements/inherits and self-loops are ignored.
 * For ambiguous edges only `to` is used (not every candidate) — a cycle is never invented from a guess.
 */
export function findCycles(graph: Graph): NodeId[][] {
  return runSteps(findCyclesSteps(graph));
}

/** `findCycles` por pasos (cede cada tanto); misma salida. */
export function* findCyclesSteps(graph: Graph): Steps<NodeId[][]> {
  const due = every(256);
  const typeOf = makeTypeOf(graph);
  const adj = new Map<NodeId, Set<NodeId>>();
  for (const e of graph.edges.values()) {
    if (due()) yield;
    if (e.kind === 'implements' || e.kind === 'inherits') continue;
    const a = typeOf(e.from);
    const b = typeOf(e.to);
    if (!a || !b || a === b) continue;
    let s = adj.get(a);
    if (!s) adj.set(a, (s = new Set()));
    s.add(b);
    if (!adj.has(b)) adj.set(b, new Set());
  }
  const nodes = [...adj.keys()].sort();
  const neighbors = new Map<NodeId, NodeId[]>();
  for (const n of nodes) {
    if (due()) yield;
    neighbors.set(n, [...(adj.get(n) ?? [])].sort());
  }

  const index = new Map<NodeId, number>();
  const low = new Map<NodeId, number>();
  const onStack = new Set<NodeId>();
  const stack: NodeId[] = [];
  const result: NodeId[][] = [];
  let counter = 0;

  for (const root of nodes) {
    if (index.has(root)) continue;
    const work: { v: NodeId; i: number }[] = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      if (due()) yield;
      const frame = work[work.length - 1]!;
      const ns = neighbors.get(frame.v)!;
      if (frame.i < ns.length) {
        const w = ns[frame.i++]!;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v)!, index.get(w)!));
        }
      } else {
        work.pop();
        const parent = work[work.length - 1];
        if (parent) low.set(parent.v, Math.min(low.get(parent.v)!, low.get(frame.v)!));
        if (low.get(frame.v) === index.get(frame.v)) {
          const scc: NodeId[] = [];
          let w: NodeId;
          do {
            w = stack.pop()!;
            onStack.delete(w);
            scc.push(w);
          } while (w !== frame.v);
          if (scc.length >= 2) result.push(scc.sort());
        }
      }
    }
  }
  return result.sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0));
}
