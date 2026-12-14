import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateProject } from '../../bench/generate.js';
import { loadSwiftParser } from '../../src/lang/treeSitter.js';

async function swiftFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await swiftFiles(p)));
    else if (e.name.endsWith('.swift')) out.push(p);
  }
  return out;
}

const LINES = 80;

describe('bench generateProject', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vc-bench-'));
    await generateProject(dir, 10, LINES);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes a SwiftPM package with the requested size and layout', async () => {
    expect((await stat(join(dir, 'Package.swift'))).isFile()).toBe(true);
    const files = await swiftFiles(join(dir, 'Sources', 'Bench'));
    expect(files).toHaveLength(10);
    let total = 0;
    for (const f of files) {
      const n = (await readFile(f, 'utf8')).split('\n').length - 1;
      expect(n, f).toBe(LINES);
      total += n;
    }
    expect(total).toBe(10 * LINES);
    for (const f of files) expect(f).toMatch(/Feature\d+\/(Presentation|Domain|Data)\/[^/]+\.swift$/);
  });

  it('includes the special constructs the analyzer needs', async () => {
    const all = new Map<string, string>();
    for (const f of await swiftFiles(join(dir, 'Sources'))) all.set(f, await readFile(f, 'utf8'));
    const texts = [...all.entries()];
    const joined = texts.map(([, t]) => t).join('\n');
    expect(joined).toContain('#if DEBUG');
    expect(joined).toMatch(/class F\d+CacheA(\d+)[\s\S]*class F\d+CacheB\1/);
    // presentación -> datos
    expect(texts.some(([f, t]) => f.includes('/Presentation/') && /RepositoryImpl\d+\(\)/.test(t))).toBe(true);
    // referencia entre features
    expect(texts.some(([f, t]) => {
      const own = /Feature(\d+)\//.exec(f)?.[1];
      return [...t.matchAll(/\bF(\d+)Item\d+/g)].some((m) => m[1] !== own);
    })).toBe(true);
    // nombres compartidos
    expect(joined.match(/func load\(\)/g)!.length).toBeGreaterThanOrEqual(6);
    expect(joined).toMatch(/\.forEach \{ _ = \$0\.update\(/);
  });

  it('generates syntactically valid Swift', async () => {
    const parser = await loadSwiftParser();
    for (const f of await swiftFiles(join(dir, 'Sources'))) {
      const tree = parser.parse(await readFile(f, 'utf8'))!;
      expect(tree.rootNode.hasError, f).toBe(false);
    }
  });

  it('refuses to wipe a non-empty directory it did not create', async () => {
    const other = await mkdtemp(join(tmpdir(), 'vc-bench-other-'));
    try {
      await writeFile(join(other, 'keep.txt'), 'x');
      await expect(generateProject(other, 4, LINES)).rejects.toThrow(/no está vacío/);
      expect((await readFile(join(other, 'keep.txt'), 'utf8'))).toBe('x');
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});
