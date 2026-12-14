import { describe, expect, it } from 'vitest';
import { createPatchSync, reconnectDelay } from '../../web/sync.js';

describe('createPatchSync: patches mientras se pide la foto', () => {
  it('encola los patches hasta tener la foto y luego los aplica en orden', () => {
    const applied: string[] = [];
    const sync = createPatchSync<string, string>((snap, p) => {
      applied.push(`${snap}+${p}`);
      return `${snap}${p}`;
    });
    sync.begin();
    expect(sync.push('a')).toBeNull(); // sin foto todavía: en cola
    expect(sync.push('b')).toBeNull();
    expect(sync.end('S')).toBe('Sab');
    expect(applied).toEqual(['S+a', 'Sa+b']);
    expect(sync.push('c')).toBe('Sabc'); // en vivo: se aplica en el momento
  });

  it('una nueva sincronización (reconexión) descarta lo anterior y vuelve a encolar', () => {
    const sync = createPatchSync<string, string>((s, p) => s + p);
    sync.begin();
    sync.push('x');
    sync.end('A');
    sync.begin();
    expect(sync.push('y')).toBeNull();
    expect(sync.end('B')).toBe('By');
  });

  it('si falla la foto, los patches siguen en cola hasta el siguiente intento', () => {
    const sync = createPatchSync<string, string>((s, p) => s + p);
    sync.begin();
    sync.push('a');
    sync.fail();
    expect(sync.push('b')).toBeNull();
    expect(sync.end('S')).toBe('Sab');
  });
});

describe('reconnectDelay', () => {
  it('dobla hasta 10 s y solo se reinicia si la conexión duró al menos 5 s', () => {
    expect(reconnectDelay(500, 0)).toBe(1000);
    expect(reconnectDelay(8000, 1000)).toBe(10_000);
    expect(reconnectDelay(10_000, 4999)).toBe(10_000);
    expect(reconnectDelay(10_000, 5000)).toBe(500);
  });
});
