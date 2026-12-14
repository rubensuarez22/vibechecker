// Servidor local HTTP + WebSocket, solo 127.0.0.1 y con llave en cada ruta (spec §9).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { extname, isAbsolute, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { ProjectSession } from '../core/session.js';
import { defaultExecutor, openInEditor, type Executor } from './openInEditor.js';

const MAX_BODY = 64 * 1024;
const COOKIE = 'vc_key';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const openBody = z.object({ nodeId: z.string() });
const layersBody = z.object({ folder: z.string(), layerId: z.string() });

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function keyMatches(given: string | undefined | null, key: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookieKey(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Cuerpo demasiado grande');
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'JSON inválido');
  }
}

function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) throw new HttpError(400, 'Cuerpo con forma inválida');
  return r.data;
}

function send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string | string[]> = {}): void {
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }).end(text);
}

export async function startServer(
  session: ProjectSession,
  opts: { port?: number; webDir: string; exec?: Executor },
): Promise<{ url: string; key: string; close(): Promise<void> }> {
  const key = randomBytes(32).toString('hex');
  const webDir = resolve(opts.webDir);
  const exec = opts.exec ?? defaultExecutor;
  let port = 0;

  const hostOk = (req: IncomingMessage): boolean => {
    const h = req.headers.host;
    return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  };

  /** Archivo estático dentro de webDir; nunca fuera de él. */
  async function serveStatic(res: ServerResponse, rel: string): Promise<void> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rel);
    } catch {
      return send(res, 400, { error: 'Ruta inválida' });
    }
    if (decoded.includes('\0')) return send(res, 400, { error: 'Ruta inválida' });
    const abs = resolve(webDir, `.${decoded.startsWith('/') ? '' : '/'}${decoded}`);
    if (abs !== webDir && !abs.startsWith(webDir + sep)) return send(res, 403, { error: 'Prohibido' });
    try {
      const data = await readFile(abs);
      res.writeHead(200, { 'content-type': MIME[extname(abs).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
    } catch {
      send(res, 404, { error: 'No encontrado' });
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const urlKey = url.searchParams.get('key');
    const viaUrl = keyMatches(urlKey, key);
    if (!viaUrl && !keyMatches(cookieKey(req), key)) return send(res, 403, { error: 'Falta la llave' });
    const headers: Record<string, string> = viaUrl
      ? { 'set-cookie': `${COOKIE}=${key}; HttpOnly; SameSite=Strict; Path=/` }
      : {};
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET') {
      if (path === '/api/snapshot') return send(res, 200, session.snapshot(), headers);
      if (path === '/' || path === '/index.html') {
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        return serveStatic(res, '/index.html');
      }
      if (path.startsWith('/assets/')) {
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        return serveStatic(res, path);
      }
      return send(res, 404, { error: 'No encontrado' }, headers);
    }

    if (method === 'POST') {
      if (path === '/api/baseline/reset') {
        await session.resetBaseline();
        return send(res, 204, undefined, headers);
      }
      if (path === '/api/open') {
        const { nodeId } = parse(openBody, await readJson(req));
        const node = session.snapshot().nodes.find((n) => n.id === nodeId);
        if (!node || node.file === undefined) return send(res, 404, { error: 'Nodo no encontrado' }, headers);
        try {
          await openInEditor(node, session.snapshot().root, session.snapshot().config, exec);
        } catch (e) {
          return send(res, 500, { error: e instanceof Error ? e.message : String(e) }, headers);
        }
        return send(res, 204, undefined, headers);
      }
      if (path === '/api/layers') {
        const { folder, layerId } = parse(layersBody, await readJson(req));
        const snap = session.snapshot();
        const root = resolve(snap.root);
        const target = resolve(root, folder);
        if (folder === '' || isAbsolute(folder) || target === root || !target.startsWith(root + sep)) {
          return send(res, 400, { error: 'La carpeta debe estar dentro del proyecto' }, headers);
        }
        if (!snap.config.layers.some((l) => l.id === layerId)) return send(res, 400, { error: 'Capa desconocida' }, headers);
        try {
          await session.assignLayer(folder, layerId);
        } catch (e) {
          return send(res, 409, { error: e instanceof Error ? e.message : String(e) }, headers);
        }
        return send(res, 204, undefined, headers);
      }
    }
    send(res, 404, { error: 'No encontrado' }, headers);
  }

  const http = createServer((req, res) => {
    if (!hostOk(req)) return send(res, 403, { error: 'Host no permitido' });
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof HttpError) send(res, e.status, { error: e.message });
      else send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    });
  });

  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();
  http.on('upgrade', (req: IncomingMessage, socket: Duplex) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const k = new URL(req.url ?? '/', 'http://x').searchParams.get('key');
    const ok = hostOk(req) && path === '/ws' && (keyMatches(k, key) || keyMatches(cookieKey(req), key));
    if (!ok) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, Buffer.alloc(0), (ws) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.on('error', () => sockets.delete(ws));
      ws.on('message', () => { /* los clientes no mandan nada */ });
    });
  });

  const broadcast = (msg: unknown): void => {
    const text = JSON.stringify(msg);
    for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(text);
  };
  const offPatch = session.onPatch((patch) => broadcast({ type: 'patch', patch }));
  const offBranch = session.onBranchChanged(({ from, to }) => broadcast({ type: 'branch-changed', from, to }));

  await new Promise<void>((ok, bad) => {
    http.once('error', bad);
    http.listen(opts.port ?? 0, '127.0.0.1', () => ok());
  });
  port = (http.address() as AddressInfo).port;

  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${port}/?key=${key}`,
    key,
    close() {
      closing ??= (async () => {
        offPatch();
        offBranch();
        for (const ws of sockets) ws.terminate();
        sockets.clear();
        await new Promise<void>((ok) => wss.close(() => ok()));
        http.closeAllConnections();
        await new Promise<void>((ok) => http.close(() => ok()));
      })();
      return closing;
    },
  };
}
