// Modelo de la barra superior (puro, sin DOM).
import type { ExactStatus } from '../src/lang/analyzer.js';
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import { confirmedPercent, type ViewEdge, type ViewNode } from './view.js';

export interface TopbarModel {
  percent: number;
  /** Llamadas sin resolver visibles (con el filtro de origen). */
  unresolved: number;
  /** `94 % confirmado · 12 sin resolver` (sin la segunda parte si no hay ninguna). */
  confirmedText: string;
  changes: number;
  exact: { glyph: string; text: string } | null;
}

export function topbarModel(s: ProjectSnapshot, g: { nodes: ViewNode[]; edges: ViewEdge[] }): TopbarModel {
  const percent = confirmedPercent(g.edges);
  // cada llamada visible cuenta una vez, en su representante visible
  const unresolved = g.nodes.reduce((acc, n) => acc + n.unresolved, 0);
  const confirmedText = unresolved > 0 ? `${percent} % confirmado · ${unresolved} sin resolver` : `${percent} % confirmado`;
  return { percent, unresolved, confirmedText, changes: Object.keys(s.sessionChanges).length, exact: exactNotice(s.exact) };
}

export function liveText(changes: number, connected: boolean): string {
  if (!connected) return 'Sin conexión: reconectando…';
  return `En vivo: ${changes} ${changes === 1 ? 'cambio' : 'cambios'} en la sesión`;
}

/** Aviso de capa exacta: sin capa, su motivo; con archivos viejos, cuántos esperan. */
export function exactNotice(e: ExactStatus): { glyph: string; text: string } | null {
  if (!e.available) return { glyph: '◌', text: e.reason ?? 'Capa exacta no disponible' };
  if (e.staleFiles > 0) {
    const n = e.staleFiles;
    return { glyph: '⧖', text: `${n} ${n === 1 ? 'archivo' : 'archivos'} esperando confirmación (recompila en Xcode)` };
  }
  return null;
}

/** `La rama cambió de etapa-1 a main. Los cambios resaltados se comparan con la foto de etapa-1.` */
export function branchText(from: string | null, to: string | null): string {
  const f = from ?? '(sin rama)';
  const t = to ?? '(sin rama)';
  return `La rama cambió de ${f} a ${t}. Los cambios resaltados se comparan con la foto de ${f}.`;
}
