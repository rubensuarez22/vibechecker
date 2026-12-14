// Ayudantes puros del benchmark (spec §5.1): mediana, decisión de la compuerta y medidor de bloqueo.

/** Metas de §5.1 en ms. No se relajan sin preguntar. */
export const LIMITS = { open: 5000, patch: 1000, block: 50, serve: 50 } as const;

export function median(xs: readonly number[]): number {
  if (xs.length === 0) throw new Error('median: muestra vacía');
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Metas incumplidas. `block: null` = no aplica (sin macOS o sin swift): no falla.
 * `block: 'unmeasurable'` = en macOS con swift no se pudo medir (ayudante, build o índice): falla.
 */
export function gateFailures(r: { open: number; patch: number; block: number | null | 'unmeasurable'; serve: number }): string[] {
  const out: string[] = [];
  const ms = (v: number) => `${Math.round(v)} ms`;
  if (r.open > LIMITS.open) out.push(`open ${ms(r.open)} > ${ms(LIMITS.open)}`);
  if (r.patch > LIMITS.patch) out.push(`patch ${ms(r.patch)} > ${ms(LIMITS.patch)}`);
  if (r.block === 'unmeasurable') out.push('exact-merge-max-block could not be measured on macOS with swift');
  else if (r.block !== null && r.block > LIMITS.block) out.push(`exact-merge-max-block ${ms(r.block)} > ${ms(LIMITS.block)}`);
  if (r.serve > LIMITS.serve) out.push(`snapshot-serve-max-block ${ms(r.serve)} > ${ms(LIMITS.serve)}`);
  return out;
}

/**
 * Registra el mayor retraso de un temporizador periódico de `periodMs`.
 * `tick(now)` se llama en cada disparo; el retraso es lo que llegó tarde respecto al disparo anterior.
 */
export function recordMaxDelay(periodMs: number, start: number | (() => number)) {
  let last = typeof start === 'number' ? start : start();
  let worst = 0;
  return {
    tick(now: number): void {
      worst = Math.max(worst, now - last - periodMs);
      last = now;
    },
    max: (): number => worst,
    reset(now: number): void {
      last = now;
      worst = 0;
    },
  };
}
