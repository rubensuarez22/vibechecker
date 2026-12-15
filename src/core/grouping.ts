import picomatch from 'picomatch';
import type { VibeConfig } from './config.js';
import { layerOfFolder } from '../model/layers.js';

export interface Placement { groups: string[]; layer: string | null; layerGuessed: boolean }

/**
 * relFile es relativo a la raíz del proyecto; sourceRoot es un prefijo a quitar ('' = ninguno).
 * Las rutas de capa de la config son globs relativos a la raíz del proyecto.
 */
export function placeFile(relFile: string, sourceRoot: string, config: VibeConfig, imports: string[] = []): Placement {
  const root = sourceRoot.replace(/^\/+|\/+$/g, '');
  const inner = root && relFile.startsWith(root + '/') ? relFile.slice(root.length + 1) : relFile;
  const folders = inner.split('/').slice(0, -1);
  const mode = config.grouping.mode;

  let groups: string[];
  let dictLayer: string | null = null;
  let i = -1;
  if (mode !== 'folders') {
    // Una carpeta de la capa app solo cuenta si ninguna otra de la ruta es presentation/domain/data:
    // `App/Features/X/Domain/…` es domain; `App/AppDelegate.swift` y `App/Root/…`, app.
    i = folders.findIndex((f) => { const l = layerOfFolder(f); return l !== null && l !== 'app'; });
    if (i < 0) i = folders.findIndex((f) => layerOfFolder(f) === 'app');
  }

  if (i < 0) {
    groups = folders;
    if (mode !== 'folders' && imports.some((m) => m === 'SwiftUI' || m === 'UIKit')) dictLayer = 'presentation';
  } else {
    dictLayer = layerOfFolder(folders[i]!);
    if (mode === 'feature' || (mode === 'auto' && i > 0)) groups = folders.slice(0, i);
    else groups = folders.slice(i, i + 2);
  }

  // Gana el glob más específico (prefijo literal más largo); empate: orden de la config.
  let best: { id: string; confirmed: boolean; spec: number } | null = null;
  for (const l of config.layers) {
    for (const glob of l.paths) {
      const spec = globSpecificity(glob);
      if ((best === null || spec > best.spec) && picomatch.isMatch(relFile, glob, { dot: true })) {
        best = { id: l.id, confirmed: l.confirmed, spec };
      }
    }
  }
  if (best !== null) return { groups, layer: best.id, layerGuessed: !best.confirmed };
  return { groups, layer: dictLayer, layerGuessed: dictLayer !== null };
}

/** Largo del prefijo literal de un glob, antes del primer metacarácter. */
export function globSpecificity(glob: string): number {
  const i = glob.search(/[*?[\]{}()!+@]/);
  return i < 0 ? glob.length : i;
}
