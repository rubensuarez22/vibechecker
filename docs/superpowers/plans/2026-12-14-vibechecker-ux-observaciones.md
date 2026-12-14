# VibeChecker · Ronda de UX 1 (Observaciones + Corte): plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Cuándo:** después de cerrar la etapa 1 (Tarea 14 y su revisión). No empieces mientras la sesión de la etapa 1 siga trabajando en `etapa-1`.

**Goal:** Que una violación de capas se entienda sin salir de VibeChecker. Una lista dice qué hay que revisar con una frase («`PlaceOrderUseCase` usa `OrderRepositorying`, declarado en Data · `PlaceOrderUseCase.swift:29`»). Al elegir una, se aíslan las dos piezas y se enseña la línea de código. En el mapa completo, seleccionar algo atenúa lo que no tiene relación y cuelga la explicación del origen.

**Spec visual:** `docs/design/estilo-elegido.md` §12 (manda sobre §5, §6, §8 y §9 donde choque). **Auditoría:** `docs/design/ronda-ux-1-auditoria.md`. **Figma:** página «Ronda UX 1 — Violaciones y ruido», nodos `19:306` (Observaciones) y `19:3` (Corte).

**Architecture:** Todo lo que decide qué se muestra es una función pura en `web/*.ts` y se prueba en `test/web` con el proyecto `fixtures/swift/Basic` real, como ya hacen `view.test.ts` e `inspector.test.ts`. El DOM y Cytoscape solo dibujan lo que devuelven esos modelos. El único cambio de servidor es una ruta de solo lectura, `GET /api/source`, para el extracto de código.

**Tech Stack:** el de la etapa 1, sin dependencias nuevas.

## Global Constraints

- Las de la etapa 1 siguen vigentes, en especial:
  - el servidor escucha solo en `127.0.0.1` y toda ruta exige la llave;
  - nada sale a servicios externos;
  - ningún estado se comunica solo con color;
  - la certeza se declara siempre.
- **Nunca se dice que Xcode revisa las capas.** Las reglas son de VibeChecker. El índice de Xcode solo confirma a qué tipo apunta un nombre. Cualquier texto nuevo pasa esta prueba.
- `GET /api/source` solo devuelve líneas de archivos que aparecen en `snapshot.nodes[].file` y que están dentro de `snapshot.root`. Como mucho devuelve 7 líneas por petición.
- No hay cambios en `src/model` ni en el núcleo de análisis: todo sale del `ProjectSnapshot` que ya existe.
- Un commit por tarea, con el trailer de coautoría del entorno.

## Datos reales de `Basic` que usan las pruebas

Sin capa exacta (`exact: false`), `Basic` produce:

| Arista | De → a | Tipo | Confianza | Evidencia |
|---|---|---|---|---|
| 1 | `CheckoutViewModel.backdoor` → `OrderRepository` | `creates` | probable | `CheckoutViewModel.swift:3` |
| 2 | `CheckoutViewModel.caches` → `Cache` | `uses` | probable | `CheckoutViewModel.swift:4` |
| 3 | `CheckoutViewModel.warm()` → `Cache.load()` | `calls` | ambigua (candidatos `Cache.load()` y `Store.load()`) | `CheckoutViewModel.swift:15` |

Las tres son violaciones `presentation → data`. Hay un ciclo: `[Cache, Store]`. Las capas son adivinadas (`confirmed: false`).

Agrupadas por pareja de tipos, salen **3 observaciones**, en este orden:
1. `CheckoutViewModel usa Cache` (2 referencias, ambigua);
2. `CheckoutViewModel.backdoor crea OrderRepository` (1 referencia, probable);
3. ciclo `Cache ↻ Store`.

## Estructura de archivos

