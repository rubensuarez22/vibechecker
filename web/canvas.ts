// Lienzo de Estructura: Cytoscape (nodos compuestos, fcose) + capa HTML con las etiquetas de los nodos.
// Estilo: docs/design/estilo-elegido.md (§4–§7). La lógica de qué se ve vive en view.ts (pura).
import cytoscape, { type Core, type ElementDefinition, type NodeSingular } from 'cytoscape';
import fcose from 'cytoscape-fcose';
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { NodeId, Origin } from '../src/model/graph.js';
import {
  DEFAULT_ORIGINS, edgeLabels, guessNotice, openLevel, HEALTH_WORD, healthSummary, laneTitle, nodeSubtitle, openGroupLine,
  visibleGraph, type ViewEdge, type ViewNode, type ViewState,
} from './view.js';
import { focusSet, type FocusNote, type IsolatedScene } from './focus.js';

import { h, isTyping } from './dom.js';

cytoscape.use(fcose);

export type Selection = { kind: 'node'; node: ViewNode } | { kind: 'edge'; edge: ViewEdge } | null;
export type SelectListener = (sel: Selection) => void;
export type RenderListener = (g: { nodes: ViewNode[]; edges: ViewEdge[] }) => void;

export interface Canvas {
  /** Nueva foto. `changed`: ids que cambiaron en este patch (reinicia su pulso). */
  update(s: ProjectSnapshot, changed?: ReadonlySet<NodeId>): void;
  setOrigins(origins: ReadonlySet<Origin>): void;
  getViewState(): ViewState;
  toggleExpanded(id: NodeId): void;
  /** Abre los ancestros dados (sin cerrar nada) y selecciona `id` (barra: ruta y buscador). */
  expandAndSelect(ancestors: readonly NodeId[], id: NodeId): void;
  select(id: NodeId | null): void;
  onSelect(cb: SelectListener): () => void;
  onRender(cb: RenderListener): () => void;
  /** Vista aislada de una observación (§12.3): solo sus nodos, ya colocados. */
  showIsolated(scene: IsolatedScene): void;
  /** Vuelve al mapa completo (no avisa a `onExitIsolated`). */
  showFull(): void;
  isIsolated(): boolean;
  /** Esc o «Ver mapa completo» en la vista aislada. */
  onExitIsolated(cb: () => void): () => void;
  /** Nota del enfoque (§12.5) para los `edgeIds` de las flechas que rompen capas y quedan enfocadas. */
  setNoteProvider(fn: (groups: string[][]) => FocusNote | null): void;
  destroy(): void;
}

const ZOOM_EXPAND = 1.6;
const ZOOM_COLLAPSE = 0.6;
const PULSE_MS = 800;
const PULSE_PHASES = 6; // 3 latidos (~5 s) y luego queda fijo
const TYPE_H = 48;
const TYPE_MIN_W = 200;
const GROUP_W = 140;
const GROUP_H = 64;
const COMPOUND_PADDING = 36;
const FIT_MAX_ZOOM = 1.25;
const AMBIGUOUS_PAD = 7; // con 11 px de texto, la etiqueta «?» mide ≥ 20 × 20 px a zoom 1
const MIN_TARGET_PX = 20;
const REFRAME_PADDING = 48;
const REFRAME_MS = 250;
const NOTE_W = 300;
const NOTE_GAP = 24;
const GUIDE_FROM_SOURCE = 16;

/** Relleno de la etiqueta «?» para que su objetivo de clic mida ≥ 20 px en pantalla a cualquier zoom. */
const ambiguousPadFor = (zoom: number): number => Math.max(AMBIGUOUS_PAD, Math.ceil((MIN_TARGET_PX / zoom - 11) / 2));

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const healthClass = (h: string): string => (h === 'no-data' ? 'nodata' : h);

/** Texto que se anuncia al seleccionar (lectores de pantalla). */
function describeNode(n: ViewNode): string {
  const sub = nodeSubtitle(n).map((p) => p.text).join('');
  const v = n.violations > 0 ? `, ${n.violations} ${n.violations === 1 ? 'violación' : 'violaciones'}` : '';
  return `${n.label}, ${n.kind === 'group' ? '' : `${HEALTH_WORD[n.health]}, `}${sub}${v}`;
}

function nodeHtml(n: ViewNode): string {
  const sub = nodeSubtitle(n)
    .map((p) => `<span class="t-${p.tone}">${esc(p.text)}</span>`)
    .join('');
  const badge = n.violations > 0
    ? `<span class="badge">✕ ${n.violations} ${n.violations === 1 ? 'violación' : 'violaciones'}</span>`
    : '';
  if (n.expanded) {
    // grupo abierto o franja de capa: rotulación
    if (n.isLane) return `<div class="l1">${esc(laneTitle(n))}</div>${badge}`;
    const l2 = openGroupLine(n);
    const ch = n.change === 'modified' ? '<span class="t-orange"> · modificado</span>' : '';
    return `<div class="l1">${esc(n.label)}</div><div class="l2">${esc(l2)}${ch}</div>${badge}`;
  }
  const glyph = n.change === 'removed'
    ? ''
    : `<span class="glyph h-${healthClass(n.health)}${n.health === 'no-data' ? ' nodata' : ''}">${n.glyph}</span> `;
  const plus = n.change === 'added' ? '<span class="plus">+</span>' : '';
  let l2 = sub;
  if (n.kind === 'group' && n.change !== 'removed') {
    const summary = healthSummary(n)
      .map((h) => `<span class="glyph h-${healthClass(h.state)}${h.state === 'no-data' ? ' nodata' : ''}">${h.glyph}</span> ${h.count}`)
      .join('&ensp;');
    if (summary) l2 = `${sub}<span class="t-muted">&ensp;</span>${summary}`;
  }
  return `<div class="l1">${n.kind === 'group' ? '' : glyph}${plus}<span class="name">${esc(n.label)}</span></div><div class="l2">${l2}</div>${badge}`;
}

interface Tokens { [k: string]: string }
const TOKEN_NAMES = [
  'bg', 'surface', 'surface-2', 'lane-presentation', 'lane-domain', 'lane-data', 'lane-app', 'text', 'muted', 'border',
  'edge', 'accent', 'on-accent', 'red', 'red-bg', 'orange', 'ghost', 'node-border-width', 'font-sans',
];

function readTokens(): Tokens {
  const cs = getComputedStyle(document.documentElement);
  const t: Tokens = {};
  for (const n of TOKEN_NAMES) t[n] = cs.getPropertyValue(`--vc-${n}`).trim();
  return t;
}

