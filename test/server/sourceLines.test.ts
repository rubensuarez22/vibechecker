import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLineRange } from '../../src/server/sourceLines.js';

describe('readLineRange', () => {
  it('returns the requested lines, numbered, without \\r', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-src-'));
    const f = join(dir, 'A.swift');
    await writeFile(f, 'uno\r\ndos\r\ntres\ncuatro\ncinco\n');
    expect(await readLineRange(f, 2, 4)).toEqual([
      { n: 2, text: 'dos' }, { n: 3, text: 'tres' }, { n: 4, text: 'cuatro' },
    ]);
  });

  it('is empty past the end of the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-src-'));
    const f = join(dir, 'A.swift');
    await writeFile(f, 'uno\ndos\n');
    expect(await readLineRange(f, 8, 10)).toEqual([]);
  });

  it('stops at the last requested line instead of reading the whole file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vc-src-'));
    const f = join(dir, 'Big.swift');
    // 3 líneas cortas y luego ~24 MB: leerlo entero tarda; parar en la línea 3 no
    await writeFile(f, `a\nb\nc\n${'x'.repeat(64)}\n`.repeat(1) + `${'y'.repeat(1023)}\n`.repeat(24 * 1024));
    const t = performance.now();
    expect(await readLineRange(f, 1, 3)).toEqual([{ n: 1, text: 'a' }, { n: 2, text: 'b' }, { n: 3, text: 'c' }]);
    expect(performance.now() - t).toBeLessThan(100);
  });
});
