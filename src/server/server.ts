// Servidor local HTTP + WebSocket, solo 127.0.0.1 y con llave en cada ruta (spec §9).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { ProjectSession } from '../core/session.js';
import { defaultExecutor, openInEditor, type Executor } from './openInEditor.js';
import { snapshotJson } from './snapshotJson.js';

const MAX_BODY = 64 * 1024;
const COOKIE_PREFIX = 'vc_key_'; // las cookies ignoran el puerto: un nombre por instancia
const GLOB_CHARS = /[*?[\]{}!()|+@\\]/;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const openBody = z.object({ nodeId: z.string(), line: z.number().int().min(1).max(1_000_000).optional() });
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

function cookieKey(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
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

/** La foto, serializada por pasos (y compartida entre peticiones de la misma foto). */
async function sendSnapshot(res: ServerResponse, session: ProjectSession, headers: Record<string, string | string[]>): Promise<void> {
  const chunks = await snapshotJson(session.snapshot());
  const length = chunks.reduce((n, c) => n + c.length, 0);
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(length),
    ...headers,
  });
  for (const c of chunks) res.write(c);
  res.end();
}

export async function startServer(
  session: ProjectSession,
  opts: { port?: number; webDir: string; exec?: Executor },
): Promise<{ url: string; key: string; close(): Promise<void> }> {
  const key = randomBytes(32).toString('hex');
  const webDir = resolve(opts.webDir);
  const exec = opts.exec ?? defaultExecutor;
  let port = 0;
  const cookieName = (): string => `${COOKIE_PREFIX}${port}`;
  const origins = (): string[] => [`http://127.0.0.1:${port}`, `http://localhost:${port}`];

  // Cytoscape y los nodos HTML ponen estilos en línea ('unsafe-inline' solo para estilos); las
  // fuentes van empaquetadas; el socket va al mismo origen (se nombra explícito por Safari).
  const csp = (): string => [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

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

  /**
   * Extracto de código para el inspector de una observación: `línea ± context` (context 0..3,
   * por defecto 1). Solo archivos que aparecen en la foto y que quedan dentro de la raíz.
   */
  async function sendSource(res: ServerResponse, params: URLSearchParams, headers: Record<string, string>): Promise<void> {
    const file = params.get('file') ?? '';
    const snap = session.snapshot();
    const root = resolve(snap.root);
    const abs = resolve(root, file);
    const known = file !== '' && !isAbsolute(file) && !file.includes('\0') && snap.nodes.some((n) => n.file === file);
    if (!known || !abs.startsWith(root + sep)) return send(res, 404, { error: 'Archivo desconocido' }, headers);
    const lineText = params.get('line') ?? '';
    const ctxText = params.get('context') ?? '1';
    if (!/^\d+$/.test(lineText) || Number(lineText) < 1 || !/^\d+$/.test(ctxText)) return send(res, 400, { error: 'Línea inválida' }, headers);
    const line = Number(lineText);
    const context = Math.min(3, Number(ctxText));
    let text: string;
    try {
      text = await readFile(abs, 'utf8');
    } catch {
      return send(res, 404, { error: 'Archivo desconocido' }, headers);
    }
    const all = text.split('\n');
    const from = Math.max(1, line - context);
    const to = Math.min(all.length, line + context);
    const lines: { n: number; text: string }[] = [];
    for (let n = from; n <= to; n++) lines.push({ n, text: (all[n - 1] ?? '').replace(/\r$/, '') });
    return send(res, 200, { file, lines }, headers);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const urlKey = url.searchParams.get('key');
    const viaUrl = keyMatches(urlKey, key);
    if (!viaUrl && !keyMatches(cookieKey(req, cookieName()), key)) return send(res, 403, { error: 'Falta la llave' });
    const headers: Record<string, string> = viaUrl
      ? { 'set-cookie': `${cookieName()}=${key}; HttpOnly; SameSite=Strict; Path=/` }
      : {};
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET') {
      if (path === '/api/snapshot') return sendSnapshot(res, session, headers);
      if (path === '/api/source') return sendSource(res, url.searchParams, headers);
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
      // Anti-CSRF: solo JSON (no es una petición "simple"), mismo origen.
      const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (ct !== 'application/json') return send(res, 415, { error: 'Se requiere application/json' }, headers);
      const origin = req.headers.origin;
      if (origin !== undefined && !origins().includes(origin)) return send(res, 403, { error: 'Origen no permitido' }, headers);
      const site = req.headers['sec-fetch-site'];
      if (site !== undefined && site !== 'same-origin' && site !== 'none') return send(res, 403, { error: 'Origen no permitido' }, headers);
      if (path === '/api/baseline/reset') {
        await session.resetBaseline();
        return send(res, 204, undefined, headers);
      }
      if (path === '/api/open') {
        const { nodeId, line } = parse(openBody, await readJson(req));
        const node = session.snapshot().nodes.find((n) => n.id === nodeId);
        if (!node || node.file === undefined) return send(res, 404, { error: 'Nodo no encontrado' }, headers);
        try {
          await openInEditor(node, session.snapshot().root, session.snapshot().config, exec, undefined, line);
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
        if (GLOB_CHARS.test(folder)) {
          return send(res, 400, { error: 'La ruta contiene caracteres no admitidos (* ? [ ] { } ! ( ) | + @ \\)' }, headers);
        }
        if (folder === '' || isAbsolute(folder) || target === root || !target.startsWith(root + sep)) {
          return send(res, 400, { error: 'La carpeta debe estar dentro del proyecto' }, headers);
        }
        if (!snap.config.layers.some((l) => l.id === layerId)) return send(res, 400, { error: 'Capa desconocida' }, headers);
        try {
          await session.assignLayer(relative(root, target).split(sep).join('/'), layerId);
        } catch (e) {
          return send(res, 409, { error: e instanceof Error ? e.message : String(e) }, headers);
        }
        return send(res, 204, undefined, headers);
      }
    }
    send(res, 404, { error: 'No encontrado' }, headers);
  }

  const http = createServer((req, res) => {
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('content-security-policy', csp());
    if (!hostOk(req)) return send(res, 403, { error: 'Host no permitido' });
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof HttpError) send(res, e.status, { error: e.message });
      else send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const sockets = new Set<WebSocket>();
  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Tras 'upgrade' Node ya no maneja errores del socket: sin esto un cliente que se va mata el proceso.
    socket.on('error', () => socket.destroy());
    const u = new URL(req.url ?? '/', 'http://x');
    const origin = req.headers.origin;
    const ok = hostOk(req) && u.pathname === '/ws'
      && (origin === undefined || origins().includes(origin))
      && (keyMatches(u.searchParams.get('key'), key) || keyMatches(cookieKey(req, cookieName()), key));
    if (!ok) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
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
  http.on('error', (e) => console.error(`vibechecker: error del servidor: ${e.message}`));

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
