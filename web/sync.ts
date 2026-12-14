// Sincronía foto + patches (puro, sin DOM). El WebSocket se abre antes de pedir la foto: los patches que
// llegan mientras tanto se encolan y se aplican, en orden, sobre la foto recibida. Reaplicar un patch que la
// foto ya incluye es inocuo: cada entidad acaba con el valor del último patch que la toca, y las listas
// completas (violaciones, ciclos, cambios) vienen del último patch.

export interface PatchSync<S, P> {
  /** Empieza a pedir la foto: desde aquí los patches se encolan. */
  begin(): void;
  /** Llegó un patch: devuelve la foto nueva, o null si quedó en cola. */
  push(p: P): S | null;
  /**
   * Llegó la foto: aplica la cola y devuelve la foto al día. Null si la cola desbordó mientras tanto:
   * esa foto puede ser anterior a lo descartado, hay que pedir otra (`begin` de nuevo).
   */
  end(snapshot: S): S | null;
  /** Falló la foto: no aplica nada; los patches siguen encolándose hasta que un nuevo intento termine. */
  fail(): void;
  /** Hay una sincronización sin terminar: quien llama debe reintentar. */
  pending(): boolean;
}

export const MAX_QUEUE = 1000;

export function createPatchSync<S, P>(apply: (s: S, p: P) => S, opts: { maxQueue?: number } = {}): PatchSync<S, P> {
  const maxQueue = opts.maxQueue ?? MAX_QUEUE;
  let current: S | null = null;
  let syncing = false;
  let overflowed = false;
  let queue: P[] = [];
  return {
    begin() {
      syncing = true;
      overflowed = false;
      queue = [];
    },
    push(p) {
      if (syncing || current === null) {
        if (queue.length >= maxQueue) {
          // cola acotada: se descarta y se fuerza una foto completa nueva
          queue = [];
          overflowed = true;
        } else queue.push(p);
        return null;
      }
      current = apply(current, p);
      return current;
    },
    end(snapshot) {
      if (overflowed) return null;
      let s = snapshot;
      for (const p of queue) s = apply(s, p);
      queue = [];
      syncing = false;
      current = s;
      return s;
    },
    fail() {
      /* no cambia nada a propósito: syncing sigue en true y los patches siguen encolándose (con tope).
         El próximo begin() descarta la cola (la foto pedida después ya los incluye); un end() sin begin()
         la aplicaría. Quien llama debe reintentar mientras pending() sea true. */
    },
    pending() {
      return syncing;
    },
  };
}

export const RETRY_BASE_MS = 1000;
export const RETRY_MAX_MS = 30_000;

/** Espera antes del intento `attempt` (0, 1, …) de volver a pedir la foto con el socket abierto. */
export function retryDelay(attempt: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
}

/** Aviso al fallar la foto: qué pasó y cuándo se reintenta (`null`: el reintento ya está en curso). */
export function failureNotice(error: string, delayMs: number | null): string {
  const next = delayMs === null ? 'Reintentando…' : `Se reintenta en ${Math.round(delayMs / 1000)} s.`;
  return `No se pudo actualizar el mapa: ${error}. ${next}`;
}

export const RECONNECT_BASE_MS = 500;
export const RECONNECT_MAX_MS = 10_000;
export const RECONNECT_STABLE_MS = 5_000;

/** Siguiente espera de reconexión: se reinicia solo si la conexión aguantó abierta `RECONNECT_STABLE_MS`. */
export function reconnectDelay(prev: number, openForMs: number): number {
  if (openForMs >= RECONNECT_STABLE_MS) return RECONNECT_BASE_MS;
  return Math.min(Math.max(prev, RECONNECT_BASE_MS / 2) * 2, RECONNECT_MAX_MS);
}
