# VibeChecker · Etapa 1 (Swift: estructura, inspector, capas y en vivo) — plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Abrir un proyecto Swift con `npx vibechecker` y ver en el navegador un mapa en vivo, con zoom de grupos → capas → tipos → funciones. Cada flecha dice si está confirmada, si es probable o si es ambigua. Las violaciones de capas, los ciclos, la salud básica y los cambios de la sesión se ven en el mapa.

**Architecture:** Núcleo en TypeScript/Node con puertos y adaptadores. El adaptador Swift tiene:
- una capa rápida, con tree-sitter WASM;
- una capa exacta, con un ayudante en SwiftPM que lee el índice de Xcode/SwiftPM.

El núcleo arma el grafo, aplica reglas y métricas, compara contra la línea base y empuja *patches* por WebSocket a una interfaz web (Vite + Cytoscape) servida en `127.0.0.1`.

**Tech Stack:** Node ≥ 20, TypeScript estricto (ESM), vitest, web-tree-sitter 0.27.3 (fijado exacto; >= 0.25.3 corrige un cuelgue del core al final del archivo) + gramática Swift propia ABI 14 en `vendor/tree-sitter-swift/`, chokidar, ws, zod, open, Vite, cytoscape + cytoscape-fcose. Swift 6 / SwiftPM con `indexstore-db`.

**Spec:** `docs/superpowers/specs/2026-12-11-vibechecker-design.md`. Esta etapa es la 1 de §10; Flujo, cobertura/CRAP, el paquete de reglas, los otros lenguajes, el plugin y mutation testing tienen planes propios.

## Global Constraints

- Node `>=20` en `engines`. Paquete npm y comando: `vibechecker`. ESM (`"type": "module"`).
- TypeScript con `strict: true`. Sin `any` en `src/model`.
- El servidor escucha **solo** en `127.0.0.1`. Toda ruta HTTP y WebSocket exige la llave (`?key=` o la cookie `vc_key`); sin llave responde 403.
- No se envía código ni datos a ningún servicio externo.
- La herramienta nunca ejecuta la compilación de un proyecto. En esta etapa solo ejecuta `plutil`, `xcrun`, `xcode-select`, `xed`/`code`/`cursor` y su propio ayudante Swift, siempre con `execFile` (sin shell).
- La capa exacta de Swift solo existe en macOS. En otros sistemas, `exactStatus` explica que no está disponible.
- Ningún estado se comunica solo con color. Cada uno lleva forma o glifo y texto:
  - flechas: sólida = confirmada, punteada = probable, de puntos + "?" = ambigua;
  - salud: ● sano, ▲ atención, ✕ riesgo, ◌ sin datos, ⧖ desactualizado.
- Metas de rendimiento (§5.1): primer mapa ≤ 5 s con unos 800 archivos y 64 000 líneas; guardar → patch en < 1 s; la capa exacta nunca bloquea el bucle de eventos más de 50 ms seguidos (se procesa por lotes).
- Archivo de configuración: `.vibechecker.json` en la raíz del proyecto analizado.
- Umbrales por defecto `[atención, riesgo]` (§7):
  - complejidad `[10, 20]`;
  - líneas por función `[40, 80]`;
  - líneas por tipo `[300, 600]`;
  - CRAP `[15, 30]` (sin datos en esta etapa).
- Por defecto se muestra solo el código de producción. `test`, `debug` y `other-target` se filtran desde la barra superior (§9.4 bis).
- Un commit por tarea terminada, en la rama `etapa-1`, con el trailer de coautoría del entorno.

## Review Focus

1. **Archivo a medio escribir que no compila (sintaxis rota).** Se espera que se conserven los últimos hechos buenos de ese archivo, que se marque `parseError` en sus nodos y que nada truene. Prueba en la Tarea 10.
2. **Archivo borrado o renombrado con el mapa abierto.** Sus nodos desaparecen, la sesión lo registra como `removed` y sus flechas no quedan colgando. Prueba en la Tarea 10.
3. **Sin Xcode, sin índice, o el ayudante falla o devuelve basura.** El mapa sigue con la capa rápida y `exactStatus` dice por qué. Prueba en la Tarea 9.
4. **Swift fuera de cualquier target** (`Package.swift`, `Pods/`, `.build/`, `DerivedData/`, scripts). No aparece en el mapa. Prueba en la Tarea 5.
5. **Archivo generado enorme (> 1 MB).** Se omite, con la nota `skipped: too-large`, en lugar de congelar el análisis. Prueba en la Tarea 3.

---

## Estructura de archivos

```
package.json · tsconfig.json · vitest.config.ts · vite.config.ts
src/model/graph.ts          tipos compartidos núcleo ↔ web
src/model/ids.ts            construcción de NodeId/EdgeId
src/lang/analyzer.ts        puertos: FastAnalyzer, ExactIndexer
src/lang/treeSitter.ts      carga de web-tree-sitter y gramáticas
src/lang/swift/declarations.ts   nodos desde el árbol de sintaxis
src/lang/swift/references.ts     referencias crudas por archivo
src/lang/swift/resolve.ts        referencias → aristas con confianza
src/lang/swift/complexity.ts     tamaño y complejidad por función
src/lang/swift/debugRegions.ts   rangos #if DEBUG
src/lang/swift/targets.ts        pertenencia a target (xcodeproj / SwiftPM)
src/lang/swift/exactIndex.ts     localizar índice, correr ayudante, parsear NDJSON
src/lang/swift/index.ts          adaptador Swift (implementa los puertos)
src/core/config.ts          .vibechecker.json (zod, leer/escribir)
src/core/grouping.ts        jerarquía de grupos y capa adivinada por ruta
src/core/rules.ts           violaciones de capas
src/core/cycles.ts          ciclos (Tarjan) a nivel tipo
src/core/metrics.ts         métricas y estados de salud
src/core/merge.ts           capa exacta sobre capa rápida, frescura por archivo
src/core/snapshot.ts        ProjectSnapshot, diff y apply de patches
src/core/session.ts         ProjectSession: orquesta, vigila, línea base
src/server/server.ts        HTTP + WS con llave
src/server/openInEditor.ts  abrir archivo:línea
src/cli.ts                  bin `vibechecker`
web/index.html · web/main.ts · web/view.ts · web/canvas.ts · web/topbar.ts · web/inspector.ts
swift-helper/               paquete SwiftPM `vibechecker-swift-index`
fixtures/swift/Basic/       paquete SwiftPM con conexiones conocidas
fixtures/swift/xcodeproj/   project.pbxproj mínimo con carpetas sincronizadas
bench/generate.ts · bench/run.ts
```

---

