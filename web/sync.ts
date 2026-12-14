// Sincronía foto + patches (puro, sin DOM). El WebSocket se abre antes de pedir la foto: los patches que
// llegan mientras tanto se encolan y se aplican, en orden, sobre la foto recibida. Reaplicar un patch que la
// foto ya incluye es inocuo: cada entidad acaba con el valor del último patch que la toca, y las listas
// completas (violaciones, ciclos, cambios) vienen del último patch.

export interface PatchSync<S, P> {
  /** Empieza a pedir la foto: desde aquí los patches se encolan. */
  begin(): void;
  /** Llegó un patch: devuelve la foto nueva, o null si quedó en cola. */
  push(p: P): S | null;
  /** Llegó la foto: aplica la cola y devuelve la foto al día. */
  end(snapshot: S): S;
  /** Falló la foto: la cola se conserva para el siguiente intento. */
  fail(): void;
}

export function createPatchSync<S, P>(apply: (s: S, p: P) => S): PatchSync<S, P> {
  let current: S | null = null;
  let syncing = false;
  let queue: P[] = [];
  return {
    begin() {
      syncing = true;
      queue = [];
    },
    push(p) {
      if (syncing || current === null) {
        queue.push(p);
        return null;
      }
      current = apply(current, p);
      return current;
    },
    end(snapshot) {
      let s = snapshot;
      for (const p of queue) s = apply(s, p);
      queue = [];
      syncing = false;
      current = s;
      return s;
    },
    fail() {
      /* sigue encolando: syncing queda en true */
    },
  };
}

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 10_000;
export const RECONNECT_STABLE_MS = 5_000;

/** Siguiente espera de reconexión: se reinicia solo si la conexión aguantó abierta `RECONNECT_STABLE_MS`. */
export function reconnectDelay(prev: number, openForMs: number): number {
  if (openForMs >= RECONNECT_STABLE_MS) return RECONNECT_BASE_MS;
  return Math.min(Math.max(prev, RECONNECT_BASE_MS / 2) * 2, RECONNECT_MAX_MS);
}
