import { describe, expect, it } from 'vitest';
import { createPatchSync, reconnectDelay, retryDelay, failureNotice } from '../../web/sync.js';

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

describe('reintento de la foto con el socket abierto (arrastre de la Tarea 12)', () => {
  it('pending() dice si hay una sincronización sin terminar (hay que reintentar)', () => {
    const sync = createPatchSync<string, string>((s, p) => s + p);
    expect(sync.pending()).toBe(false);
    sync.begin();
    expect(sync.pending()).toBe(true);
    sync.fail();
    expect(sync.pending()).toBe(true);
    sync.end('S');
    expect(sync.pending()).toBe(false);
  });

  it('la cola tiene tope: al desbordar se descarta y la foto pedida antes no vale (hay que pedir otra)', () => {
    const sync = createPatchSync<string, string>((s, p) => s + p, { maxQueue: 2 });
    sync.begin();
    sync.push('a');
    sync.push('b');
    expect(sync.push('c')).toBeNull(); // desborda: cola descartada
    expect(sync.end('OLD')).toBeNull(); // la foto en curso puede ser anterior a lo descartado
    expect(sync.pending()).toBe(true);
    sync.begin(); // foto nueva, pedida después del desborde
    sync.push('d');
    expect(sync.end('NEW')).toBe('NEWd');
    expect(sync.pending()).toBe(false);
  });

  it('retryDelay dobla desde 1 s hasta 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it('el aviso dice la verdad: qué falló y cuándo se reintenta', () => {
    expect(failureNotice('Error 500', 4000)).toBe('No se pudo actualizar el mapa: Error 500. Se reintenta en 4 s.');
    // con la petición en curso no se promete una espera
    expect(failureNotice('Error 500', null)).toBe('No se pudo actualizar el mapa: Error 500. Reintentando…');
  });
});
