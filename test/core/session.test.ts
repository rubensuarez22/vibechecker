import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, cp, mkdtemp, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findHelper } from '../../src/lang/swift/exactIndex.js';
import { livingEdges, ProjectSession } from '../../src/core/session.js';
import type { Graph, GraphEdge, GraphNode } from '../../src/model/graph.js';
import type { SnapshotPatch } from '../../src/core/snapshot.js';

const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const BASIC = resolve(REPO, 'fixtures/swift/Basic');
const mac = process.platform === 'darwin';

const ORDER_FILE = 'Sources/Basic/Domain/Order.swift';
const ORDER = `${ORDER_FILE}#Order`;
const TOTAL = `${ORDER_FILE}#Order.total()`;
const STORE_FILE = 'Sources/Basic/Data/Store.swift';
const STORE = `${STORE_FILE}#Store`;
const STORE_LOAD = `${STORE_FILE}#Store.load()`;
const CACHE_LOAD = 'Sources/Basic/Data/Cache.swift#Cache.load()';
const CVM_FILE = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
const WARM = `${CVM_FILE}#CheckoutViewModel.warm()`;

const ORDER_WITH_TOTAL = 'struct Order {\n    let items: [String]\n    func total() -> Int { 0 }\n}\n';

const temps: string[] = [];
const sessions: ProjectSession[] = [];

/** Copia temporal de Basic sin `.build`. */
async function copyBasic(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'vc-session-')));
  temps.push(dir);
  await cp(BASIC, dir, { recursive: true, filter: (src) => !src.split('/').includes('.build') });
  return dir;
}

async function open(root: string, opts: { watch?: boolean; exact?: boolean } = {}): Promise<ProjectSession> {
  const s = await ProjectSession.open(root, { watch: false, exact: false, ...opts });
  sessions.push(s);
  return s;
}

const git = (cwd: string, ...args: string[]) =>
  run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd });

