// Cálculo por pasos: un generador cede (`yield`) cada tanto para que quien lo corre pueda soltar
// el bucle de eventos. Sin dependencias de Node (lo usa también la web a través de snapshot.ts).

/** Generador que cede sin valor y devuelve `T` al terminar. */
export type Steps<T> = Generator<void, T, void>;

/** Corre los pasos de una vez (síncrono). */
export function runSteps<T>(g: Steps<T>): T {
  for (;;) {
    const r = g.next();
    if (r.done) return r.value;
  }
}

/** Contador para ceder cada `every` elementos: `if (due()) yield;`. */
export function every(n: number): () => boolean {
  let i = 0;
  return () => ++i % n === 0;
}
