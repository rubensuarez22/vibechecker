// Llamadas al servidor local: mismo origen, con la cookie HttpOnly (credentials por defecto).
import type { ProjectSnapshot } from '../src/core/snapshot.js';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function errorOf(res: Response): Promise<ApiError> {
  let msg = `Error ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') msg = body.error;
  } catch {
    /* sin cuerpo JSON */
  }
  return new ApiError(res.status, msg);
}

export const SNAPSHOT_TIMEOUT_MS = 15_000;

export async function getSnapshot(): Promise<ProjectSnapshot> {
  let res: Response;
  try {
    // una petición colgada falla y se reintenta (web/main.ts)
    res = await fetch('/api/snapshot', {
      headers: { accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new Error(`la foto tardó más de ${SNAPSHOT_TIMEOUT_MS / 1000} s`);
    throw e;
  }
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as ProjectSnapshot;
}

/** POST con `content-type: application/json` (el servidor rechaza cualquier otro). */
export async function post(path: '/api/open' | '/api/layers' | '/api/baseline/reset', body: unknown = {}): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await errorOf(res);
}

export interface SourceExcerpt { file: string; lines: { n: number; text: string }[] }

/** `línea ± context` de un archivo del proyecto (inspector de una observación). */
export async function getSource(file: string, line: number, context = 1): Promise<SourceExcerpt> {
  const q = new URLSearchParams({ file, line: String(line), context: String(context) });
  const res = await fetch(`/api/source?${q}`, { headers: { accept: 'application/json' }, cache: 'no-store', signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS) });
  if (!res.ok) throw await errorOf(res);
  return (await res.json()) as SourceExcerpt;
}