### Tarea 1: Andamio, modelo compartido y prueba de humo de tree-sitter Swift

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/model/graph.ts`, `src/model/ids.ts`, `src/lang/analyzer.ts`, `src/lang/treeSitter.ts`
- Test: `test/treeSitter.test.ts`, `test/ids.test.ts`

**Interfaces:**
- Produces (`src/model/graph.ts`). Lo usan todas las tareas y la web:

```ts
export type NodeId = string;              // `${relFile}#${qualifiedName}` o `group:${path}`
export type NodeKind = 'group' | 'type' | 'function' | 'property';
export type SymbolKind = 'class' | 'struct' | 'enum' | 'protocol' | 'actor' | 'extension' | 'function' | 'initializer' | 'property';
export type Origin = 'production' | 'test' | 'debug' | 'other-target';
export type EdgeKind = 'uses' | 'calls' | 'creates' | 'implements' | 'inherits';
export type Confidence = 'confirmed' | 'probable' | 'ambiguous';
export type HealthState = 'ok' | 'attention' | 'risk' | 'no-data' | 'stale';
export interface SourceRange { startLine: number; endLine: number }   // 1-based
export interface GraphNode {
  id: NodeId; kind: NodeKind; name: string; parent: NodeId | null;
  symbolKind?: SymbolKind; file?: string; range?: SourceRange; nameLine?: number;
  layer?: string; layerGuessed?: boolean; origin: Origin; parseError?: boolean;
}
export interface GraphEdge {
  id: string; from: NodeId; to: NodeId; kind: EdgeKind; confidence: Confidence;
  candidates?: NodeId[]; evidence: { file: string; line: number }; awaitingConfirmation?: boolean;
}
export interface Graph { nodes: Map<NodeId, GraphNode>; edges: Map<string, GraphEdge> }
```
- Produces (`src/model/ids.ts`): `nodeId(relFile: string, qualified: string): NodeId`, `groupId(path: string): NodeId`, `edgeId(from: NodeId, to: NodeId, kind: EdgeKind): string` (formato `${from}->${to}:${kind}`).
- Produces (`src/lang/analyzer.ts`):

```ts
export interface RawDecl { qualified: string; name: string; symbolKind: SymbolKind; kind: NodeKind; range: SourceRange; nameLine: number; parentQualified: string | null; declaredType?: string; inherits: string[] }
export interface RawRef { fromQualified: string; kind: 'type' | 'call' | 'construct' | 'member-call'; name: string; labels?: string[]; receiver?: string; line: number }
export interface FunctionStats { qualified: string; lines: number; complexity: number }
export interface FileFacts { file: string; decls: RawDecl[]; refs: RawRef[]; stats: FunctionStats[]; imports: string[]; debugRanges: SourceRange[]; parseError: boolean; skipped?: 'too-large' }
export interface Placement { groups: string[]; layer: string | null; layerGuessed: boolean }
export interface ResolveContext { sourceRootOf(relFile: string): string; place(relFile: string): Placement; originOf(relFile: string): Origin }
export interface FastAnalyzer { language: 'swift'; extensions: string[]; analyzeFile(relFile: string, source: string): FileFacts; resolve(all: ReadonlyMap<string, FileFacts>, ctx: ResolveContext): { nodes: GraphNode[]; edges: GraphEdge[] } }
export interface ExactStatus { available: boolean; reason?: string; indexedFiles: number; staleFiles: number }
export interface ExactIndexer { language: 'swift'; load(projectRoot: string, files: string[]): Promise<ExactFacts | { unavailable: string }> }
export interface ExactFacts { symbols: ExactSymbol[]; occurrences: ExactOccurrence[]; unitDates: Map<string, number> }
export interface ExactSymbol { usr: string; name: string; kind: string; file: string; line: number }
export interface ExactOccurrence { usr: string; file: string; line: number; roles: string[]; containerUsr?: string; relatedUsr?: string }
```
- Produces (`src/lang/treeSitter.ts`): `loadSwiftParser(): Promise<Parser>`, que se carga una sola vez y se reutiliza.

- [ ] **Paso 1: Crear la rama y el andamio.**
  - `git switch -c etapa-1`.
  - `package.json`:
    - `bin.vibechecker = "dist/cli.js"`, `engines.node = ">=20"`;
    - scripts `test` (`vitest run`), `build` (`tsc -p . && vite build`), `bench` (`tsx bench/run.ts`);
    - dependencias de la sección Tech Stack más `tsx` (dev).
  - `tsconfig.json`: `strict`, `module`/`moduleResolution` `NodeNext`, `outDir` `dist`.
- [ ] **Paso 2: Escribir las pruebas que fallan.**

```ts
// test/treeSitter.test.ts
it('parsea Swift y encuentra una struct', async () => {
  const p = await loadSwiftParser();
  const tree = p.parse('struct Order { let items: [String] }');
  expect(tree.rootNode.hasError).toBe(false);
  expect(tree.rootNode.descendantsOfType('class_declaration').length).toBe(1); // tree-sitter-swift modela struct como class_declaration
});
// test/ids.test.ts
it('arma ids estables', () => {
  expect(nodeId('Sources/A/Order.swift', 'Order.init(items:)')).toBe('Sources/A/Order.swift#Order.init(items:)');
  expect(edgeId('a', 'b', 'calls')).toBe('a->b:calls');
});
```
- [ ] **Paso 3:** `npx vitest run test/treeSitter.test.ts test/ids.test.ts`. Esperado: FAIL (módulos inexistentes).
- [ ] **Paso 4: Implementar** `ids.ts`, `graph.ts` y `analyzer.ts` (solo tipos) y `treeSitter.ts`. Este último inicializa `web-tree-sitter` y carga `tree-sitter-swift.wasm` desde `tree-sitter-wasms/out/`. Si el nombre de nodo de la gramática difiere, ajustar la aserción al nombre real y anotarlo en un comentario.
- [ ] **Paso 5:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 6:** commit `chore: scaffold, shared graph model and Swift parser smoke test`.

---

### Tarea 2: Proyecto de ejemplo con conexiones conocidas

**Files:**
- Create: `fixtures/swift/Basic/Package.swift`, sus fuentes (abajo) y `fixtures/swift/Basic/expected.json`
- Test: `test/fixtureBasic.test.ts`

**Interfaces:**
- Produces: el proyecto de ejemplo y `expected.json` con la forma `{ fast: ExpectedEdge[], exact: ExpectedEdge[], origins: Record<string, Origin>, layers: Record<string, string> }`, donde `ExpectedEdge = { from: string; to: string; kind: EdgeKind; confidence: Confidence; candidates?: string[] }` (ids completos). Lo usan las Tareas 4, 5, 6, 7, 9 y 10.

Contenido exacto del ejemplo (paquete `Basic`, target de librería `Basic` y target de pruebas `BasicTests`):

| Archivo | Contenido |
|---|---|
| `Sources/Basic/Domain/Order.swift` | `struct Order { let items: [String] }` |
| `Sources/Basic/Domain/OrderRepositorying.swift` | `protocol OrderRepositorying { func submit(_ order: Order) async throws -> Bool }` |
| `Sources/Basic/Domain/PlaceOrderUseCase.swift` | `struct PlaceOrderUseCase { let repository: any OrderRepositorying; func execute(items: [String]) async throws -> Bool { let order = Order(items: items); if items.isEmpty { return false }; return try await repository.submit(order) } }` |
| `Sources/Basic/Data/OrderRepository.swift` | `final class OrderRepository: OrderRepositorying { func submit(_ order: Order) async throws -> Bool { true } }` |
| `Sources/Basic/Data/FakeOrderRepository.swift` | `#if DEBUG` / `final class FakeOrderRepository: OrderRepositorying { func submit(_ order: Order) async throws -> Bool { false } }` / `#endif` |
| `Sources/Basic/Data/Cache.swift` | `final class Cache { var store: Store?; func load() {} }` |
| `Sources/Basic/Data/Store.swift` | `final class Store { var cache: Cache?; func load() {} }` |
| `Sources/Basic/Presentation/CheckoutViewModel.swift` | `final class CheckoutViewModel { let useCase: PlaceOrderUseCase; let backdoor = OrderRepository(); let caches: [Cache] = []; init(useCase: PlaceOrderUseCase) { self.useCase = useCase }; func confirm() async { _ = try? await useCase.execute(items: ["a"]) }; func warm() { caches.forEach { $0.load() } } }` |
| `Tests/BasicTests/PlaceOrderUseCaseTests.swift` | `import XCTest; @testable import Basic; final class PlaceOrderUseCaseTests: XCTestCase { func testEmpty() async throws { let sut = PlaceOrderUseCase(repository: OrderRepository()); let ok = try await sut.execute(items: []); XCTAssertFalse(ok) } }` |