/** Ninguna arista apunta a un id inexistente; las candidatas también existen. */
function expectNoDangling(s: ReturnType<ProjectSession['snapshot']>): void {
  const ids = new Set(s.nodes.map((n) => n.id));
  for (const e of s.edges) {
    expect(ids.has(e.from), e.id).toBe(true);
    expect(ids.has(e.to), e.id).toBe(true);
    for (const c of e.candidates ?? []) expect(ids.has(c), `${e.id} candidate ${c}`).toBe(true);
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(sessions.splice(0).map((s) => s.close()));
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('ProjectSession (capa rápida)', () => {
  it('open: full snapshot, no session changes, exact disabled, no branch outside git', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const snap = s.snapshot();
    expect(snap.root).toBe(root);
    expect(snap.nodes.some((n) => n.id === ORDER)).toBe(true);
    expect(snap.sessionChanges).toEqual({});
    expect(snap.ghosts).toEqual([]);
    expect(snap.exact).toEqual({ available: false, reason: 'Capa exacta desactivada', indexedFiles: 0, staleFiles: 0 });
    expect(snap.branch).toBeNull();
    expect(snap.cycles).toEqual([[`${'Sources/Basic/Data/Cache.swift'}#Cache`, STORE]]);
    expect(Object.keys(snap.metrics).length).toBe(snap.nodes.length);
    expectNoDangling(snap);
  });

  it('adding total() to Order.swift: total() added, Order modified; patch emitted', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await s.fileChanged(ORDER_FILE);
    expect(s.snapshot().sessionChanges).toEqual({ [TOTAL]: 'added', [ORDER]: 'modified' });
    expect(patches).toHaveLength(1);
    expect(patches[0]!.upsertNodes.map((n) => n.id)).toContain(TOTAL);
  });

  it('commits do not move the baseline; resetBaseline does', async () => {
    const root = await copyBasic();
    await git(root, 'init', '-q', '-b', 'main');
    await git(root, 'add', '-A');
    await git(root, 'commit', '-q', '-m', 'base');
    const s = await open(root);
    expect(s.snapshot().branch).toBe('main');
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await s.fileChanged(ORDER_FILE);
    const before = s.snapshot().sessionChanges;
    await git(root, 'commit', '-q', '-am', 'total');
    await s.fileChanged(ORDER_FILE);
    expect(s.snapshot().sessionChanges).toEqual(before);
    await s.resetBaseline();
    expect(s.snapshot().sessionChanges).toEqual({});
    expect(s.snapshot().ghosts).toEqual([]);
  });

  it('Review Focus 1: broken syntax keeps the last good facts with parseError and never throws', async () => {
    const root = await copyBasic();
    const s = await open(root);
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await s.fileChanged(ORDER_FILE);
    const good = s.snapshot();
    await writeFile(join(root, ORDER_FILE), 'struct Order {\n    let items: [String]\n');
    await expect(s.fileChanged(ORDER_FILE)).resolves.toBeUndefined();
    const snap = s.snapshot();
    const orderNodes = snap.nodes.filter((n) => n.file === ORDER_FILE);
    expect(orderNodes.map((n) => n.id).sort()).toEqual([ORDER, `${ORDER}.items`, TOTAL].sort());
    expect(orderNodes.every((n) => n.parseError === true)).toBe(true);
    expect(snap.edges.map((e) => e.id).sort()).toEqual(good.edges.map((e) => e.id).sort());
    expect(snap.nodes.filter((n) => n.file !== ORDER_FILE).every((n) => n.parseError === undefined)).toBe(true);
    expectNoDangling(snap);
    // al arreglarlo, el error desaparece
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await s.fileChanged(ORDER_FILE);
    expect(s.snapshot().nodes.some((n) => n.parseError)).toBe(false);
  });

  it('Review Focus 1: a broken file with no previous good facts uses what was parsed', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const f = 'Sources/Basic/Domain/Draft.swift';
    await writeFile(join(root, f), 'struct Draft {\n    let x: Int\n');
    await s.fileChanged(f);
    const draft = s.snapshot().nodes.filter((n) => n.file === f);
    expect(draft.length).toBeGreaterThan(0);
    expect(draft.every((n) => n.parseError === true)).toBe(true);
  });

  it('Review Focus 2: deleting Store.swift removes its nodes, leaves ghosts and no dangling edges', async () => {
    const root = await copyBasic();
    const s = await open(root);
    await unlink(join(root, STORE_FILE));
    await s.fileChanged(STORE_FILE);
    const snap = s.snapshot();
    expect(snap.nodes.some((n) => n.file === STORE_FILE)).toBe(false);
    expect(snap.sessionChanges[STORE]).toBe('removed');
    expect(snap.sessionChanges[STORE_LOAD]).toBe('removed');
    const ghosts = new Map(snap.ghosts.map((g) => [g.id, g]));
    expect(ghosts.has(STORE) && ghosts.has(STORE_LOAD)).toBe(true);
    // parent = ancestro vivo más cercano
    const living = new Set(snap.nodes.map((n) => n.id));
    for (const g of snap.ghosts) expect(g.parent === null || living.has(g.parent)).toBe(true);
    expect(ghosts.get(STORE_LOAD)!.parent).toBe(ghosts.get(STORE)!.parent);
    expect(ghosts.get(STORE)!.parent).toBe('group:Sources/Basic/Data');
    expectNoDangling(snap);
    expect(snap.cycles).toEqual([]);
    const warm = snap.edges.filter((e) => e.from === WARM && e.kind === 'calls');
    expect(warm).toHaveLength(1);
    expect(warm[0]!.to).toBe(CACHE_LOAD);
    expect(warm[0]!.confidence).toBe('probable');
    expect(warm[0]!.candidates ?? [CACHE_LOAD]).toEqual([CACHE_LOAD]);
  });

  it('deleting a whole folder removes every file under it', async () => {
    const root = await copyBasic();
    const s = await open(root);
    await rm(join(root, 'Sources/Basic/Data'), { recursive: true });
    await s.fileChanged('Sources/Basic/Data');
    const snap = s.snapshot();
    expect(snap.nodes.some((n) => n.file?.startsWith('Sources/Basic/Data/'))).toBe(false);
    expectNoDangling(snap);
  });

  it('assignLayer saves .vibechecker.json and changes violations', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const before = s.snapshot().violations;
    await s.assignLayer('Sources/Basic/Data', 'domain');
    expect(existsSync(join(root, '.vibechecker.json'))).toBe(true);
    const saved = JSON.parse(await readFile(join(root, '.vibechecker.json'), 'utf8')) as { layers: { id: string; paths: string[] }[] };
    expect(saved.layers.find((l) => l.id === 'domain')!.paths).toContain('Sources/Basic/Data/**');
    const after = s.snapshot();
    expect(after.violations).not.toEqual(before);
    expect(after.config.layers.find((l) => l.id === 'domain')!.confirmed).toBe(true);
  });

  it('an invalid .vibechecker.json warns once and assignLayer refuses to overwrite it', async () => {
    const root = await copyBasic();
    await writeFile(join(root, '.vibechecker.json'), '{ not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = await open(root);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('.vibechecker.json');
    await expect(s.assignLayer('Sources/Basic/Data', 'domain')).rejects.toThrow(/\.vibechecker\.json/);
    expect(await readFile(join(root, '.vibechecker.json'), 'utf8')).toBe('{ not json');
  });

  it('assignLayer re-reads .vibechecker.json: on-disk edits made after open and unknown keys survive', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const { defaultConfig } = await import('../../src/core/config.js');
    const edited = {
      ...defaultConfig(),
      thresholds: { ...defaultConfig().thresholds, complexity: [3, 7] },
      notaDelEquipo: 'no tocar',
      layers: defaultConfig().layers.map((l) => (l.id === 'data' ? { ...l, color: '#123' } : l)),
    };
    await writeFile(join(root, '.vibechecker.json'), JSON.stringify(edited, null, 2));
    await s.assignLayer('Sources/Basic/Data', 'domain');
    const saved = JSON.parse(await readFile(join(root, '.vibechecker.json'), 'utf8')) as Record<string, any>;
    expect(saved['thresholds'].complexity).toEqual([3, 7]);
    expect(saved['notaDelEquipo']).toBe('no tocar');
    expect(saved['layers'].find((l: any) => l.id === 'data').color).toBe('#123');
    expect(saved['layers'].find((l: any) => l.id === 'domain').paths).toEqual(['Sources/Basic/Data/**']);
    expect(s.snapshot().config.thresholds.complexity).toEqual([3, 7]);
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(root)).filter((f) => f.startsWith('.vibechecker'))).toEqual(['.vibechecker.json']);
  });

  it('assignLayer: a .vibechecker.json made invalid after open is refused and left unchanged', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const bad = JSON.stringify({ version: 1, layers: 'nope' });
    await writeFile(join(root, '.vibechecker.json'), bad);
    await expect(s.assignLayer('Sources/Basic/Data', 'domain')).rejects.toThrow(/\.vibechecker\.json/);
    expect(await readFile(join(root, '.vibechecker.json'), 'utf8')).toBe(bad);
  });

  it('excludedSwiftFiles counts .swift files outside any target and travels in patches', async () => {
    const root = await copyBasic();
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(root, 'Scripts'));
    await writeFile(join(root, 'Scripts/gen.swift'), 'let x = 1\n');
    const s = await open(root);
    expect(s.snapshot().excludedSwiftFiles).toBe(1); // Package.swift no cuenta
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, 'Scripts/more.swift'), 'let y = 2\n');
    await s.fileChanged('Scripts/more.swift');
    expect(s.snapshot().excludedSwiftFiles).toBe(2);
    expect(patches.at(-1)!.excludedSwiftFiles).toBe(2);
    await unlink(join(root, 'Scripts/gen.swift'));
    await s.fileChanged('Scripts');
    expect(s.snapshot().excludedSwiftFiles).toBe(1);
    expect(patches.at(-1)!.excludedSwiftFiles).toBe(1);
  });

  it('a failing background index refresh is reported, never an unhandled rejection', async () => {
    const root = await copyBasic();
    const s = await ProjectSession.open(root, { watch: false, exact: false, timing: { indexDebounceMs: 1 } });
    sessions.push(s);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      (s as unknown as { refreshExact: () => Promise<void> }).refreshExact = () => Promise.reject(new Error('índice roto'));
      (s as unknown as { indexChanged: () => void }).indexChanged();
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn.mock.calls.some((c) => String(c[0]).includes('índice roto'))).toBe(true);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('concurrent mutations are serialized and a throwing listener does not break the session', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    s.onPatch(() => { throw new Error('boom'); });
    const seen: SnapshotPatch[] = [];
    s.onPatch((p) => seen.push(p));
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await unlink(join(root, STORE_FILE));
    await Promise.all([s.fileChanged(ORDER_FILE), s.fileChanged(STORE_FILE), s.fileChanged(ORDER_FILE), s.assignLayer('Sources/Basic/Data', 'domain')]);
    const snap = s.snapshot();
    expect(snap.sessionChanges[TOTAL]).toBe('added');
    expect(snap.sessionChanges[STORE]).toBe('removed');
    expect(seen.length).toBeGreaterThan(0);
    expect(err).toHaveBeenCalled();
    expectNoDangling(snap);
  });

  it('unsubscribe stops patches', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const l = vi.fn();
    const off = s.onPatch(l);
    off();
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await s.fileChanged(ORDER_FILE);
    expect(l).not.toHaveBeenCalled();
  });
  it('renaming a file (unlink + add in one flush) moves its nodes and emits one patch', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    const to = 'Sources/Basic/Data/Storage.swift';
    await rename(join(root, STORE_FILE), join(root, to));
    await Promise.all([s.fileChanged(STORE_FILE), s.fileChanged(to)]);
    expect(patches).toHaveLength(1);
    const snap = s.snapshot();
    expect(snap.nodes.some((n) => n.file === STORE_FILE)).toBe(false);
    expect(snap.sessionChanges[`${to}#Store`]).toBe('added');
    expect(snap.sessionChanges[STORE]).toBe('removed');
    expect(snap.cycles).toEqual([[`Sources/Basic/Data/Cache.swift#Cache`, `${to}#Store`]]);
    expectNoDangling(snap);
  });

  it('after close(): assignLayer rejects, resetBaseline and fileChanged are no-ops', async () => {
    const root = await copyBasic();
    const s = await open(root);
    const l = vi.fn();
    s.onPatch(l);
    await s.close();
    await expect(s.assignLayer('Sources/Basic/Data', 'domain')).rejects.toThrow(/cerrada/);
    expect(existsSync(join(root, '.vibechecker.json'))).toBe(false);
    await expect(s.resetBaseline()).resolves.toBeUndefined();
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await expect(s.fileChanged(ORDER_FILE)).resolves.toBeUndefined();
    expect(s.snapshot().sessionChanges).toEqual({});
    expect(l).not.toHaveBeenCalled();
  });

  it('dot folders are never analyzed, also when fileChanged names them', async () => {
    const root = await copyBasic();
    const s = await open(root);
    await cp(join(root, ORDER_FILE), join(root, 'Sources/Basic/.hidden/Copy.swift'), { recursive: true });
    await s.fileChanged('Sources/Basic/.hidden/Copy.swift');
    await s.fileChanged('Sources/Basic');
    expect(s.snapshot().nodes.some((n) => n.file?.includes('.hidden'))).toBe(false);
  });
});