| Archivo | Cambio |
|---|---|
| `web/observations.ts` | **nuevo.** `observations()`, `certaintyText()`, `ruleText()` |
| `web/focus.ts` | **nuevo.** `focusSet()` e `isolatedView()` |
| `web/observationsPanel.ts` | **nuevo.** DOM del panel (listbox) |
| `web/view.ts` | `edgeLabels()` reemplaza la etiqueta larga; `guessNotice()`; las franjas sin «adivinada» |
| `web/inspectorModel.ts` | `observationInspectorModel()`; salud agrupada |
| `web/topbarModel.ts` | `certaintyChip()`, `filtersLabel()` |
| `web/canvas.ts` | etiqueta anclada al origen, atenuación, nota anclada, vista aislada, reencuadre |
| `web/inspector.ts`, `web/topbar.ts`, `web/main.ts`, `web/index.html`, `web/styles.css` | cablear |
| `src/server/server.ts` | `GET /api/source` |
| `test/web/observations.test.ts`, `test/web/focus.test.ts` | **nuevos** |
| `test/web/view.test.ts`, `test/web/inspector.test.ts`, `test/server/server.test.ts` | ampliar |

---

### Task 1: Modelo de observaciones

**Files:**
- Create: `web/observations.ts`
- Test: `test/web/observations.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
// test/web/observations.test.ts
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProjectSession } from '../../src/core/session.js';
import type { ProjectSnapshot } from '../../src/core/snapshot.js';
import { observations } from '../../web/observations.js';

const BASIC = fileURLToPath(new URL('../../fixtures/swift/Basic/', import.meta.url));
const CVM_FILE = 'Sources/Basic/Presentation/CheckoutViewModel.swift';
let session: ProjectSession;
let snap: ProjectSnapshot;
beforeAll(async () => {
  session = await ProjectSession.open(BASIC, { watch: false, exact: false });
  snap = session.snapshot();
});
afterAll(async () => { await session.close(); });

describe('observations', () => {
  it('groups violations by pair of types, most references first, then cycles', () => {
    const obs = observations(snap, new Set(['production']));
    expect(obs.map((o) => o.title)).toEqual([
      'CheckoutViewModel usa Cache',
      'CheckoutViewModel.backdoor crea OrderRepository',
      'Cache ↻ Store',
    ]);
    expect(obs.map((o) => o.kind)).toEqual(['layer', 'layer', 'cycle']);
  });

  it('describes a single-reference violation with file, line, layers and confidence', () => {
    const o = observations(snap, new Set(['production']))[1]!;
    expect(o).toMatchObject({
      kind: 'layer', fromName: 'CheckoutViewModel.backdoor', verb: 'crea', toName: 'OrderRepository',
      fromLayer: 'Presentation', toLayer: 'Data', confidence: 'probable',
      refs: [{ file: CVM_FILE, line: 3 }],
    });
    expect(o.subtitle).toBe('Rompe capas: Presentation usa Data');
  });

  it('a grouped violation takes the worst confidence and keeps every reference', () => {
    const o = observations(snap, new Set(['production']))[0]!;
    expect(o.confidence).toBe('ambiguous');
    expect(o.refs.map((r) => r.line)).toEqual([4, 15]);
    expect(o.candidates).toEqual(['Cache.load()', 'Store.load()']);
  });

  it('respects origin filters: nothing from tests or debug unless shown', () => {
    const all = observations(snap, new Set(['production', 'test', 'debug', 'other-target']));
    expect(all.length).toBeGreaterThanOrEqual(3);
    expect(observations(snap, new Set(['production'])).every((o) => o.refs.every((r) => !r.file.startsWith('Tests/')))).toBe(true);
  });

  it('is empty when the snapshot has no violations nor cycles', () => {
    expect(observations({ ...snap, violations: [], cycles: [] }, new Set(['production']))).toEqual([]);
  });
});
```

- [ ] **Step 2: Correr la prueba y verla fallar**

Run: `npx vitest run test/web/observations.test.ts`
Expected: FAIL (`Cannot find module '../../web/observations.js'`).

- [ ] **Step 3: Implementación mínima**

En `web/observations.ts`:
- Exporta `interface Observation`, con los campos:
  - `id`;
  - `kind: 'layer' | 'unresolved-layer' | 'cycle'`;
  - `title`, `fromName`, `verb`, `toName`;
  - `fromId`, `toId` (nodos tipo);
  - `fromLayer?`, `toLayer?`, `subtitle`;
  - `confidence`;
  - `refs: { edgeId?: string; file: string; line: number }[]`;
  - `candidates: string[]`;
  - `cycle?: NodeId[]`.
- Exporta `observations(s, origins)`.
- Reutiliza, moviéndolos de `web/inspectorModel.ts` a un módulo compartido, por ejemplo `web/names.ts`:
  - `VERB`, `displayName`, `typeName` y `layerNameOf`.