(Al escribir los archivos, cada `;` de la tabla va en su propia línea con indentación normal; los números de línea de `expected.json` salen de esa versión formateada.)

`expected.json`, con ids abreviados aquí (`P/` = `Sources/Basic/Presentation/`, `D/` = `…/Domain/`, `A/` = `…/Data/`):
- Aristas rápidas:
  - `P/CheckoutViewModel.swift#CheckoutViewModel.confirm()` → `D/PlaceOrderUseCase.swift#PlaceOrderUseCase.execute(items:)` · calls · probable
  - `…#PlaceOrderUseCase.execute(items:)` → `D/Order.swift#Order` · creates · probable
  - `…#PlaceOrderUseCase.execute(items:)` → `D/OrderRepositorying.swift#OrderRepositorying.submit(_:)` · calls · probable
  - `…#PlaceOrderUseCase.repository` → `D/OrderRepositorying.swift#OrderRepositorying` · uses · probable
  - `A/OrderRepository.swift#OrderRepository` → `D/OrderRepositorying.swift#OrderRepositorying` · implements · probable
  - `A/FakeOrderRepository.swift#FakeOrderRepository` → (el mismo) · implements · probable
  - `P/…#CheckoutViewModel.backdoor` → `A/OrderRepository.swift#OrderRepository` · creates · probable
  - `P/…#CheckoutViewModel.useCase` → `D/…#PlaceOrderUseCase` · uses · probable
  - `P/…#CheckoutViewModel.caches` → `A/Cache.swift#Cache` · uses · probable
  - `P/…#CheckoutViewModel.warm()` → `A/Cache.swift#Cache.load()` · calls · **ambiguous**, `candidates = [A/Cache.swift#Cache.load(), A/Store.swift#Store.load()]`
  - `A/Cache.swift#Cache.store` → `A/Store.swift#Store` · uses · probable
  - `A/Store.swift#Store.cache` → `A/Cache.swift#Cache` · uses · probable
  - `P/…#CheckoutViewModel.init(useCase:)` → `D/…#PlaceOrderUseCase` · uses · probable (tipo de parámetro)
  - `D/OrderRepositorying.swift#OrderRepositorying.submit(_:)`, `A/OrderRepository.swift#OrderRepository.submit(_:)` y `A/FakeOrderRepository.swift#FakeOrderRepository.submit(_:)` → `D/Order.swift#Order` · uses · probable (tipo de parámetro)
- Aristas exactas: las mismas pero `confirmed`, y `warm()` → `Cache.load()` sin candidatos.
- Orígenes:
  - `FakeOrderRepository` = `debug`;
  - todo lo que está bajo `Tests/` = `test`;
  - el resto = `production`.
- Capas: `Presentation`, `Domain` y `Data` según la carpeta.

- [ ] **Paso 1: Escribir la prueba que falla.** `test/fixtureBasic.test.ts` verifica que `expected.json` sea válido contra un esquema zod, y que cada `file` mencionado en sus ids exista en el ejemplo.
- [ ] **Paso 2:** `npx vitest run test/fixtureBasic.test.ts`. Esperado: FAIL.
- [ ] **Paso 3:** Crear el ejemplo y `expected.json` tal como se describe arriba.
- [ ] **Paso 4:** `cd fixtures/swift/Basic && swift build && swift test`. Esperado: compila y la prueba pasa; deja el índice en `.build/<triple>/debug/index/store`. Luego `npx vitest run test/fixtureBasic.test.ts`. Esperado: PASS.
- [ ] **Paso 5:** Agregar `fixtures/**/.build/` a `.gitignore`. Commit `test: Swift fixture with known edges`.

---

### Tarea 3: Capa rápida Swift — declaraciones, tamaño y complejidad

**Files:**
- Create: `src/lang/swift/declarations.ts`, `src/lang/swift/complexity.ts`
- Test: `test/swift/declarations.test.ts`, `test/swift/complexity.test.ts`

**Interfaces:**
- Consumes: `loadSwiftParser`, `RawDecl`, `FunctionStats` (Tarea 1).
- Produces:
  - `extractDecls(tree: Tree, source: string): RawDecl[]`.
  - `functionStats(tree: Tree): FunctionStats[]`.
  - Convención de `qualified`:
    - tipo: `Name`;
    - miembro: `Type.name`;
    - función o init con etiquetas: `Type.execute(items:)`, `Type.submit(_:)`, `Type.init(useCase:)`;
    - los miembros de una extensión se cuelgan del tipo extendido (`parentQualified = 'Type'`).

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - `extractDecls` sobre `PlaceOrderUseCase.swift` del ejemplo devuelve:
    - `PlaceOrderUseCase` (struct, `range.startLine` 1);
    - `PlaceOrderUseCase.repository` (property, `declaredType` `OrderRepositorying`; se quitan `any`/`some`/`?`/`[]`);
    - `PlaceOrderUseCase.execute(items:)` (function).
  - `OrderRepository.swift` → `inherits` = `['OrderRepositorying']`.
  - `extension Order { func total() -> Int { 0 } }` → `qualified` `Order.total()`, `parentQualified` `Order`.
  - `functionStats` de `execute(items:)`: `complexity === 2` (1 + un `if`). Para una función con `if`, `guard`, `for`, un `case` sin `default`, `&&` y `??`: `complexity === 7`. `lines` = `endLine - startLine + 1`.
- [ ] **Paso 2:** `npx vitest run test/swift`. Esperado: FAIL.
- [ ] **Paso 3: Implementar** con consultas al árbol de tree-sitter. Complejidad = 1 + el número de nodos `if`, `guard`, `for`, `while`, `repeat-while`, `case` (excepto `default`), `catch`, `&&`, `||`, `??` y ternario dentro del cuerpo de la función.
- [ ] **Paso 4:** `npx vitest run test/swift`. Esperado: PASS.
- [ ] **Paso 5:** commit `feat(swift): declarations, size and complexity from syntax`.

---

### Tarea 4: Capa rápida Swift — referencias y resolución con confianza

**Files:**
- Create: `src/lang/swift/references.ts`, `src/lang/swift/resolve.ts`, `src/lang/swift/index.ts` (parte rápida del adaptador)
- Test: `test/swift/resolve.test.ts`

**Interfaces:**
- Consumes: `extractDecls`, `functionStats` (Tarea 3); `expected.json` (Tarea 2).
- Produces:
  - `extractRefs(tree: Tree, decls: RawDecl[]): RawRef[]`.
  - `swiftFast: FastAnalyzer`, cuyo `analyzeFile` arma un `FileFacts` completo:
    - con `parseError = tree.rootNode.hasError`;
    - si el archivo pesa más de 1 MB devuelve `{ skipped: 'too-large' }` y listas vacías.
  - `resolve(all, ctx)` produce los nodos y las aristas.
    - Nodos `group`: uno por raíz de código (`groupId(sourceRoot)`, con etiqueta = su última carpeta) y uno por cada carpeta de `ctx.place(file).groups`, anidados (`groupId(sourceRoot + '/' + groups[0..k].join('/'))`).
    - Nodos de tipo, función y propiedad, con su `parent`.
    - `layer`, `layerGuessed` y `origin` se toman de `ctx`.
    - En esta tarea, las pruebas pasan un `ctx` trivial: `sourceRoot = 'Sources/Basic'`, `groups` = las carpetas tras la raíz, `layer = null` y `origin = 'production'`. Las Tareas 5 y 6 aportan el `ctx` real.

