// Evidencias de una arista (compartido núcleo <-> web).
import type { GraphEdge } from './graph.js';

type Evidence = GraphEdge['evidence'];

export const byEvidence = (a: Evidence, b: Evidence): number =>
  a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line;

/** `into` resume también los usos de `from` (p. ej. creates subsume a uses). */
export function absorbEvidence(into: GraphEdge, from: GraphEdge): void {
  (into.moreEvidence ??= []).push(from.evidence, ...(from.moreEvidence ?? []));
}

/** Todos los usos que resume la arista: su evidencia y las demás. */
export const allEvidence = (e: GraphEdge): Evidence[] => [e.evidence, ...(e.moreEvidence ?? [])];
