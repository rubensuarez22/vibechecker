import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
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

  it('requires the key and sets an HttpOnly SameSite=Strict cookie', async () => {
    expect((await fetch(`${base()}/api/snapshot`)).status).toBe(403);
    const res = await fetch(q('/api/snapshot'));
    expect(res.status).toBe(200);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`vc_key=${server.key}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    const body = (await res.json()) as { root: string; nodes: unknown[] };
    expect(body.nodes.length).toBeGreaterThan(0);
    const viaCookie = await fetch(`${base()}/api/snapshot`, { headers: { cookie: `vc_key=${server.key}` } });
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
    const idx = await fetch(q('/'));
    expect(idx.status).toBe(200);
    expect(idx.headers.get('content-type')).toContain('text/html');
    expect(await idx.text()).toContain('<title>vc</title>');
    const js = await fetch(q('/assets/app.js'));
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(q('/assets/app.css'))).headers.get('content-type')).toContain('text/css');
    expect((await fetch(q('/assets/nope.js'))).status).toBe(404);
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
    const good = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `vc_key=${server.key}` } });
    await new Promise((ok) => good.once('open', ok));
    good.send('{"type":"hack"}');
    good.close();
  });

  it('close() shuts down sockets and the listener', async () => {
    const port = new URL(server.url).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?key=${server.key}`);
    await new Promise((ok) => ws.once('open', ok));
    const closed = new Promise((ok) => ws.once('close', ok));
    await server.close();
    await closed;
    await expect(fetch(q('/api/snapshot'))).rejects.toThrow();
    const addr = { port } as Partial<AddressInfo>;
    expect(addr.port).toBeDefined();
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
