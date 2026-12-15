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

import { certaintyText, ruleText } from '../../web/observations.js';

describe('certaintyText', () => {
  it('never says Xcode checks layers', () => {
    for (const c of ['confirmed', 'probable', 'ambiguous'] as const) {
      const t = certaintyText(c, ['Cache.load()', 'Store.load()']);
      for (const text of [t.long, t.short]) {
        expect(text).not.toMatch(/Xcode (revisa|detecta|comprueba)/);
        expect(text).not.toMatch(/compila.*para confirmar(la|las)?\b(?! la referencia)/);
      }
    }
  });
  it('explains each confidence', () => {
    expect(certaintyText('confirmed').word).toBe('confirmada');
    expect(certaintyText('confirmed').long).toBe('Confirmada con el índice de Xcode.');
    expect(certaintyText('probable').long).toBe(
      'Se resolvió por nombre: coincide con un solo tipo del proyecto. El índice que Xcode genera al compilar confirmaría la referencia. La regla de capas siempre la revisa VibeChecker.');
    expect(certaintyText('ambiguous', ['Cache.load()', 'Store.load()']).long).toBe(
      'El nombre coincide con 2 tipos: Cache.load() y Store.load(). El índice de Xcode diría cuál es.');
    expect(certaintyText('probable').short).toBe(
      'Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada.');
  });
});

describe('ruleText', () => {
  it('names the guessed folders once', () => {
    const o = observations(snap, new Set(['production']))[1]!;
    expect(ruleText(snap, o)).toBe('Presentation no puede depender de Data. Capas adivinadas por carpeta: Sources/Basic/Presentation y Sources/Basic/Data.');
  });
  it('says the layers come from the config when they are confirmed', () => {
    const conf = { ...snap, config: { ...snap.config, layers: snap.config.layers.map((l) => ({ ...l, confirmed: true })) } };
    const o = observations(conf, new Set(['production']))[1]!;
    expect(ruleText(conf, o)).toBe('Presentation no puede depender de Data. Capas definidas en .vibechecker.json.');
  });
  it('a cycle explains why it matters', () => {
    const o = observations(snap, new Set(['production']))[2]!;
    expect(ruleText(snap, o)).toBe('Estos tipos se usan entre sí; ninguno se puede probar ni cambiar por separado.');
  });
});
