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
  if (mode !== 'folders') i = folders.findIndex((f) => layerOfFolder(f) !== null);

  if (i < 0) {
    groups = folders;
    if (mode !== 'folders' && imports.some((m) => m === 'SwiftUI' || m === 'UIKit')) dictLayer = 'presentation';
  } else {
    dictLayer = layerOfFolder(folders[i]!);
    if (mode === 'feature' || (mode === 'auto' && i > 0)) groups = folders.slice(0, i);
    else groups = folders.slice(i, i + 2);
  }

  for (const l of config.layers) {
    if (l.paths.length > 0 && picomatch.isMatch(relFile, l.paths, { dot: true })) {
      return { groups, layer: l.id, layerGuessed: !l.confirmed };
    }
  }
  return { groups, layer: dictLayer, layerGuessed: dictLayer !== null };
}
