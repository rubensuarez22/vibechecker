// JSON de la foto, por pasos: el mismo texto que JSON.stringify(snapshot) sin bloquear el bucle de
// eventos (spec §5.1: < 50 ms). Una serialización por foto publicada, compartida entre peticiones.
import { runStepsAsync } from '../core/cooperative.js';
import type { ProjectSnapshot } from '../core/snapshot.js';
import { every, type Steps } from '../model/steps.js';

const CHUNK = 256 * 1024;
const cache = new WeakMap<object, Promise<Buffer[]>>();

/** Trozos UTF-8 de `JSON.stringify(snapshot)`, calculados una sola vez por foto. */
export function snapshotJson(snapshot: ProjectSnapshot): Promise<Buffer[]> {
  let p = cache.get(snapshot);
  if (!p) {
    p = runStepsAsync(jsonSteps(snapshot));
    cache.set(snapshot, p);
    p.catch(() => cache.delete(snapshot));
  }
  return p;
}

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
  && typeof (v as { toJSON?: unknown }).toJSON !== 'function';
/** JSON.stringify omite estas propiedades de un objeto. */
const omitted = (v: unknown): boolean => v === undefined || typeof v === 'function' || typeof v === 'symbol';

function* jsonSteps(root: object): Steps<Buffer[]> {
  const out: Buffer[] = [];
  let parts: string[] = [];
  let size = 0;
  const put = (s: string): void => {
    parts.push(s);
    size += s.length;
    if (size >= CHUNK) {
      out.push(Buffer.from(parts.join(''), 'utf8'));
      parts = [];
      size = 0;
    }
  };
  const due = every(128);
  if (!isPlain(root)) {
    put(JSON.stringify(root));
  } else {
    // primer nivel propiedad por propiedad; arreglos y objetos grandes, elemento por elemento
    put('{');
    let first = true;
    for (const k of Object.keys(root)) {
      const v = root[k];
      if (omitted(v)) continue;
      put(`${first ? '' : ','}${JSON.stringify(k)}:`);
      first = false;
      if (Array.isArray(v)) {
        put('[');
        for (let i = 0; i < v.length; i++) {
          if (due()) yield;
          put(`${i === 0 ? '' : ','}${JSON.stringify(v[i]) ?? 'null'}`);
        }
        put(']');
      } else if (isPlain(v)) {
        put('{');
        let f = true;
        for (const kk of Object.keys(v)) {
          if (due()) yield;
          const vv = v[kk];
          if (omitted(vv)) continue;
          put(`${f ? '' : ','}${JSON.stringify(kk)}:${JSON.stringify(vv)}`);
          f = false;
        }
        put('}');
      } else {
        put(JSON.stringify(v));
      }
    }
    put('}');
  }
  if (parts.length > 0) out.push(Buffer.from(parts.join(''), 'utf8'));
  return out;
}
