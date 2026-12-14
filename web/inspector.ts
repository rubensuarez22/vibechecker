// Inspector (doc de estilo §9): cajetín, selector de capa (grupos), salud, violaciones, sin resolver,
// conexiones, funciones y «Abrir en Xcode». La lógica vive en inspectorModel.ts (pura); aquí solo DOM.
import type { ProjectSnapshot } from '../src/core/snapshot.js';
import type { Confidence, NodeId } from '../src/model/graph.js';
import { post } from './api.js';
import { h, platform, preserveFocus } from './dom.js';
import type { Selection } from './canvas.js';
import type { ViewEdge, ViewNode } from './view.js';
import { edgeInspectorModel, editorLabel, inspectorModel, layerChoice, type InspectorModel } from './inspectorModel.js';

export interface Inspector {
  setSnapshot(s: ProjectSnapshot): void;
  setGraph(g: { nodes: ViewNode[]; edges: ViewEdge[] }): void;
  setSelection(sel: Selection): void;
}

const HINT = 'Tab recorre · / busca · Esc deselecciona';
const SVG = 'http://www.w3.org/2000/svg';
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Muestra de línea de 28 px con el trazo de la confianza (sólida, discontinua, de puntos). */
function swatch(c: Confidence): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '8');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('vc-swatch');
  const line = document.createElementNS(SVG, 'line');
  line.setAttribute('x1', '1');
  line.setAttribute('x2', '27');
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

const GLYPH_CLASS: Record<string, string> = { '●': 'h-ok', '▲': 'h-attention', '✕': 'h-risk', '◌': 'h-nodata nodata', '⧖': 'h-stale' };

function section(title: string, ...body: (Node | null)[]): HTMLElement {
  return h('section', { class: 'vc-sec' }, h('h3', {}, title), ...body);
}

