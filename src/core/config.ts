import { randomBytes } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
  const r = await readConfigFile(projectRoot);
  if (r.ok) return r.raw === null ? { config: r.config, fromFile: false } : { config: r.config, fromFile: true };
  return { config: defaultConfig(), fromFile: false, warning: `${r.error}; se usa la configuración por defecto` };
}

/**
 * Lee y valida `.vibechecker.json` del disco. `raw` es el JSON tal cual (con claves desconocidas),
 * o null si el archivo no existe (entonces `config` es la configuración por defecto).
 */
export async function readConfigFile(
  projectRoot: string,
): Promise<{ ok: true; raw: Record<string, unknown> | null; config: VibeConfig } | { ok: false; error: string }> {
  let text: string;
  try {
    text = await readFile(join(projectRoot, CONFIG_FILE), 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return { ok: true, raw: null, config: defaultConfig() };
    return { ok: false, error: `${CONFIG_FILE} no se pudo leer (${code ?? (e as Error).message})` };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: `${CONFIG_FILE} no es JSON válido (${(e as Error).message})` };
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'invalid';
    return { ok: false, error: `${CONFIG_FILE} inválido (${where})` };
  }
  return { ok: true, raw: json as Record<string, unknown>, config: parsed.data };
}

/** Escribe `.vibechecker.json` de forma atómica (temporal en la misma carpeta y rename). */
export async function saveConfig(projectRoot: string, c: object): Promise<void> {
  const target = join(projectRoot, CONFIG_FILE);
  const tmp = join(projectRoot, `${CONFIG_FILE}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, JSON.stringify(c, null, 2) + '\n', 'utf8');
    await rename(tmp, target);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/**
 * Pura: agrega `${folder}/**` (confirmado) a la capa y lo quita de las demás. Conserva cualquier
 * otra clave del objeto y de cada capa (sirve sobre el JSON crudo del archivo).
 */
export function assignFolderToLayer<C extends { layers: LayerDef[] }>(c: C, folder: string, layerId: string): C {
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
