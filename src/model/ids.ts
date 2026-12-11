import type { EdgeKind, NodeId } from './graph.js';

export function nodeId(relFile: string, qualified: string): NodeId {
  return `${relFile}#${qualified}`;
}

export function groupId(path: string): NodeId {
  return `group:${path}`;
}

export function edgeId(from: NodeId, to: NodeId, kind: EdgeKind): string {
  return `${from}->${to}:${kind}`;
}