- **Agrupación:** las violaciones con arista se agrupan por la pareja `(tipo de from, tipo de to)`.
  - Si el grupo tiene una sola referencia, el título usa `displayName` y el verbo de su `kind`: `CheckoutViewModel.backdoor crea OrderRepository`.
  - Si tiene varias, usa los nombres de tipo y el verbo `usa`: `CheckoutViewModel usa Cache`.
- **Confianza:** la peor del grupo, en el orden `ambiguous` < `probable` < `confirmed`. Para una ambigua, `candidates` son los `displayName` de `edge.candidates`, sin repetir.
- **Llamadas sin resolver** (`viol.unresolved`): `kind: 'unresolved-layer'`, con el título de `unresolvedText`.
- **Ciclos:** `title` es la lista de nombres unida con `' ↻ '`. Las `refs` son la evidencia de la primera arista entre dos tipos del ciclo.
- **Filtro de origen:** se descarta una observación si su `from` o su `to` no pasa el filtro (la misma regla `passes` de `view.ts`).
- **Orden:**
  1. `layer`, después `unresolved-layer`, después `cycle`;
  2. dentro de cada tipo, más `refs` primero;
  3. a igual número, `refs[0].file` y `refs[0].line` ascendentes.

- [ ] **Step 4: Correr la prueba y verla pasar**

Run: `npx vitest run test/web/observations.test.ts test/web/inspector.test.ts`
Expected: PASS. `inspector.test.ts` sigue verde después de mover los ayudantes.

- [ ] **Step 5: Commit** — `feat(web): observations model for layer violations and cycles`

---

### Task 2: Textos de certeza y de regla

**Files:**
- Modify: `web/observations.ts`
- Test: `test/web/observations.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
import { certaintyText, ruleText } from '../../web/observations.js';

describe('certaintyText', () => {
  it('never says Xcode checks layers', () => {
    for (const c of ['confirmed', 'probable', 'ambiguous'] as const) {
      const t = certaintyText(c, ['Cache.load()', 'Store.load()']);
      expect(t.long).not.toMatch(/Xcode (revisa|detecta|comprueba)/);
      expect(t.short).not.toMatch(/compila .*para confirmar(la|las)? (la )?(violación|regla)/);
    }
  });
  it('explains each confidence', () => {
    expect(certaintyText('confirmed').long).toBe('Confirmada con el índice de Xcode.');
    expect(certaintyText('probable').long).toBe(
      'Se resolvió por nombre: coincide con un solo tipo del proyecto. El índice que Xcode genera al compilar confirmaría la referencia. La regla de capas siempre la revisa VibeChecker.');
    expect(certaintyText('ambiguous', ['Cache.load()', 'Store.load()']).long).toBe(
      'El nombre coincide con 2 tipos: Cache.load() y Store.load(). El índice de Xcode diría cuál es.');
    expect(certaintyText('probable').short).toBe(
      'Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada.');
  });
});

describe('ruleText', () => {
  it('names the guessed folders once', () => {
    const o = observations(snap, new Set(['production']))[1]!;
    expect(ruleText(snap, o)).toBe('Presentation no puede depender de Data. Capas adivinadas por carpeta: Sources/Basic/Presentation y Sources/Basic/Data.');
  });
  it('a cycle explains why it matters', () => {
    const o = observations(snap, new Set(['production']))[2]!;
    expect(ruleText(snap, o)).toBe('Estos tipos se usan entre sí; ninguno se puede probar ni cambiar por separado.');
  });
});
```

- [ ] **Step 2: Correr y verla fallar.** Run: `npx vitest run test/web/observations.test.ts`. Expected: FAIL, porque `certaintyText` no existe.

- [ ] **Step 3: Implementar**
  - `certaintyText(c, candidates?)` devuelve `{ word, long, short }`. Los textos son los de `estilo-elegido.md` §12.4 y §12.5.
  - `ruleText(s, o)`:
    - las carpetas salen del `parent` de grupo de cada tipo;
    - con capas confirmadas en la config, termina en `Capas definidas en .vibechecker.json.`;
    - con capas adivinadas, termina en `Capas adivinadas por carpeta: A y B.`

