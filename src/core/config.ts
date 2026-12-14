import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const pair = z.tuple([z.number(), z.number()]);

const layerSchema = z.object({
  id: z.string(),
  name: z.string(),
  paths: z.array(z.string()),
  confirmed: z.boolean(),
});

const configSchema = z.object({
  version: z.literal(1),
  layers: z.array(layerSchema),
  allow: z.record(z.string(), z.array(z.string())),
  grouping: z.object({ mode: z.enum(['auto', 'feature', 'layer', 'folders']) }),
  thresholds: z.object({ complexity: pair, functionLines: pair, typeLines: pair, crap: pair }),
  editor: z.enum(['xed', 'code', 'cursor']).optional(),
  /** Con más candidatas que esto, una llamada ambigua no se dibuja: queda "sin resolver". */
  maxAmbiguousCandidates: z.number().int().min(1).default(5),
});

export type LayerDef = z.infer<typeof layerSchema>;
export type VibeConfig = z.infer<typeof configSchema>;

export const CONFIG_FILE = '.vibechecker.json';

export function defaultConfig(): VibeConfig {
  const layer = (id: string, name: string): LayerDef => ({ id, name, paths: [], confirmed: false });
  return {
    version: 1,
    layers: [layer('presentation', 'Presentation'), layer('domain', 'Domain'), layer('data', 'Data'), layer('app', 'App')],
    allow: { presentation: ['domain'], data: ['domain'], domain: [], app: ['*'] },
    grouping: { mode: 'auto' },
    thresholds: { complexity: [10, 20], functionLines: [40, 80], typeLines: [300, 600], crap: [15, 30] },
    maxAmbiguousCandidates: 5,
  };
}

export async function loadConfig(
  projectRoot: string,
): Promise<{ config: VibeConfig; fromFile: boolean; warning?: string }> {
  let raw: string;
  try {
    raw = await readFile(join(projectRoot, CONFIG_FILE), 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { config: defaultConfig(), fromFile: false };
    return { config: defaultConfig(), fromFile: false, warning: `${CONFIG_FILE} no se pudo leer (${code ?? (e as Error).message}); se usa la configuración por defecto` };
  }
  try {
    const parsed = configSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { config: parsed.data, fromFile: true };
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'invalid';
    return { config: defaultConfig(), fromFile: false, warning: `${CONFIG_FILE} inválido (${where}); se usa la configuración por defecto` };
  } catch (e) {
    return { config: defaultConfig(), fromFile: false, warning: `${CONFIG_FILE} no es JSON válido (${(e as Error).message}); se usa la configuración por defecto` };
  }
}

export async function saveConfig(projectRoot: string, c: VibeConfig): Promise<void> {
  await writeFile(join(projectRoot, CONFIG_FILE), JSON.stringify(c, null, 2) + '\n', 'utf8');
}

/** Pura: agrega `${folder}/**` (confirmado) a la capa y lo quita de las demás. */
export function assignFolderToLayer(c: VibeConfig, folder: string, layerId: string): VibeConfig {
  if (!c.layers.some((l) => l.id === layerId)) throw new Error(`Unknown layer: ${layerId}`);
  const glob = `${folder}/**`;
  return {
    ...c,
    layers: c.layers.map((l) =>
      l.id === layerId
        ? { ...l, paths: l.paths.includes(glob) ? [...l.paths] : [...l.paths, glob], confirmed: true }
        : { ...l, paths: l.paths.filter((p) => p !== glob) },
    ),
  };
}
