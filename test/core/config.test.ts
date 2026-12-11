import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, loadConfig, saveConfig, assignFolderToLayer } from '../../src/core/config.js';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'vc-cfg-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('config', () => {
  it('defaults', () => {
    const c = defaultConfig();
    expect(c.layers.map((l) => l.id)).toEqual(['presentation', 'domain', 'data', 'app']);
    expect(c.layers.map((l) => l.name)).toEqual(['Presentation', 'Domain', 'Data', 'App']);
    expect(c.allow).toEqual({ presentation: ['domain'], data: ['domain'], domain: [], app: ['*'] });
    expect(c.grouping.mode).toBe('auto');
    expect(c.thresholds).toEqual({ complexity: [10, 20], functionLines: [40, 80], typeLines: [300, 600], crap: [15, 30] });
  });
  it('missing file gives defaults without warning', async () => {
    const r = await loadConfig(dir);
    expect(r.fromFile).toBe(false);
    expect(r.warning).toBeUndefined();
    expect(r.config).toEqual(defaultConfig());
  });
  it('round-trips losslessly, pretty-printed with trailing newline', async () => {
    const c = { ...assignFolderToLayer(defaultConfig(), 'Utils', 'domain'), editor: 'cursor' as const };
    await saveConfig(dir, c);
    const raw = await readFile(join(dir, '.vibechecker.json'), 'utf8');
    expect(raw).toBe(JSON.stringify(c, null, 2) + '\n');
    const r = await loadConfig(dir);
    expect(r.fromFile).toBe(true);
    expect(r.config).toEqual(c);
  });
  it('unreadable file (a directory) warns instead of silently using defaults', async () => {
    await mkdir(join(dir, '.vibechecker.json'));
    const r = await loadConfig(dir);
    expect(r.fromFile).toBe(false);
    expect(r.config).toEqual(defaultConfig());
    expect(r.warning).toMatch(/EISDIR/);
  });
  it('invalid JSON returns defaults with a warning', async () => {
    await writeFile(join(dir, '.vibechecker.json'), '{ nope');
    const r = await loadConfig(dir);
    expect(r).toMatchObject({ fromFile: false });
    expect(r.config).toEqual(defaultConfig());
    expect(r.warning).toMatch(/vibechecker/i);
  });
  it('schema-invalid file returns defaults with a warning', async () => {
    await writeFile(join(dir, '.vibechecker.json'), JSON.stringify({ version: 2 }));
    const r = await loadConfig(dir);
    expect(r.fromFile).toBe(false);
    expect(r.warning).toBeTruthy();
    expect(r.config).toEqual(defaultConfig());
  });
});