- [ ] **Step 4: Correr y verla pasar.** Mismo comando. Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): certainty and rule texts that never credit Xcode with layer checks`

---

### Task 3: Etiquetas de flecha cortas y ancladas al origen

**Files:**
- Modify: `web/view.ts`, `web/canvas.ts`
- Test: `test/web/view.test.ts`

- [ ] **Step 1: Escribir la prueba que falla.** Sustituye la expectativa de `view.test.ts:85` (`'✕ Presentation → Data (rompe capas)'`) por:

```ts
import { edgeLabels } from '../../web/view.js';

it('violation label is short and anchored at the source', () => {
  // e: la flecha agregada Presentation -> Data con 3 violaciones (la misma de la prueba original)
  expect(edgeLabels(e)).toEqual({ source: '✕ 3 refs', mid: '? · 3 refs' });
});
it('single violation names the line', () => {
  expect(edgeLabels({ ...e, count: 1, confidence: 'probable', kinds: ['creates'], violationLine: 3 }))
    .toEqual({ source: '✕ crea · línea 3', mid: '' });
});
it('×N becomes "N refs"', () => {
  expect(edgeLabels({ ...e, violation: undefined, violationLine: undefined, count: 3, confidence: 'probable' }))
    .toEqual({ source: '', mid: '3 refs' });
});
it('ambiguous alone keeps the 20 × 20 target', () => {
  expect(edgeLabels({ ...e, violation: undefined, violationLine: undefined, count: 1, confidence: 'ambiguous' }).mid)
    .toBe(' ? ');
});
```

- [ ] **Step 2: Correr y verla fallar.** Run: `npx vitest run test/web/view.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implementar**
  - `ViewEdge.violation` pasa a ser `boolean`. Añade `violationLine?: number`, que solo existe si hay una única arista real.
  - `edgeLabels(e)` devuelve `{ source, mid }`:
    - `source` solo existe en violaciones;
    - `mid` lleva `?`, `↻ ciclo`, `⧖ esperando confirmación` y `N refs`, separados por ` · `.
  - En `canvas.ts`:
    - sustituye `edgeLabel()` por `data(midLabel)` + `source-label: data(sourceLabel)`;
    - estilo `source-text-offset: 24`, `source-text-background-color` y `source-text-border-color: red` (los equivalentes `source-text-*` de Cytoscape).
    - Comprueba en el navegador que la versión de Cytoscape instalada dibuja el fondo de `source-label`. Si no lo dibuja, pinta la etiqueta en la capa HTML `vc-labels`, colocada a 24 px del origen sobre la recta origen → destino.

- [ ] **Step 4: Correr y verla pasar.** Run: `npx vitest run test/web`. Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): short source-anchored violation labels and "N refs"`

---

### Task 4: «Adivinada» una vez por pantalla

**Files:**
- Modify: `web/view.ts`, `web/canvas.ts`, `web/inspectorModel.ts`
- Test: `test/web/view.test.ts`, `test/web/inspector.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
import { guessNotice } from '../../web/view.js';

it('says "capas adivinadas por carpeta" once, and lanes do not repeat it', () => {
  const g = visibleGraph(snap, { expanded: new Set([BASIC_GROUP, PRESENTATION, DATA]), origins: new Set(['production']), selected: null });
  expect(guessNotice(snap, g, ['MiApp', 'Basic'])).toBe('MiApp › Basic · capas adivinadas por carpeta');
  const lanes = g.nodes.filter((n) => n.isLane);
  expect(lanes.every((n) => !/adivinada/i.test(laneTitle(n)))).toBe(true);
});
it('no notice when every visible layer is confirmed', () => {
  const confirmed = { ...snap, config: { ...snap.config, layers: snap.config.layers.map((l) => ({ ...l, confirmed: true })) } };
  expect(guessNotice(confirmed, visibleGraph(confirmed, { expanded: new Set([BASIC_GROUP]), origins: new Set(['production']), selected: null }), ['MiApp'])).toBe('MiApp');
});
```

En `inspector.test.ts`, el `kindLine` del cajetín de `CheckoutViewModel` pasa a ser `'class · Presentation'`, sin `(adivinada)`.

- [ ] **Step 2: Correr y verla fallar.** Run: `npx vitest run test/web`. Expected: FAIL.

- [ ] **Step 3: Implementar**
  - `guessNotice(s, g, crumbs)` devuelve el texto de la rotulación del lienzo, con esta forma: los tramos de la ruta unidos con ` › `, y después ` · capas adivinadas por carpeta` si algún nodo visible tiene `layerGuessed`.
  - Exporta `laneTitle(n)`, que devuelve solo el nombre de la capa. `canvas.ts` lo usa en lugar de `${n.label}${guessed}`.
  - El selector de capa del inspector conserva su pista «Adivinada: elige la capa y pulsa Aplicar».

- [ ] **Step 4: Correr y verla pasar.** Mismo comando. Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): say "guessed" once per screen`

