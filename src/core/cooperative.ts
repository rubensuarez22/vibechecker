// Corre `Steps` sin bloquear el bucle de eventos más de un tramo corto (spec §5.1: < 50 ms).
import type { Steps } from '../model/steps.js';

/** Tramo máximo de cálculo seguido antes de soltar el bucle de eventos. */
export const SLICE_MS = 5;

/** La corrida quedó vieja (llegó un cambio más nuevo o se cerró la sesión): se descarta. */
export class StaleRun extends Error {
  constructor() {
    super('corrida descartada');
  }
}

const tick = () => new Promise<void>((r) => setImmediate(r));

/**
 * Corre los pasos cediendo el bucle de eventos (setImmediate) cada `SLICE_MS`. Tras cada cesión,
 * si `stale()` dice que sí, cierra el generador y lanza `StaleRun`.
 */
export async function runStepsAsync<T>(g: Steps<T>, stale: () => boolean = () => false): Promise<T> {
  let done = false;
  try {
    let t = performance.now();
    for (;;) {
      const r = g.next();
      if (r.done) {
        done = true;
        return r.value;
      }
      if (performance.now() - t >= SLICE_MS) {
        await tick();
        if (stale()) throw new StaleRun();
        t = performance.now();
      }
    }
  } finally {
    if (!done) g.return(undefined as never); // corre los finally del generador
  }
}
