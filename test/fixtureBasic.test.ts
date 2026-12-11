import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const root = join(__dirname, '..', 'fixtures', 'swift', 'Basic');

const Edge = z.object({
  from: z.string(),
  to: z.string(),
  kind: z.enum(['uses', 'calls', 'creates', 'implements', 'inherits']),
  confidence: z.enum(['confirmed', 'probable', 'ambiguous']),
  candidates: z.array(z.string()).optional(),
});
const Expected = z.object({
  fast: z.array(Edge),
  exact: z.array(Edge),
  origins: z.record(z.string(), z.enum(['production', 'test', 'debug', 'other-target'])),
  layers: z.record(z.string(), z.enum(['presentation', 'domain', 'data'])),
});

const expected = Expected.parse(
  JSON.parse(readFileSync(join(root, 'expected.json'), 'utf8')),
);

const allIds = [
  ...[...expected.fast, ...expected.exact].flatMap((e) => [e.from, e.to, ...(e.candidates ?? [])]),
  ...Object.keys(expected.origins),
];
const fileOf = (id: string) => id.split('#')[0];
const key = (e: { from: string; to: string; kind: string }) => `${e.from}|${e.to}|${e.kind}`;

describe('fixtures/swift/Basic expected.json', () => {
  it('has ids of the form file#qualified', () => {
    for (const id of allIds) expect(id).toMatch(/^[^#]+\.swift#[^#]+$/);
  });

  it('every file mentioned exists in the fixture', () => {
    const files = new Set([...allIds.map(fileOf), ...Object.keys(expected.layers)]);
    for (const f of files) expect(existsSync(join(root, f)), f).toBe(true);
  });

  it('exact has the same (from,to,kind) set as fast and all confirmed', () => {
    expect(expected.exact.map(key).sort()).toEqual(expected.fast.map(key).sort());
    for (const e of expected.exact) expect(e.confidence).toBe('confirmed');
  });

  it('ambiguous edges carry sorted candidates containing their target', () => {
    const amb = expected.fast.filter((e) => e.confidence === 'ambiguous');
    expect(amb.length).toBeGreaterThan(0);
    for (const e of amb) {
      expect(e.candidates).toEqual([...(e.candidates ?? [])].sort());
      expect(e.candidates).toContain(e.to);
    }
  });
});