---

### Task 5: Enfoque y vista aislada (modelos puros)

**Files:**
- Create: `web/focus.ts`
- Test: `test/web/focus.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
import { describe, expect, it } from 'vitest';
import { focusSet, isolatedView } from '../../web/focus.js';
// g: grafo mínimo a mano (ViewNode/ViewEdge con lo imprescindible) A -> B -> C, D aislado, B -> E violación

describe('focusSet', () => {
  it('a selected node keeps itself, its direct neighbours and the edges between them', () => {
    expect(focusSet(g, { kind: 'node', id: 'B' })).toEqual({
      nodes: new Set(['A', 'B', 'C', 'E']), edges: new Set(['A->B', 'B->C', 'B->E']),
    });
  });
  it('a selected edge keeps its two ends', () => {
    expect(focusSet(g, { kind: 'edge', id: 'B->E' })).toEqual({ nodes: new Set(['B', 'E']), edges: new Set(['B->E']) });
  });
  it('no selection → null (nothing dimmed)', () => {
    expect(focusSet(g, null)).toBeNull();
  });
  it('parents of kept nodes stay visible (groups and lanes are never dimmed away)', () => {
    const r = focusSet(gWithParents, { kind: 'node', id: 'B' })!;
    expect(r.nodes.has('lane:B')).toBe(true);
  });
});

describe('isolatedView', () => {
  it('keeps origin and target plus up to 2 context neighbours per side, marked as context', () => {
    const v = isolatedView(snap, obsBackdoor, new Set(['production']));
    expect(v.origin).toBe(CVM);
    expect(v.target).toBe(ORDER_REPO);
    expect(v.context.length).toBeLessThanOrEqual(4);
    expect(v.nodes.find((n) => n.id === CVM)!.role).toBe('origin');
    expect(v.nodes.filter((n) => n.role === 'context').every((n) => v.context.includes(n.id))).toBe(true);
  });
  it('a cycle isolates exactly the cycle members', () => {
    const v = isolatedView(snap, obsCycle, new Set(['production']));
    expect(new Set(v.nodes.map((n) => n.id))).toEqual(new Set([CACHE, STORE]));
  });
});
```

- [ ] **Step 2: Correr y verla fallar.** Run: `npx vitest run test/web/focus.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implementar**
  - `focusSet(g, sel)` devuelve `{ nodes, edges } | null`:
    - recorre un salto alrededor del nodo seleccionado;
    - añade todos los ancestros (`parent`) de los nodos que conserva.
  - `isolatedView(s, o, origins)` devuelve:
    - `{ origin, target, context, lanes: [fromLayer, toLayer], nodes: { id, role: 'origin' | 'target' | 'context' }[], edges }`;
    - el contexto es hasta 2 vecinos por lado, ordenados por número de aristas compartidas y después por nombre.

- [ ] **Step 4: Correr y verla pasar.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): focus set and isolated view models`

---

### Task 6: `GET /api/source` (extracto de código)

