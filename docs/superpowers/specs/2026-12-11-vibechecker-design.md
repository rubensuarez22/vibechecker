# VibeChecker — mapa de código en vivo: diseño

Fecha: 2026-12-11 · Autor del pedido: Rubén · Estado: borrador para aprobación

Nombre: **VibeChecker** (paquete npm y comando: `vibechecker`).

## 1. Intención y porqué

Rubén programa cada vez menos a mano y supervisa cada vez más código escrito por IA. La idea viene de un podcast de Uncle Bob, que ya no lee el código de sus agentes: lo vigila con herramientas, una de ellas **uml-viewer**, un diagrama de módulos y dependencias que marca los ciclos, pinta de rojo las flechas que violan la regla de dependencias y colorea cada módulo según su CRAP y su mutation score. uml-viewer solo funciona con Clojure, y ninguna herramienta existente cubre lo que se pide aquí (ver §11).

Lo que se quiere es **un mapa visual e interactivo del código, que se actualice en vivo mientras se programa**, para entender las relaciones entre archivos, tipos, funciones y variables, de lo macro a lo micro, sin leer cada diff. Tiene dos usos:

1. **Supervisar en vivo**: mientras Claude programa, Rubén ve qué piezas se tocan, qué conexiones aparecen o desaparecen y si algo cruza una frontera que no debía.
2. **Revisar código ajeno**: abrir el proyecto de un compañero, que puede no seguir Clean Architecture, y **detectar a simple vista** malas prácticas: clases gigantes conectadas con todo, ciclos, vistas que hablan con la red, telarañas de dependencias.

El mapa **dibuja la estructura que el código tiene de verdad**, no la que debería tener.

## 2. Metas

- Mapa en vivo: al guardar un archivo, el mapa refleja el cambio.
- Navegación de lo macro a lo micro: app → feature/módulo → capa → tipo → función.
- Dos modos de ver el mismo código (ver §6):
  - **Estructura**: quién depende de quién.
  - **Flujo**: qué pasa dentro de una función, paso a paso.
- **Inspector** con métricas de salud y conexiones del elemento seleccionado.
- **Salud del código** visible en el mapa: tamaño, complejidad, acoplamiento, ciclos, violaciones de capas, cobertura y CRAP.
- **Exactitud explícita**: cada flecha y cada métrica dice si está confirmada, si es probable o si no hay datos.
- Cambios de la sesión resaltados.
- **Lenguajes**: Swift, Kotlin, Python, TypeScript y Rust.
- **Plataformas**: Mac y Windows (Swift solo se necesita en Mac).
- Se comparte con compañeros desde un repositorio de GitHub; funciona **sin Claude**.
- Plugin de Claude Code opcional encima de la herramienta.

## 3. No-metas

- Comportamiento en tiempo de ejecución, por ejemplo qué pantalla se abrió después de cuál. El mapa analiza el código fuente, no la app corriendo.
- Contratos con el backend.
- Editar código desde el mapa. Solo se abre el archivo en el editor.
- Swift en Windows.
- Servicio en la nube o cuentas de usuario. Todo corre local.
- Reemplazar al IDE.
- Mutation testing en la primera versión. Queda para una etapa posterior (§10); el inspector ya reserva su lugar y muestra "sin datos".

## 4. Anti-metas (si pasa esto, fracasó aunque funcione)

Rubén lo dijo así: **dejaría de usarlo si fuera lento o si mostrara información incorrecta.** De eso salen las reglas siguientes.

- **Nunca presentar una suposición como hecho.** Una flecha adivinada no se dibuja igual que una confirmada.
- **Nunca mostrar como sano lo que no se midió.** "Sin datos" es un estado propio, distinto de verde y distinto de rojo.
- **Nunca mostrar datos viejos como actuales.** Por ejemplo, la cobertura del último ⌘U después de cambiar el código se marca como desactualizada.
- **Nunca trabarse.** Mover, hacer zoom o hacer clic con miles de nodos debe sentirse fluido.

## 5. Restricciones