describe('livingEdges', () => {
  const node = (id: string): GraphNode => ({ id, kind: 'function', name: id, parent: null, origin: 'production' });
  const amb = (from: string, cands: string[]): GraphEdge => ({
    id: `${from}->${cands[0]}:calls`, from, to: cands[0]!, kind: 'calls', confidence: 'ambiguous',
    candidates: Object.freeze([...cands]) as string[], evidence: { file: 'f.swift', line: 1 },
  });
  const graph = (nodes: string[], edges: GraphEdge[]): Graph => ({
    nodes: new Map(nodes.map((n) => [n, node(n)])), edges: new Map(edges.map((e) => [e.id, e])),
  });

  it('keeps fully living ambiguous edges as they are (same candidates array)', () => {
    const e = amb('a', ['b', 'c']);
    const out = livingEdges(graph(['a', 'b', 'c'], [e]));
    expect(out.get(e.id)).toBe(e);
  });

  it('one living candidate -> probable to it; none -> dropped; frozen arrays untouched', () => {
    const e1 = amb('a', ['b', 'c']);
    const e2 = amb('a', ['x', 'y']);
    const g = graph(['a', 'c'], [e1, e2]);
    g.nodes.delete('b');
    const out = [...livingEdges(g).values()];
    expect(out).toEqual([{ id: 'a->c:calls', from: 'a', to: 'c', kind: 'calls', confidence: 'probable', evidence: { file: 'f.swift', line: 1 } }]);
    expect(e1.candidates).toEqual(['b', 'c']);
  });

  it('several living candidates whose first is gone: retargets to the first living one', () => {
    const e = amb('a', ['b', 'c', 'd']);
    const out = [...livingEdges(graph(['a', 'c', 'd'], [e])).values()];
    expect(out).toEqual([{ ...e, id: 'a->c:calls', to: 'c', candidates: ['c', 'd'] }]);
  });

  it('drops edges whose endpoints are gone', () => {
    const e: GraphEdge = { id: 'a->z:uses', from: 'a', to: 'z', kind: 'uses', confidence: 'probable', evidence: { file: 'f.swift', line: 1 } };
    expect(livingEdges(graph(['a'], [e])).size).toBe(0);
  });
});