**Files:**
- Modify: `src/server/server.ts`, `web/api.ts`
- Test: `test/server/server.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
describe('GET /api/source', () => {
  beforeEach(async () => { await boot(); });
  const F = 'Sources/Basic/Presentation/CheckoutViewModel.swift';

  it('returns line-1..line+1 of a project file', async () => {
    const res = await fetch(q(`/api/source?file=${encodeURIComponent(F)}&line=3`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ file: F, lines: [
      { n: 2, text: '    let useCase: PlaceOrderUseCase' },
      { n: 3, text: '    let backdoor = OrderRepository()' },
      { n: 4, text: '    let caches: [Cache] = []' },
    ] });
  });
  it('requires the key', async () => {
    expect((await fetch(`${base()}/api/source?file=${encodeURIComponent(F)}&line=3`)).status).toBe(403);
  });
  it('refuses files outside the snapshot or the root', async () => {
    for (const f of ['../secret.txt', '/etc/hosts', 'Package.swift', 'Sources/Basic/../../../secret.txt']) {
      expect((await fetch(q(`/api/source?file=${encodeURIComponent(f)}&line=1`))).status).toBe(404);
    }
  });
  it('validates line and clamps at the file edges', async () => {
    expect((await fetch(q(`/api/source?file=${encodeURIComponent(F)}&line=0`))).status).toBe(400);
    expect((await fetch(q(`/api/source?file=${encodeURIComponent(F)}&line=abc`))).status).toBe(400);
    const res = await fetch(q(`/api/source?file=${encodeURIComponent(F)}&line=1`));
    expect((await res.json()).lines.map((l: { n: number }) => l.n)).toEqual([1, 2]);
  });
  it('context is capped at 3 (7 lines)', async () => {
    const res = await fetch(q(`/api/source?file=${encodeURIComponent(F)}&line=10&context=50`));
    expect((await res.json()).lines).toHaveLength(7);
  });
});
```

- [ ] **Step 2: Correr y verla fallar.** Run: `npx vitest run test/server/server.test.ts`. Expected: FAIL (404 en la primera prueba).

- [ ] **Step 3: Implementar**
  - En la rama `GET`:
    - `file` tiene que estar en el conjunto de `session.snapshot().nodes[].file`;
    - `resolve(root, file)` tiene que quedar dentro de `root + sep`;
    - `line` es un entero ≥ 1;
    - `context` es un entero entre 0 y 3, y por defecto vale 1.
  - Lee el archivo con `readFile(…, 'utf8')` y corta por `\n`. Responde `{ file, lines: { n, text }[] }`.
  - Si el archivo no existe o no está permitido, responde 404 con `{ error: 'Archivo desconocido' }`.
  - En `web/api.ts` añade `getSource(file, line, context = 1)`, con el mismo manejo de errores que `getSnapshot`.

- [ ] **Step 4: Correr y verla pasar.** Expected: PASS, y el resto de `server.test.ts` sigue verde.

- [ ] **Step 5: Commit** — `feat(server): read-only source excerpt for the observation inspector`

---

### Task 7: Inspector de una observación y salud agrupada

**Files:**
- Modify: `web/inspectorModel.ts`
- Test: `test/web/inspector.test.ts`

- [ ] **Step 1: Escribir la prueba que falla**

```ts
import { observationInspectorModel } from '../../web/inspectorModel.js';
import { observations } from '../../web/observations.js';

it('observation inspector: cajetín, what, where and certainty', () => {
  const [, backdoor] = observations(snap, new Set(['production']));
  const m = observationInspectorModel(snap, backdoor!, 2, 3);
  expect(m.kindLine).toBe('Observación 2 · rompe capas');
  expect(m.title).toBe('Presentation usa Data');
  expect(m.subtitle).toBe('Regla de capas de VibeChecker · flecha probable');
  expect(m.what).toBe('CheckoutViewModel.backdoor crea OrderRepository, que está declarado en Data.');
  expect(m.where).toEqual([{ file: 'Sources/Basic/Presentation/CheckoutViewModel.swift', line: 3 }]);
  expect(m.more).toBe(0);
  expect(m.editorLine).toBe(3);
});
it('more than 3 references → 3 excerpts and "y N más"', () => {
  const o = { ...observations(snap, new Set(['production']))[0]!, refs: Array.from({ length: 5 }, (_, i) => ({ file: 'X.swift', line: i + 1 })) };
  const m = observationInspectorModel(snap, o, 1, 3);
  expect(m.where).toHaveLength(3);
  expect(m.more).toBe(2);
});
it('health groups metrics without data into one line', () => {
  const m = inspectorModel(snap, CVM);
  const nd = m.health.filter((h) => h.state === 'no-data');
  expect(nd).toHaveLength(1);
  expect(nd[0]!.label).toBe('Cobertura, CRAP y mutación');
  expect(nd[0]!.text).toBe('◌ Cobertura, CRAP y mutación · sin datos');
});
```

