import type { FileFacts, ResolveContext } from '../lang/analyzer.js';
import type { TargetMap } from '../lang/swift/targets.js';
import type { VibeConfig } from './config.js';
import { placeFile } from './grouping.js';

/**
 * Contexto real para `resolve`: raíz de código por TargetMap, grupos y capa por placeFile
 * (con los imports del archivo) y origen por target. Los archivos 'excluded' se filtran antes.
 */
export function buildResolveContext(
  targetMap: TargetMap,
  config: VibeConfig,
  facts: ReadonlyMap<string, FileFacts>,
): ResolveContext {
  const roots = [...targetMap.sourceRoots].sort((a, b) => b.length - a.length);
  const sourceRootOf = (relFile: string): string => {
    const hit = roots.find((r) => r === '' || relFile.startsWith(`${r}/`));
    if (hit !== undefined) return hit;
    const slash = relFile.indexOf('/');
    return slash < 0 ? '' : relFile.slice(0, slash);
  };
  return {
    sourceRootOf,
    place: (relFile) => placeFile(relFile, sourceRootOf(relFile), config, facts.get(relFile)?.imports ?? []),
    originOf: (relFile) => {
      const o = targetMap.originOf(relFile);
      // No debería llegar aquí (se excluye antes de analizar); si llega, no es producción.
      return o === 'excluded' ? 'other-target' : o;
    },
    maxAmbiguousCandidates: config.maxAmbiguousCandidates,
  };
}
