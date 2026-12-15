// Descubrimiento del proyecto: la carpeta dada si tiene .xcodeproj, .xcworkspace o Package.swift;
// si no, la primera carpeta superior que lo tenga, sin pasar de la raíz git ni de `/` y sin llegar a
// $HOME (nunca es candidata). Sin raíz git solo cuenta la carpeta dada. El recorrido es físico: un
// enlace simbólico sube por los padres de su destino.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { ProjectKind } from './snapshot.js';

export type { ProjectKind };

export interface ProjectRoot {
  root: string;
  kind: ProjectKind;
  /** La carpeta dada, cuando la raíz encontrada es una carpeta superior. */
  movedFrom?: string;
}

/** Qué proyecto hay directamente en `dir` (el .xcodeproj primero: de él salen los targets). */
export function projectKindAt(dir: string): ProjectKind {
  let names: string[];
  try { names = readdirSync(dir); } catch { return 'none'; }
  if (names.some((n) => n.endsWith('.xcodeproj'))) return 'xcodeproj';
  if (names.some((n) => n.endsWith('.xcworkspace'))) return 'xcworkspace';
  if (names.includes('Package.swift')) return 'swiftpm';
  return 'none';
}

/** Ruta física (sin enlaces); si no existe, la ruta absoluta. */
function physical(p: string): string {
  try { return realpathSync(resolve(p)); } catch { return resolve(p); }
}

export function findProjectRoot(dir: string, opts: { home?: string } = {}): ProjectRoot {
  const start = physical(dir);
  const kind = projectKindAt(start);
  if (kind !== 'none') return { root: start, kind };
  const home = physical(opts.home ?? homedir());
  // carpetas superiores hasta la raíz git (incluida), sin llegar a $HOME; sin raíz git, ninguna
  const above: string[] = [];
  for (let cur = start; !existsSync(join(cur, '.git')); ) {
    const parent = dirname(cur);
    if (parent === cur || parent === home || cur === home) return { root: start, kind: 'none' };
    cur = parent;
    above.push(cur);
  }
  for (const d of above) {
    const k = projectKindAt(d);
    if (k !== 'none') return { root: d, kind: k, movedFrom: start };
  }
  return { root: start, kind: 'none' };
}

/** `~/x` bajo $HOME; si no, la ruta absoluta. */
function shown(p: string, home: string): string {
  if (p === home) return '~';
  return p.startsWith(home.endsWith(sep) ? home : home + sep) ? `~${p.slice(home.length)}` : p;
}

/** Lo que la CLI dice de la raíz: de dónde analiza si subió, o un aviso si no hay proyecto. */
export function projectRootNotice(r: ProjectRoot, opts: { home?: string } = {}): { level: 'info' | 'warn'; text: string } | null {
  const home = physical(opts.home ?? homedir());
  if (r.kind === 'none') {
    return {
      level: 'warn',
      // solo lo que se sabe al arrancar: puede haber paquetes anidados o un índice de un proyecto más abajo
      text: `aviso: No hay .xcodeproj, .xcworkspace ni Package.swift en ${shown(r.root, home)} ni en sus carpetas superiores dentro del repositorio: los targets se adivinan y la capa exacta depende de encontrar un índice.`,
    };
  }
  if (r.movedFrom === undefined) return null;
  const what = r.kind === 'swiftpm' ? 'Paquete Swift' : 'Proyecto Xcode';
  return { level: 'info', text: `${what} encontrado en ${shown(r.root, home)}; se analiza desde ahí.` };
}