- [ ] **Step 2: Correr y verla fallar.** Expected: FAIL.

- [ ] **Step 3: Implementar**
  - `observationInspectorModel(s, o, index, total)` usa los textos de la §12.4 y `certaintyText(o.confidence, o.candidates)` para la sección Certeza.
  - Para un ciclo, `kindLine` es `Observación N · ciclo` y `title` es `o.title`.
  - En `inspectorModel()`, las líneas de salud `no-data` se juntan en una sola. Los nombres se unen con `, ` y el último con ` y `, en minúscula después del primero.

- [ ] **Step 4: Correr y verla pasar.** Expected: PASS. Ajusta las expectativas antiguas de salud que mostraban 3 líneas `◌`.

- [ ] **Step 5: Commit** — `feat(web): observation inspector model and grouped no-data health`

---

### Task 8: Barra superior en una fila (modelo)

**Files:**
- Modify: `web/topbarModel.ts`
- Test: `test/web/inspector.test.ts` (donde ya se prueban `exactNotice` y `liveStatus`)

- [ ] **Step 1: Escribir la prueba que falla**

```ts
import { certaintyChip, filtersLabel } from '../../web/topbarModel.js';

it('certainty chip joins % confirmed and the index state', () => {
  expect(certaintyChip(0, { state: 'off', reason: 'No se encontró el índice' } as never)).toEqual({ pct: '0 %', glyph: '◌', text: 'sin índice de Xcode' });
  expect(certaintyChip(94, { state: 'partial', staleFiles: ['a', 'b'] } as never)).toEqual({ pct: '94 %', glyph: '⧖', text: '2 archivos esperando índice' });
  expect(certaintyChip(100, { state: 'ready' } as never)).toEqual({ pct: '100 %', glyph: '', text: '' });
});
it('filters button counts active extra origins', () => {
  expect(filtersLabel(new Set(['production']))).toBe('Filtros');
  expect(filtersLabel(new Set(['production', 'test', 'debug']))).toBe('Filtros · 2');
});
```

Ajusta los nombres de los campos de `ExactStatus` (`state`, `staleFiles`, …) a los reales de `src/core/snapshot.ts` antes de correr la prueba.

