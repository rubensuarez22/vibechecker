import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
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

describe('bench generateProject', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vc-bench-'));
    await generateProject(dir, 10, 80);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('writes a SwiftPM package with the requested size and layout', async () => {
    expect((await stat(join(dir, 'Package.swift'))).isFile()).toBe(true);
    const sources = join(dir, 'Sources', 'Bench');
    const files = await swiftFiles(sources);
    expect(files).toHaveLength(10);
    let total = 0;
    for (const f of files) {
      const n = (await readFile(f, 'utf8')).split('\n').length - 1;
      expect(n).toBeGreaterThanOrEqual(72);
      expect(n).toBeLessThanOrEqual(88);
      total += n;
    }
    expect(Math.abs(total - 800) / 800).toBeLessThanOrEqual(0.1);
    for (const f of files) expect(f).toMatch(/Feature\d+\/(Presentation|Domain|Data)\/[^/]+\.swift$/);
  });

  it('generates syntactically valid Swift', async () => {
    const parser = await loadSwiftParser();
    for (const f of await swiftFiles(join(dir, 'Sources'))) {
      const tree = parser.parse(await readFile(f, 'utf8'));
      expect(tree.rootNode.hasError, f).toBe(false);
    }
  });
});
