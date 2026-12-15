// Diccionario carpeta -> capa (compartido núcleo <-> web).
export const LAYER_DICTIONARY: Readonly<Record<string, readonly string[]>> = {
  presentation: ['presentation', 'ui', 'view', 'views', 'viewmodels', 'screens', 'scenes'],
  domain: ['domain', 'usecases', 'entities'],
  data: ['data', 'infrastructure', 'network', 'networking', 'persistence', 'repositories', 'datasources'],
  app: ['app', 'root', 'compositionroot', 'composition', 'di', 'dependencyinjection'],
};

/** Capa sugerida para el nombre de una carpeta (sin distinguir mayúsculas), o null. */
export function layerOfFolder(name: string): string | null {
  const n = name.toLowerCase();
  for (const [layer, names] of Object.entries(LAYER_DICTIONARY)) {
    if (names.includes(n)) return layer;
  }
  return null;
}
