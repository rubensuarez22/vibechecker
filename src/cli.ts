#!/usr/bin/env node
// vibechecker [dir=.] [--port N] [--no-open]
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import open from 'open';
import { ProjectSession } from './core/session.js';
import { startServer } from './server/server.js';

const USAGE = 'Uso: vibechecker [dir=.] [--port N] [--no-open]';

function parseArgs(argv: string[]): { dir: string; port: number; open: boolean } | null {
  let dir: string | undefined;
  let port = 0;
  let doOpen = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--no-open') doOpen = false;
    else if (a === '--port' || a.startsWith('--port=')) {
      const v = a === '--port' ? argv[++i] : a.slice('--port='.length);
      const n = Number(v);
      if (v === undefined || !/^\d+$/.test(v) || n > 65535) return null;
      port = n;
    } else if (a.startsWith('-') || dir !== undefined) return null;
    else dir = a;
  }
  return { dir: dir ?? '.', port, open: doOpen };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.error(USAGE);
    process.exit(2);
  }
  const dir = resolve(args.dir);
  const st = await stat(dir).catch(() => null);
  if (st === null) {
    console.error(`vibechecker: La carpeta no existe: ${dir}`);
    process.exit(1);
  }
  if (!st.isDirectory()) {
    console.error(`vibechecker: La ruta no es una carpeta: ${dir}`);
    process.exit(1);
  }
  const session = await ProjectSession.open(dir);
  if (session.analyzedFileCount() === 0) {
    const outside = session.snapshot().excludedSwiftFiles;
    console.warn(outside > 0
      ? `vibechecker: aviso: no hay archivos Swift dentro de un target en ${dir} (${outside} fuera de todo target); el mapa queda vacío.`
      : `vibechecker: aviso: no hay archivos Swift en ${dir}; el mapa queda vacío hasta que agregues alguno.`);
  }
  const server = await startServer(session, {
    port: args.port,
    webDir: fileURLToPath(new URL('./web/', import.meta.url)),
  });
  console.log(`VibeChecker: ${server.url}`);
  if (args.open) await open(server.url).catch(() => { /* la URL ya está impresa */ });

  let stopping = false;
  const stop = (): void => {
    if (stopping) process.exit(130); // segundo Ctrl-C: salida forzada
    stopping = true;
    let code = 0;
    void server.close()
      .then(() => session.close())
      .catch((e: unknown) => {
        code = 1;
        console.error(`vibechecker: error al cerrar: ${e instanceof Error ? e.message : String(e)}`);
      })
      .finally(() => process.exit(code));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: unknown) => {
  console.error(`vibechecker: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
