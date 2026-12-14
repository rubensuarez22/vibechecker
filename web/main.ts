// Entrada de la web: quita la llave de la URL, pide la foto, abre el WebSocket y aplica los patches.
import './stripKey.js'; // primero: history.replaceState sin `key`
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './styles.css';
import { applyPatch, type ProjectSnapshot, type SnapshotPatch } from '../src/core/snapshot.js';
import type { NodeId } from '../src/model/graph.js';
import { ApiError, getSnapshot } from './api.js';
import { createCanvas, type Canvas } from './canvas.js';

type ServerMessage =
  | { type: 'patch'; patch: SnapshotPatch }
  | { type: 'branch-changed'; from: string | null; to: string | null };

/** Eventos del DOM para la barra superior y el inspector (Tarea 13). */
export interface VcEvents {
  'vc:snapshot': CustomEvent<{ snapshot: ProjectSnapshot }>;
  'vc:branch-changed': CustomEvent<{ from: string | null; to: string | null }>;
  'vc:connection': CustomEvent<{ state: 'open' | 'closed' }>;
}

const emit = <K extends keyof VcEvents>(type: K, detail: VcEvents[K]['detail']): void => {
  window.dispatchEvent(new CustomEvent(type, { detail }));
};

/** Ids que cambiaron en un patch (para reiniciar el pulso de «modificado»). */
function changedIds(prev: ProjectSnapshot, p: SnapshotPatch): Set<NodeId> {
  const ids = new Set<NodeId>();
  for (const n of p.upsertNodes) ids.add(n.id);
  for (const id of p.removeNodes) ids.add(id);
  for (const id of Object.keys(p.metrics)) ids.add(id);
  const keys = new Set([...Object.keys(prev.sessionChanges), ...Object.keys(p.sessionChanges)]);
  for (const id of keys) if (prev.sessionChanges[id] !== p.sessionChanges[id]) ids.add(id);
  for (const e of p.upsertEdges) ids.add(e.from);
  return ids;
}

function showMessage(text: string): void {
  const host = document.getElementById('vc-canvas')!;
  const p = document.createElement('p');
  p.className = 'vc-message';
  p.setAttribute('role', 'alert');
  p.textContent = text;
  host.replaceChildren(p);
}

async function fontsReady(): Promise<void> {
  // Cytoscape dibuja en canvas: las fuentes deben estar cargadas antes de medir; nunca esperamos más de 1,5 s
  await Promise.race([document.fonts.ready, new Promise((ok) => setTimeout(ok, 1500))]);
}

async function start(): Promise<void> {
  let snapshot: ProjectSnapshot;
  try {
    [snapshot] = await Promise.all([getSnapshot(), fontsReady()]);
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) {
      showMessage('Sin acceso: abre la dirección que mostró vibechecker al arrancar (incluye la llave).');
    } else showMessage(`No se pudo cargar el mapa: ${e instanceof Error ? e.message : String(e)}`);
    return;
  }

  const canvas: Canvas = createCanvas(document.getElementById('vc-canvas')!, snapshot);
  (window as unknown as { vibechecker?: { canvas: Canvas; snapshot: () => ProjectSnapshot } }).vibechecker = {
    canvas,
    snapshot: () => snapshot,
  };
  emit('vc:snapshot', { snapshot });

  let delay = 500;
  let refetching = false;
  let pending: SnapshotPatch[] = [];

  const applyOne = (p: SnapshotPatch): void => {
    const prev = snapshot;
    snapshot = applyPatch(prev, p);
    canvas.update(snapshot, changedIds(prev, p));
    emit('vc:snapshot', { snapshot });
  };

  const connect = (reconnect: boolean): void => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.addEventListener('open', () => {
      delay = 500;
      emit('vc:connection', { state: 'open' });
      if (!reconnect) return;
      // pudimos perder patches: foto completa; los que lleguen mientras tanto se aplican después
      refetching = true;
      pending = [];
      getSnapshot()
        .then((s) => {
          const prev = snapshot;
          snapshot = s;
          const changed = new Set<NodeId>();
          for (const [id, c] of Object.entries(s.sessionChanges)) if (prev.sessionChanges[id] !== c) changed.add(id);
          canvas.update(snapshot, changed);
          emit('vc:snapshot', { snapshot });
        })
        .catch(() => { /* el siguiente patch o reconexión lo arregla */ })
        .finally(() => {
          refetching = false;
          const queued = pending;
          pending = [];
          for (const p of queued) applyOne(p);
        });
    });
    ws.addEventListener('message', (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'patch') {
        if (refetching) pending.push(msg.patch);
        else applyOne(msg.patch);
      } else if (msg.type === 'branch-changed') {
        emit('vc:branch-changed', { from: msg.from, to: msg.to });
      }
    });
    ws.addEventListener('close', () => {
      emit('vc:connection', { state: 'closed' });
      const wait = delay + Math.random() * 250;
      delay = Math.min(delay * 2, 10_000);
      setTimeout(() => connect(true), wait);
    });
  };
  connect(false);
}

void start();