### 5.1 Velocidad (metas propuestas por Claude; Rubén puede ajustarlas)

Proyecto de referencia: una app iOS real de unos 800 archivos Swift y unas 64 000 líneas.

| Situación | Meta |
|---|---|
| Primer mapa (capa rápida) al abrir el proyecto de referencia | ≤ 5 s en una Mac reciente |
| Guardar un archivo → el cambio se ve en el mapa | < 1 s |
| Zoom, arrastre y selección con ~5 000 nodos visibles en total | fluido, sin congelarse |
| Capa exacta | en segundo plano; nunca bloquea la interfaz |

### 5.2 Modelo de exactitud

Cada **flecha** tiene uno de estos estados de confianza:

| Estado | Origen | Cómo se ve |
|---|---|---|
| Confirmada | Índice del compilador (capa exacta) | Línea sólida |
| Probable | Capa rápida, con un solo candidato posible por nombre o alcance | Línea punteada |
| Ambigua | Capa rápida, con varios candidatos | Estilo propio; al hacer clic muestra los candidatos |

Cada **métrica** está en uno de estos estados: medida, **desactualizada** (el código cambió después de medirla) o **sin datos**.

Reglas:
- Cuando existe **y está al día para ese archivo**, la capa exacta **siempre manda** sobre la rápida.
- **Índice viejo (decisión de Claude).** Cada archivo guarda cuándo lo indexó la capa exacta. Si el archivo cambió después (lo normal cuando Claude edita fuera de Xcode), sus flechas **regresan al estado de la capa rápida** (probable o ambigua) con la nota "esperando confirmación" hasta que el índice se actualice. Por eso el "% confirmado" baja mientras se edita y sube cuando Xcode recompila; es la forma honesta de cumplir la anti-meta de no mostrar datos viejos como actuales. No existe el estado "confirmada pero vieja" para las flechas.
- La interfaz muestra en todo momento qué tan confirmado está el mapa, por ejemplo "94 % confirmado". Se calcula como flechas confirmadas entre el total de flechas visibles.
- Los estados nunca se comunican solo con color: siempre van con forma de línea o ícono y texto, por accesibilidad.

### 5.3 Privacidad

Todo corre en la máquina del usuario. El servidor escucha solo en `localhost` y se protege con una llave en la URL. No envía código a ningún servicio externo.

## 6. Interfaz (aprobada con bocetos el 2026-12-11)

Rubén eligió la opción A como base, con partes de B y C. Los bocetos (`navegacion.html` y `combinado.html`) se guardan junto a este documento, en `docs/superpowers/specs/bocetos/` del repositorio de la herramienta.

### 6.1 Barra superior
- Interruptor **Estructura | Flujo**.
- **Ruta** que muestra dónde estás, por ejemplo `MiApp › Checkout › PlaceOrderUseCase › execute(...)`. Cada tramo es clicable y te regresa a ese nivel.
- **Buscador** de tipos, funciones y archivos.
- Indicador **"% confirmado"**.
- Indicador **en vivo**, con el número de cambios de la sesión.

### 6.2 Modo Estructura (lienzo con zoom, opción A)
- Un solo lienzo con **zoom semántico**, como un mapa:
  - de lejos se ven los grupos de primer nivel;
  - al acercarte, cada grupo se abre en el siguiente nivel;
  - luego en tipos (clases, structs, enums, protocolos);
  - luego en funciones y propiedades.
- **Jerarquía según el proyecto (decisión de Claude).** El orden de los niveles no es fijo: sale de cómo está organizado el proyecto.
  - Proyecto organizado **por feature** (a veces con features anidados, como `Features/Main/_Orders/_History`): feature → sub-feature → capa → tipo.
  - Proyecto organizado **por capa** (`Data/`, `Domain/`, `UI/` en la raíz): capa → módulo → tipo.
  - Proyecto **sin orden claro**: carpetas → tipo. Ver ese desorden también es útil.

  La agrupación detectada se marca como "adivinada", igual que las capas, y se corrige en el mismo archivo de configuración (§8).
