import { describe, expect, it } from 'vitest';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { nodesById } from '../../web/names.js';

const snap = (ids: string[]): ProjectSnapshot =>
  ({ nodes: ids.map((id) => ({ id, name: id, kind: 'type', parent: null, origin: 'production' })) }) as unknown as ProjectSnapshot;

describe('nodesById', () => {
  it('builds the map once per snapshot (observations, rule text and isolated view share it)', () => {
    const a = snap(['x', 'y']);
    expect(nodesById(a)).toBe(nodesById(a));
    expect([...nodesById(a).keys()]).toEqual(['x', 'y']);
    const b = snap(['z']);
    expect(nodesById(b)).not.toBe(nodesById(a));
    expect([...nodesById(b).keys()]).toEqual(['z']);
  });
});