describe('ProjectSession (vigilancia)', () => {
  it('saving a file produces a patch in < 1 s', async () => {
    const root = await copyBasic();
    const s = await open(root, { watch: true });
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await vi.waitFor(() => expect(patches.some((p) => p.upsertNodes.some((n) => n.id === TOTAL))).toBe(true), { timeout: 1000, interval: 20 });
    expect(s.snapshot().sessionChanges[TOTAL]).toBe('added');
  });

  it('a burst of saves across files coalesces into one patch', async () => {
    const root = await copyBasic();
    const s = await open(root, { watch: true });
    const patches: SnapshotPatch[] = [];
    s.onPatch((p) => patches.push(p));
    await writeFile(join(root, ORDER_FILE), ORDER_WITH_TOTAL);
    await appendFile(join(root, STORE_FILE), '// a\n');
    await appendFile(join(root, CVM_FILE), '// b\n');
    await vi.waitFor(() => expect(patches.length).toBeGreaterThan(0), { timeout: 1000, interval: 20 });
    await new Promise((r) => setTimeout(r, 400));
    expect(patches).toHaveLength(1);
    expect(s.snapshot().sessionChanges[TOTAL]).toBe('added');
  });

  it('changing .git/HEAD to another branch fires onBranchChanged with from/to', async () => {
    const root = await copyBasic();
    await git(root, 'init', '-q', '-b', 'main');
    const s = await open(root, { watch: true });
    const events: { from: string | null; to: string | null }[] = [];
    s.onBranchChanged((e) => events.push(e));
    await writeFile(join(root, '.git/HEAD'), 'ref: refs/heads/feature/x\n');
    await vi.waitFor(() => expect(events).toEqual([{ from: 'main', to: 'feature/x' }]), { timeout: 3000, interval: 20 });
    await vi.waitFor(() => expect(s.snapshot().branch).toBe('feature/x'), { timeout: 1000, interval: 20 });
    // git reemplaza HEAD con lock + rename
    await git(root, 'checkout', '-q', '-b', 'other');
    await vi.waitFor(() => expect(events).toEqual([{ from: 'main', to: 'feature/x' }, { from: 'feature/x', to: 'other' }]), { timeout: 3000, interval: 20 });
  });

  it('close() stops watching', async () => {
    const root = await copyBasic();
    const s = await open(root, { watch: true });
    const l = vi.fn();
    s.onPatch(l);
    await s.close();
    await appendFile(join(root, ORDER_FILE), '// x\n');
    await new Promise((r) => setTimeout(r, 300));
    expect(l).not.toHaveBeenCalled();
  });
});