- Las flechas representan relaciones:
  - **usa / depende de**;
  - **implementa o conforma**;
  - **hereda**;
  - **crea** (construye una instancia).
- Las **violaciones** (una flecha que rompe una regla de capas) se dibujan en rojo, con ícono y etiqueta, por ejemplo "✕ vista → Data (rompe capas)".
- Los **ciclos** se resaltan.
- Lo **cambiado en la sesión** se resalta con un pulso naranja; lo que se agregó y lo que se eliminó se ven distintos.
- El color de cada nodo indica su salud, siempre acompañado de ícono y texto (ver §7).
- Doble clic en una función abre su **Flujo**.

### 6.3 Modo Flujo (por niveles, opción B, con lo que pasa en el código)
Para una función muestra:
- **A la izquierda**: quién la llama.
- **Al centro**: sus pasos en orden, con:
  - bifurcaciones (`if`, `guard`, `switch`, `when`, `match`);
  - ciclos;
  - qué puede fallar (`throws`/`try`, `Result`, `?` de Rust, excepciones);
  - puntos de espera (`await`);
  - salidas (`return`).
- **A la derecha, "a dónde va de verdad"**: cada llamada a un protocolo o interfaz se resuelve a sus implementaciones reales:
  - "única implementación ✓";
  - "N implementaciones · ambigua";
  - "lo conecta el composition root" (cuando la implementación se inyecta y no se puede saber estáticamente).

Clic en un paso o en una implementación: lleva al Flujo de esa función.

Ejemplo ilustrativo: `PlaceOrderUseCase.execute`.
1. Construye `Order`.
2. `await orderRepository.submit` (puede lanzar) → resuelto a `OrderRepository.submit`.
3. `success?`: si no, regresa el resultado.
4. `try? await inventoryRepository.refreshStock()`, y el error se registra.
5. `orderObserver?.orderPlaced`.
6. `return`.

### 6.4 Inspector (opción C)
Panel lateral presente en los dos modos. Para el elemento seleccionado muestra:
- **Identidad**: tipo de símbolo, capa, módulo y cuándo cambió.
- **Salud**: complejidad, cobertura (con su fecha o "tras último ⌘U"), CRAP y mutación ("sin datos" en la versión 1). Cada una con su estado.
- **Conexiones**: usado por N, usa M; cuántas confirmadas, probables y ambiguas.
- **Funciones** del tipo, cada una con un enlace a su Flujo.
- **Abrir en el editor** en la línea exacta:
  - Xcode para Swift (`xed --line`);
  - el editor configurado para lo demás (por ejemplo `code --goto`).

### 6.5 Accesibilidad de la propia herramienta
- Los estados se muestran con color + forma/ícono + texto.
- Todo se puede operar con teclado: búsqueda, ruta y foco del inspector.

## 7. Salud del código

| Métrica | De dónde sale | Cuándo se actualiza |
|---|---|---|
| Tamaño (líneas por tipo y por función) | Capa rápida | Al guardar |
| Complejidad ciclomática por función (y su suma o máximo por tipo) | Capa rápida (contar ramas) | Al guardar |
| Acoplamiento: usado por N / usa M | Grafo | Al guardar |
| Ciclos de dependencia | Grafo (componentes fuertemente conexos) | Al guardar |
| Violaciones de capas | Grafo + reglas (§8) | Al guardar |
| Cobertura de pruebas | Resultados de pruebas de cada lenguaje (§9.4) | Al terminar una corrida de pruebas |
| CRAP = comp² × (1 − cobertura)³ + comp | Complejidad + cobertura | Cuando cambia cualquiera de las dos |
| Mutation score | Etapa posterior | — |

Los umbrales de sano, atención y riesgo tienen valores por defecto (los de Uncle Bob, por ejemplo CRAP > 30 = riesgo) y se pueden ajustar por proyecto en el archivo de configuración (§8). La cobertura medida antes de un cambio en el archivo queda **desactualizada** hasta la siguiente corrida.

## 8. Capas y reglas: adivinadas y corregibles

