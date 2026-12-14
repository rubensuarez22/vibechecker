import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { snapshotJson } from '../../src/server/snapshotJson.js';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const text = async (s: ProjectSnapshot) => Buffer.concat(await snapshotJson(s)).toString('utf8');

describe('snapshotJson (cooperative serialization)', () => {
  it('is byte-identical to JSON.stringify on a real snapshot', async () => {
    const s = await ProjectSession.open(resolve(REPO, 'fixtures/swift/Basic'), { watch: false, exact: false });
    try {
      const snap = s.snapshot();
      expect(await text(snap)).toBe(JSON.stringify(snap));
    } finally {
      await s.close();
    }
  });

  it('matches JSON.stringify on edge cases (undefined, nulls, unicode, empty containers, long arrays)', async () => {
    const odd = {
      root: 'raíz "x"\n ',
      nodes: [{ id: 'a', skip: undefined, n: null }, undefined, { id: 'ñ\u0000' }],
      edges: Array.from({ length: 5000 }, (_, i) => ({ id: `e${i}`, w: i / 3 })),
      unresolved: [],
      metrics: { a: { v: 1, u: undefined }, gone: undefined, '1': 2 },
      violations: [],
      cycles: [['a', 'b']],
      sessionChanges: {},
      exact: { available: false, reason: undefined, indexedFiles: 0, staleFiles: 0 },
      branch: null,
      config: { nested: { deep: [1, 'two', { three: true }] } },
      skippedFiles: [],
      ghosts: [],
      extra: undefined,
    } as unknown as ProjectSnapshot;
    expect(await text(odd)).toBe(JSON.stringify(odd));
  });

  it('serializes each snapshot once and shares the result', async () => {
    const snap = { root: 'r', nodes: [], edges: [] } as unknown as ProjectSnapshot;
    const a = snapshotJson(snap);
    const b = snapshotJson(snap);
    expect(a).toBe(b);
    expect(await a).toBe(await b);
  });
});