Reglas de resolución (solo hacia símbolos del proyecto; lo externo se ignora):

| Referencia | Resultado |
|---|---|
| Nombre de tipo (anotación, herencia, genérico) con un solo tipo del proyecto con ese nombre | `uses`, o `implements`/`inherits` según sea protocolo o clase; `probable` |
| `Tipo(...)` | `creates` hacia el tipo, `probable` |
| `x.m(labels)` donde `x` es una propiedad o parámetro con tipo declarado `T` | `calls` hacia `T.m(labels)`, `probable` |
| `x.m(labels)` con receptor de tipo desconocido (`$0`, inferido) | candidatos = todas las funciones del proyecto con ese nombre y etiquetas. Con 1 candidato, `probable`; con más, `ambiguous` con `candidates`, y `to` = el primero en orden alfabético de id |
| Mismo nombre de tipo declarado en 2 o más archivos | `ambiguous` con candidatos |

- [ ] **Paso 1: Escribir la prueba que falla.** Analizar todos los archivos de `fixtures/swift/Basic/Sources` con `swiftFast` y `resolve`. El conjunto de aristas debe ser **exactamente** `expected.fast`: mismas `from`, `to`, `kind`, `confidence` y `candidates`, sin aristas de más.
- [ ] **Paso 2: Escribir la prueba de archivo enorme.** Un archivo de 1.2 MB devuelve `skipped: 'too-large'` en menos de 50 ms.
- [ ] **Paso 3:** `npx vitest run test/swift/resolve.test.ts`. Esperado: FAIL.
- [ ] **Paso 4: Implementar** `extractRefs`, `resolve` y `swiftFast`.
- [ ] **Paso 5:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 6:** commit `feat(swift): fast-layer references resolved with confidence`.

---

### Tarea 5: Origen de cada archivo — targets y `#if DEBUG`

**Files:**
- Create: `src/lang/swift/debugRegions.ts`, `src/lang/swift/targets.ts`, `fixtures/swift/xcodeproj/Demo.xcodeproj/project.pbxproj`
- Test: `test/swift/origin.test.ts`

**Interfaces:**
- Produces:
  - `debugRanges(source: string): SourceRange[]`. Usa una pila de `#if` / `#elseif` / `#else` / `#endif` línea por línea; solo cuentan las ramas cuya condición contiene `DEBUG` (la rama `#else` de `#if DEBUG` **no** es debug).
  - `loadTargetMap(projectRoot: string): Promise<TargetMap>`, con `interface TargetMap { originOf(relFile: string): Origin | 'excluded'; sourceRoots: string[] }`.
    - Si hay un `*.xcodeproj`: `plutil -convert json -o - project.pbxproj`. Se leen `PBXNativeTarget.productType` (application → `production`; `bundle.unit-test` / `bundle.ui-testing` → `test`; lo demás → `other-target`), `PBXFileSystemSynchronizedRootGroup` (con sus `exceptions`) y las `PBXFileReference` de `PBXSourcesBuildPhase`.
    - Si no, SwiftPM: `Sources/**` → `production`, `Tests/**` → `test`.
    - Siempre `excluded`: `Package.swift`, `Pods/`, `Carthage/`, `.build/`, `DerivedData/`, `node_modules/` y cualquier `.swift` que no pertenezca a un target.
  - Cuando un nodo cae entero dentro de un rango DEBUG, `swiftFast` le pone `origin: 'debug'`.

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - `debugRanges` de `FakeOrderRepository.swift` → `[{ startLine: 1, endLine: 5 }]`. En `#if DEBUG … #else … #endif`, solo la primera rama.
  - Con `Basic`: `originOf('Tests/BasicTests/PlaceOrderUseCaseTests.swift') === 'test'` y `originOf('Package.swift') === 'excluded'`.
  - Con el pbxproj de ejemplo (dos targets, `Demo` como app con la carpeta sincronizada `Demo/` y `DemoTests` como unit-test con `DemoTests/`; `Demo/Scripts/tool.swift` en `exceptions`): `Demo/Feature/A.swift` → `production`, `DemoTests/ATests.swift` → `test` y `Demo/Scripts/tool.swift` → `excluded`.
  - Después de `resolve`, el nodo `FakeOrderRepository` tiene `origin` `debug`.
- [ ] **Paso 2:** `npx vitest run test/swift/origin.test.ts`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.** Escribir a mano un `project.pbxproj` mínimo, en formato Xcode 16 con carpetas sincronizadas, que `plutil -lint` acepte.
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS (en Linux/Windows, las pruebas de `plutil` se saltan con `it.skipIf(process.platform !== 'darwin')`).
- [ ] **Paso 5:** commit `feat(swift): file origin from targets and DEBUG regions`.

---

### Tarea 6: Configuración, agrupación y capas adivinadas

**Files:**
- Create: `src/core/config.ts`, `src/core/grouping.ts`
- Test: `test/core/grouping.test.ts`, `test/core/config.test.ts`

**Interfaces:**
- Produces (`config.ts`):

