// Abrir archivo:línea en el editor. Solo `execFile` (sin shell); el ejecutor se inyecta en pruebas.
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import type { VibeConfig } from '../core/config.js';
import type { GraphNode } from '../model/graph.js';

export type Executor = (cmd: string, args: string[]) => Promise<void>;

export const defaultExecutor: Executor = (cmd, args) =>
  new Promise((ok, bad) => {
    execFile(cmd, args, { timeout: 10_000 }, (err) => (err ? bad(err) : ok()));
  });

/**
 * `config.editor` manda y fija la forma de los argumentos de ese editor:
 * `xed` → `xed --line <n> <abs>`; `code`/`cursor` → `<editor> --goto <abs>:<n>`.
 * Sin `config.editor`: Swift en darwin → xed; si no → code. `line` (p. ej. la de una observación)
 * manda sobre la línea del nombre del nodo.
 */
export function editorCommand(
  node: GraphNode,
  root: string,
  config: VibeConfig,
  platform: NodeJS.Platform,
  atLine?: number,
): { cmd: string; args: string[] } {
  const abs = resolve(root, node.file ?? '');
  const line = atLine ?? node.nameLine ?? node.range?.startLine ?? 1;
  const editor = config.editor ?? (platform === 'darwin' && abs.endsWith('.swift') ? 'xed' : 'code');
  if (editor === 'xed') return { cmd: 'xed', args: ['--line', String(line), abs] };
  return { cmd: editor, args: ['--goto', `${abs}:${line}`] };
}

export async function openInEditor(
  node: GraphNode,
  root: string,
  config: VibeConfig,
  exec: Executor = defaultExecutor,
  platform: NodeJS.Platform = process.platform,
  atLine?: number,
): Promise<void> {
  const { cmd, args } = editorCommand(node, root, config, platform, atLine);
  try {
    await exec(cmd, args);
  } catch (e) {
    throw new Error(`No se pudo abrir el editor (${cmd}): ${e instanceof Error ? e.message : String(e)}`);
  }
}
