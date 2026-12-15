// Barra superior (doc de estilo §8): Estructura | Flujo, ruta, buscador, % confirmado, en vivo,
// filtros de origen, aviso de capa exacta, línea base y banner de cambio de rama. La lógica es pura
// (view.ts, topbarModel.ts); aquí solo DOM.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { NodeId, Origin } from '../src/model/graph.js';
import { post } from './api.js';
import { h, isTyping, preserveFocus } from './dom.js';
import { breadcrumb, search, type ViewEdge, type ViewNode } from './view.js';
import { branchText, liveStatus, topbarModel } from './topbarModel.js';

export interface TopbarActions {
  /** Abre los ancestros y selecciona. */
  choose(id: NodeId): void;
  setOrigins(origins: Set<Origin>): void;
}

export interface Topbar {
  setSnapshot(s: ProjectSnapshot): void;
  setGraph(g: { nodes: ViewNode[]; edges: ViewEdge[] }): void;
  setSelected(id: NodeId | null): void;
  setConnected(open: boolean): void;
  /** La última foto falló: el mapa no está al día aunque el socket siga abierto. */
  setPaused(paused: boolean): void;
  showBranch(from: string | null, to: string | null): void;
  /** Orígenes marcados (siempre incluye producción). */
  origins(): Set<Origin>;
}

