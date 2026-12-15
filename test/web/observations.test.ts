import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { observations } from '../../web/observations.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));
const CVM_FILE = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
let session: ProjectSession;
let snap: ProjectSnapshot;
beforeAll(async () => {
  session = await ProjectSession.open(BASIC, { watch: false, exact: false });
  snap = session.snapshot();
});
afterAll(async () => { await session.close(); });

describe('observations', () => {
  it('groups violations by pair of types, most references first, then cycles', () => {
    const obs = observations(snap, new Set(['production']));
    expect(obs.map((o) => o.title)).toEqual([
      'CheckoutViewModel usa Cache',
      'CheckoutViewModel.backdoor crea OrderRepository',
      'Cache ↻ Store',
    ]);
    expect(obs.map((o) => o.kind)).toEqual(['layer', 'layer', 'cycle']);
  });

  it('describes a single-reference violation with file, line, layers and confidence', () => {
    const o = observations(snap, new Set(['production']))[1]!;
    expect(o).toMatchObject({
      kind: 'layer', fromName: 'CheckoutViewModel.backdoor', verb: 'crea', toName: 'OrderRepository',
      fromLayer: 'Presentation', toLayer: 'Data', confidence: 'probable',
      refs: [{ file: CVM_FILE, line: 3 }],
    });
    expect(o.subtitle).toBe('Rompe capas: Presentation usa Data');
  });

  it('a grouped violation takes the worst confidence and keeps every reference', () => {
    const o = observations(snap, new Set(['production']))[0]!;
    expect(o.confidence).toBe('ambiguous');
    expect(o.refs.map((r) => r.line)).toEqual([4, 15]);
    expect(o.candidates).toEqual(['Cache.load()', 'Store.load()']);
  });

  it('respects origin filters: nothing from tests or debug unless shown', () => {
    const all = observations(snap, new Set(['production', 'test', 'debug', 'other-target']));
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(observations(snap, new Set(['production'])).every((o) => o.refs.every((r) => !r.file.startsWith('Tests/')))).toBe(true);
  });

  it('drops an observation whose source is filtered out', () => {
    const onlyTests = observations(snap, new Set(['test']));
    expect(onlyTests.some((o) => o.fromName.startsWith('CheckoutViewModel'))).toBe(false);
  });

  it('is empty when the snapshot has no violations nor cycles', () => {
    expect(observations({ ...snap, violations: [], cycles: [] }, new Set(['production']))).toEqual([]);
  });
});