- Al abrir un proyecto sin configuración, el mapa **adivina** las capas:
  - por nombres de carpetas (Presentation/UI/View, Domain/Core/UseCases, Data/Infrastructure/Network…);
  - por la dirección de dependencias (lo que no depende de nadie del proyecto y es usado por todos tiende a ser Domain; lo que habla con red, disco o frameworks tiende a ser Data).
- Las capas adivinadas se marcan como **"adivinadas"** hasta que el usuario las confirma.
- El usuario corrige desde la interfaz: mover una carpeta o un tipo a otra capa, o renombrar una capa. La corrección se guarda en un **archivo de configuración dentro del proyecto** (`.vibechecker.json`) que se puede subir a git para que el equipo vea lo mismo.
- El mismo archivo guarda las **reglas** del proyecto:
  - la regla de dependencias por defecto (las capas externas dependen de las internas, nunca al revés; la vista no habla con Data);
  - umbrales de salud;
  - reglas extra.
- En la etapa 1 solo se aplica la regla general de dependencias entre capas (las capas externas dependen de las internas, la vista no habla con Data). El paquete de reglas Clean/MVVM-C llega en la etapa 2 (ver §10).

## 9. Cómo se construye (decidido con Rubén)

### 9.1 Pila
- **Núcleo en TypeScript sobre Node**: análisis, grafo, servidor local y CLI.
- **Interfaz web en TypeScript**, servida por el mismo núcleo. Núcleo e interfaz comparten los tipos del modelo (nodo, flecha, métrica, confianza).
- **Ayudante en Swift, solo para Mac**: lee el índice que Xcode genera al compilar (`DerivedData/<proyecto>/Index.noindex/DataStore`) con las librerías de Apple (IndexStoreDB / libIndexStore) y entrega al núcleo símbolos, ocurrencias y relaciones (llama a, implementa, sobrescribe, hereda) en el formato común.
- Por qué TypeScript y no Rust:
  - todos los compañeros tienen Node;
  - un solo lenguaje para el núcleo y la interfaz;
  - Rubén y su equipo lo pueden leer y supervisar;
  - los indexadores exactos de TypeScript y Python ya están hechos en Node.

  Rust se descartó por ser dos lenguajes y más difícil de supervisar. Su ventaja de velocidad solo importa en proyectos gigantes.

### 9.2 Puertos y adaptadores
Cada lenguaje entra al núcleo por la **misma interfaz** (puerto) de analizador, con dos capacidades:
- **Rápida**: estructura y flujo a partir del árbol de sintaxis.
- **Exacta**: símbolos y referencias del compilador.

El núcleo no sabe de lenguajes concretos. Si algún día la velocidad no alcanza, se reemplaza un adaptador (por ejemplo por uno en Rust) sin tocar el resto.

### 9.3 Las dos capas de análisis

**Capa rápida: tree-sitter en su versión WASM**, que no se compila y evita problemas en Windows, con gramáticas para los cinco lenguajes.
- Extrae declaraciones, llamadas, imports, ramas (complejidad) y la secuencia de pasos de cada función (Flujo).
- Resuelve nombres de forma heurística y marca la confianza (probable o ambigua).
- Es incremental: al guardar, solo se vuelve a analizar el archivo cambiado.

**Capa exacta**, que convierte todo a un formato común (SCIP o uno equivalente):

| Lenguaje | Fuente exacta | Requisito | Plataforma |
|---|---|---|---|
| Swift | Índice de Xcode, leído por el ayudante Swift | Compilar en Xcode | Mac |
| TypeScript | scip-typescript | `tsconfig` válido | Mac/Windows |
| Python | scip-python | entorno instalado | Mac/Windows |
| Rust | rust-analyzer (salida SCIP) | `cargo` | Mac/Windows |
| Kotlin | scip-java (soporta Kotlin con un plugin del compilador) | compilación con Gradle | Mac/Windows |

- La capa exacta corre **en segundo plano**:
  - en Swift, cuando Xcode actualiza el índice (se vigila el DataStore);
  - en los demás, con un retraso después de cada cambio o cuando el usuario lo pide.
