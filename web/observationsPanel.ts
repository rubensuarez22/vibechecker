// Panel de Observaciones (estilo-elegido §12.2): lista de lo que hay que revisar, cambios en la sesión
// y aviso de la capa exacta. La lógica vive en observations.ts (pura); aquí solo DOM.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { Confidence, NodeId } from '../src/model/graph.js';
import { post } from './api.js';
import { h } from './dom.js';
import { certaintyText, type Observation } from './observations.js';
import { layerNameOf } from './names.js';

export interface ObservationsPanelActions {
  /** Elegir una observación (null: volver al mapa completo). */
  select(id: string | null): void;
  /** Abrir el editor en una referencia. */
  open(o: Observation, refIndex: number): void;
}

export interface ObservationsPanel {
  update(s: ProjectSnapshot, obs: readonly Observation[], selectedId: string | null, level: string): void;
}

const SVG = 'http://www.w3.org/2000/svg';
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const baseName = (f: string): string => f.slice(f.lastIndexOf('/') + 1);

/** Muestra de línea con el trazo de la confianza (§5). */
export function lineSwatch(c: Confidence, width: number, red = false): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', '8');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('vc-swatch');
  if (red) svg.classList.add('t-red');
  const line = document.createElementNS(SVG, 'line');
  line.setAttribute('x1', '1');
  line.setAttribute('x2', String(width - 1));
  line.setAttribute('y1', '4');
  line.setAttribute('y2', '4');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', c === 'ambiguous' ? '2' : '1.25');
  if (c === 'probable') line.setAttribute('stroke-dasharray', '6 4');
  if (c === 'ambiguous') {
    line.setAttribute('stroke-dasharray', '0.1 4');
    line.setAttribute('stroke-linecap', 'round');
  }
  svg.append(line);
  return svg;
}

const CHANGE = {
  added: { glyph: '+', word: 'agregado', cls: 't-orange' },
  modified: { glyph: '●', word: 'modificado', cls: 't-orange' },
  removed: { glyph: '−', word: 'eliminado', cls: 'vc-muted' },
} as const;

