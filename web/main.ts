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
import { ApiError, getSnapshot, post } from './api.js';
import { createPatchSync, failureNotice, reconnectDelay, retryDelay, RECONNECT_BASE_MS } from './sync.js';
import { createCanvas, type Canvas, type Selection } from './canvas.js';
import { createTopbar } from './topbar.js';
import { createInspector } from './inspector.js';
import { createObservationsPanel } from './observationsPanel.js';
import { observations, type Observation } from './observations.js';
import { focusNote, isolatedScene, isolatedView } from './focus.js';
import { breadcrumb, openLevel } from './view.js';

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

/** Aviso que no tapa el mapa (p. ej. falló la foto al reconectar); null lo quita. */
function showNotice(text: string | null): void {
  const main = document.getElementById('vc-main')!;
  let el = document.getElementById('vc-notice');
  if (text === null) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('p');
    el.id = 'vc-notice';
    el.className = 'vc-notice';
    el.setAttribute('role', 'alert');
    main.prepend(el);
  }
  el.textContent = text;
}

async function fontsReady(): Promise<void> {
  // Las etiquetas se miden con las fuentes cargadas; nunca esperamos más de 1,5 s
  await Promise.race([document.fonts.ready, new Promise((ok) => setTimeout(ok, 1500))]);
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function start(): void {
  let canvas: Canvas | null = null;
  let snapshot: ProjectSnapshot | null = null;
  // Observaciones (estilo-elegido §12): la lista, la elegida y la última selección del mapa completo
  let obs: Observation[] = [];
  let selectedObs: string | null = null;
  let lastScene = '';
  let lastSel: Selection = null;
  // barra e inspector se montan antes que el lienzo, para que mida su tamaño final
  const topbar = createTopbar(document.getElementById('vc-topbar')!, {
    choose(id) {
      if (!canvas || !snapshot) return;
      const ancestors = breadcrumb(snapshot, id).slice(0, -1).map((c) => c.id);
      canvas.expandAndSelect(ancestors, id);
      document.getElementById('vc-canvas')?.focus({ preventScroll: true });
    },
    setOrigins(origins) {
      quietPanel(() => canvas?.setOrigins(origins));
      refreshObservations();
    },
  });
  const inspector = createInspector(document.getElementById('vc-inspector')!);

  /** Abre el editor en una referencia: en su archivo y su línea. */
  const openRef = (o: Observation, i: number): Promise<void> => {
    const s = snapshot;
    const r = o.refs[i];
    if (!s || !r) return Promise.reject(new Error('La referencia ya no existe'));
    const from = r.edgeId ? s.edges.find((e) => e.id === r.edgeId)?.from : undefined;
    const node = [from, o.fromId].map((id) => s.nodes.find((n) => n.id === id)).find((n) => n?.file === r.file)
      ?? s.nodes.find((n) => n.file === r.file && n.kind !== 'group');
    if (!node) return Promise.reject(new Error(`No se encontró ${r.file} en el proyecto`));
    return post('/api/open', { nodeId: node.id, line: r.line }).then(() => undefined);
  };
  /** Nivel abierto más profundo (cabecera del panel), o el nombre del proyecto. */
  const levelName = (): string => {
    const s = snapshot!;
    const level = openLevel(s, canvas?.getViewState().expanded ?? []);
    if (level.length > 0) return level[level.length - 1]!.label;
    const root = s.root.replace(/\/+$/, '');
    return root.slice(root.lastIndexOf('/') + 1) || root;
  };
  const panel = createObservationsPanel(document.getElementById('vc-observations')!, {
    select: (id) => chooseObservation(id),
    open: (o, i) => {
      openRef(o, i).catch((e: unknown) => showNotice(`No se pudo abrir el editor: ${errorText(e)}`));
    },
  });
  /**
   * Mientras se aplica una foto o un filtro, el render del lienzo no repinta el panel: lo hace una
   * sola vez `refreshObservations`, ya con la lista nueva.
   */
  let panelQuiet = false;
  const quietPanel = (fn: () => void): void => {
    panelQuiet = true;
    try {
      fn();
    } finally {
      panelQuiet = false;
    }
  };
  const updatePanel = (): void => {
    if (snapshot) panel.update(snapshot, obs, selectedObs, levelName());
  };
  /** Vista aislada e inspector de la observación elegida (solo se redibuja si su escena cambió). */
  const showSelected = (fresh: boolean): void => {
    const s = snapshot;
    const i = obs.findIndex((o) => o.id === selectedObs);
    const o = obs[i];
    if (!s || !canvas || !o) return;
    const scene = isolatedScene(s, o, isolatedView(s, o, topbar.origins()), i + 1, obs.length);
    const key = JSON.stringify(scene);
    if (fresh || key !== lastScene || !canvas.isIsolated()) {
      canvas.showIsolated(scene);
      lastScene = key;
    }
    inspector.showObservation(o, i + 1, obs.length, {
      open: openRef,
      next: () => chooseObservation(obs[(i + 1) % obs.length]!.id),
    });
  };
  const leaveObservation = (): void => {
    selectedObs = null;
    lastScene = '';
    inspector.setSelection(lastSel);
  };
  const chooseObservation = (id: string | null): void => {
    if (id === null) {
      if (selectedObs === null) return;
      leaveObservation();
      canvas?.showFull();
    } else {
      selectedObs = id;
      showSelected(true);
    }
    updatePanel();
  };
  const refreshObservations = (): void => {
    if (!snapshot) return;
    obs = observations(snapshot, topbar.origins());
    // la nota del enfoque se calculó en el render con la lista anterior: se recalcula con la nueva
    canvas?.setNoteProvider((groups) => focusNote(obs, groups));
    if (selectedObs !== null && !obs.some((o) => o.id === selectedObs)) {
      leaveObservation();
      canvas?.showFull();
    }
    if (selectedObs !== null) showSelected(false);
    updatePanel();
  };
  window.addEventListener('vc:branch-changed', (ev) => {
    const { from, to } = (ev as VcEvents['vc:branch-changed']).detail;
    topbar.showBranch(from, to);
  });
  window.addEventListener('vc:connection', (ev) => {
    topbar.setConnected((ev as VcEvents['vc:connection']).detail.state === 'open');
  });
  // el WebSocket se abre antes de pedir la foto: lo que llegue mientras tanto se encola (web/sync.ts)
  const sync = createPatchSync<ProjectSnapshot, SnapshotPatch>((s, p) => applyPatch(s, p));
  let fetching: Promise<void> | null = null;
  let generation = 0;

  const show = (next: ProjectSnapshot, changed: Set<NodeId>): void => {
    snapshot = next;
    if (canvas === null) {
      const host = document.getElementById('vc-canvas')!;
      host.replaceChildren(); // quita un mensaje de error anterior
      canvas = createCanvas(host, next);
      canvas.setOrigins(topbar.origins());
      canvas.onRender((g) => {
        topbar.setGraph(g);
        inspector.setGraph(g);
        if (!panelQuiet) updatePanel();
      });
      canvas.onSelect((sel) => {
        lastSel = sel;
        topbar.setSelected(sel?.kind === 'node' ? sel.node.id : null);
        if (selectedObs === null) inspector.setSelection(sel);
      });
      canvas.onExitIsolated(() => {
        leaveObservation();
        updatePanel();
      });
      canvas.setNoteProvider((groups) => focusNote(obs, groups));
      (window as unknown as { vibechecker?: { canvas: Canvas; snapshot: () => ProjectSnapshot | null } }).vibechecker = {
        canvas,
        snapshot: () => snapshot,
      };
    } else quietPanel(() => canvas!.update(next, changed));
    topbar.setSnapshot(next);
    inspector.setSnapshot(next);
    refreshObservations();
    emit('vc:snapshot', { snapshot: next });
  };

  // Reintento de la foto mientras el socket sigue abierto (si no, la cola crecería para siempre).
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  /** Último fallo de la foto (null: al día). Mientras haya uno, el mapa está «en pausa». */
  let lastFailure: string | null = null;
  const scheduleRetry = (): number => {
    const ms = retryDelay(retryAttempt++);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (sync.pending()) void resync();
    }, ms);
    return ms;
  };

  /** Pide la foto completa y aplica encima los patches encolados. */
  const resync = (): Promise<void> => {
    const gen = ++generation;
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
    // el aviso no promete una espera mientras la petición está en curso
    if (lastFailure !== null && canvas !== null) showNotice(failureNotice(lastFailure, null));
    sync.begin();
    fetching = Promise.all([getSnapshot(), canvas === null ? fontsReady() : Promise.resolve()])
      .then(([s]) => {
        if (gen !== generation) return; // una sincronización más nueva la reemplaza
        const prev = snapshot;
        const next = sync.end(s);
        if (next === null) {
          // la cola desbordó durante la descarga: esta foto puede ser vieja, se pide otra
          void resync();
          return;
        }
        retryAttempt = 0;
        lastFailure = null;
        topbar.setPaused(false);
        const changed = new Set<NodeId>();
        if (prev) {
          const keys = new Set([...Object.keys(prev.sessionChanges), ...Object.keys(next.sessionChanges)]);
          for (const id of keys) if (prev.sessionChanges[id] !== next.sessionChanges[id]) changed.add(id);
        }
        showNotice(null);
        show(next, changed);
      })
      .catch((e: unknown) => {
        if (gen !== generation) return;
        sync.fail();
        lastFailure = errorText(e);
        topbar.setPaused(true);
        if (canvas === null) {
          if (e instanceof ApiError && e.status === 403) {
            showMessage('Sin acceso: abre la dirección que mostró vibechecker al arrancar (incluye la llave).');
          } else showMessage(`No se pudo cargar el mapa: ${errorText(e)}. Se reintenta en ${Math.round(scheduleRetry() / 1000)} s.`);
        } else showNotice(failureNotice(errorText(e), scheduleRetry()));
      })
      .finally(() => {
        if (gen === generation) fetching = null;
      });
    return fetching;
  };

  let delay = RECONNECT_BASE_MS / 2;
  const connect = (): void => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    let openedAt: number | null = null;
    ws.addEventListener('open', () => {
      openedAt = Date.now();
      emit('vc:connection', { state: 'open' });
      // primera apertura o reconexión: foto completa (pudimos perder patches) + cola
      void resync();
    });
    ws.addEventListener('message', (ev) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'patch') {
        const prev = snapshot;
        const next = sync.push(msg.patch);
        if (next !== null && prev !== null) show(next, changedIds(prev, msg.patch));
      } else if (msg.type === 'branch-changed') {
        emit('vc:branch-changed', { from: msg.from, to: msg.to });
      }
    });
    ws.addEventListener('close', () => {
      emit('vc:connection', { state: 'closed' });
      delay = reconnectDelay(delay, openedAt === null ? 0 : Date.now() - openedAt);
      setTimeout(connect, delay + Math.random() * 250);
    });
  };
  connect();
  // si el WebSocket tarda (o no hay llave), se muestra igual lo que se pueda
  setTimeout(() => {
    if (snapshot === null && fetching === null) void resync();
  }, 2000);
}

start();