function buildStyle(t: Tokens, ambiguousPad: number): cytoscape.StylesheetJson {
  const bw = Number.parseFloat(t['node-border-width'] ?? '1') || 1;
  const font = t['font-sans'] || 'sans-serif';
  const lane = (id: string): string => t[`lane-${id}`] || t['surface-2']!;
  const style: Array<{ selector: string; style: Record<string, unknown> }> = [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle', 'corner-radius': 2,
        width: 'data(w)', height: 'data(h)',
        'background-color': t.surface, 'border-width': bw, 'border-color': t.border,
        label: '', 'overlay-opacity': 0,
        'transition-property': 'outline-opacity, underlay-opacity', 'transition-duration': '300ms',
      },
    },
    {
      selector: 'node:parent',
      style: {
        'background-color': t['surface-2'], 'border-color': t.text, 'border-width': 1,
        padding: COMPOUND_PADDING, 'min-width': 'data(minW)',
        'compound-sizing-wrt-labels': 'exclude',
      },
    },
    ...['presentation', 'domain', 'data', 'app'].map((id) => ({
      selector: `node:parent.layer-${id}`,
      style: { 'background-color': lane(id) },
    })),
    { selector: 'node:parent.lane', style: { 'border-width': 0 } },
    {
      selector: 'node.ghost',
      style: {
        'background-opacity': 0, 'border-style': 'dashed', 'border-dash-pattern': [4, 3],
        'border-width': 1.25, 'border-color': t.ghost,
      },
    },
    { selector: 'node.added', style: { 'border-color': t.orange, 'border-width': 1.5 } },
    {
      selector: 'node.modified',
      style: {
        'border-color': t.orange, 'border-width': 2,
        'outline-color': t.orange, 'outline-width': 3, 'outline-offset': 5, 'outline-opacity': 0.45,
      },
    },
    { selector: 'node.modified.pulse-dim', style: { 'outline-opacity': 0.12 } },
    {
      selector: 'node:selected',
      style: { 'outline-color': t.accent, 'outline-width': 2, 'outline-offset': 4, 'outline-opacity': 1 },
    },
    {
      // seleccionado y modificado: el halo naranja va por fuera (≈ 9 px)
      selector: 'node.modified:selected',
      style: {
        'underlay-color': t.orange, 'underlay-padding': 12, 'underlay-opacity': 0.45, 'underlay-shape': 'round-rectangle',
      },
    },
    { selector: 'node.modified.pulse-dim:selected', style: { 'underlay-opacity': 0.12 } },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier', width: 1.25, 'line-color': t.edge, 'line-style': 'solid',
        'target-arrow-shape': 'triangle', 'target-arrow-color': t.edge, 'arrow-scale': 1,
        label: 'data(label)', 'source-label': 'data(sourceLabel)', 'source-text-offset': 'data(srcOffset)', 'font-family': font, 'font-size': 11, 'font-weight': 500, color: t.text,
        'text-background-color': t.surface, 'text-background-opacity': 1, 'text-background-padding': 3,
        'text-border-width': 1, 'text-border-color': t.border, 'text-border-opacity': 1,
        'text-background-shape': 'roundrectangle', 'text-events': 'yes', 'overlay-opacity': 0,
      },
    },
    { selector: 'edge[label = ""][sourceLabel = ""]', style: { 'text-background-opacity': 0, 'text-border-opacity': 0 } },
    { selector: 'edge.probable', style: { 'line-style': 'dashed', 'line-dash-pattern': [6, 4] } },
    {
      selector: 'edge.ambiguous',
      style: {
        'line-style': 'dashed', 'line-dash-pattern': [0.1, 4], 'line-cap': 'round', width: 2,
        'text-background-padding': ambiguousPad,
      },
    },
    {
      selector: 'edge.violation',
      style: {
        width: 2, 'line-color': t.red, 'target-arrow-color': t.red, color: t.red,
        'text-background-color': t['red-bg'], 'text-border-color': t.red,
      },
    },
    {
      selector: 'edge:selected',
      style: { 'line-color': t.accent, 'target-arrow-color': t.accent, 'text-border-color': t.accent, 'z-index': 10 },
    },
    // enfoque «Corte» (§12.5) y vista aislada (§12.3): solo cambia la opacidad, nunca el color
    { selector: '.vc-dim', style: { opacity: 0.28 } },
    { selector: '.vc-context', style: { opacity: 0.35 } },
    { selector: '.vc-off', style: { display: 'none' } },
    { selector: 'node.iso-origin, node.iso-target', style: { 'border-color': t.red, 'border-width': 1.5 } },
    { selector: 'node.iso-origin', style: { 'outline-color': t.accent, 'outline-width': 2, 'outline-offset': 4, 'outline-opacity': 1 } },
  ];
  return style as unknown as cytoscape.StylesheetJson;
}

/**
 * `source-text-offset` mide hasta el centro de la etiqueta: para que su borde quede a 12 px del nodo
 * (§12.3) se suma la mitad de su ancho y el relleno.
 */
let measureCtx: CanvasRenderingContext2D | null = null;
function sourceOffset(text: string, font: string): number {
  if (text === '') return 0;
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 24 + text.length * 3.5;
  measureCtx.font = `500 11px ${font}`;
  return Math.ceil(measureCtx.measureText(text).width / 2) + 4 + 12;
}

