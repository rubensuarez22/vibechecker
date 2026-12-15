import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { observations } from '../../web/observations.js';

// Ronda real-app 1 (R4): «N referencias» tiene que contar cada uso del tipo, no cada miembro que lo usa.
const ROOT = fileURLToPath(new URL('../../fixtures/swift/RefCount/', import.meta.url));
const FILE = 'Sources/RefCount/Presentation/CheckoutViewModel.swift';
let session: ProjectSession;
let snap: ProjectSnapshot;
beforeAll(async () => {
  session = await ProjectSession.open(ROOT, { watch: false, exact: false });
  snap = session.snapshot();
});
afterAll(async () => { await session.close(); });

describe('cuenta de referencias de una observación', () => {
  it('7 usos de un tipo en un archivo: «7 referencias», una por uso (dos en la misma línea cuentan dos)', () => {
    const o = observations(snap, new Set(['production'])).find((x) => x.title.startsWith('CheckoutViewModel'))!;
    expect(o.toName).toBe('OrderRepository');
    expect(o.refs.map((r) => `${r.file}:${r.line}`)).toEqual([3, 5, 10, 14, 16, 18, 18].map((l) => `${FILE}:${l}`));
  });
});