```ts
export interface LayerDef { id: string; name: string; paths: string[]; confirmed: boolean }
export interface VibeConfig {
  version: 1; layers: LayerDef[]; allow: Record<string, string[]>;   // '*' = todas
  grouping: { mode: 'auto' | 'feature' | 'layer' | 'folders' };
  thresholds: { complexity: [number, number]; functionLines: [number, number]; typeLines: [number, number]; crap: [number, number] };
  editor?: 'xed' | 'code' | 'cursor';
}
export function defaultConfig(): VibeConfig;
export function loadConfig(projectRoot: string): Promise<{ config: VibeConfig; fromFile: boolean }>;
export function saveConfig(projectRoot: string, c: VibeConfig): Promise<void>;
export function assignFolderToLayer(c: VibeConfig, folder: string, layerId: string): VibeConfig;  // agrega `${folder}/**` confirmado y lo quita de las demás capas
```
- `defaultConfig().allow = { presentation: ['domain'], data: ['domain'], domain: [], app: ['*'] }`, con los umbrales de Global Constraints.
- Produces (`grouping.ts`): `placeFile(relFile: string, sourceRoot: string, config: VibeConfig): { groups: string[]; layer: string | null; layerGuessed: boolean }`.
  - Si una capa de la configuración contiene el archivo, gana (`layerGuessed = !confirmed`).
  - Si no, se busca la primera carpeta cuyo nombre en minúsculas está en el diccionario:
    - presentation ← `presentation, ui, view, views, viewmodels, screens, scenes`;
    - domain ← `domain, usecases, entities`;
    - data ← `data, infrastructure, network, networking, persistence, repositories, datasources`;
    - app ← `app`.
  - Sea `i` el índice de esa carpeta:
    - `i > 0`: grupos = carpetas `[0, i)`; capa = la de esa carpeta (organizado por feature);
    - `i == 0`: grupos = `[carpeta0, carpeta1?]`; capa = la de la carpeta 0 (organizado por capa);
    - sin coincidencia: grupos = todas las carpetas, capa `null`. Si el archivo importa `SwiftUI` o `UIKit`, capa = `presentation` adivinada.
  - `grouping.mode` distinto de `'auto'` fuerza la rama: `'feature'` aplica la regla de `i > 0` aunque `i` sea 0 (grupos vacíos), `'layer'` aplica la de `i == 0` usando la carpeta de capa, y `'folders'` ignora el diccionario.
- `resolve` (Tarea 4) recibe un `placeFile` y crea nodos `group` (`groupId(path)`) como padres de los tipos.

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - `placeFile('Features/Main/_Orders/_History/Presentation/ViewModels/HistoryViewModel.swift', '', cfg)` → `groups ['Features','Main','_Orders','_History']`, `layer 'presentation'`, `layerGuessed true`.
  - `placeFile('Domain/Orders/PlaceOrder.swift', '', cfg)` → `groups ['Domain','Orders']`, `layer 'domain'`.
  - `placeFile('Utils/Strings.swift', '', cfg)` → `groups ['Utils']`, `layer null`.
  - `placeFile('Sources/Basic/Domain/Order.swift', 'Sources/Basic', cfg)` → `groups ['Domain']`, `layer 'domain'`.
  - Con `grouping.mode = 'folders'`, el primer caso devuelve todas las carpetas como grupos y `layer null`.
  - Después de `assignFolderToLayer(cfg, 'Utils', 'domain')`: `layer 'domain'`, `layerGuessed false`.
  - `saveConfig` + `loadConfig` es un viaje de ida y vuelta sin pérdidas.
  - Un `.vibechecker.json` inválido devuelve `defaultConfig()` con `fromFile: false` y un aviso; no truena.
- [ ] **Paso 2:** `npx vitest run test/core`. Esperado: FAIL.
- [ ] **Paso 3: Implementar** (con zod para el esquema y `picomatch` para los globs).
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS. En el ejemplo `Basic`, las capas coinciden con `expected.layers`.
- [ ] **Paso 5:** commit `feat(core): config file, grouping and guessed layers`.

---

### Tarea 7: Reglas de capas, ciclos y salud

**Files:**
- Create: `src/core/rules.ts`, `src/core/cycles.ts`, `src/core/metrics.ts`
- Test: `test/core/rules.test.ts`, `test/core/cycles.test.ts`, `test/core/metrics.test.ts`

**Interfaces:**
- Produces:
  - `typeOf(graph: Graph, id: NodeId): NodeId | null`: el ancestro de tipo `type` más cercano.
  - `layerViolations(graph: Graph, config: VibeConfig): Violation[]`, con `interface Violation { edgeId: string; fromLayer: string; toLayer: string; rule: 'layer-dependency'; label: string }`. Hay violación si `fromLayer !== toLayer`, las dos capas existen y `toLayer` no está en `allow[fromLayer]` (ni `'*'`). `label` = `` `✕ ${fromLayer} → ${toLayer} (rompe capas)` ``.
  - `findCycles(graph: Graph): NodeId[][]`: componentes fuertemente conexos (Tarjan) de tamaño ≥ 2 en el grafo **a nivel tipo**. Para armarlo, cada arista se proyecta con `typeOf` en ambos extremos; se ignoran `implements`/`inherits` y las auto-aristas. El resultado está ordenado y es estable.
  - `computeMetrics(graph: Graph, facts: ReadonlyMap<string, FileFacts>, config: VibeConfig): Map<NodeId, NodeMetrics>`, con:

```ts
export interface Metric { value: number | null; state: HealthState }
export interface NodeMetrics { lines: Metric; complexity: Metric; fanIn: Metric; fanOut: Metric; coverage: Metric; crap: Metric; mutation: Metric; health: HealthState }
```
    - Para un tipo, `complexity` = la complejidad máxima de sus funciones.
    - `fanIn`/`fanOut` se cuentan sobre tipos distintos.
    - `coverage`, `crap` y `mutation` = `{ value: null, state: 'no-data' }`.
    - `health` = el peor estado entre `lines` y `complexity` (orden: `risk` > `attention` > `ok`); `no-data` solo si las dos faltan.

- [ ] **Paso 1: Escribir las pruebas que fallan, sobre el ejemplo `Basic`.**
  - Violaciones: exactamente 3 aristas de presentation → data: `CheckoutViewModel.backdoor → OrderRepository`, `CheckoutViewModel.caches → Cache` y `CheckoutViewModel.warm() → Cache.load()`. Esta última cuenta aunque sea ambigua, porque todas sus candidatas están en Data.
  - Ciclos: `[[Cache, Store]]`.
  - `PlaceOrderUseCase.execute(items:)`: complejidad 2, estado `ok`. Una función sintética de complejidad 21 queda en `risk`; una de 11, en `attention`.
  - `coverage.state === 'no-data'` en todos los nodos.
- [ ] **Paso 2:** `npx vitest run test/core`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.**
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 5:** commit `feat(core): layer violations, cycles and health metrics`.

---

### Tarea 8: Ayudante Swift que lee el índice

**Files:**
- Create: `swift-helper/Package.swift`, `swift-helper/Sources/vibechecker-swift-index/main.swift`, `swift-helper/Tests/IndexDumpTests/IndexDumpTests.swift`
- Test: el anterior

**Interfaces:**
- Produces: el ejecutable `vibechecker-swift-index --store <dir> --lib <libIndexStore.dylib> --db <tmpdir> --root <projectRoot>`. Escribe NDJSON en stdout, una línea por objeto:
  - `{"t":"symbol","usr","name","kind","file","line"}`: cada definición en un archivo bajo `root`;
  - `{"t":"occ","usr","file","line","roles":[…],"containerUsr"?,"relatedUsr"?}`: cada referencia. `roles` está en minúsculas, por ejemplo `call`, `reference`, `baseOf`; `containerUsr` sale de la relación `calledBy`/`containedBy`, y `relatedUsr` del símbolo relacionado en `baseOf`/`overrideOf`;
  - `{"t":"unit","file","indexedAt"}`: milisegundos de época de la última unidad del archivo.
  - Código de salida 0. Con un error, escribe `{"t":"error","message"}` y sale con 1.
- Dependencia: `https://github.com/swiftlang/indexstore-db`, fijada a la etiqueta `swift-*-RELEASE` compatible con el Swift instalado. La etiqueta exacta queda anotada en `Package.swift`.

- [ ] **Paso 1: Escribir la prueba que falla.** `IndexDumpTests` corre el ejecutable sobre el índice de `fixtures/swift/Basic` (lo compila primero si falta). Verifica que exista un `symbol` llamado `PlaceOrderUseCase`, y un `occ` con rol `call` hacia el USR de `Cache.load()` cuyo `containerUsr` es el USR de `CheckoutViewModel.warm()`.
- [ ] **Paso 2:** `cd swift-helper && swift test`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.**
  - `IndexStoreDB(storePath:databasePath:library:waitUntilDoneInitializing:true)`.
  - Se recorren los símbolos con `forEachCanonicalSymbolOccurrence` y las ocurrencias con `occurrences(ofUSR:roles:.all)`, filtrando por archivos bajo `root`.
  - `indexedAt` sale de `dateOfLatestUnitFor(filePath:)`.
- [ ] **Paso 4:** `swift test`. Esperado: PASS. `swift build -c release` produce el binario.
- [ ] **Paso 5:** commit `feat(swift-helper): dump index store as NDJSON`.

---

### Tarea 9: Capa exacta — localizar el índice, fusionar y frescura

**Files:**
- Create: `src/lang/swift/exactIndex.ts`, `src/core/merge.ts`
- Modify: `src/lang/swift/index.ts` (exportar `swiftExact: ExactIndexer`)
- Test: `test/swift/exactIndex.test.ts`, `test/core/merge.test.ts`

**Interfaces:**
- Consumes: el NDJSON de la Tarea 8 y `Graph` de la Tarea 4.
- Produces:
  - `findIndexStore(projectRoot: string): Promise<string | null>`:
    1. el `*/info.plist` de `~/Library/Developer/Xcode/DerivedData` cuyo `WorkspacePath` está dentro de `projectRoot` → `<carpeta>/Index.noindex/DataStore`;
    2. `projectRoot/.build/*/debug/index/store`;
    3. `projectRoot/.build/debug/index/store`;
    4. `null`.
  - `findIndexStoreLib(): Promise<string | null>`: `$(xcode-select -p)/Toolchains/XcodeDefault.xctoolchain/usr/lib/libIndexStore.dylib`; si no existe, `$(dirname $(xcrun --find swift))/../lib/libIndexStore.dylib`.
  - `swiftExact.load(root, files)` corre el ayudante (`execFile`, timeout 120 s) y parsea su salida. Si algo falla, devuelve `{ unavailable: reason }` con uno de estos mensajes:
    - `'Swift exacto solo en macOS'`;
    - `'No se encontró el índice: compila el proyecto en Xcode'`;
    - `'No se encontró libIndexStore (¿Xcode instalado?)'`;
    - `'El ayudante falló: <mensaje>'`.
  - `mergeExact(fast: Graph, exact: ExactFacts, mtimes: Map<string, number>): { graph: Graph; status: ExactStatus }`, con estas reglas:
    - Cada `symbol` se asocia al nodo rápido cuyo `file` coincide y cuyo `nameLine` es igual a `line`.
    - Un archivo es **fresco** si `unitDates.get(file) >= mtimes.get(file)`.
    - El origen de cada `occ` es el nodo rápido **más interno** de ese archivo cuyo `range` contiene `line`; `containerUsr` no se usa para esto, porque el índice no siempre lo trae en referencias de tipo. Las `occ` desde archivos frescos generan aristas `confirmed`:
      - `call` hacia una función → `calls`;
      - `call` hacia un `init` o tipo → `creates`;
      - `baseOf` → `implements` si el destino es un protocolo y `inherits` si no;
      - `reference` hacia un tipo → `uses`.
    - En los archivos frescos, una arista rápida que el índice no confirma **se elimina**, y una ambigua se reemplaza por la confirmada.
    - En los archivos no frescos se conservan las aristas rápidas con `awaitingConfirmation: true`.
    - `status.staleFiles` = el número de archivos no frescos.

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - Con el índice real de `Basic` (macOS): `mergeExact`, filtrado a aristas cuyo `from` está bajo `Sources/`, produce exactamente `expected.exact`.
  - Al tocar el `mtime` de `CheckoutViewModel.swift` hacia el futuro, sus aristas vuelven a `probable`/`ambiguous` con `awaitingConfirmation`, y `status.staleFiles === 1`.
  - Con un `HOME` falso sin DerivedData, en un proyecto sin `.build`: `load` → `{ unavailable: 'No se encontró el índice: compila el proyecto en Xcode' }`.
  - Si el ayudante escribe una línea que no es JSON: `{ unavailable: /El ayudante falló/ }`, y el grafo rápido sigue intacto.
- [ ] **Paso 2:** `npx vitest run test/swift/exactIndex.test.ts test/core/merge.test.ts`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.** El parseo y la fusión se procesan por lotes de 2 000 líneas, con `await setImmediate` entre lotes (Global Constraints: nunca bloquear más de 50 ms).
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 5:** commit `feat(swift): exact layer merge with per-file freshness`.

---

### Tarea 10: Sesión en vivo — snapshot, patches, línea base y rama

**Files:**
- Create: `src/core/snapshot.ts`, `src/core/session.ts`
- Test: `test/core/snapshot.test.ts`, `test/core/session.test.ts`

**Interfaces:**
- Produces (`snapshot.ts`):

```ts
export type ChangeKind = 'added' | 'removed' | 'modified';
export interface ProjectSnapshot {
  root: string; nodes: GraphNode[]; edges: GraphEdge[]; metrics: Record<NodeId, NodeMetrics>;
  violations: Violation[]; cycles: NodeId[][]; sessionChanges: Record<NodeId, ChangeKind>;
  exact: ExactStatus; branch: string | null; config: VibeConfig; skippedFiles: { file: string; reason: string }[];
  ghosts: GraphNode[];   // nodos de la línea base que ya no existen; parent = ancestro vivo más cercano
}
export interface SnapshotPatch { upsertNodes: GraphNode[]; removeNodes: NodeId[]; upsertEdges: GraphEdge[]; removeEdges: string[];
  metrics: Record<NodeId, NodeMetrics>; violations: Violation[]; cycles: NodeId[][]; sessionChanges: Record<NodeId, ChangeKind>; exact: ExactStatus; branch: string | null; ghosts: GraphNode[] }
export function diffSnapshots(a: ProjectSnapshot, b: ProjectSnapshot): SnapshotPatch;
export function applyPatch(a: ProjectSnapshot, p: SnapshotPatch): ProjectSnapshot;
```
- Produces (`session.ts`):

```ts
export class ProjectSession {
  static open(root: string, opts?: { watch?: boolean; exact?: boolean }): Promise<ProjectSession>;
  snapshot(): ProjectSnapshot;
  onPatch(l: (p: SnapshotPatch) => void): () => void;
  onBranchChanged(l: (e: { from: string | null; to: string | null }) => void): () => void;
  fileChanged(relFile: string): Promise<void>;   // también se usa para archivos borrados
  refreshExact(): Promise<void>;
  resetBaseline(): void;
  assignLayer(folder: string, layerId: string): Promise<void>;   // guarda .vibechecker.json y recalcula
  close(): Promise<void>;
}
```
- Comportamiento:
  - `open` analiza todo con la capa rápida y toma la **línea base**: un hash del texto del rango de cada nodo.
  - Después lanza `refreshExact` sin esperarlo.
  - `sessionChanges` compara contra la línea base: el id es nuevo → `added`; ya no existe → `removed`; cambió el hash → `modified`.
  - Si un archivo tiene `parseError`, se conservan los últimos `FileFacts` sin error y se marcan sus nodos con `parseError: true`.
  - chokidar ignora `.git`, `.build`, `DerivedData`, `node_modules` y `Pods`, con un retraso de 100 ms. Por separado se vigila `.git/HEAD`, que dispara `onBranchChanged`, y el directorio del índice, que dispara `refreshExact` con un retraso de 2 s.
  - Los commits no mueven la línea base; `resetBaseline` sí.

- [ ] **Paso 1: Escribir las pruebas que fallan.** Usan una copia temporal de `Basic`, con `watch: false` y `exact: false` salvo donde se indica.
  - `applyPatch(a, diffSnapshots(a, b))` es igual a `b`, con orden normalizado.
  - Agregar `func total() -> Int { 0 }` a `Order.swift` y llamar `fileChanged` → `sessionChanges['…#Order.total()'] === 'added'` y `Order` = `modified`.
  - Hacer `git commit` en la copia: `sessionChanges` no cambia. Después de `resetBaseline()`, queda `{}`.
  - **Review Focus 1:** escribir `struct Order {` sin cerrar y llamar `fileChanged` → los nodos de `Order.swift` siguen ahí con `parseError: true`, las demás aristas siguen intactas y no se lanza ninguna excepción.
  - **Review Focus 2:** borrar `Store.swift` y llamar `fileChanged` → `Store` y `Store.load()` quedan como `removed` y aparecen en `ghosts`; ninguna arista apunta a un id inexistente; `cycles` queda vacío; las candidatas de `warm()` se reducen a `Cache.load()` y la arista pasa a `probable`.
  - Con `watch: true`: guardar un archivo genera un patch en < 1 s (`vi.waitFor`, timeout 1000).
  - Cambiar `.git/HEAD` a otra rama → `onBranchChanged` con `from`/`to`.
  - `assignLayer('Sources/Basic/Data', 'domain')` → `.vibechecker.json` existe y las violaciones cambian.
- [ ] **Paso 2:** `npx vitest run test/core/snapshot.test.ts test/core/session.test.ts`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.** La resolución completa se recalcula en cada cambio, pero solo se vuelve a parsear el archivo cambiado.
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 5:** commit `feat(core): live session with baseline, patches and branch watch`.

---

### Tarea 11: Servidor con llave, abrir en el editor y CLI

**Files:**
- Create: `src/server/server.ts`, `src/server/openInEditor.ts`, `src/cli.ts`
- Test: `test/server/server.test.ts`, `test/server/openInEditor.test.ts`

**Interfaces:**
- Consumes: `ProjectSession` (Tarea 10).
- Produces:
  - `startServer(session: ProjectSession, opts: { port?: number; webDir: string }): Promise<{ url: string; key: string; close(): Promise<void> }>`. La llave son 32 bytes aleatorios en hex, y el servidor escucha en `127.0.0.1`.
  - Rutas (todas exigen la llave; con la llave en la URL se pone la cookie `vc_key` como `HttpOnly` y `SameSite=Strict`):
    - `GET /` sirve el `index.html` de `webDir`; `GET /assets/*` sirve los estáticos;
    - `GET /api/snapshot` devuelve `ProjectSnapshot` en JSON;
    - `POST /api/baseline/reset` responde 204;
    - `POST /api/open` con `{ nodeId }`: 204, o 404 si el id no existe en el snapshot;
    - `POST /api/layers` con `{ folder, layerId }`: 204, o 400 si `folder` sale de `root` o `layerId` no existe;
    - WebSocket `/ws`: mensajes `{ type: 'patch', patch }` y `{ type: 'branch-changed', from, to }`.
  - `editorCommand(node: GraphNode, root: string, config: VibeConfig, platform: NodeJS.Platform): { cmd: string; args: string[] }`:
    - Swift en darwin → `xed --line <n> <abs>`;
    - si no → `code --goto <abs>:<n>`;
    - `config.editor` tiene prioridad.
    - `openInEditor` lo ejecuta con `execFile`.
  - `src/cli.ts`: `vibechecker [dir=.] [--port N] [--no-open]`. Abre la sesión y el servidor, imprime la URL completa con la llave y abre el navegador con `open`, salvo con `--no-open`. Con Ctrl-C cierra todo.

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - `GET /api/snapshot` sin llave → 403; con `?key=` → 200 y la cookie.
  - `address().address === '127.0.0.1'`.
  - `POST /api/open` con `{ nodeId: '../../etc/passwd#x' }` → 404 y no se ejecuta nada (el ejecutor está inyectado como espía).
  - `POST /api/layers` con `folder: '../fuera'` → 400.
  - Un cliente WebSocket con llave recibe un `patch` después de `session.fileChanged`; sin llave, la conexión se rechaza.
  - `editorCommand` para un nodo Swift con `nameLine` 18 en darwin → `{ cmd: 'xed', args: ['--line', '18', '<abs>'] }`.
- [ ] **Paso 2:** `npx vitest run test/server`. Esperado: FAIL.
- [ ] **Paso 3: Implementar** con `node:http` y `ws` (sin framework).
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS.
- [ ] **Paso 5:** `npm run build && node dist/cli.js fixtures/swift/Basic --no-open`. Esperado: imprime una URL `http://127.0.0.1:<puerto>/?key=…`.
- [ ] **Paso 6:** commit `feat: keyed local server, open-in-editor and CLI`.

---

### Tarea 12: Interfaz — modelo de vista y lienzo de Estructura

**Files:**
- Create: `vite.config.ts`, `web/index.html`, `web/main.ts`, `web/view.ts`, `web/canvas.ts`
- Test: `test/web/view.test.ts`

**Interfaces:**
- Consumes: `ProjectSnapshot`, `SnapshotPatch` y `applyPatch` (Tarea 10); `/api/*` y `/ws` (Tarea 11).
- Produces (`web/view.ts`, puro y sin DOM):

```ts
export interface ViewState { expanded: Set<NodeId>; origins: Set<Origin>; selected: NodeId | null }
export interface ViewNode { id: NodeId; label: string; parent: NodeId | null; kind: NodeKind; layer?: string; health: HealthState; glyph: string; change?: ChangeKind; hasChildren: boolean; inCycle: boolean; violationOnNode: boolean }
export interface ViewEdge { id: string; from: NodeId; to: NodeId; kinds: EdgeKind[]; confidence: Confidence; count: number; violation?: string; inCycle: boolean; awaiting: boolean }
export function visibleGraph(s: ProjectSnapshot, v: ViewState): { nodes: ViewNode[]; edges: ViewEdge[] };
export function confirmedPercent(edges: ViewEdge[]): number;   // entero 0–100
export const HEALTH_GLYPH: Record<HealthState, string> = { ok: '●', attention: '▲', risk: '✕', 'no-data': '◌', stale: '⧖' };
```
- Reglas de `visibleGraph`:
  - Jerarquía visible: grupo de la raíz de código → grupos de carpeta → (si el nodo tiene `layer` y su último grupo **no** es la carpeta de esa capa) un pseudo-nodo de capa `layer:${grupo}:${layer}` → tipo → miembros.
  - Se muestran los nodos de primer nivel y los hijos de los nodos `expanded`.
  - Los `ghosts` se muestran con `change: 'removed'`: borde gris punteado y la etiqueta `✕ eliminado · <nombre>`. Lo agregado lleva `+`; lo modificado, el pulso naranja.
  - Un nodo colapsado representa a todos sus descendientes.
  - Cada arista sube al ancestro visible de ambos extremos; las que coinciden en `from`/`to` se agregan (`count`, unión de `kinds`).
  - La confianza de una arista agregada es la **peor** de sus aristas (ambiguous < probable < confirmed). Si cualquiera viola una regla, la agregada lleva `violation`.
  - Las aristas internas de un nodo colapsado no se dibujan.
  - Se filtran por `origins` (por defecto `{'production'}`).
- `canvas.ts`:
  - Cytoscape con nodos compuestos y layout `fcose`.
  - Estilos:
    - confirmada → `line-style: solid`;
    - probable → `dashed`;
    - ambigua → `dotted` con la etiqueta `?`;
    - violación → rojo `#c62828`, ancho 2, con la etiqueta `violation`;
    - ciclo → etiqueta `↻`;
    - `awaiting` → etiqueta `esperando confirmación`.
  - Cada nodo lleva `glyph + label`. `change` se dibuja con un borde naranja animado: el pulso alterna una clase cada 800 ms y respeta `prefers-reduced-motion`, en cuyo caso el borde queda fijo.
  - Doble clic en un grupo o tipo cambia `expanded`.
  - Al pasar del zoom 1.6, se expanden los grupos cuyo cuadro cubre más del 40 % de la vista; al bajar de 0.6, se colapsan.
  - Cada patch actualiza los elementos de forma incremental (`cy.batch`) sin rehacer todo el layout.
  - `main.ts` pide el snapshot, abre el WebSocket y aplica los patches.

- [ ] **Paso 1: Escribir las pruebas que fallan,** sobre el snapshot del ejemplo `Basic`.
  - Sin nada expandido, aparece un solo nodo, `Basic` (el grupo de `Tests/BasicTests` se oculta por el filtro de origen); al expandir `Basic`, aparecen `Domain`, `Data` y `Presentation` (proyecto organizado por capa, así que no hay pseudo-nodos de capa).
  - Con `Presentation` y `Data` colapsados: una arista agregada `Presentation → Data` con `violation`, `count === 3` y confianza `ambiguous` (la peor).
  - Todo expandido: la arista `warm() → Cache.load()` es `ambiguous`; al quitar `'debug'` de `origins`, `FakeOrderRepository` no aparece.
  - `confirmedPercent` con 3 confirmadas de 4 → 75.
- [ ] **Paso 2:** `npx vitest run test/web`. Esperado: FAIL.
- [ ] **Paso 3: Implementar** `view.ts`, y luego `canvas.ts` y `main.ts`.
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS. Luego `npm run build && node dist/cli.js fixtures/swift/Basic`. Revisar en el navegador:
  - la violación en rojo, con texto;
  - el ciclo `Cache ↻ Store`;
  - la arista ambigua con `?`;
  - al editar `Order.swift`, el pulso naranja en menos de 1 s.
- [ ] **Paso 5:** commit `feat(web): structure canvas with semantic zoom and accuracy styles`.

---

### Tarea 13: Interfaz — barra superior e inspector

**Files:**
- Create: `web/topbar.ts`, `web/inspector.ts`
- Modify: `web/main.ts`, `web/view.ts`
- Test: `test/web/inspector.test.ts`

**Interfaces:**
- Consumes: `visibleGraph`, `confirmedPercent` y `HEALTH_GLYPH` (Tarea 12).
- Produces:
  - `breadcrumb(s: ProjectSnapshot, id: NodeId | null): { id: NodeId; label: string }[]`: de la raíz al nodo.
  - `search(s: ProjectSnapshot, q: string): NodeId[]`: sin distinguir mayúsculas; prioriza las coincidencias al inicio; máximo 20 resultados.
  - `inspectorModel(s: ProjectSnapshot, id: NodeId): InspectorModel`, con `{ title, subtitle /* símbolo · capa (adivinada) · grupo · cambio */, health: { label: string; glyph: string; text: string }[], connections: { usedBy: number; uses: number; confirmed: number; probable: number; ambiguous: number }, functions: { id: NodeId; label: string }[], violations: string[], canOpen: boolean }`.
  - Cada línea de salud tiene la forma `` `${glyph} ${nombre} ${valor} · ${textoEstado}` ``. Los textos de estado son `sano`, `atención`, `riesgo`, `sin datos` y `desactualizado`.
- Barra superior:
  - el interruptor `Estructura | Flujo` (Flujo deshabilitado, con el texto "llega en la etapa 3");
  - la ruta, con tramos clicables que expanden y seleccionan;
  - el buscador (`/` lo enfoca, Enter expande los ancestros y selecciona);
  - `N % confirmado`;
  - `● en vivo · N cambios en la sesión`;
  - los filtros de origen (casillas `pruebas`, `debug`, `otros targets`);
  - un aviso de capa exacta cuando `exact.available === false` (muestra `exact.reason`) o cuando `staleFiles > 0` ("N archivos esperando confirmación");
  - el banner de cambio de rama con dos botones, `Reiniciar línea base` (POST) y `Mantener`;
  - el botón `Reiniciar línea base`.
- Inspector:
  - el modelo anterior y el botón `Abrir en el editor` (POST `/api/open`);
  - para un grupo, el selector `Esta carpeta es la capa…` (POST `/api/layers`);
  - todo se puede operar con teclado, con orden de tabulación lógico y foco visible.

- [ ] **Paso 1: Escribir las pruebas que fallan.**
  - `breadcrumb` de `PlaceOrderUseCase.execute(items:)` → etiquetas `['Basic','Domain','PlaceOrderUseCase','execute(items:)']`.
  - `search(s, 'place')[0]` es `PlaceOrderUseCase`.
  - `inspectorModel` de `CheckoutViewModel`:
    - `subtitle` contiene `presentation (adivinada)`;
    - `violations.length === 3`;
    - existe la línea de salud `◌ Cobertura — · sin datos`;
    - `connections.ambiguous === 1`.
- [ ] **Paso 2:** `npx vitest run test/web`. Esperado: FAIL.
- [ ] **Paso 3: Implementar.**
- [ ] **Paso 4:** `npx vitest run`. Esperado: PASS. Verificación manual con `node dist/cli.js fixtures/swift/Basic`:
  - recorrer todo con el teclado;
  - "Abrir en el editor" abre Xcode en la línea correcta;
  - mover `Data` a `domain` desde el inspector hace desaparecer las violaciones y crea `.vibechecker.json`.
- [ ] **Paso 5:** commit `feat(web): top bar, search, filters and inspector`.

---

### Tarea 14: Rendimiento y validación con un proyecto real

**Files:**
- Create: `bench/generate.ts`, `bench/run.ts`
- Modify: `README.md` (sección "Usage", con el estado "Etapa 1: Swift")

**Interfaces:**
- Consumes: `ProjectSession`.
- Produces:
  - `generateProject(dir: string, files = 800, linesPerFile = 80): Promise<void>`. Genera un paquete SwiftPM sintético con carpetas `Feature<i>/{Presentation,Domain,Data}`, tipos que se referencian entre features y unos 64 000 líneas.
  - `npm run bench` imprime `open: X ms`, `patch: Y ms` y `exact-merge-max-block: Z ms`. Sale con 1 si `X > 5000`, `Y > 1000` o `Z > 50`.

- [ ] **Paso 1:** Escribir `bench/generate.ts` y `bench/run.ts`. El bloqueo máximo se mide con un `setInterval` de 10 ms que registra el mayor retraso observado.
- [ ] **Paso 2:** `npm run bench`. Esperado: los tres valores bajo la meta. Si alguno falla, perfilar (`node --cpu-prof`) y optimizar antes de seguir; no se relajan las metas sin preguntar.
- [ ] **Paso 3: Validación manual con la app iOS de referencia** (la corre Rubén). Sobre un checkout local, `node dist/cli.js <ruta>`:
  - el primer mapa aparece en ≤ 5 s;
  - después de compilar en Xcode, `% confirmado` sube;
  - editar un archivo lo marca como "esperando confirmación";
  - los grupos y las capas adivinados se ven razonables;
  - anotar los falsos positivos de violaciones o de ciclos.

  Los hallazgos van a issues del repositorio, sin nombres del proyecto privado.
- [ ] **Paso 4:** Actualizar el README: cómo correrlo (`npx vibechecker` desde el repositorio clonado, `npm run build`) y qué hace la etapa 1.
- [ ] **Paso 5:** commit `perf: benchmark against reference-size project; docs: stage 1 usage`.