const prefersReducedMotion = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function createCanvas(container: HTMLElement, initial: ProjectSnapshot): Canvas {
  container.classList.add('vc-canvas');
  container.tabIndex = 0;
  container.setAttribute('role', 'application');
  container.setAttribute('aria-roledescription', 'mapa de estructura');
  container.setAttribute('aria-label', 'Mapa de estructura. Flechas o Tab mueven la selección; Intro abre o cierra; Esc deselecciona.');
  const cyEl = document.createElement('div');
  cyEl.className = 'vc-cy';
  const labels = document.createElement('div');
  labels.className = 'vc-labels';
  labels.setAttribute('aria-hidden', 'true');
  const inner = document.createElement('div');
  inner.className = 'vc-labels-inner';
  labels.append(inner);
  const live = document.createElement('div');
  live.className = 'vc-sr';
  live.setAttribute('aria-live', 'polite');
  // rotulación del lienzo (§12.6), chip del enfoque (§12.5) y adornos de la vista aislada (§12.3)
  const mapLettering = h('p', { class: 'vc-canvas-lettering', 'aria-hidden': 'true' });
  const chip = h('p', { class: 'vc-chip', hidden: true });
  const isoLettering = h('p', { class: 'vc-canvas-lettering' });
  const isoExit = h('button', { type: 'button', class: 'vc-btn vc-iso-exit', 'aria-keyshortcuts': 'Escape' }, 'Ver mapa completo');
  const isoRuleText = h('p', {});
  const isoRule = h('div', { class: 'vc-rule', role: 'note' }, h('p', { class: 'vc-lettering' }, 'Regla'), isoRuleText);
  const isoChrome = h('div', { class: 'vc-iso', hidden: true }, isoLettering, isoExit, isoRule);
  // nota anclada: en píxeles de pantalla (300 px a cualquier zoom), encima de la capa de etiquetas
  const note = h('div', { class: 'vc-note', hidden: true });
  const guide = h('div', { class: 'vc-guide', hidden: true });
  const dot = h('div', { class: 'vc-guide-dot', hidden: true });
  labels.append(guide, dot, note);
  container.append(cyEl, labels, mapLettering, chip, isoChrome, live);

  let snapshot = initial;
  const state: ViewState = { expanded: new Set(), origins: new Set(DEFAULT_ORIGINS), selected: null };
  let current: { nodes: ViewNode[]; edges: ViewEdge[] } = { nodes: [], edges: [] };
  let viewById = new Map<NodeId, ViewNode>();
  let edgeById = new Map<string, ViewEdge>();
  const labelEls = new Map<NodeId, HTMLElement>();
  const selectListeners = new Set<SelectListener>();
  const renderListeners = new Set<RenderListener>();
  const pulses = new Map<NodeId, number>();
  let pulseTimer: ReturnType<typeof setInterval> | undefined;
  let selectedEdge: string | null = null;
  let zone: 'in' | 'mid' | 'out' = 'mid';
  let ambiguousPad = AMBIGUOUS_PAD;
  let tokens = readTokens();
  /** Escena de la vista aislada; null en el mapa completo. */
  let iso: IsolatedScene | null = null;
  /**
   * Llegó una foto (o cambió el filtro) mientras se veía la vista aislada: se repinta al volver, con el
   * layout que habría tocado ('view' si cambió el filtro) y el pulso de lo que cambió entretanto.
   */
  let pending: { reason: 'patch' | 'view'; prev: ProjectSnapshot; changed: Set<NodeId> } | null = null;
  /** Lo último que se anunció: el lector de pantalla no repite lo mismo en cada patch. */
  let announced = '';
  let selLine = '';
  const announce = (text: string): void => {
    if (text === announced) return;
    announced = text;
    live.textContent = text;
  };
  let savedView: { zoom: number; pan: cytoscape.Position } | null = null;
  const isoLabels = new Map<string, HTMLElement>();
  const exitListeners = new Set<() => void>();
  let noteProvider: ((groups: string[][]) => FocusNote | null) | null = null;
  /** Flecha de la que cuelga la nota del enfoque. */
  let noteEdge: string | null = null;

  const cy: Core = cytoscape({
    container: cyEl,
    style: buildStyle(tokens, AMBIGUOUS_PAD),
    minZoom: 0.1,
    maxZoom: 4,
    selectionType: 'single',
    boxSelectionEnabled: false,
    autoungrabify: false,
  });

  const updateAmbiguousPadding = (): void => {
    const pad = ambiguousPadFor(cy.zoom());
    if (pad === ambiguousPad) return;
    ambiguousPad = pad;
    cy.style(buildStyle(tokens, pad));
  };

  // --- selección ---------------------------------------------------------------------------
  const emitSelect = (): void => {
    let sel: Selection = null;
    if (state.selected !== null) {
      const n = viewById.get(state.selected);
      if (n) sel = { kind: 'node', node: n };
    } else if (selectedEdge !== null) {
      const e = edgeById.get(selectedEdge);
      if (e) sel = { kind: 'edge', edge: e };
    }
    selLine = sel?.kind === 'node' ? `Seleccionado: ${describeNode(sel.node)}` : sel?.kind === 'edge' ? 'Flecha seleccionada' : '';
    applyFocus();
    for (const cb of selectListeners) cb(sel);
  };

  // --- enfoque «Corte» (§12.5): lo que no está a un salto baja a 0,28 -------------------------
  const applyFocus = (): void => {
    const target = state.selected !== null ? { kind: 'node' as const, id: state.selected }
      : selectedEdge !== null ? { kind: 'edge' as const, id: selectedEdge } : null;
    const f = iso ? null : focusSet(current, target);
    cy.batch(() => {
      cy.elements('.vc-dim').removeClass('vc-dim');
      if (!f) return;
      // la opacidad de un padre se multiplica en sus hijos: solo se atenúa el más alto
      cy.nodes().forEach((n) => {
        const parent = n.parent();
        if (!f.nodes.has(n.id()) && (parent.empty() || f.nodes.has(parent.first().id()))) n.addClass('vc-dim');
      });
      cy.edges().forEach((e) => {
        if (!f.edges.has(e.id())) e.addClass('vc-dim');
      });
    });
    for (const [id, el] of labelEls) el.classList.toggle('dim', f !== null && !f.nodes.has(id));
    if (f && target) {
      const label = (id: NodeId): string => viewById.get(id)?.label ?? id;
      const e = target.kind === 'edge' ? edgeById.get(target.id) : undefined;
      chip.textContent = `Enfocado en ${target.kind === 'node' ? label(target.id) : e ? `${label(e.from)} → ${label(e.to)}` : ''} · Esc muestra todo`;
      chip.hidden = false;
    } else chip.hidden = true;
    // una sola nota: la de la primera flecha enfocada que rompe capas
    noteEdge = null;
    let content: FocusNote | null = null;
    if (f && noteProvider) {
      const viol = current.edges.filter((x) => x.violation && f.edges.has(x.id));
      const anchor = viol.find((x) => noteProvider!([x.edgeIds ?? []]) !== null);
      if (anchor) {
        noteEdge = anchor.id;
        content = noteProvider([anchor.edgeIds ?? [], ...viol.filter((x) => x !== anchor).map((x) => x.edgeIds ?? [])]);
      }
    }
    renderNote(content);
    if (!iso) announce([selLine, content ? `${content.title}. ${content.what}` : ''].filter(Boolean).join(' '));
  };

  const renderNote = (n: FocusNote | null): void => {
    note.hidden = guide.hidden = dot.hidden = n === null;
    if (n === null) {
      note.replaceChildren();
      return;
    }
    note.replaceChildren(
      h('p', { class: 'vc-note-title' }, n.title),
      h('p', {}, n.what),
      h('p', {}, h('span', { class: 'mono t-accent' }, `${n.file}:${n.line}`), h('span', { class: 'vc-muted' }, ` · ${n.word}`)),
      h('p', { class: 'vc-muted small' }, n.short),
    );
    if (n.more > 0) note.append(h('p', { class: 'vc-muted small' }, `+${n.more} más en el inspector`));
    placeNote();
  };

  /** La nota va al lado libre del origen (abajo, arriba, izquierda, derecha) con una guía hasta la flecha. */
  const placeNote = (): void => {
    if (note.hidden || noteEdge === null) return;
    const edge = cy.getElementById(noteEdge);
    if (edge.empty() || !edge.isEdge()) return;
    const src = edge.source();
    const bb = src.renderedBoundingBox({ includeLabels: false, includeOverlays: false } as cytoscape.BoundingBoxOptions);
    const nh = note.offsetHeight;
    const others = cy.nodes().filter((m) => !m.isParent() && m.id() !== src.id() && m.visible()).map((m) => m.renderedBoundingBox({}));
    const cands = [
      { x: bb.x1, y: bb.y2 + NOTE_GAP },
      { x: bb.x1, y: bb.y1 - NOTE_GAP - nh },
      { x: bb.x1 - NOTE_GAP - NOTE_W, y: bb.y1 },
      { x: bb.x2 + NOTE_GAP, y: bb.y1 },
    ];
    const covers = (c: { x: number; y: number }): boolean =>
      others.some((o) => !(c.x + NOTE_W < o.x1 || c.x > o.x2 || c.y + nh < o.y1 || c.y > o.y2));
    const free = cands.find((c) => !covers(c)) ?? cands[0]!;
    // nunca fuera del lienzo (p. ej. con el origen fuera de la vista): la guía sigue llegando a la flecha
    const pos = {
      x: Math.min(Math.max(free.x, 8), Math.max(8, cy.width() - NOTE_W - 8)),
      y: Math.min(Math.max(free.y, 8), Math.max(8, cy.height() - nh - 8)),
    };
    note.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
    const z = cy.zoom();
    const pan = cy.pan();
    const toScreen = (q: cytoscape.Position): cytoscape.Position => ({ x: q.x * z + pan.x, y: q.y * z + pan.y });
    const a = toScreen(edge.sourceEndpoint());
    const b = toScreen(edge.targetEndpoint());
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const t = Math.min(GUIDE_FROM_SOURCE, len / 2);
    const p = { x: a.x + ((b.x - a.x) * t) / len, y: a.y + ((b.y - a.y) * t) / len };
    dot.style.transform = `translate(${p.x - 3.5}px, ${p.y - 3.5}px)`;
    const q = { x: Math.min(Math.max(p.x, pos.x), pos.x + NOTE_W), y: Math.min(Math.max(p.y, pos.y), pos.y + nh) };
    guide.style.width = `${Math.hypot(p.x - q.x, p.y - q.y)}px`;
    guide.style.transform = `translate(${q.x}px, ${q.y}px) rotate(${Math.atan2(p.y - q.y, p.x - q.x)}rad)`;
  };

  let syncing = false;
  const select = (id: NodeId | null, opts: { reveal?: boolean } = {}): void => {
    syncing = true;
    cy.elements(':selected').unselect();
    selectedEdge = null;
    state.selected = null;
    if (id !== null) {
      const el = cy.getElementById(id);
      if (el.nonempty()) {
        el.select();
        if (el.isNode()) state.selected = id;
        else selectedEdge = id;
        if (opts.reveal) reveal(el);
      }
    }
    syncing = false;
    emitSelect();
  };

  const reveal = (el: cytoscape.SingularElementReturnValue): void => {
    const bb = el.renderedBoundingBox({});
    const w = cy.width();
    const h = cy.height();
    if (bb.x1 >= 0 && bb.y1 >= 0 && bb.x2 <= w && bb.y2 <= h) return;
    // sin animación: el desplazamiento solo acompaña al teclado
    cy.center(el);
  };

  cy.on('select unselect', () => {
    if (syncing) return;
    const sel = cy.elements(':selected');
    state.selected = null;
    selectedEdge = null;
    const first = sel.first();
    if (first.nonempty()) {
      if (first.isNode()) state.selected = first.id();
      else selectedEdge = first.id();
    }
    emitSelect();
  });
  // tocar el fondo deselecciona
  cy.on('tap', (ev) => {
    if (ev.target === cy && !iso) select(null);
  });
  cy.on('dbltap', 'node', (ev) => {
    const n = viewById.get((ev.target as NodeSingular).id());
    if (n && canToggle(n)) toggleExpanded(n.id);
  });

  const canToggle = (n: ViewNode): boolean => !n.isLane && n.change !== 'removed' && n.hasChildren && (n.kind === 'group' || n.kind === 'type');

  // --- etiquetas HTML ----------------------------------------------------------------------
  let labelsFrame = 0;
  const syncViewport = (): void => {
    const z = cy.zoom();
    const p = cy.pan();
    inner.style.transform = `translate(${p.x}px, ${p.y}px) scale(${z})`;
    container.style.backgroundSize = `${120 * z}px ${120 * z}px`;
    container.style.backgroundPosition = `${p.x}px ${p.y}px`;
    placeNote();
  };
  const placeLabels = (): void => {
    labelsFrame = 0;
    for (const [id, el] of [...labelEls, ...isoLabels]) {
      const node = cy.getElementById(id);
      if (node.empty()) continue;
      if (node.isParent()) {
        const bb = node.boundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false, includeOutlines: false } as cytoscape.BoundingBoxOptions);
        el.style.transform = `translate(${bb.x1}px, ${bb.y1}px)`;
        el.style.width = `${bb.w}px`;
        el.style.height = `${bb.h}px`;
      } else {
        const p = node.position();
        const w = node.width();
        const h = node.height();
        el.style.transform = `translate(${p.x - w / 2}px, ${p.y - h / 2}px)`;
        el.style.width = `${w}px`;
        el.style.height = `${h}px`;
      }
    }
    syncViewport();
  };
  const scheduleLabels = (): void => {
    if (labelsFrame === 0) labelsFrame = requestAnimationFrame(placeLabels);
  };
  cy.on('viewport', syncViewport);
  cy.on('position add remove resize', scheduleLabels);
  cy.on('layoutstop', scheduleLabels);

  // --- render incremental -------------------------------------------------------------------
  const nodeClasses = (n: ViewNode): string[] => {
    const c = [`kind-${n.kind}`, n.expanded ? 'open' : 'closed'];
    if (n.isLane) c.push('lane');
    if (n.layer) c.push(`layer-${n.layer}`);
    if (n.change === 'removed') c.push('ghost');
    if (n.change === 'added') c.push('added');
    if (n.change === 'modified') c.push('modified');
    if (n.inCycle) c.push('cycle');
    if (n.violationOnNode) c.push('violation-node');
    return c;
  };
  const edgeClasses = (e: ViewEdge): string[] => {
    const c: string[] = [e.confidence];
    if (e.violation) c.push('violation');
    if (e.inCycle) c.push('cycle');
    if (e.awaiting) c.push('awaiting');
    return c;
  };

  /**
   * Posición inicial de un nodo nuevo. Con layout después ('init'/'view'): junto a su padre, sin buscar hueco.
   * En un patch (sin layout): espiral hasta un hueco entre sus hermanos (no entre todos los nodos).
   */
  const placeNew = (
    n: ViewNode, edges: ViewEdge[], fallback: cytoscape.Position | undefined, search: boolean,
    siblings: Map<NodeId | null, cytoscape.BoundingBox12[]>, index: number,
  ): cytoscape.Position => {
    let base: cytoscape.Position | undefined = fallback;
    if (!base && n.parent) {
      const p = cy.getElementById(n.parent);
      if (p.nonempty()) {
        const bb = p.boundingBox({});
        base = { x: (bb.x1 + bb.x2) / 2, y: (bb.y1 + bb.y2) / 2 };
      }
    }
    if (!base) {
      for (const e of edges) {
        const other = e.from === n.id ? e.to : e.to === n.id ? e.from : null;
        if (other === null) continue;
        const o = cy.getElementById(other);
        if (o.nonempty()) {
          base = { ...o.position() };
          break;
        }
      }
    }
    if (!base) {
      const ext = cy.elements().boundingBox({});
      base = cy.elements().empty() ? { x: 0, y: 0 } : { x: ext.x2 + 120, y: (ext.y1 + ext.y2) / 2 };
    }
    if (!search) return { x: base.x + (index % 7) * 9, y: base.y + Math.floor(index / 7) * 9 };
    let boxes = siblings.get(n.parent);
    if (!boxes) {
      const kids = n.parent ? cy.getElementById(n.parent).children() : cy.nodes().orphans();
      boxes = kids.filter((m) => !m.isParent()).map((m) => m.boundingBox({}));
      siblings.set(n.parent, boxes);
    }
    const free = (pt: cytoscape.Position): boolean =>
      boxes!.every((b) => pt.x < b.x1 - 110 || pt.x > b.x2 + 110 || pt.y < b.y1 - 34 || pt.y > b.y2 + 34);
    let pt = base;
    for (let i = 0; i < 60; i++) {
      const a = i * 0.9;
      const r = 40 + i * 18;
      const cand = { x: base.x + r * Math.cos(a), y: base.y + r * Math.sin(a) };
      if (free(cand)) {
        pt = cand;
        break;
      }
    }
    boxes.push({ x1: pt.x - 100, x2: pt.x + 100, y1: pt.y - 24, y2: pt.y + 24 });
    return pt;
  };

  // --- encuadre (sin pasar del zoom máximo de encuadre; no dispara el zoom semántico) -------
  let programmatic = false;
  const zoneOf = (z: number): 'in' | 'mid' | 'out' => (z > ZOOM_EXPAND ? 'in' : z < ZOOM_COLLAPSE ? 'out' : 'mid');
  const programmaticView = (fn: () => void): void => {
    programmatic = true;
    try {
      fn();
    } finally {
      programmatic = false;
    }
    zone = zoneOf(cy.zoom());
    updateAmbiguousPadding();
  };
  const fitCapped = (eles: cytoscape.CollectionReturnValue, cap: number): void => {
    cy.fit(eles, 40);
    if (cy.zoom() > cap) {
      cy.zoom(cap);
      cy.center(eles);
    }
  };
  /** Tras abrir un nodo: que su contenido quede a la vista (solo desplaza, o aleja si no cabe). */
  const keepInView = (id: NodeId): void => {
    const el = cy.getElementById(id);
    if (el.empty()) return;
    const bb = el.renderedBoundingBox({});
    const w = cy.width();
    const h = cy.height();
    if (bb.x1 >= 0 && bb.y1 >= 0 && bb.x2 <= w && bb.y2 <= h) return;
    programmaticView(() => {
      if (bb.w <= w - 80 && bb.h <= h - 80) cy.center(el);
      else fitCapped(el, Math.min(cy.zoom(), FIT_MAX_ZOOM));
    });
  };

  /**
   * Reencuadre (§12.3, §12.6): el contenido con 48 px de margen, sin pasar del zoom máximo de encuadre.
   * 250 ms con animación, o al instante con `prefers-reduced-motion`. No abre ni cierra nada.
   */
  let reframeTimer: ReturnType<typeof setTimeout> | undefined;
  const reframe = (eles: cytoscape.CollectionReturnValue): void => {
    if (eles.empty()) return;
    const bb = eles.boundingBox({});
    const w = cy.width();
    const hgt = cy.height();
    const fitZoom = Math.min((w - 2 * REFRAME_PADDING) / Math.max(bb.w, 1), (hgt - 2 * REFRAME_PADDING) / Math.max(bb.h, 1));
    const zoom = Math.max(cy.minZoom(), Math.min(FIT_MAX_ZOOM, fitZoom));
    const pan = { x: w / 2 - (zoom * (bb.x1 + bb.x2)) / 2, y: hgt / 2 - (zoom * (bb.y1 + bb.y2)) / 2 };
    cy.stop();
    if (reframeTimer !== undefined) clearTimeout(reframeTimer);
    if (prefersReducedMotion()) {
      programmaticView(() => cy.viewport({ zoom, pan }));
      return;
    }
    programmatic = true;
    cy.animate({ zoom, pan }, { duration: REFRAME_MS, easing: 'ease-in-out-cubic' });
    reframeTimer = setTimeout(() => {
      reframeTimer = undefined;
      programmatic = false;
      zone = zoneOf(cy.zoom());
      updateAmbiguousPadding();
    }, REFRAME_MS + 50);
  };

  const runLayout = (randomize: boolean, after?: () => void): void => {
    if (cy.elements().empty()) return;
    const layout = cy.layout({
      name: 'fcose',
      quality: 'default',
      randomize,
      animate: false,
      fit: false,
      padding: 40,
      nodeDimensionsIncludeLabels: false,
      packComponents: true,
      nodeRepulsion: () => 9000,
      idealEdgeLength: () => 140,
      nestingFactor: 0.1,
      tile: true,
    } as cytoscape.LayoutOptions);
    if (after) layout.one('layoutstop', after);
    layout.run();
  };

  /**
   * Recalcula la vista y la aplica a Cytoscape en un solo lote.
   * 'init': layout completo; 'view' (abrir/cerrar, filtro): layout incremental si hay nodos nuevos;
   * 'patch': sin layout, los nodos nuevos se colocan junto a su padre o vecinos.
   */
  const render = (reason: 'init' | 'view' | 'patch', focus?: NodeId, fit: 'keep' | 'reframe' = 'keep'): void => {
    const g = visibleGraph(snapshot, state);
    const prevPositions = new Map<NodeId, cytoscape.Position>();
    // posición de referencia para hijos que aparecen al abrir: la del nodo que se abrió
    for (const n of g.nodes) {
      const el = cy.getElementById(n.id);
      if (el.nonempty()) prevPositions.set(n.id, { ...el.position() });
    }
    const nextNodes = new Set(g.nodes.map((n) => n.id));
    const nextEdges = new Set(g.edges.map((e) => e.id));

    // 1) etiquetas HTML (escritura) y medida (lectura) antes del lote
    for (const id of [...labelEls.keys()]) {
      if (!nextNodes.has(id)) {
        labelEls.get(id)!.remove();
        labelEls.delete(id);
      }
    }
    for (const n of g.nodes) {
      let el = labelEls.get(n.id);
      if (!el) {
        el = document.createElement('div');
        inner.append(el);
        labelEls.set(n.id, el);
      }
      el.className = `vc-node ${n.kind === 'group' ? 'group' : 'leaf'}${n.expanded ? ' open' : ''}${n.change === 'removed' ? ' ghost' : ''}`;
      el.innerHTML = nodeHtml(n);
      el.style.width = 'auto';
    }
    const sizes = new Map<NodeId, { w: number; h: number; minW: number }>();
    for (const n of g.nodes) {
      const el = labelEls.get(n.id)!;
      let textW = 0;
      let badgeW = 0;
      for (const c of Array.from(el.children)) {
        const w = (c as HTMLElement).scrollWidth;
        if (c.classList.contains('badge')) badgeW = w + 12;
        else textW = Math.max(textW, w);
      }
      // la insignia va dentro, arriba a la derecha: el ancho la incluye para no tapar el nombre
      const need = textW + badgeW + 24;
      if (n.kind === 'group' || n.isLane) sizes.set(n.id, { w: Math.max(GROUP_W, need), h: GROUP_H, minW: need });
      else sizes.set(n.id, { w: Math.max(TYPE_MIN_W, need), h: TYPE_H, minW: 0 });
    }

    const added: NodeId[] = [];
    const siblings = new Map<NodeId | null, cytoscape.BoundingBox12[]>();
    cy.batch(() => {
      // 2) nodos nuevos (padres antes que hijos) y cambios de padre
      for (const n of g.nodes) {
        const size = sizes.get(n.id)!;
        const data = { id: n.id, parent: n.parent ?? undefined, w: size.w, h: size.h, minW: size.minW, label: n.label };
        const el = cy.getElementById(n.id);
        if (el.empty()) {
          const parentPos = n.parent ? prevPositions.get(n.parent) : undefined;
          const position = placeNew(n, g.edges, parentPos, reason === 'patch', siblings, added.length);
          const def: ElementDefinition = { group: 'nodes', data, classes: nodeClasses(n), position };
          cy.add(def);
          added.push(n.id);
        } else {
          const node = el as NodeSingular;
          const curParent = node.parent().first();
          const curParentId = curParent.nonempty() ? curParent.id() : null;
          if (curParentId !== n.parent) node.move({ parent: n.parent ?? null });
          const fresh = cy.getElementById(n.id) as NodeSingular;
          fresh.data(data);
          fresh.classes(nodeClasses(n).concat(fresh.hasClass('pulse-dim') ? ['pulse-dim'] : []));
        }
      }
      // 3) lo que ya no se ve
      cy.edges().filter((e) => !nextEdges.has(e.id())).remove();
      // hijos antes que padres para no arrastrar descendientes que siguen vivos
      const stale = cy.nodes().filter((m) => !nextNodes.has(m.id()));
      stale.sort((a, b) => (b as NodeSingular).ancestors().length - (a as NodeSingular).ancestors().length).forEach((m) => {
        if (m.inside()) m.remove();
      });
      // 4) aristas
      const byEnds = new Map(g.edges.map((e) => [`${e.from}\u0000${e.to}`, e]));
      for (const e of g.edges) {
        const labels = edgeLabels(e, byEnds.get(`${e.to}\u0000${e.from}`));
        const data = {
          id: e.id, source: e.from, target: e.to, label: labels.mid, sourceLabel: labels.source,
          srcOffset: sourceOffset(labels.source, tokens['font-sans'] || 'sans-serif'),
        };
        const el = cy.getElementById(e.id);
        if (el.empty()) cy.add({ group: 'edges', data, classes: edgeClasses(e) });
        else {
          el.data(data);
          el.classes(edgeClasses(e));
        }
      }
    });

    current = g;
    viewById = new Map(g.nodes.map((n) => [n.id, n]));
    edgeById = new Map(g.edges.map((e) => [e.id, e]));

    const after = focus === undefined ? undefined
      : fit === 'reframe' ? () => reframe(cy.getElementById(focus)) : () => keepInView(focus);
    if (reason === 'init') runLayout(true, () => programmaticView(() => fitCapped(cy.elements(), FIT_MAX_ZOOM)));
    else if (reason === 'view' && added.length > 0) runLayout(false, after);
    else if (reason === 'view' && after) after();
    scheduleLabels();
    updateLettering();

    // la selección sigue si su elemento sigue visible
    if (state.selected !== null && !viewById.has(state.selected)) select(null);
    else if (selectedEdge !== null && !edgeById.has(selectedEdge)) select(null);
    else emitSelect();
    for (const cb of renderListeners) cb(g);
  };

  /** Rotulación arriba a la izquierda: ruta del nivel abierto y, si hace falta, «capas adivinadas por carpeta». */
  const updateLettering = (): void => {
    const root = snapshot.root.replace(/\/+$/, '');
    const rootName = root.slice(root.lastIndexOf('/') + 1) || root;
    const path = openLevel(snapshot, state.expanded).map((c) => c.label);
    const crumbs = path[0] === rootName ? path : [rootName, ...path];
    mapLettering.textContent = guessNotice(snapshot, current, crumbs);
  };

  // --- vista aislada (§12.3) -----------------------------------------------------------------
  const clearIso = (): void => {
    cy.elements('.iso').remove();
    for (const el of isoLabels.values()) el.remove();
    isoLabels.clear();
  };
  const isoLabel = (id: string, cls: string, html: string): HTMLElement => {
    const el = document.createElement('div');
    el.className = `vc-node iso ${cls}`;
    el.innerHTML = html;
    el.style.width = 'auto';
    inner.append(el);
    isoLabels.set(id, el);
    return el;
  };
  const textWidth = (el: HTMLElement): number => Math.max(0, ...Array.from(el.children).map((c) => (c as HTMLElement).scrollWidth));

  /** Al cambiar de vista no sigue nada en marcha: ni la animación ni el zoom semántico pendiente. */
  const stopMotion = (): void => {
    cy.stop();
    if (zoomTimer !== undefined) clearTimeout(zoomTimer);
    if (reframeTimer !== undefined) clearTimeout(reframeTimer);
    zoomTimer = undefined;
    reframeTimer = undefined;
    programmatic = false;
  };

  const showIsolated = (scene: IsolatedScene): void => {
    stopMotion();
    if (!iso) {
      savedView = { zoom: cy.zoom(), pan: { ...cy.pan() } };
      cy.elements().addClass('vc-off');
      inner.classList.add('iso-mode');
      chip.hidden = true;
      renderNote(null);
    }
    iso = scene;
    clearIso();
    const laneIds = scene.lanes.map((_, i) => `iso:lane:${i}`);
    const laneEls = scene.lanes.map((l, i) => isoLabel(laneIds[i]!, 'group open', `<div class="l1">${esc(l.name)}</div>`));
    const nodeEls = scene.nodes.map((n) => isoLabel(`iso:${n.id}`, `leaf${n.role === 'context' ? ' ctx' : ''}`,
      `<div class="l1"><span class="name">${esc(n.name)}</span></div>${n.sub ? `<div class="l2">${esc(n.sub)}</div>` : ''}`));
    cy.batch(() => {
      scene.lanes.forEach((l, i) => {
        const need = textWidth(laneEls[i]!) + 24;
        cy.add({
          group: 'nodes', data: { id: laneIds[i], w: GROUP_W, h: GROUP_H, minW: need, label: l.name },
          classes: ['iso', 'lane', `layer-${l.layer}`], selectable: false,
        });
      });
      scene.nodes.forEach((n, i) => {
        if (cy.getElementById(`iso:${n.id}`).nonempty()) return; // defensa: un id repetido haría fallar el lote
        const w = Math.max(TYPE_MIN_W, textWidth(nodeEls[i]!) + 24);
        cy.add({
          group: 'nodes',
          data: { id: `iso:${n.id}`, parent: n.lane === undefined ? undefined : laneIds[n.lane], w, h: TYPE_H, minW: 0, label: n.name },
          position: { x: n.x, y: n.y },
          // en un ciclo no hay origen ni destino de una regla: sin borde rojo ni selección
          classes: ['iso', ...(scene.lanes.length > 0 ? [`iso-${n.role}`] : []), ...(n.role === 'context' ? ['vc-context'] : [])],
          selectable: false,
        });
      });
      for (const e of scene.edges) {
        if (cy.getElementById(e.id).nonempty()) continue;
        cy.add({
          group: 'edges',
          data: {
            id: e.id, source: `iso:${e.from}`, target: `iso:${e.to}`, label: e.midLabel, sourceLabel: e.sourceLabel,
            srcOffset: sourceOffset(e.sourceLabel, tokens['font-sans'] || 'sans-serif'),
          },
          classes: [e.confidence, 'iso', ...(e.violation ? ['violation'] : []), ...(e.role === 'context' ? ['vc-context'] : []),
            ...(e.midLabel === '↻ ciclo' ? ['cycle'] : [])],
          selectable: false,
        });
      }
    });
    isoLettering.textContent = scene.lettering;
    isoRuleText.textContent = scene.rule;
    isoChrome.hidden = false;
    mapLettering.hidden = true;
    scheduleLabels();
    reframe(cy.elements('.iso'));
    announce(`${scene.lettering}. ${scene.rule}`);
  };

  const showFull = (): void => {
    if (!iso) return;
    stopMotion();
    iso = null;
    clearIso();
    cy.elements('.vc-off').removeClass('vc-off');
    inner.classList.remove('iso-mode');
    isoChrome.hidden = true;
    mapLettering.hidden = false;
    if (savedView) {
      const v = savedView;
      programmaticView(() => cy.viewport({ zoom: v.zoom, pan: v.pan }));
      savedView = null;
    }
    if (pending) {
      const p = pending;
      pending = null;
      render(p.reason);
      pulseChanged(p.prev, snapshot, p.changed);
    } else emitSelect();
    scheduleLabels();
  };
  const exitIsolated = (): void => {
    if (!iso) return;
    showFull();
    for (const cb of exitListeners) cb();
  };
  isoExit.addEventListener('click', () => {
    exitIsolated();
    container.focus({ preventScroll: true });
  });

  // --- pulso de «modificado» (§7) ------------------------------------------------------------
  const tickPulse = (): void => {
    const now = Date.now();
    cy.batch(() => {
      for (const [id, start] of pulses) {
        const el = cy.getElementById(id);
        const phase = Math.floor((now - start) / PULSE_MS);
        if (el.empty() || phase >= PULSE_PHASES || prefersReducedMotion()) {
          el.removeClass('pulse-dim');
          pulses.delete(id);
        } else if (phase % 2 === 0) el.addClass('pulse-dim');
        else el.removeClass('pulse-dim');
      }
    });
    if (pulses.size === 0 && pulseTimer !== undefined) {
      clearInterval(pulseTimer);
      pulseTimer = undefined;
    }
  };
  /** Pulso de los nodos modificados en `changed` que se ven ahora. */
  const pulseChanged = (prev: ProjectSnapshot, s: ProjectSnapshot, changed?: ReadonlySet<NodeId>): void => {
    if (!changed || changed.size === 0) return;
    const byId = new Map<NodeId, { parent: NodeId | null }>();
    for (const n of s.nodes) byId.set(n.id, n);
    for (const n of s.ghosts) byId.set(n.id, n);
    for (const n of prev.nodes) if (!byId.has(n.id)) byId.set(n.id, n);
    const targets = new Set<NodeId>();
    for (const id of changed) {
      const v = visibleFor(id, byId);
      if (v !== null && viewById.get(v)?.change === 'modified') targets.add(v);
    }
    startPulse(targets);
  };
  /** En la vista aislada el mapa no se repinta, pero la barra y el inspector siguen al día. */
  const notifyHidden = (): void => {
    const g = visibleGraph(snapshot, state);
    for (const cb of renderListeners) cb(g);
  };

  const startPulse = (ids: Iterable<NodeId>): void => {
    if (prefersReducedMotion()) return;
    const now = Date.now();
    for (const id of ids) pulses.set(id, now);
    if (pulses.size === 0) return;
    tickPulse();
    pulseTimer ??= setInterval(tickPulse, PULSE_MS / 4);
  };

  /** Nodo visible que representa a `id` (él mismo o su ancestro más cercano que se ve). */
  const visibleFor = (id: NodeId, byId: Map<NodeId, { parent: NodeId | null }>): NodeId | null => {
    let cur: NodeId | null = id;
    const seen = new Set<NodeId>();
    while (cur !== null && !seen.has(cur)) {
      if (viewById.has(cur)) return cur;
      seen.add(cur);
      cur = byId.get(cur)?.parent ?? null;
    }
    return null;
  };

  // --- zoom semántico ----------------------------------------------------------------------
  let zoomTimer: ReturnType<typeof setTimeout> | undefined;
  const onZoomSettled = (): void => {
    if (iso) return;
    const z = cy.zoom();
    const vw = cy.width();
    const vh = cy.height();
    if (z > ZOOM_EXPAND) {
      zone = 'in';
      const area = vw * vh;
      const toOpen = current.nodes.filter((n) => {
        if (n.kind !== 'group' || n.expanded || !canToggle(n)) return false;
        const bb = cy.getElementById(n.id).renderedBoundingBox({});
        const ix = Math.max(0, Math.min(bb.x2, vw) - Math.max(bb.x1, 0));
        const iy = Math.max(0, Math.min(bb.y2, vh) - Math.max(bb.y1, 0));
        return (ix * iy) / area > 0.4;
      });
      if (toOpen.length > 0) {
        for (const n of toOpen) state.expanded.add(n.id);
        render('view');
      }
    } else if (z < ZOOM_COLLAPSE) {
      if (zone !== 'out') {
        // al cruzar el umbral se cierra el nivel abierto más profundo
        const open = current.nodes.filter((n) => n.expanded && !n.isLane && state.expanded.has(n.id));
        const depth = (n: ViewNode): number => {
          let d = 0;
          for (let p = n.parent; p !== null; p = viewById.get(p)?.parent ?? null) d++;
          return d;
        };
        const max = Math.max(-1, ...open.map(depth));
        const toClose = open.filter((n) => depth(n) === max);
        if (toClose.length > 0) {
          for (const n of toClose) state.expanded.delete(n.id);
          render('view');
        }
      }
      zone = 'out';
    } else zone = 'mid';
  };
  cy.on('zoom', () => {
    if (programmatic || iso) return; // encuadres propios y vista aislada: no abren ni cierran nada
    if (zoomTimer !== undefined) clearTimeout(zoomTimer);
    zoomTimer = setTimeout(() => {
      updateAmbiguousPadding();
      onZoomSettled();
    }, 250);
  });

  // --- teclado (§6: mover el foco con el teclado selecciona) -------------------------------
  const DIRS: Record<string, [number, number]> = {
    ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1],
  };
  const order = (): NodeId[] => current.nodes.filter((n) => !n.isLane).map((n) => n.id);
  const onCanvasKey = (ev: KeyboardEvent): void => {
    if (iso) return;
    const ids = order();
    if (ids.length === 0) return;
    const cur = state.selected;
    if (ev.key === 'Tab') {
      const i = cur === null ? -1 : ids.indexOf(cur);
      const next = ev.shiftKey ? i - 1 : i + 1;
      // al pasar del último (o del primero) el foco sale del lienzo
      if ((ev.shiftKey && cur === null) || next < 0 || next >= ids.length) return;
      ev.preventDefault();
      select(ids[next]!, { reveal: true });
      return;
    }
    const dir = DIRS[ev.key];
    if (dir) {
      ev.preventDefault();
      if (cur === null) return select(ids[0]!, { reveal: true });
      const from = cy.getElementById(cur);
      if (from.empty()) return select(ids[0]!, { reveal: true });
      const p = from.position();
      let best: NodeId | null = null;
      let bestScore = Infinity;
      for (const id of ids) {
        if (id === cur) continue;
        const q = cy.getElementById(id).position();
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const along = dx * dir[0] + dy * dir[1];
        if (along <= 1) continue;
        const across = Math.abs(dx * dir[1] - dy * dir[0]);
        const score = along + 2 * across;
        if (score < bestScore) {
          bestScore = score;
          best = id;
        }
      }
      if (best !== null) select(best, { reveal: true });
      return;
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && cur !== null) {
      const n = viewById.get(cur);
      if (n && canToggle(n)) {
        ev.preventDefault();
        toggleExpanded(cur);
      }
    }
  };
  container.addEventListener('keydown', onCanvasKey);
  const onDocKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape') return;
    if (isTyping(ev.target)) return;
    if (iso) exitIsolated();
    else select(null);
  };
  document.addEventListener('keydown', onDocKey);

  // --- tema: los tokens CSS cambian con el sistema ------------------------------------------
  const queries = ['(prefers-color-scheme: dark)', '(prefers-contrast: more)'].map((q) => matchMedia(q));
  const restyle = (): void => {
    tokens = readTokens();
    cy.style(buildStyle(tokens, ambiguousPad));
  };
  for (const q of queries) q.addEventListener('change', restyle);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const onMotion = (): void => tickPulse();
  motion.addEventListener('change', onMotion);

  const toggleExpanded = (id: NodeId): void => {
    if (state.expanded.has(id)) state.expanded.delete(id);
    else state.expanded.add(id);
    render('view', id, 'reframe');
  };

  render('init');

  return {
    update(s, changed) {
      const prev = snapshot;
      snapshot = s;
      if (iso) {
        pending ??= { reason: 'patch', prev, changed: new Set() };
        for (const id of changed ?? []) pending.changed.add(id);
        notifyHidden();
        return;
      }
      render('patch');
      pulseChanged(prev, s, changed);
    },
    setOrigins(origins) {
      state.origins = new Set(origins);
      if (iso) {
        pending ??= { reason: 'view', prev: snapshot, changed: new Set() };
        pending.reason = 'view';
        notifyHidden();
      } else render('view');
    },
    getViewState() {
      return { expanded: new Set(state.expanded), origins: new Set(state.origins), selected: state.selected };
    },
    toggleExpanded,
    expandAndSelect(ancestors, id) {
      exitIsolated();
      let opened = false;
      for (const a of ancestors) {
        if (!state.expanded.has(a)) {
          state.expanded.add(a);
          opened = true;
        }
      }
      if (opened) render('view', ancestors[ancestors.length - 1]);
      select(id, { reveal: true });
    },
    select: (id) => {
      exitIsolated();
      select(id, { reveal: true });
    },
    showIsolated,
    showFull,
    isIsolated: () => iso !== null,
    onExitIsolated(cb) {
      exitListeners.add(cb);
      return () => exitListeners.delete(cb);
    },
    setNoteProvider(fn) {
      noteProvider = fn;
      if (!iso) applyFocus();
    },
    onSelect(cb) {
      selectListeners.add(cb);
      return () => selectListeners.delete(cb);
    },
    onRender(cb) {
      renderListeners.add(cb);
      cb(current);
      return () => renderListeners.delete(cb);
    },
    destroy() {
      if (pulseTimer !== undefined) clearInterval(pulseTimer);
      if (zoomTimer !== undefined) clearTimeout(zoomTimer);
      if (reframeTimer !== undefined) clearTimeout(reframeTimer);
      if (labelsFrame !== 0) cancelAnimationFrame(labelsFrame);
      document.removeEventListener('keydown', onDocKey);
      container.removeEventListener('keydown', onCanvasKey);
      for (const q of queries) q.removeEventListener('change', restyle);
      motion.removeEventListener('change', onMotion);
      cy.destroy();
      container.replaceChildren();
    },
  };
}

