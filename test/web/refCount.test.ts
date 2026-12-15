import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { findHelper } from '../../src/lang/swift/exactIndex.js';
import { observations } from '../../web/observations.js';

// Ronda real-app 1 (R4): «N referencias» tiene que contar cada uso del tipo, no cada miembro que lo usa,
// igual con la capa rápida que con la exacta.
const run = promisify(execFile);
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const ROOT = resolve(REPO, 'fixtures/swift/RefCount');
const CHECKOUT = 'Sources/RefCount/Presentation/CheckoutViewModel.swift';
const CART = 'Sources/RefCount/Presentation/CartViewModel.swift';
const SOURCES = [CHECKOUT, CART, 'Sources/RefCount/Data/OrderRepository.swift'];
const mac = process.platform === 'darwin';

const refsOf = (snap: ProjectSnapshot, from: string) => {
  const o = observations(snap, new Set(['production'])).find((x) => x.fromName.startsWith(from))!;
  expect(o.toName.startsWith('OrderRepository')).toBe(true);
  return o.refs.map((r) => `${r.file}:${r.line}`);
};
const at = (file: string, lines: number[]) => lines.map((l) => `${file}:${l}`);

function checks(label: string, snapshot: () => ProjectSnapshot): void {
  it(`${label}: 7 usos en un archivo son «7 referencias» (dos en la misma línea cuentan dos)`, () => {
    expect(refsOf(snapshot(), 'CheckoutViewModel')).toEqual(at(CHECKOUT, [3, 5, 10, 14, 16, 18, 18]));
  });
  it(`${label}: miembros estáticos (\`T.make()\`, \`T.shared.fetch()\`) cuentan una vez cada uno`, () => {
    expect(refsOf(snapshot(), 'CartViewModel')).toEqual(at(CART, [4, 4, 6]));
  });
}

describe('cuenta de referencias de una observación', () => {
  describe('capa rápida', () => {
    let session: ProjectSession;
    let snap: ProjectSnapshot;
    beforeAll(async () => {
      session = await ProjectSession.open(ROOT, { watch: false, exact: false });
      snap = session.snapshot();
    });
    afterAll(async () => { await session.close(); });
    checks('rápida', () => snap);
  });

  describe.skipIf(!mac)('capa exacta (índice real)', () => {
    let session: ProjectSession;
    let snap: ProjectSnapshot;
    beforeAll(async () => {
      if (!(await findHelper())) await run('swift', ['build', '-c', 'release'], { cwd: join(REPO, 'swift-helper'), maxBuffer: 1 << 26 });
      const units = join(ROOT, '.build/out/v5/units');
      const built = existsSync(units) ? statSync(units).mtimeMs : 0;
      if (SOURCES.some((f) => statSync(join(ROOT, f)).mtimeMs > built)) {
        await run('swift', ['build'], { cwd: ROOT, maxBuffer: 1 << 26 });
      }
      session = await ProjectSession.open(ROOT, { watch: false, exact: true });
      await session.refreshExact();
      snap = session.snapshot();
      expect(snap.exact).toMatchObject({ available: true, staleFiles: 0 });
    }, 900_000);
    afterAll(async () => { await session?.close(); });
    checks('exacta', () => snap);
  });
});