describe('ProjectSession (capa exacta)', () => {
  it.skipIf(!mac)('confirms edges from a built copy; editing a file reverts its edges to awaitingConfirmation', async () => {
    if (!(await findHelper())) {
      await run('swift', ['build', '-c', 'release'], { cwd: resolve(REPO, 'swift-helper'), maxBuffer: 1 << 26 });
    }
    const root = await copyBasic();
    await run('swift', ['build', '--build-tests'], { cwd: root, maxBuffer: 1 << 26 });
    const s = await open(root, { exact: true });
    await s.refreshExact();
    const fresh = s.snapshot();
    expect(fresh.exact.available).toBe(true);
    expect(fresh.exact.staleFiles).toBe(0);
    const fromCvm = (snap: typeof fresh) => snap.edges.filter((e) => e.evidence.file === CVM_FILE);
    expect(fromCvm(fresh).length).toBeGreaterThan(0);
    expect(fromCvm(fresh).every((e) => e.confidence === 'confirmed')).toBe(true);

    await new Promise((r) => setTimeout(r, 20)); // mtime estrictamente posterior a la unidad
    await appendFile(join(root, CVM_FILE), '// editado\n');
    await s.fileChanged(CVM_FILE);
    const edited = s.snapshot();
    expect(edited.exact.staleFiles).toBe(1);
    expect(fromCvm(edited).length).toBeGreaterThan(0);
    expect(fromCvm(edited).every((e) => e.confidence !== 'confirmed' && e.awaitingConfirmation === true)).toBe(true);
    expectNoDangling(edited);
  }, 300_000);
});