const ORIGIN_BOXES: [Origin, string][] = [['test', 'pruebas'], ['debug', 'debug'], ['other-target', 'otros targets']];

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createTopbar(host: HTMLElement, actions: TopbarActions): Topbar {
  let snapshot: ProjectSnapshot | null = null;
  let graph: { nodes: ViewNode[]; edges: ViewEdge[] } = { nodes: [], edges: [] };
  let selected: NodeId | null = null;
  let connected = false;
  let paused = false;

  // --- fila 1 ---------------------------------------------------------------------------------
  const brand = h('span', { class: 'vc-brand' }, 'VIBECHECKER');
  const tabs = h('div', { class: 'vc-segmented', role: 'tablist', 'aria-label': 'Vista' },
    h('button', { type: 'button', role: 'tab', 'aria-selected': 'true', class: 'active', id: 'vc-tab-structure' }, 'Estructura'),
    h('button', {
      type: 'button', role: 'tab', 'aria-selected': 'false', disabled: true,
      title: 'Flujo llega en la etapa 3', 'aria-description': 'Flujo llega en la etapa 3',
    }, 'Flujo · etapa 3'),
  );
  const crumbs = h('ol', { class: 'vc-crumbs' });
  const nav = h('nav', { class: 'vc-path', 'aria-label': 'Ruta' }, crumbs);

  const input = h('input', {
    type: 'search', id: 'vc-search', class: 'vc-search-input', placeholder: 'Buscar tipo, función, archivo…',
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'vc-search-results',
    'aria-label': 'Buscar', 'aria-keyshortcuts': '/', autocomplete: 'off', spellcheck: 'false',
  });
  const results = h('ul', { id: 'vc-search-results', class: 'vc-results', role: 'listbox', 'aria-label': 'Resultados', hidden: true });
  const searchBox = h('div', { class: 'vc-search' }, input, h('kbd', { 'aria-hidden': 'true' }, '/'), results);

  const pctText = h('span', { class: 'vc-pct-text' });
  const pctFill = h('span', { class: 'vc-pct-fill' });
  const pct = h('div', { class: 'vc-pct' }, pctText, h('span', { class: 'vc-pct-track', 'aria-hidden': 'true' }, pctFill));
  const liveGlyph = h('span', { class: 'glyph', 'aria-hidden': 'true' });
  const liveLabel = h('span');
  const live = h('div', { class: 'vc-live', role: 'status' }, liveGlyph, ' ', liveLabel);

  const row1 = h('div', { class: 'vc-row1' }, brand, tabs, nav, h('div', { class: 'vc-flex' }), searchBox, pct, live);

  // --- fila 2 ---------------------------------------------------------------------------------
  const boxes = ORIGIN_BOXES.map(([origin, label]) => {
    const cb = h('input', { type: 'checkbox', value: origin });
    cb.addEventListener('change', () => actions.setOrigins(currentOrigins()));
    return { origin, cb, el: h('label', { class: 'vc-check' }, cb, label) };
  });
  const currentOrigins = (): Set<Origin> => new Set<Origin>(['production', ...boxes.filter((b) => b.cb.checked).map((b) => b.origin)]);
  const filters = h('div', { class: 'vc-filters', role: 'group', 'aria-label': 'Mostrar también' },
    h('span', { class: 'vc-muted' }, 'Mostrar también'), ...boxes.map((b) => b.el));
  const exactGlyph = h('span', { class: 'glyph', 'aria-hidden': 'true' });
  const exactLabel = h('span');
  const exact = h('p', { class: 'vc-exact', hidden: true }, exactGlyph, exactLabel);
  const outside = h('p', { class: 'vc-exact vc-muted', hidden: true });
  const resetStatus = h('span', { class: 'vc-muted vc-action-status', role: 'status' });
  const resetBtn = h('button', { type: 'button', class: 'vc-btn' }, 'Reiniciar línea base');
  const row2 = h('div', { class: 'vc-row2' }, filters, exact, outside, h('div', { class: 'vc-flex' }), resetStatus, resetBtn);

  // --- banner de rama -------------------------------------------------------------------------
  const bannerText = h('p', { class: 'vc-banner-text' });
  const bannerReset = h('button', { type: 'button', class: 'vc-btn primary' }, 'Reiniciar línea base');
  const bannerKeep = h('button', { type: 'button', class: 'vc-btn' }, 'Mantener comparación');
  const bannerStatus = h('span', { class: 'vc-action-status', role: 'status' });
  const banner = h('div', { class: 'vc-banner', role: 'region', 'aria-label': 'Cambio de rama', hidden: true },
    bannerText, bannerStatus, bannerReset, bannerKeep);

  host.replaceChildren(row1, row2, banner);

  // --- ruta -----------------------------------------------------------------------------------
  const renderCrumbs = (): void => {
    preserveFocus(crumbs, () => {
      const path = snapshot ? breadcrumb(snapshot, selected) : [];
      crumbs.replaceChildren(...path.map((c, i) => {
        const last = i === path.length - 1;
        const b = h('button', { type: 'button', class: last ? 'crumb current' : 'crumb', 'data-key': `crumb:${c.id}`, 'aria-current': last ? 'location' : undefined }, c.label);
        b.addEventListener('click', () => actions.choose(c.id));
        return h('li', {}, b);
      }));
    });
  };

  // --- buscador -------------------------------------------------------------------------------
  let hits: NodeId[] = [];
  let active = -1;
  const closeResults = (): void => {
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };
  const markActive = (): void => {
    [...results.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', `vc-hit-${active}`);
      results.children[active]?.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  };
  const runSearch = (): void => {
    if (!snapshot) return;
    hits = search(snapshot, input.value, currentOrigins());
    if (input.value.trim() === '') return closeResults();
    const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
    results.replaceChildren(...(hits.length === 0
      ? [h('li', { class: 'vc-muted empty', role: 'option', 'aria-disabled': 'true' }, 'Sin resultados')]
      : hits.map((id, i) => {
        const n = byId.get(id)!;
        const where = breadcrumb(snapshot!, id).slice(0, -1).map((c) => c.label).join(' › ');
        const li = h('li', { id: `vc-hit-${i}`, role: 'option', 'aria-selected': 'false' },
          h('span', { class: 'mono' }, n.name), ' ', h('span', { class: 'vc-muted small' }, where));
        li.addEventListener('mousedown', (ev) => ev.preventDefault()); // no robar el foco al campo
        li.addEventListener('click', () => pick(i));
        return li;
      })));
    active = hits.length > 0 ? 0 : -1;
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    markActive();
  };
  const pick = (i: number): void => {
    const id = hits[i];
    if (id === undefined) return;
    closeResults();
    actions.choose(id);
  };
  input.addEventListener('input', runSearch);
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (results.hidden) runSearch();
      if (hits.length === 0) return;
      ev.preventDefault();
      active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      markActive();
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      if (results.hidden) runSearch();
      pick(active < 0 ? 0 : active);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (!results.hidden) closeResults();
      else if (input.value !== '') input.value = '';
      else input.blur();
    }
  });
  input.addEventListener('blur', () => closeResults());
  // `/` enfoca el buscador (salvo si ya se está escribiendo)
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey || isTyping(ev.target)) return;
    ev.preventDefault();
    input.focus();
    input.select();
  });

  // --- acciones -------------------------------------------------------------------------------
  const resetBaseline = async (btn: HTMLButtonElement, status: HTMLElement): Promise<boolean> => {
    // aria-disabled y no `disabled`: un botón desactivado con foco lo manda a <body>
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    btn.setAttribute('aria-disabled', 'true');
    status.textContent = '';
    try {
      await post('/api/baseline/reset');
      return true;
    } catch (e) {
      status.textContent = `No se pudo reiniciar la línea base: ${errorText(e)}`;
      return false;
    } finally {
      btn.setAttribute('aria-disabled', 'false');
    }
  };
  let resetDone: ReturnType<typeof setTimeout> | undefined;
  resetBtn.addEventListener('click', () => {
    void resetBaseline(resetBtn, resetStatus).then((ok) => {
      if (!ok) return;
      resetStatus.textContent = 'Línea base reiniciada';
      if (resetDone !== undefined) clearTimeout(resetDone);
      resetDone = setTimeout(() => {
        if (resetStatus.textContent === 'Línea base reiniciada') resetStatus.textContent = '';
      }, 4000);
    });
  });
  const hideBanner = (): void => {
    const hadFocus = banner.contains(document.activeElement);
    banner.hidden = true;
    if (hadFocus) resetBtn.focus();
  };
  bannerReset.addEventListener('click', () => {
    void resetBaseline(bannerReset, bannerStatus).then((ok) => {
      if (ok) hideBanner();
    });
  });
  bannerKeep.addEventListener('click', hideBanner);

  // --- estado ---------------------------------------------------------------------------------
  const renderStatus = (): void => {
    if (!snapshot) return;
    const m = topbarModel(snapshot, graph);
    const head = m.percent === null ? '—' : `${m.percent} %`;
    pctText.replaceChildren(h('strong', {}, head), m.confirmedText.slice(head.length));
    pctFill.style.width = `${m.percent ?? 0}%`;
    const st = liveStatus(m.changes, { connected, paused });
    liveGlyph.textContent = st.glyph;
    liveGlyph.className = st.live ? 'glyph h-ok' : 'glyph h-nodata nodata';
    liveLabel.textContent = st.text;
    live.classList.toggle('vc-muted', !st.live);
    if (m.exact) {
      exact.hidden = false;
      exactGlyph.textContent = m.exact.glyph;
      exactGlyph.className = m.exact.glyph === '⧖' ? 'glyph h-stale' : 'glyph h-nodata nodata';
      exactLabel.textContent = ` ${m.exact.text}`;
    } else exact.hidden = true;
    outside.hidden = m.outside === null;
    outside.textContent = m.outside ?? '';
  };

  return {
    setSnapshot(s) {
      snapshot = s;
      renderStatus();
      renderCrumbs();
      if (!results.hidden) runSearch();
    },
    setGraph(g) {
      graph = g;
      renderStatus();
    },
    setSelected(id) {
      selected = id;
      renderCrumbs();
    },
    setPaused(p) {
      paused = p;
      renderStatus();
    },
    setConnected(open) {
      connected = open;
      renderStatus();
    },
    showBranch(from, to) {
      bannerText.textContent = branchText(from, to);
      bannerStatus.textContent = '';
      banner.hidden = false;
    },
    origins: currentOrigins,
  };
}