export function createInspector(host: HTMLElement): Inspector {
  let snapshot: ProjectSnapshot | null = null;
  let graph: { nodes: ViewNode[]; edges: ViewEdge[] } = { nodes: [], edges: [] };
  let sel: Selection = null;
  /** Mensajes de error que deben sobrevivir a un repintado (por nodo). */
  const errors = new Map<string, string>();

  const errorLine = (key: string): HTMLElement | null => {
    const msg = errors.get(key);
    return msg === undefined ? null : h('p', { class: 'vc-error', role: 'alert' }, msg);
  };

  const footer = (...buttons: (Node | null)[]): HTMLElement =>
    h('footer', { class: 'vc-foot' }, ...buttons, h('p', { class: 'vc-hint' }, HINT));

  const renderEmpty = (): void => {
    host.replaceChildren(
      h('p', { class: 'vc-muted vc-empty' }, 'Selecciona un tipo, una función o una flecha para ver sus detalles.'),
      footer(),
    );
  };

  const layerSelect = (s: ProjectSnapshot, id: NodeId): HTMLElement | null => {
    const c = layerChoice(s, id);
    if (!c) return null;
    const select = h('select', { id: 'vc-layer-select', 'data-key': 'layer' });
    if (c.current === null) select.append(h('option', { value: '', disabled: true, selected: true }, 'Elige una capa'));
    for (const o of c.options) {
      const guessed = o.id === c.current && !c.confirmed ? ' (adivinada)' : '';
      select.append(h('option', { value: o.id, selected: o.id === c.current }, `${o.name}${guessed}`));
    }
    const key = `layer:${id}`;
    select.addEventListener('change', () => {
      const layerId = select.value;
      select.disabled = true;
      errors.delete(key);
      post('/api/layers', { folder: c.folder, layerId })
        // el patch con la config nueva repinta; si no llegara, se repinta igual en 3 s
        .then(() => setTimeout(render, 3000))
        .catch((e: unknown) => {
          // 409: la config no se pudo leer o escribir; el servidor explica por qué
          errors.set(key, `No se pudo asignar la capa: ${errorText(e)}`);
          render();
        });
    });
    return h('div', { class: 'vc-layer' },
      h('label', { for: 'vc-layer-select' }, 'Esta carpeta es la capa…'),
      select,
      c.confirmed ? null : h('p', { class: 'vc-hint' }, 'Adivinada por el nombre de la carpeta'),
      errorLine(key));
  };

  const openButton = (m: InspectorModel): HTMLElement | null => {
    if (!m.canOpen || !m.node || !snapshot) return null;
    const btn = h('button', { type: 'button', class: 'vc-btn primary', 'data-key': 'open' }, editorLabel(m.node, snapshot.config, platform()));
    const key = `open:${m.id}`;
    btn.addEventListener('click', () => {
      btn.disabled = true;
      errors.delete(key);
      post('/api/open', { nodeId: m.id })
        .catch((e: unknown) => errors.set(key, errorText(e)))
        .finally(() => render());
    });
    return h('div', {}, btn, errorLine(key));
  };

  const renderNode = (s: ProjectSnapshot, id: NodeId): void => {
    const m = inspectorModel(s, id);
    const sub = h('p', { class: 'vc-sub' });
    if (m.context) sub.append(`${m.context} · `);
    sub.append(h('span', { class: m.change.changed ? 't-orange' : '' }, m.change.text));
    const titleBlock = h('div', { class: 'vc-titleblock' },
      h('p', { class: 'vc-lettering' }, m.kicker),
      h('h2', { class: m.kind === 'group' || m.kind === 'lane' ? '' : 'mono' }, m.title),
      sub);

    const parts: (HTMLElement | null)[] = [titleBlock];
    if (m.kind === 'group') parts.push(layerSelect(s, id));
    if (m.health.length > 0) {
      parts.push(section('Salud', h('ul', { class: 'vc-rows' }, ...m.health.map((l) =>
        h('li', {},
          h('span', { class: `glyph ${GLYPH_CLASS[l.glyph] ?? ''}`, 'aria-hidden': 'true' }, l.glyph),
          ` ${l.label} ${l.value} `,
          h('span', { class: 'vc-muted' }, `· ${l.word}`))))));
    }
    if (m.kind !== 'ghost' && m.kind !== 'lane' && m.kind !== 'unknown') {
      parts.push(section(`Violaciones (${m.violations.length})`, m.violations.length === 0
        ? h('p', { class: 'vc-muted' }, 'Ninguna')
        : h('ul', { class: 'vc-rows' }, ...m.violations.map((v) =>
          h('li', {}, h('span', { class: 't-red', 'aria-label': 'Violación:' }, '✕'), ` ${v}`)))));
      if (m.unresolved.length > 0) {
        parts.push(section(`Sin resolver (${m.unresolved.length})`,
          h('ul', { class: 'vc-rows' }, ...m.unresolved.map((u) => h('li', {}, u)))));
      }
      const c = m.connections;
      parts.push(section('Conexiones',
        h('p', {}, `Usado por ${c.usedBy} · usa ${c.uses}`),
        h('ul', { class: 'vc-rows' },
          h('li', {}, swatch('confirmed'), ` ${plural(c.confirmed, 'confirmada', 'confirmadas')}`),
          h('li', {}, swatch('probable'), ` ${plural(c.probable, 'probable', 'probables')}`),
          h('li', {}, swatch('ambiguous'), ` ${plural(c.ambiguous, 'ambigua', 'ambiguas')} ?`))));
      if (m.functions.length > 0) {
        parts.push(section('Funciones',
          h('ul', { class: 'vc-rows mono' }, ...m.functions.map((f) => h('li', {}, f.label)))));
      }
    }
    parts.push(footer(openButton(m)));
    host.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
  };

  const renderEdge = (s: ProjectSnapshot, e: ViewEdge): void => {
    const label = (id: NodeId): string => graph.nodes.find((n) => n.id === id)?.label ?? id;
    const m = edgeInspectorModel(s, e.edgeIds ?? [], { from: label(e.from), to: label(e.to) });
    const word = e.count === 1 ? 'flecha' : `${e.count} flechas`;
    host.replaceChildren(
      h('div', { class: 'vc-titleblock' },
        h('p', { class: 'vc-lettering' }, word),
        h('h2', {}, m.title),
        h('p', { class: 'vc-sub' }, e.kinds.join(' · '))),
      section('Referencias', h('ul', { class: 'vc-rows vc-edge-rows' }, ...m.rows.map((r) =>
        h('li', {},
          h('div', {}, swatch(r.confidence), ` ${r.text}`),
          r.awaiting ? h('div', { class: 'vc-muted' }, h('span', { class: 'h-stale' }, '⧖'), ' esperando confirmación') : null,
          r.violation ? h('div', { class: 't-red' }, `✕ ${r.violation}`) : null,
          r.candidates.length > 0
            ? h('div', { class: 'vc-cands' }, h('span', { class: 'vc-muted' }, `Candidatas (${r.candidates.length}):`),
              h('ul', { class: 'mono' }, ...r.candidates.map((c) => h('li', {}, c))))
            : null)))),
      footer(),
    );
  };

  const render = (): void => {
    preserveFocus(host, () => {
      if (!snapshot || sel === null) return renderEmpty();
      if (sel.kind === 'node') renderNode(snapshot, sel.node.id);
      else renderEdge(snapshot, sel.edge);
    });
  };

  renderEmpty();
  return {
    setSnapshot(s) {
      snapshot = s;
      render();
    },
    setGraph(g) {
      graph = g;
      if (sel?.kind === 'edge') {
        const cur = sel.edge.id;
        const e = g.edges.find((x) => x.id === cur);
        if (e) sel = { kind: 'edge', edge: e };
        render();
      }
    },
    setSelection(next) {
      sel = next;
      render();
    },
  };
}
