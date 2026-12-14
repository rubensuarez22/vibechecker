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

export async function getSnapshot(): Promise<ProjectSnapshot> {
  const res = await fetch('/api/snapshot', { headers: { accept: 'application/json' }, cache: 'no-store' });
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