- **Permiso para compilar (decisión de Claude).** Los indexadores de Kotlin, Rust y Python ejecutan código de compilación del propio proyecto (Gradle, `build.rs`, macros, el entorno de Python).
  - La herramienta **nunca** los ejecuta sin un permiso por proyecto. La primera vez pregunta, de forma parecida a como VS Code pregunta si confías en una carpeta, y la respuesta se guarda localmente, no en git.
  - Sin ese permiso, el proyecto funciona solo con la capa rápida y lo dice ("Kotlin: sin permiso para compilar; flechas sin confirmar").
  - En Swift no aplica: el ayudante solo lee el índice que Xcode ya generó, no compila nada.
- Si un proyecto no compila o falta la herramienta, el mapa sigue funcionando con la capa rápida, sigue mostrando la confianza real y explica por qué no hay datos exactos (por ejemplo: "Kotlin: falta Gradle; flechas sin confirmar").

### 9.4 Fuentes de cobertura

| Lenguaje | Fuente |
|---|---|
| Swift | `.xcresult` del último ⌘U (`xccov`) |
| Python | `coverage.py` en JSON |
| TypeScript | lcov (c8/istanbul) |
| Rust | lcov (`cargo-llvm-cov`) |
| Kotlin | XML de Kover o JaCoCo |

El mapa **lee** resultados de pruebas que ya existen; **no corre las pruebas**. Si el proyecto no genera cobertura (por ejemplo, un plan de pruebas de Xcode con la cobertura apagada), el inspector muestra "sin datos" y explica cómo activarla.

### 9.4 bis Qué cuenta como "el proyecto" (decisión de Claude)
- **Por defecto, el mapa muestra solo el código de producción.**
- Las **pruebas**, el código que solo existe en DEBUG (`#if DEBUG`, fakes, previews) y los **otros targets** (por ejemplo, el widget) se pueden prender como capas, con un filtro en la barra superior.
- En el modo Flujo, la columna "a dónde va de verdad" cuenta las implementaciones de producción por separado: "única implementación en producción ✓ (+2 de prueba)". Así, los fakes de DEBUG no vuelven ambigua cada llamada.
- En Swift, para saber a qué target pertenece cada archivo, se lee el `.xcodeproj` y se rastrean las condiciones `#if DEBUG`. Ambas cosas entran en la etapa 1.

### 9.5 En vivo
- Un vigilante de archivos detecta los cambios; el núcleo los analiza y empuja la diferencia del grafo al navegador por WebSocket.
- **"Cambios de la sesión"** = diferencias contra una **línea base** (decisión de Claude).
  - La línea base es una **foto del grafo tomada al iniciar la herramienta**, a partir de los archivos tal como estén en disco, incluidos los cambios sin commit. Lo que ya estaba cambiado antes de abrir el mapa no se resalta.
  - Los commits que se hagan durante la sesión **no mueven** la línea base. Un commit por tarea no borra lo resaltado.
  - Si cambia la rama del checkout (otra sesión puede cambiarla), aparece un aviso: "la rama cambió de X a Y". El usuario decide si reinicia la línea base o mantiene la comparación.
  - La línea base se puede reiniciar a mano desde la interfaz.
  - La consulta para Claude ("violaciones y ciclos nuevos") compara contra esta misma foto.

### 9.6 Distribución y plugin
- **Un repositorio de GitHub** con:
  1. **La herramienta**: paquete npm, que se ejecuta con `npx vibechecker` en la carpeta del proyecto y abre el navegador. Funciona sin Claude, en Mac y Windows. El ayudante Swift se incluye ya compilado para Mac; no se requiere Xcode para usarlo, solo para generar el índice.
  2. **Un plugin de Claude Code** en el mismo repositorio, instalable como marketplace, que añade:
     - un comando (`/vibechecker`) que inicia la herramienta y la abre en el panel del navegador de la app de Claude junto al chat;
     - una forma de que Claude **consulte el mapa** (un subcomando CLI con salida JSON, por ejemplo "violaciones y ciclos nuevos contra la línea base"), para revisarse antes de decir "terminé".

