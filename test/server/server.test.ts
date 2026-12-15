import { request } from 'node:http';
import { connect } from 'node:net';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { ProjectSession } from '../../src/core/session.js';
import { startServer } from '../../src/server/server.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BASIC = resolve(REPO, 'fixtures/swift/Basic');
const ORDER = 'Sources/Basic/Domain/Order.swift';

type Server = Awaited<ReturnType<typeof startServer>>;
let tmp: string;
let proj: string;
let web: string;
let session: ProjectSession;
let server: Server;
let exec: ReturnType<typeof vi.fn>;
const port = () => Number(new URL(server.url).port);
const cookieHeader = () => ({ cookie: `vc_key_${port()}=${server.key}` });
const base = () => new URL(server.url).origin;
const q = (p: string) => `${base()}${p}${p.includes('?') ? '&' : '?'}key=${server.key}`;
const post = (p: string, body: unknown, key = true) =>
  fetch(key ? q(p) : `${base()}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

async function boot(configText?: string): Promise<void> {
  tmp = await mkdtemp(join(tmpdir(), 'vc-server-'));
  proj = join(tmp, 'Basic');
  web = join(tmp, 'web');
  await cp(BASIC, proj, { recursive: true, filter: (s) => !s.includes('/.build') });
  if (configText !== undefined) await writeFile(join(proj, '.vibechecker.json'), configText);
  await mkdir(join(web, 'assets'), { recursive: true });
  await writeFile(join(web, 'index.html'), '<!doctype html><title>vc</title>');
  await writeFile(join(web, 'assets', 'app.js'), 'console.log(1)');
  await writeFile(join(web, 'assets', 'app.css'), 'a{}');
  await writeFile(join(tmp, 'secret.txt'), 'nope');
  session = await ProjectSession.open(proj, { watch: false, exact: false });
  exec = vi.fn().mockResolvedValue(undefined);
  server = await startServer(session, { port: 0, webDir: web, exec });
}

afterEach(async () => {
  await server?.close();
  await session?.close();
  await rm(tmp, { recursive: true, force: true });
});

describe('server', () => {
  beforeEach(async () => { await boot(); });

  it('serves the snapshot byte-identical to JSON.stringify, with its length', async () => {
    const res = await fetch(q('/api/snapshot'));
    const body = await res.text();
    expect(body).toBe(JSON.stringify(session.snapshot()));
    expect(Number(res.headers.get('content-length'))).toBe(Buffer.byteLength(body));
  });

  it('requires the key and sets an HttpOnly SameSite=Strict cookie', async () => {
    expect((await fetch(`${base()}/api/snapshot`)).status).toBe(403);
    const res = await fetch(q('/api/snapshot'));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`vc_key_${port()}=${server.key}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    const body = (await res.json()) as { root: string; nodes: unknown[] };
    expect(body.nodes.length).toBeGreaterThan(0);
    const viaCookie = await fetch(`${base()}/api/snapshot`, { headers: cookieHeader() });
    expect(viaCookie.status).toBe(200);
    expect((await fetch(`${base()}/api/snapshot?key=${'0'.repeat(64)}`)).status).toBe(403);
    expect((await fetch(`${base()}/api/snapshot?key=short`)).status).toBe(403);
  });

  it('listens on 127.0.0.1 with a 64-hex key', async () => {
    expect(server.key).toMatch(/^[0-9a-f]{64}$/);
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?key=[0-9a-f]{64}$/);
  });

  it('rejects a foreign Host header (DNS rebinding)', async () => {
    const port = Number(new URL(server.url).port);
    const status = await new Promise<number>((ok, bad) => {
      const r = request({ host: '127.0.0.1', port, path: `/api/snapshot?key=${server.key}`, headers: { host: `evil.example:${port}` } }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
      r.on('error', bad);
      r.end();
    });
    expect(status).toBe(403);
    const ok = await fetch(`http://localhost:${port}/api/snapshot?key=${server.key}`);
    expect(ok.status).toBe(200);
  });

  it('serves index.html and assets with content types', async () => {
    const idx = await fetch(q('/'), { redirect: 'manual' });
    expect(idx.status).toBe(200);
    expect(idx.headers.get('set-cookie')).toContain('HttpOnly');
    expect(idx.headers.get('content-type')).toContain('text/html');
    expect(await idx.text()).toContain('<title>vc</title>');
    const js = await fetch(q('/assets/app.js'), { headers: cookieHeader() });
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(q('/assets/app.css'))).headers.get('content-type')).toContain('text/css');
    expect((await fetch(q('/assets/nope.js'))).status).toBe(404);
  });

  it('serves .woff fonts as font/woff', async () => {
    await writeFile(join(web, 'assets', 'f.woff'), 'wOFF');
    expect((await fetch(q('/assets/f.woff'))).headers.get('content-type')).toBe('font/woff');
  });

  it('sends a restrictive Content-Security-Policy', async () => {
    const csp = (await fetch(q('/'))).headers.get('content-security-policy') ?? '';
    const dirs = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(' ')]));
    expect(dirs['default-src']).toBe("'self'");
    expect(dirs['script-src']).toBe("'self'");
    expect(dirs['style-src']).toBe("'self' 'unsafe-inline'");
    expect(dirs['img-src']).toBe("'self' data:");
    expect(dirs['font-src']).toContain("'self'");
    expect(dirs['connect-src']).toBe(`'self' ws://127.0.0.1:${port()} ws://localhost:${port()}`);
    expect(dirs['object-src']).toBe("'none'");
    expect(dirs['frame-ancestors']).toBe("'none'");
  });

  it('refuses static path traversal', async () => {
    const port = Number(new URL(server.url).port);
    for (const p of ['/assets/../../secret.txt', '/assets/..%2F..%2Fsecret.txt', '/assets/../../package.json', '/assets/%2e%2e/%2e%2e/secret.txt']) {
      const status = await new Promise<number>((ok, bad) => {
        const r = request({ host: '127.0.0.1', port, path: `${p}?key=${server.key}` }, (res) => { res.resume(); ok(res.statusCode ?? 0); });
        r.on('error', bad);
        r.end();
      });
      expect([403, 404]).toContain(status);
      if (p.includes('%2F')) expect(status).toBe(403);
    }
  });

  it('POST /api/baseline/reset answers 204', async () => {
    expect((await post('/api/baseline/reset', {})).status).toBe(204);
    expect((await post('/api/baseline/reset', {}, false)).status).toBe(403);
  });

  it('POST /api/open: unknown id is 404 and nothing runs', async () => {
    const res = await post('/api/open', { nodeId: '../../etc/passwd#x' });
    expect(res.status).toBe(404);
    expect(exec).not.toHaveBeenCalled();
  });

  it('POST /api/open runs the editor for a known node', async () => {
    const node = session.snapshot().nodes.find((n) => n.file === ORDER && n.kind !== 'group')!;
    const res = await post('/api/open', { nodeId: node.id });
    expect(res.status).toBe(204);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0]![1]).toContain(join(session.snapshot().root, ORDER));
  });

  it('POST /api/open opens at the given line; a bad line is 400', async () => {
    const node = session.snapshot().nodes.find((n) => n.file === ORDER && n.kind !== 'group')!;
    expect((await post('/api/open', { nodeId: node.id, line: 7 })).status).toBe(204);
    const args = exec.mock.calls[0]![1] as string[];
    expect(args.join(' ')).toMatch(/(--line 7 |:7$)/);
    for (const line of [0, -1, 1.5, '3']) expect((await post('/api/open', { nodeId: node.id, line })).status).toBe(400);
  });

  it('POST /api/open without file is 404; editor failure is 500', async () => {
    const group = session.snapshot().nodes.find((n) => n.file === undefined)!;
    expect((await post('/api/open', { nodeId: group.id })).status).toBe(404);
    const node = session.snapshot().nodes.find((n) => n.file !== undefined)!;
    exec.mockRejectedValueOnce(new Error('no editor'));
    const res = await post('/api/open', { nodeId: node.id });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toContain('no editor');
  });

  it('validates bodies: 400 on bad JSON, wrong shape, and too large', async () => {
    expect((await post('/api/open', '{ nope')).status).toBe(400);
    expect((await post('/api/open', { nodeId: 3 })).status).toBe(400);
    expect((await post('/api/layers', { folder: 'x' })).status).toBe(400);
    const big = await post('/api/open', { nodeId: 'x'.repeat(70 * 1024) });
    expect(big.status).toBe(413);
  });

  it('POST /api/layers: 400 for escaping folder / absolute / unknown layer, 204 otherwise', async () => {
    expect((await post('/api/layers', { folder: '../fuera', layerId: 'domain' })).status).toBe(400);
    expect((await post('/api/layers', { folder: '/etc', layerId: 'domain' })).status).toBe(400);
    expect((await post('/api/layers', { folder: 'Sources/Basic/Domain', layerId: 'nope' })).status).toBe(400);
    expect((await post('/api/layers', { folder: 'Sources/Basic/Domain', layerId: 'domain' })).status).toBe(204);
  });

  it('streams patches over /ws to keyed clients', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${new URL(server.url).port}/ws?key=${server.key}`);
    const msg = new Promise<{ type: string; patch: unknown }>((ok, bad) => {
      ws.on('message', (d) => ok(JSON.parse(String(d))));
      ws.on('error', bad);
    });
    await new Promise((ok) => ws.once('open', ok));
    await writeFile(join(proj, ORDER), 'struct Order {\n    let items: [String]\n    func total() -> Int { 0 }\n    func extra() {}\n}\n');
    await session.fileChanged(ORDER);
    const m = await msg;
    expect(m.type).toBe('patch');
    expect(m.patch).toBeTruthy();
    ws.close();
  });

  it('rejects WS upgrades without the key (403) and ignores client messages', async () => {
    const port = new URL(server.url).port;
    const bad = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const err = await new Promise<Error>((ok) => bad.on('error', ok));
    expect(err.message).toContain('403');
    const wrong = new WebSocket(`ws://127.0.0.1:${port}/ws?key=${'1'.repeat(64)}`);
    expect((await new Promise<Error>((ok) => wrong.on('error', ok))).message).toContain('403');
    const good = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: cookieHeader() });
    await new Promise((ok) => good.once('open', ok));
    good.send('{"type":"hack"}');
    good.send('x'.repeat(5000)); // over maxPayload: that socket is closed, the server lives
    await new Promise((ok) => good.once('close', ok));
    const again = new WebSocket(`ws://127.0.0.1:${port}/ws?key=${server.key}`);
    await new Promise((ok) => again.once('open', ok));
    const next = new Promise<{ type: string }>((ok) => again.once('message', (d) => ok(JSON.parse(String(d)))));
    await writeFile(join(proj, ORDER), 'struct Order {\n    func zzz() {}\n}\n');
    await session.fileChanged(ORDER);
    expect((await next).type).toBe('patch');
    again.close();
  });

  it('survives a keyless raw upgrade whose client then vanishes', async () => {
    const p = port();
    for (let i = 0; i < 100; i++) {
      await new Promise<void>((ok) => {
        const c = connect(p, '127.0.0.1', () => {
          c.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${p}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
          c.destroy();
          ok();
        });
        c.on('error', () => ok());
      });
    }
    await new Promise((r) => setTimeout(r, 200));
    expect((await fetch(q('/api/snapshot'))).status).toBe(200);
  });

  it('rejects a WS upgrade from a foreign Origin even with the key', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port()}/ws?key=${server.key}`, { headers: { origin: 'http://127.0.0.1:9999' } });
    expect((await new Promise<Error>((ok) => ws.on('error', ok))).message).toContain('403');
    const okWs = new WebSocket(`ws://127.0.0.1:${port()}/ws?key=${server.key}`, { headers: { origin: `http://localhost:${port()}` } });
    await new Promise((ok) => okWs.once('open', ok));
    okWs.close();
  });

  it('POST requires application/json and a matching Origin / Sec-Fetch-Site', async () => {
    const raw = (headers: Record<string, string>) =>
      fetch(q('/api/baseline/reset'), { method: 'POST', headers, body: '{}' });
    expect((await raw({ 'content-type': 'text/plain' })).status).toBe(415);
    expect((await raw({})).status).toBe(415);
    expect((await raw({ 'content-type': 'application/json', origin: 'http://127.0.0.1:9999' })).status).toBe(403);
    expect((await raw({ 'content-type': 'application/json', 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await raw({ 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await raw({ 'content-type': 'application/json; charset=utf-8', origin: `http://127.0.0.1:${port()}`, 'sec-fetch-site': 'same-origin' })).status).toBe(204);
  });

  it('sends hardening headers', async () => {
    const res = await fetch(q('/api/snapshot'));
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect((await fetch(`${base()}/api/snapshot`)).headers.get('x-frame-options')).toBe('DENY');
  });

  it('POST /api/layers: a config made invalid on disk after open gives 409 and stays unchanged', async () => {
    await writeFile(join(proj, '.vibechecker.json'), '{ roto');
    const res = await post('/api/layers', { folder: 'Sources/Basic/Domain', layerId: 'domain' });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('.vibechecker.json');
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(join(proj, '.vibechecker.json'), 'utf8')).toBe('{ roto');
  });

  it('POST /api/layers stores a posix relative path and rejects glob characters', async () => {
    const glob = await post('/api/layers', { folder: 'Sources/**', layerId: 'domain' });
    expect(glob.status).toBe(400);
    expect(((await glob.json()) as { error: string }).error).toBe('La ruta contiene caracteres no admitidos (* ? [ ] { } ! ( ) | + @ \\)');
    const out = await post('/api/layers', { folder: '../fuera', layerId: 'domain' });
    expect(((await out.json()) as { error: string }).error).toBe('La carpeta debe estar dentro del proyecto');
    expect((await post('/api/layers', { folder: 'Sources/{a,b}', layerId: 'domain' })).status).toBe(400);
    expect((await post('/api/layers', { folder: '!x', layerId: 'domain' })).status).toBe(400);
    for (const f of ['@(a|b)', 'a+(b)', 'a\\b']) expect((await post('/api/layers', { folder: f, layerId: 'domain' })).status).toBe(400);
    const spy = vi.spyOn(session, 'assignLayer').mockResolvedValue(undefined);
    expect((await post('/api/layers', { folder: 'Sources/./Basic//Domain/', layerId: 'domain' })).status).toBe(204);
    expect(spy).toHaveBeenCalledWith('Sources/Basic/Domain', 'domain');
  });

  it('close() shuts down sockets and the listener', async () => {
    const port = new URL(server.url).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?key=${server.key}`);
    await new Promise((ok) => ws.once('open', ok));
    const closed = new Promise((ok) => ws.once('close', ok));
    await server.close();
    await closed;
    await expect(fetch(q('/api/snapshot'))).rejects.toThrow();
  });
});

describe('server with an unreadable config', () => {
  it('POST /api/layers answers 409 with the error message', async () => {
    await boot('{ not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await post('/api/layers', { folder: 'Sources/Basic/Domain', layerId: 'domain' });
    warn.mockRestore();
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('.vibechecker.json');
  });
});

describe('GET /api/source', () => {
  beforeEach(async () => { await boot(); });
  const F = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
  const src = (file: string, rest = '') => fetch(q(`/api/source?file=${encodeURIComponent(file)}${rest}`));

  it('returns line-1..line+1 of a project file', async () => {
    const res = await src(F, '&line=3');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ file: F, lines: [
      { n: 2, text: '    let useCase: PlaceOrderUseCase' },
      { n: 3, text: '    let backdoor = OrderRepository()' },
      { n: 4, text: '    let caches: [Cache] = []' },
    ] });
  });
  it('requires the key', async () => {
    expect((await fetch(`${base()}/api/source?file=${encodeURIComponent(F)}&line=3`)).status).toBe(403);
  });
  it('refuses files outside the snapshot or the root', async () => {
    for (const f of ['../secret.txt', '/etc/hosts', 'Package.swift', 'Sources/Basic/../../../secret.txt', '']) {
      expect((await src(f, '&line=1')).status).toBe(404);
    }
  });
  it('validates line and clamps at the file edges', async () => {
    expect((await src(F, '&line=0')).status).toBe(400);
    expect((await src(F, '&line=abc')).status).toBe(400);
    expect((await src(F)).status).toBe(400);
    const res = await src(F, '&line=1');
    expect((await res.json()).lines.map((l: { n: number }) => l.n)).toEqual([1, 2]);
  });
  it('context is capped at 3 (7 lines)', async () => {
    const res = await src(F, '&line=10&context=50');
    expect((await res.json()).lines).toHaveLength(7);
  });
});
