// Modelo de la barra superior (puro, sin DOM).
import type { ExactStatus } from '../src/lang/analyzer.js';
import type { ProjectInfo, ProjectSnapshot } from '../src/core/snapshot.js';
import { confirmedPercent, type ViewEdge, type ViewNode } from './view.js';

export interface TopbarModel {
  /** null sin flechas visibles (se muestra `— confirmado`). */
  percent: number | null;
  /** Llamadas sin resolver visibles (con el filtro de origen). */
  unresolved: number;
  /** `94 % confirmado · 12 sin resolver` (sin la segunda parte si no hay ninguna). */
  confirmedText: string;
  changes: number;
  exact: { glyph: string; text: string } | null;
  /** `N archivos Swift fuera de todo target` (apagado), o null si no hay ninguno. */
  outside: string | null;
  /** Aviso apagado sin .xcodeproj/.xcworkspace/Package.swift ni capa exacta, o null. */
  noProject: string | null;
  /** `targets adivinados` (o `… fuera de los paquetes`), apagado; null si hay targets o la cápsula ya dice `ni targets`. */
  guessedTargets: string | null;
}

/** Nota de targets adivinados; nada si la cápsula ya dice `ni targets`. */
function guessedText(p: ProjectInfo | undefined, noProject: string | null): string | null {
  if (!p || p.targets) return null;
  if (p.partial) return 'targets adivinados fuera de los paquetes';
  return noProject?.endsWith('ni targets') ? null : 'targets adivinados';
}

/** Sin proyecto y sin capa exacta: lo dice, y `ni targets` solo si tampoco hubo targets. */
function noProjectText(p: ProjectInfo | undefined, e: ExactStatus): string | null {
  if (p?.kind !== 'none' || e.available) return null;
  // con paquetes locales hay targets en parte: no se dice "ni targets"
  return p.targets || p.partial ? 'sin proyecto Xcode: sin capa exacta' : 'sin proyecto Xcode: sin capa exacta ni targets';
}

export function topbarModel(s: ProjectSnapshot, g: { nodes: ViewNode[]; edges: ViewEdge[] }): TopbarModel {
  const percent = confirmedPercent(g.edges);
  // cada llamada visible cuenta una vez, en su representante visible
  const unresolved = g.nodes.reduce((acc, n) => acc + n.unresolved, 0);
  const head = percent === null ? '— confirmado' : `${percent} % confirmado`;
  const confirmedText = unresolved > 0 ? `${head} · ${unresolved} sin resolver` : head;
  const n = s.excludedSwiftFiles ?? 0;
  const outside = n > 0 ? `${n} ${n === 1 ? 'archivo' : 'archivos'} Swift fuera de todo target` : null;
  const noProject = noProjectText(s.project, s.exact);
  const guessedTargets = guessedText(s.project, noProject);
  return {
    percent, unresolved, confirmedText, changes: Object.keys(s.sessionChanges).length,
    exact: exactNotice(s.exact), outside, noProject, guessedTargets,
  };
}

/**
 * Estado en vivo: ● solo si el socket está abierto y la foto al día. Tras un fallo de la foto el mapa
 * está en pausa (los patches esperan), aunque el socket siga abierto.
 */
export function liveStatus(changes: number, st: { connected: boolean; paused: boolean }): { glyph: string; text: string; live: boolean } {
  if (!st.connected) return { glyph: '◌', text: 'Sin conexión: reconectando…', live: false };
  if (st.paused) return { glyph: '◌', text: 'En pausa…', live: false };
  return { glyph: '●', text: `En vivo: ${changes} ${changes === 1 ? 'cambio' : 'cambios'} en la sesión`, live: true };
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

/**
 * Cápsula de certeza de la barra (una fila): `0 % confirmado · ◌ sin índice de Xcode`,
 * `94 % confirmado · ⧖ 2 archivos esperando índice`, o solo `100 % confirmado`. Sin proyecto, sin índice:
 * `0 % confirmado · ◌ sin proyecto Xcode: sin capa exacta ni targets`.
 */
export function certaintyChip(percent: number | null, e: ExactStatus, project?: ProjectInfo): { pct: string; glyph: string; text: string } {
  const pct = percent === null ? '—' : `${percent} %`;
  if (!e.available) return { pct, glyph: '◌', text: noProjectText(project, e) ?? 'sin índice de Xcode' };
  if (e.staleFiles > 0) {
    const n = e.staleFiles;
    return { pct, glyph: '⧖', text: `${n} ${n === 1 ? 'archivo' : 'archivos'} esperando índice` };
  }
  return { pct, glyph: '', text: '' };
}

/** `Filtros`, o `Filtros · N` con N orígenes además de producción. */
export function filtersLabel(origins: ReadonlySet<string>): string {
  const extra = [...origins].filter((o) => o !== 'production').length;
  return extra > 0 ? `Filtros · ${extra}` : 'Filtros';
}