### 9.7 Pruebas de la herramienta
- **Proyectos de ejemplo por lenguaje** con conexiones conocidas de antemano: llamadas, implementaciones de protocolo, ciclos, violaciones, ambigüedades deliberadas (dos `load()`). Las pruebas verifican que el mapa encuentre **exactamente** esas conexiones, con la confianza correcta en cada capa.
- **Prueba de rendimiento** con un proyecto del tamaño del de referencia, contra las metas de §5.1.
- Validación con una app iOS real (la de referencia de §5.1).

## 10. Orden de entrega (propuesto por Claude; Rubén puede reordenar)

Se entrega todo lo de §2, en este orden, para que algo útil llegue pronto y la exactitud se pruebe donde más importa:

1. **Swift completo**, validado con la app de referencia:
   - capa rápida y ayudante del índice de Xcode;
   - modo Estructura e inspector con tamaño, complejidad, acoplamiento, ciclos y violaciones **de capas** (la regla de dependencias);
   - capas adivinadas y corregibles, y archivo de configuración;
   - en vivo, con los cambios de la sesión.
2. **Paquete de reglas Clean/MVVM-C para Swift** (11 reglas):
   - de rol: `viewmodel-concrete-coordinator`, `coordinator-builds-objects`;
   - de imports: `domain-import`, `viewmodel-ui-import`;
   - de código puntual: `custom-actor`, `concurrency-escape-hatch`, `nonisolated-review`, `hardcoded-url`, `fake-outside-debug`, `shared-singleton`, `domain-dto`.

   Las de código puntual se ven como insignia sobre el nodo, con ícono y texto, y en el inspector con `archivo:línea`.
3. **Modo Flujo** y **cobertura/CRAP** (Swift).
4. **TypeScript, Python, Rust y Kotlin** (capa rápida y exacta, con su cobertura). Windows se verifica aquí.
5. **Plugin de Claude Code** y comando de consulta para Claude. Puede adelantarse después de la etapa 1 si conviene.
6. **Mutation testing**.

**Reglas: primero capas, pero diseñado para todas (decisión de Claude, delegada por Rubén).**
- La etapa 1 solo aplica la regla general de dependencias entre capas.
- Desde la etapa 1, el modelo de reglas y el archivo de configuración ya contemplan **roles** (ViewModel, Coordinator, Factory…), **módulos externos** (frameworks importados) y **violaciones sobre nodos**, no solo sobre flechas. Así, la etapa 2 solo agrega reglas y no reescribe el modelo.
- Por qué: la etapa 1 ya carga lo más riesgoso (exactitud con el índice de Xcode, targets y `#if DEBUG`, en vivo). Sumarle 11 reglas retrasaría ver algo útil.

## 11. Antecedentes revisados (2026-12-11)

- **unclebob/uml-viewer**: inspiración directa (ciclos, regla de dependencias en rojo, color por CRAP y mutación, "sin datos" visible). Solo Clojure.
- **Sourcetrail**: lo más parecido en espíritu (exploración interactiva). Abandonado; sus forks son inestables o se enfocan en C/C++.
- **Extensiones de VS Code** (CodeVisualizer, Call Graph Explorer): no cubren Swift ni Kotlin, o dependen del editor.
- **Herramientas tree-sitter para Claude** (tree-sitter-analyzer, codexray): solo tienen la capa rápida, sin la exacta ni el modelo de confianza.

## 12. Queda a criterio de quien construya

- Librería de dibujo del grafo y algoritmo de acomodo. Debe soportar miles de nodos con zoom semántico; probablemente canvas o WebGL.
- Formato interno exacto del modelo y del archivo de configuración.
- Nombres de comandos y subcomandos de la CLI.
- Heurísticas concretas para adivinar capas, siempre que el resultado se marque como "adivinado".
- Cómo se empaqueta el ayudante Swift dentro del paquete npm.

## 13. Decidido al cerrar el diseño

- Nombre: **VibeChecker**, elegido por Rubén.
- Repositorio propio, separado de cualquier proyecto que analice.
