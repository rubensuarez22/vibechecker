// Lienzo de Estructura: Cytoscape (nodos compuestos, fcose) + capa HTML con las etiquetas de los nodos.
// Estilo: docs/design/estilo-elegido.md (§4–§7). La lógica de qué se ve vive en view.ts (pura).
import cytoscape, { type Core, type ElementDefinition, type NodeSingular } from 'cytoscape';
import fcose from 'cytoscape-fcose';
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { NodeId, Origin } from '../src/model/graph.js';
import {
  DEFAULT_ORIGINS, HEALTH_WORD, healthSummary, nodeSubtitle, visibleGraph,
  type ViewEdge, type ViewNode, type ViewState,
} from './view.js';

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

/** Relleno de la etiqueta «?» para que su objetivo de clic mida ≥ 20 px en pantalla a cualquier zoom. */
const ambiguousPadFor = (zoom: number): number => Math.max(AMBIGUOUS_PAD, Math.ceil((MIN_TARGET_PX / zoom - 11) / 2));

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const healthClass = (h: string): string => (h === 'no-data' ? 'nodata' : h);

function edgeLabel(e: ViewEdge): string {
  const parts: string[] = [];
  if (e.violation) parts.push(e.violation);
  if (e.confidence === 'ambiguous') parts.push('?');
  if (e.inCycle) parts.push('↻ ciclo');
  if (e.awaiting) parts.push('⧖ esperando confirmación');
  if (e.count > 1) parts.push(`×${e.count}`);
  // «?» solo: espacios finos para que el objetivo de clic mida al menos 20 × 20 px
  if (parts.length === 1 && parts[0] === '?') return ' ? ';
  return parts.join(' · ');
}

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
    const guessed = n.layer !== undefined && n.layerGuessed ? ' · adivinada' : '';
    if (n.isLane) return `<div class="l1">${esc(`${n.label}${guessed}`)}</div>${badge}`;
    let l2: string;
    {
      const capas = n.layer !== undefined ? `capa ${n.layerName ?? n.layer}${guessed}` : n.anyLayerGuessed ? 'capas adivinadas' : '';
      l2 = ['Grupo', `${n.typeCount} ${n.typeCount === 1 ? 'tipo' : 'tipos'}`, capas].filter(Boolean).join(' · ');
    }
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
        label: 'data(label)', 'font-family': font, 'font-size': 11, 'font-weight': 500, color: t.text,
        'text-background-color': t.surface, 'text-background-opacity': 1, 'text-background-padding': 3,
        'text-border-width': 1, 'text-border-color': t.border, 'text-border-opacity': 1,
        'text-background-shape': 'roundrectangle', 'text-events': 'yes', 'overlay-opacity': 0,
      },
    },
    { selector: 'edge[label = ""]', style: { 'text-background-opacity': 0, 'text-border-opacity': 0 } },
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
  ];
  return style as unknown as cytoscape.StylesheetJson;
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
  container.append(cyEl, labels, live);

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
    if (sel?.kind === 'node') live.textContent = `Seleccionado: ${describeNode(sel.node)}`;
    else if (sel?.kind === 'edge') live.textContent = 'Flecha seleccionada';
    for (const cb of selectListeners) cb(sel);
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
    if (ev.target === cy) select(null);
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
  };
  const placeLabels = (): void => {
    labelsFrame = 0;
    for (const [id, el] of labelEls) {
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
  const render = (reason: 'init' | 'view' | 'patch', focus?: NodeId): void => {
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
      for (const e of g.edges) {
        const data = { id: e.id, source: e.from, target: e.to, label: edgeLabel(e) };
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

    if (reason === 'init') runLayout(true, () => programmaticView(() => fitCapped(cy.elements(), FIT_MAX_ZOOM)));
    else if (reason === 'view' && added.length > 0) runLayout(false, focus ? () => keepInView(focus) : undefined);
    else if (reason === 'view' && focus) keepInView(focus);
    scheduleLabels();

    // la selección sigue si su elemento sigue visible
    if (state.selected !== null && !viewById.has(state.selected)) select(null);
    else if (selectedEdge !== null && !edgeById.has(selectedEdge)) select(null);
    else emitSelect();
    for (const cb of renderListeners) cb(g);
  };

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
    if (programmatic) return; // encuadres propios: no abren ni cierran nada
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
    const t = ev.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
    select(null);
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
    render('view', id);
  };

  render('init');

  return {
    update(s, changed) {
      const prev = snapshot;
      snapshot = s;
      render('patch');
      if (changed && changed.size > 0) {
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
      }
    },
    setOrigins(origins) {
      state.origins = new Set(origins);
      render('view');
    },
    getViewState() {
      return { expanded: new Set(state.expanded), origins: new Set(state.origins), selected: state.selected };
    },
    toggleExpanded,
    expandAndSelect(ancestors, id) {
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
    select: (id) => select(id, { reveal: true }),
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