- [ ] **Step 2: Correr y verla fallar.** Expected: FAIL.
- [ ] **Step 3: Implementar** las dos funciones. `exactNotice` queda para el pie del panel de Observaciones.
- [ ] **Step 4: Correr y verla pasar.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat(web): one-row top bar model`

---

### Task 9: Cablear el DOM y Cytoscape

**Files:**
- Create: `web/observationsPanel.ts`
- Modify: `web/canvas.ts`, `web/inspector.ts`, `web/topbar.ts`, `web/main.ts`, `web/index.html`, `web/styles.css`

Aquí no hay pruebas unitarias, porque el entorno de vitest es `node`, sin DOM. Se verifica en el navegador (Task 10). Cada paso sigue `estilo-elegido.md` §12 al píxel.

- [ ] **Step 1: Panel.**
  - `createObservationsPanel(host)` con `update(obs, selectedId)` y `onSelect(cb)`.
  - `role="listbox"`, `aria-label="Observaciones para revisar"` y una opción por observación, con `aria-selected`.
  - Teclado: ↑ y ↓ mueven, Intro elige, Esc emite `null`.
  - La sección «Cambios en la sesión», con el botón `Reiniciar línea base`, que se mueve aquí desde la barra.
  - El pie con `exactNotice`. El estado vacío de la §12.2.
  - Por debajo de 1200 px, el panel se pliega.
- [ ] **Step 2: Distribución.** `index.html` y `styles.css` pasan a una rejilla de 3 columnas: `320px 1fr 336px`.
- [ ] **Step 3: Vista aislada.**
  - Al elegir una observación, `canvas.showIsolated(view)` dibuja solo los nodos de `isolatedView`:
    - posiciones `preset`: origen a la izquierda y destino a la derecha, en la misma fila;
    - el contexto arriba y abajo, con la clase `.vc-context` (opacidad 0,35).
  - Añade la rotulación, el botón `Ver mapa completo` y la caja «Regla» con `ruleText`.
  - `canvas.showFull()` vuelve al mapa completo.
- [ ] **Step 4: Inspector.**
  - Un modo nuevo para la observación: secciones Qué, Dónde y Certeza.
  - «Dónde» llama a `getSource(file, line)` por cada referencia de `where`, en paralelo.
  - Mientras carga, muestra `Cargando…` en 11 `muted`. Si falla, muestra `No se pudo leer el archivo.` y deja el enlace `Archivo.swift:línea`.
  - Botones `Abrir en Xcode (línea N)` y `Siguiente observación`.
- [ ] **Step 5: Corte.**
  - Con una selección en el mapa completo, la clase `.vc-dim` (opacidad 0,28) va a todo lo que no está en `focusSet`.
  - El chip `Enfocado en … · Esc muestra todo` va en la capa HTML.
  - La nota anclada va en la capa `vc-labels`. Se coloca al lado libre del nodo de origen y lleva una guía hasta un punto a 16 px del origen sobre la flecha.
  - Una sola nota, y `+N más en el inspector` si la selección tiene más violaciones.
  - La nota se anuncia en la región `aria-live`.
- [ ] **Step 6: Reencuadre.** Al abrir o cerrar un grupo y al entrar en la vista aislada: `cy.animate({ fit: { eles, padding: 48 } }, { duration: 250 })`. Con `matchMedia('(prefers-reduced-motion: reduce)')`, usa `cy.fit(eles, 48)` sin animación.
- [ ] **Step 7: Barra.**
  - Una fila: se quita la fila 2.
  - La cápsula de certeza con `certaintyChip`.
  - El botón `Filtros` (`aria-haspopup="dialog"`) abre un panel con las 3 casillas y se cierra con Esc o con un clic fuera.
- [ ] **Step 8: Tipos y pruebas.** Run: `npx tsc -p . --noEmit && npx tsc -p web --noEmit && npm test`. Expected: sin errores y todo verde.
- [ ] **Step 9: Commit** — `feat(web): observations panel, isolated view, focus and one-row top bar`

---

### Task 10: Verificación en el navegador

**Files:** ninguno, salvo los arreglos que salgan (cada uno con su commit `fix(web): …`).

- [ ] **Step 1: Compilar y servir sin tocar `dist/`.**
  - Compila con `npx vite build --outDir <scratchpad>/web --emptyOutDir`.
  - Sirve con un lanzador `.mts` que llame a `ProjectSession.open(<copia de fixtures/swift/Basic sin .build>)` y a `startServer(session, { port: 5199, webDir: '<scratchpad>/web/' })`.
- [ ] **Step 2: Revisar a 1440 × 900, en claro y en oscuro:**
  - el panel muestra las 3 observaciones en el orden de la Task 1;
  - elegir la 2 aísla `CheckoutViewModel` y `OrderRepository`, con la etiqueta `✕ crea · línea 3` junto al origen;
  - el inspector enseña las líneas 2 a 4, con la 3 en rojo;
  - Certeza dice «Se resolvió por nombre…» y ningún texto dice que Xcode revisa las capas;
  - Esc vuelve al mapa;
  - en el mapa, seleccionar `CheckoutViewModel` atenúa `Order`, `PlaceOrderUseCase`… y cuelga una nota de violación del origen;
  - «adivinada» aparece una sola vez;
  - ninguna etiqueta dice `×N`;
  - la barra ocupa una fila;
  - al abrir `Data`, la vista se reencuadra.
- [ ] **Step 3: Teclado y accesibilidad:**
  - el orden de tabulación es barra → panel → lienzo → inspector;
  - ↑ y ↓ funcionan en el panel;
  - Esc funciona en el panel, en la vista aislada y en el panel de Filtros;
  - `prefers-reduced-motion` quita la animación del reencuadre;
  - `prefers-contrast: more` sigue funcionando;
  - los objetivos de clic nuevos miden al menos 20 × 20 px.
- [ ] **Step 4: Rendimiento.** `npm run bench`: el primer mapa sigue en ≤ 5 s y un patch en < 1 s. El panel se recalcula en cada patch; mide `observations()` sobre el proyecto de referencia del bench y debe tardar < 20 ms.
- [ ] **Step 5: Capturas.** Compáralas con Figma `19:306` y `19:3`. Anota en `docs/design/ronda-ux-1-auditoria.md` cualquier diferencia que se decida mantener.