export function createObservationsPanel(host: HTMLElement, actions: ObservationsPanelActions): ObservationsPanel {
  let items: readonly Observation[] = [];
  let selected: string | null = null;
  let active = 0;

  // plegado (< 1200 px): barra de 44 px que abre el panel encima del lienzo
  const toggle = h('button', { type: 'button', class: 'vc-obs-toggle', 'aria-expanded': 'false', 'aria-controls': 'vc-obs-body' });
  const heading = h('h2', { class: 'vc-obs-title', id: 'vc-obs-title' });
  const sub = h('p', { class: 'vc-obs-sub vc-muted' });
  const list = h('ul', {
    class: 'vc-obs-list', role: 'listbox', tabindex: '0', 'aria-label': 'Observaciones para revisar',
    'aria-keyshortcuts': 'ArrowUp ArrowDown Enter Escape O',
  });
  const empty = h('div', { class: 'vc-obs-empty', hidden: true },
    h('p', {}, 'Nada que revisar'),
    h('p', { class: 'vc-muted small' }, 'Ninguna dependencia rompe capas y no hay ciclos.'));
  const changesTitle = h('h3', {});
  const resetStatus = h('span', { class: 'vc-muted vc-action-status', role: 'status' });
  const resetBtn = h('button', { type: 'button', class: 'vc-btn', id: 'vc-reset-baseline' }, 'Reiniciar línea base');
  const changesList = h('ul', { class: 'vc-rows vc-obs-changes' });
  const changes = h('section', { class: 'vc-obs-sec', 'aria-labelledby': 'vc-obs-changes-title' },
    h('div', { class: 'vc-obs-sechead' }, changesTitle, resetBtn), resetStatus, changesList);
  changesTitle.id = 'vc-obs-changes-title';
  const foot = h('p', { class: 'vc-obs-foot vc-muted small', hidden: true });
  const body = h('div', { class: 'vc-obs-body', id: 'vc-obs-body' },
    h('header', { class: 'vc-obs-head' }, heading, sub), list, empty, changes, foot);
  host.replaceChildren(toggle, body);

  const setOpen = (open: boolean): void => {
    host.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => {
    const open = !host.classList.contains('open');
    setOpen(open);
    if (open) list.focus();
  });

  /** `scroll`: solo al moverse con el teclado o al cambiar la elegida, nunca en un patch. */
  const markActive = (scroll = true): void => {
    [...list.children].forEach((li, i) => li.classList.toggle('active', i === active));
    const li = list.children[active];
    if (li) {
      list.setAttribute('aria-activedescendant', li.id);
      if (scroll) li.scrollIntoView({ block: 'nearest' });
    } else list.removeAttribute('aria-activedescendant');
  };
  /** Plegado (< 1200 px) es cuando la barra de 44 px está visible. */
  const folded = (): boolean => toggle.offsetParent !== null;
  /** Cierra el panel encima del lienzo; si el foco estaba dentro, vuelve a la barra (si no, caería en <body>). */
  const fold = (): void => {
    if (!host.classList.contains('open')) return;
    const inside = host.contains(document.activeElement);
    setOpen(false);
    if (inside && folded()) toggle.focus();
  };
  const choose = (i: number): void => {
    const o = items[i];
    if (!o) return;
    active = i;
    fold();
    actions.select(o.id);
  };
  list.addEventListener('keydown', (ev) => {
    if (items.length === 0) return;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      markActive();
    } else if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      choose(active);
    } else if ((ev.key === 'o' || ev.key === 'O') && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      // el enlace al archivo de cada fila, con el teclado (una opción de listbox no lleva controles dentro)
      const o = items[active];
      if (o && o.refs.length > 0) {
        ev.preventDefault();
        actions.open(o, 0);
      }
    } else if (ev.key === 'Escape') {
      // un Esc hace una sola cosa: cerrar el panel plegado, o salir de la observación elegida;
      // sin nada de eso sigue hasta el lienzo, que quita la selección del mapa
      if (host.classList.contains('open')) {
        ev.preventDefault();
        ev.stopPropagation();
        fold();
      } else if (selected !== null) {
        ev.preventDefault();
        ev.stopPropagation();
        actions.select(null);
      }
    }
  });
  host.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && host.classList.contains('open')) {
      ev.stopPropagation(); // que el mismo Esc no salga también de la vista aislada
      fold();
    }
  });

  const option = (o: Observation, i: number): HTMLElement => {
    const isCycle = o.kind === 'cycle';
    const line1 = h('div', { class: 'l1' },
      h('span', { class: isCycle ? 'glyph' : 'glyph t-red', 'aria-hidden': 'true' }, isCycle ? '↻' : '✕'), ' ');
    if (isCycle) line1.append(h('span', { class: 'mono' }, o.title));
    else line1.append(h('span', { class: 'mono' }, o.fromName), ` ${o.verb} `, h('span', { class: 'mono' }, o.toName));
    const ref = o.refs[0];
    const fileLink = (): HTMLElement | string => {
      if (!ref) return '';
      const a = h('span', { class: 'mono vc-link', title: 'Abrir en el editor (tecla O)' }, `${baseName(ref.file)}:${ref.line}`);
      a.addEventListener('click', (ev) => {
        ev.stopPropagation();
        actions.open(o, 0);
      });
      return a;
    };
    const line2 = isCycle
      ? h('div', { class: 'l2' }, 'Ciclo · ', fileLink())
      : h('div', { class: 'l2' }, h('span', { class: 't-red' }, `${o.subtitle} · `),
        o.refs.length > 1 ? h('span', { class: 'vc-muted' }, `${o.refs.length} referencias`) : fileLink());
    const line3 = h('div', { class: 'l3 vc-muted' }, lineSwatch(o.confidence, 20, !isCycle), ` ${certaintyText(o.confidence).word}`);
    const li = h('li', {
      id: `vc-obs-${i}`, role: 'option', 'aria-selected': String(o.id === selected), class: o.id === selected ? 'selected' : '',
    }, line1, line2, line3);
    li.addEventListener('mousedown', (ev) => ev.preventDefault());
    li.addEventListener('click', () => {
      // con el ratón no se pinta el anillo de foco (focusVisible: Chrome y Safari recientes)
      list.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
      choose(i);
    });
    return li;
  };

  // --- línea base -----------------------------------------------------------------------------
  let resetDone: ReturnType<typeof setTimeout> | undefined;
  resetBtn.addEventListener('click', () => {
    if (resetBtn.getAttribute('aria-disabled') === 'true') return;
    resetBtn.setAttribute('aria-disabled', 'true');
    resetStatus.textContent = '';
    post('/api/baseline/reset')
      .then(() => {
        resetStatus.textContent = 'Línea base reiniciada';
        if (resetDone !== undefined) clearTimeout(resetDone);
        resetDone = setTimeout(() => {
          if (resetStatus.textContent === 'Línea base reiniciada') resetStatus.textContent = '';
        }, 4000);
      })
      .catch((e: unknown) => {
        resetStatus.textContent = `No se pudo reiniciar la línea base: ${errorText(e)}`;
      })
      .finally(() => resetBtn.setAttribute('aria-disabled', 'false'));
  });

  return {
    update(s, obs, selectedId, level) {
      const prevSelected = selected;
      items = obs;
      selected = selectedId;
      const n = obs.length;
      heading.textContent = `Para revisar (${n})`;
      toggle.replaceChildren(h('span', { class: 't-red', 'aria-hidden': 'true' }, '✕'), ` ${n}`, h('span', { class: 'vc-sr' }, ' observaciones para revisar'));
      sub.textContent = `${level} · ordenadas por gravedad`;
      const focused = document.activeElement === list;
      list.replaceChildren(...obs.map(option));
      list.hidden = n === 0;
      empty.hidden = n > 0;
      const si = selectedId === null ? -1 : obs.findIndex((o) => o.id === selectedId);
      const moved = si >= 0 && prevSelected !== selectedId;
      if (moved) active = si;
      active = Math.min(Math.max(active, 0), Math.max(n - 1, 0));
      markActive(moved);
      if (focused) list.focus({ preventScroll: true });

      // cambios en la sesión
      const byId = new Map<NodeId, { name: string; layer?: string }>();
      for (const x of s.nodes) byId.set(x.id, x);
      for (const x of s.ghosts) if (!byId.has(x.id)) byId.set(x.id, x);
      const ch = Object.entries(s.sessionChanges);
      changesTitle.textContent = `Cambios en la sesión (${ch.length})`;
      changesList.replaceChildren(...(ch.length === 0
        ? [h('li', { class: 'vc-muted' }, 'Ninguno desde la línea base')]
        : ch.map(([id, kind]) => {
          const node = byId.get(id);
          const c = CHANGE[kind];
          return h('li', {},
            h('div', {}, h('span', { class: c.cls, 'aria-hidden': 'true' }, c.glyph), ' ', h('span', { class: 'mono' }, node?.name ?? id), ` ${c.word}`),
            node?.layer ? h('div', { class: 'vc-muted small' }, layerNameOf(s, node.layer)) : null);
        })));

      // pie: solo si falta la capa exacta
      foot.hidden = s.exact.available || n === 0;
      foot.textContent = `◌ VibeChecker detectó ${n === 1 ? 'la observación' : `las ${n}`}. Sus flechas son probables porque falta el índice de Xcode, que solo confirma a qué tipo apunta cada nombre.`;
    },
  };
}
