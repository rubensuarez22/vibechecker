# VibeChecker · Estilo elegido: A «Plano»

Fecha: 2026-12-11 · Elegido por Rubén · Fuente visual: archivo de Figma «VibeChecker · Propuestas visuales» (`https://www.figma.com/design/r6iWHGcmO8QYoebbaRASzw`), página «A — Plano (elegida)»:
- Estructura en claro: nodo `10:3`;
- Estructura en oscuro: nodo `10:209`;
- especificación: nodo `10:412`.

Las páginas B y C se conservan solo como referencia.

Este documento es la especificación visual de las Tareas 12 (lienzo de Estructura) y 13 (barra superior e inspector) del plan `docs/superpowers/plans/2026-12-11-vibechecker-etapa-1.md`. Si Figma y este documento no coinciden, **manda este documento**.

**Ronda de UX 1 (2026-12-14).** La §12 añade el panel de Observaciones y el enfoque al seleccionar. Donde choca con las §5, §6, §8 o §9, **manda la §12**. Se implementa con `docs/superpowers/plans/2026-12-14-vibechecker-ux-observaciones.md`, después de la etapa 1.

## 1. Concepto

Un plano de ingeniería: tinta sobre papel de dibujo en claro y cianotipo en oscuro. La certeza de cada flecha se lee con las convenciones de un plano: lo construido va en línea continua y lo proyectado en discontinua. El inspector funciona como el cajetín del plano.

- **Elemento distintivo:** el lenguaje de líneas (sólida, discontinua, de puntos) y el cajetín del inspector. Todo lo demás se mantiene sobrio.
- **Las mayúsculas significan algo:** se usan solo para la rotulación del dibujo (etiquetas de capa y de grupo en el lienzo, la escala y la primera línea del cajetín), como la rotulación técnica de un plano. El resto de la interfaz va en mayúscula inicial.
- **Un color, un significado:** verde = sano; naranja = cambió en la sesión; rojo = riesgo o violación; morado = desactualizado; gris = sin datos; azul = lo que el usuario controla (selección, foco, acciones).
- **Nada se comunica solo con color:** cada estado lleva un glifo o una forma de línea, y además texto.

## 2. Color

Tokens como variables CSS. Los mismos nombres sirven para la hoja de estilos de Cytoscape (se leen con `getComputedStyle`). El tema sigue a `prefers-color-scheme`; **no hay un selector de tema propio** (HIG `dark-mode.md › Best practices`: «Avoid offering an app-specific appearance setting»).

Contraste calculado con la fórmula WCAG 2.x contra los seis fondos de la interfaz (`bg`, `surface`, `surface2` y las tres franjas de capa). Se muestra el peor caso. Meta: texto ≥ 4,5:1; líneas, bordes y glifos ≥ 3:1.

| Token | Rol | Claro | peor contraste | Oscuro | peor contraste |
|---|---|---|---|---|---|
| `--vc-bg` | fondo del lienzo | `#F5F3EC` | — | `#0E2540` | — |
| `--vc-surface` | barra, inspector, nodos | `#FFFFFF` | — | `#122C4B` | — |
| `--vc-surface-2` | grupo abierto, avisos, banner | `#FBFAF6` | — | `#163357` | — |
| `--vc-lane-presentation` | franja de capa | `#EEF2F8` | — | `#173A60` | — |
| `--vc-lane-domain` | franja de capa | `#EEF4EF` | — | `#18393F` | — |
| `--vc-lane-data` | franja de capa | `#F6F0E8` | — | `#2A3340` | — |
| `--vc-text` | texto principal, tinta | `#16243A` | 13,76:1 | `#EAF1FA` | 10,20:1 |
| `--vc-muted` | texto secundario | `#4A566B` | 6,54:1 | `#AFC0D6` | 6,26:1 |
| `--vc-border` | bordes de nodo y controles | `#56657E` | 5,21:1 | `#8FA6C4` | 4,65:1 |
| `--vc-edge` | flechas | `#3A4A63` | 7,93:1 | `#C3D3E8` | 7,62:1 |
| `--vc-accent` | selección, foco, botón principal, barra de % | `#1F4FA0` | 6,91:1 | `#8CC4FF` | 6,33:1 |
| `--vc-on-accent` | texto sobre `accent` | `#FFFFFF` | 7,82:1 | `#0E2540` | 8,44:1 |
| `--vc-red` | violación y riesgo | `#B3261E` | 5,77:1 | `#FF9C94` | 5,76:1 |
| `--vc-red-bg` | fondo de etiquetas de violación | `#FBEAE8` | rojo encima 5,61:1 | `#3D2030` | rojo encima 7,21:1 |
| `--vc-orange` | cambio en la sesión (agregado y modificado) | `#A34C00` | 5,16:1 | `#FFB35C` | 6,55:1 |
| `--vc-ghost` | borde del nodo eliminado | `#6B7385` | 4,20:1 | `#8B9BB3` | 4,11:1 |
| `--vc-ok` | ● sano | `#1E6B3F` | 5,74:1 | `#7DDBA0` | 6,91:1 |
| `--vc-att` | ▲ atención | `#8A5300` | 5,59:1 | `#F5C451` | 7,12:1 |
| `--vc-risk` | ✕ riesgo | `#B3261E` | 5,77:1 | `#FF9C94` | 5,76:1 |
| `--vc-nodata` | ◌ sin datos | `#5C6474` | 5,25:1 | `#B3BFCF` | 6,22:1 |
| `--vc-stale` | ⧖ desactualizado | `#6A3FA0` | 6,55:1 | `#C9AEFF` | 6,07:1 |

**Contraste aumentado** (`@media (prefers-contrast: more)`), en los dos temas:
- `--vc-muted` y `--vc-border` toman el valor de `--vc-text`.
- `--vc-ghost` toma el valor de `--vc-muted` original.
- La retícula del lienzo se oculta.
- Los bordes de nodo pasan de 1 px a 1,5 px.

Esto responde a HIG `accessibility.md › Vision`: «ensure it at least provides a higher contrast color scheme when the system setting Increase Contrast is turned on».

## 3. Tipografía

- **IBM Plex Sans** para la interfaz: Regular 400, Medium 500 y SemiBold 600.
- **IBM Plex Mono** solo para nombres de código (tipos, funciones, ramas): Regular 400 y Medium 500.
- Las fuentes **van empaquetadas con la herramienta** (por ejemplo `@fontsource/ibm-plex-sans` y `@fontsource/ibm-plex-mono`, licencia OFL) y se sirven desde el mismo servidor local. **No se cargan de un CDN**, por la regla de privacidad (§5.3 del diseño: nada sale a servicios externos).
- **Glifos de estado.** IBM Plex no incluye ● ▲ ✕ ◌ ⧖ ↻. La pila de fuentes de cada texto con glifos termina en fuentes del sistema que sí los tienen:

  ```
  font-family: "IBM Plex Sans", system-ui, "Apple Symbols", "Segoe UI Symbol", "Noto Sans Symbols 2", sans-serif;
  ```

  En las etiquetas de Cytoscape se usa la misma pila en `font-family`. Los glifos van a **1,2×** el tamaño del texto que acompañan; al tamaño normal, ◌ es casi ilegible. **◌ va a 1,4×**, porque las fuentes de respaldo lo dibujan más pequeño que los demás (comprobado en Figma). Revisa en el navegador que ◌ se vea del mismo tamaño que ●.

Escala, en px CSS (escritorio: mínimo 10 y por defecto 13, según HIG `accessibility.md › Text display`):

| Uso | Fuente | Tamaño / interlineado | Peso |
|---|---|---|---|
| Título del inspector | Plex Sans | 19 / 24 | SemiBold |
| Texto base: filas del inspector, barra, ruta | Plex Sans | 13 / 18 | Regular (énfasis: Medium) |
| Encabezados de sección del inspector | Plex Sans | 13 / 18, mayúscula inicial | SemiBold, color `text` |
| Nombre del nodo | Plex Mono | 13 / 16 | Medium |
| Segunda línea del nodo, pistas y notas | Plex Sans | 11 / 14 | Regular, color `muted` |
| Etiquetas sobre flechas y avisos | Plex Sans | 11 / 14 | Medium |
| Rotulación del dibujo: capas, grupo abierto, escala, cajetín | Plex Sans | 11 / 14, `text-transform: uppercase`, `letter-spacing: 0.08em` | Medium |

Las mayúsculas se aplican con CSS sobre texto escrito normal, para que los lectores de pantalla no lo deletreen.

## 4. Forma y espacio

- Radio de esquina: **2 px** en nodos, controles y etiquetas; **4 px** en botones.
- Bordes: **1 px**. La única excepción es el grupo abierto, cuyo borde va en tinta (`--vc-text`, 1 px).
- Retícula del lienzo: **solo líneas mayores cada 120 px**, de 1 px en `--vc-border` con opacidad 0,14. Se quitó la retícula menor de 24 px porque competía con las líneas discontinuas y de puntos, que son justo la señal de certeza.
- Nodo de tipo: 48 px de alto; ancho según la etiqueta, mínimo 200 px. Relleno izquierdo de 12 px. Línea 1 a 6 px del borde superior; línea 2 a 28 px.
- Tarjeta de grupo cerrado: 140 × 64 px, con relleno `surface` y borde `border`.
- Barra superior: fila de 52 px y fila de filtros de 36 px. El banner de rama mide 40 px y solo aparece cuando hace falta.
- Inspector: 336 px de ancho, relleno de 20 px y 16 px entre secciones, con una regla de 1 px (`border` al 50 %) entre ellas.
- Objetivos de clic: **mínimo 20 × 20 px**; la casilla mide 16 px, pero su fila completa de 24 px es clicable (HIG `accessibility.md › Mobility`: escritorio, mínimo 20 × 20 pt). Las etiquetas clicables sobre flechas, como el «?» de una ambigua, miden al menos 20 × 20 px.

## 5. Flechas

Las propiedades usan los nombres de Cytoscape.

| Estado | `line-style` | Ancho | Patrón | Color | Etiqueta |
|---|---|---|---|---|---|
| Confirmada | `solid` | 1,25 px | — | `--vc-edge` | — |
| Probable | `dashed` | 1,25 px | `line-dash-pattern: [6, 4]` | `--vc-edge` | — |
| Ambigua | `dotted`, o `dashed` con `[0.1, 4]` y `line-cap: round` | 2 px | puntos cada 4 px | `--vc-edge` | `?`, clicable: abre los candidatos |
| Violación | según su confianza (sólida si está confirmada) | 2 px | — | `--vc-red` | `✕ vista → Data (rompe capas)`, con fondo `red-bg`, borde y texto `red` |
| En un ciclo | según su confianza | igual que su estado | — | `--vc-edge` | `↻ ciclo` |
| Esperando confirmación (`awaiting`) | la de su estado rápido (probable o ambigua) | igual | igual | `--vc-edge` | `⧖ esperando confirmación` (glifo en `stale`) |

- Punta: `target-arrow-shape: triangle`, `arrow-scale: 1`, del mismo color que la línea.
- Etiquetas: `text-background-color: var(--vc-surface)`, `text-background-opacity: 1`, `text-background-padding: 3px`, `text-border-width: 1`, `text-border-color: var(--vc-border)` (en las violaciones, `red`), `text-background-shape: roundrectangle`, 11 px Medium.
- Si una etiqueta no cabe junto a su flecha, va unida a ella con una guía de 1 px en `muted`.
- Una arista agregada lleva el estilo de su peor confianza (ambigua < probable < confirmada), como dice el plan. Su etiqueta suma el número de aristas: `×3`.

## 6. Nodos

**Anatomía:**
- Línea 1: glifo de salud a 1,2× en su color, un espacio y el nombre en Plex Mono 13 Medium.
- Línea 2: `tipo · estado de salud` en 11 px `muted`, más lo que aplique: `· ↻ en ciclo`, `· modificado` o `· agregado`.

**Salud** (glifo + color + palabra; nunca solo color):

| Estado | Glifo | Color | Palabra |
|---|---|---|---|
| `ok` | ● | `--vc-ok` | sano |
| `attention` | ▲ | `--vc-att` | atención |
| `risk` | ✕ | `--vc-risk` | riesgo |
| `no-data` | ◌ | `--vc-nodata` | sin datos |
| `stale` | ⧖ | `--vc-stale` | desactualizado |

**Cambios de la sesión.** Todos usan naranja, que en toda la interfaz significa «cambió en la sesión»:
- **Agregado:** borde `--vc-orange` de 1,5 px, `+` antes del nombre (SemiBold, naranja) y `· agregado` en naranja. No late.
- **Modificado:** borde `--vc-orange` de 2 px, más un halo (`underlay` en Cytoscape) de 5 px de separación y 3 px de grosor en naranja, y `· modificado` en naranja.
- **Eliminado (fantasma):** sin relleno, con borde discontinuo `[4, 3]` de 1,25 px en `--vc-ghost` y el texto `− eliminado · <Nombre>` en `muted`. La segunda línea dice `fantasma hasta reiniciar la línea base`. Usa el signo menos (−), espejo de `+`; no usa ✕, porque ✕ ya significa riesgo y violación.

**Violaciones sobre el nodo:** insignia `✕ 3 violaciones` (fondo `red-bg`, borde y texto `red`, 11 px Medium) anclada a la esquina superior derecha. Queda 8 px por encima del borde para no tapar el nombre.

**Selección y foco:**
- **Seleccionado:** anillo de 2 px en `--vc-accent`, separado 4 px del nodo (`outline-*` en Cytoscape si la versión instalada lo soporta; si no, `underlay-*`). Si además está modificado, el halo naranja va por fuera, a 9 px.
- **Foco de teclado en el lienzo:** mover el foco con el teclado selecciona (como en una lista).
- **Foco de teclado en los demás controles:** `outline: 2px solid var(--vc-accent); outline-offset: 2px`, solo con `:focus-visible`.

**Grupos y capas:**
- Grupo cerrado: nombre en 13 SemiBold, `N tipos` en 11 `muted` y el resumen de salud con glifos (`● 16  ▲ 2`).
- Grupo abierto: relleno `surface-2` y borde de tinta; rótulo `CHECKOUT` y `GRUPO · 13 TIPOS · CAPAS ADIVINADAS` en rotulación.
- Capa: franja con relleno `--vc-lane-*` y rótulo `PRESENTATION · ADIVINADA`. Mientras una capa no esté confirmada, su rótulo dice `ADIVINADA`.

## 7. Movimiento

- **Pulso de «modificado»:** el halo alterna la opacidad entre 0,45 y 0,12 cada 800 ms (una clase que se alterna, como dice el plan), con una transición de 300 ms.
  - **Late 3 veces (unos 5 s) después de cada cambio y luego queda fijo en 0,45.** Si el archivo vuelve a cambiar, el pulso empieza de nuevo.
  - Por qué: con un agente editando, decenas de nodos latiendo sin parar distraen y cansan (HIG `accessibility.md › Vision`: «reducing automatic and repetitive animations»; `motion.md`: «Add motion purposefully»).
  - El plan no tenía este límite. **Rubén lo aprobó el 2026-12-11**, así que la Tarea 12 lo implementa.
- **`prefers-reduced-motion: reduce`:** sin pulso; el halo queda fijo en 0,45 desde el primer momento. La palabra «modificado» siempre está visible, así que el movimiento nunca es el único portador del significado.
- No hay otras animaciones automáticas. El zoom y el desplazamiento siguen directamente la mano del usuario.

## 8. Barra superior (Tarea 13)

**Fila 1 (52 px), de izquierda a derecha:**
1. Marca `VIBECHECKER` en Plex Mono Medium 12 con espaciado 0,14em.
2. Control `Estructura | Flujo` (role `tablist`).
   - El segmento activo va con relleno `accent` y texto `on-accent`.
   - `Flujo` va deshabilitado, en `muted`, con el texto `Flujo · etapa 3` y la descripción emergente «Flujo llega en la etapa 3».
3. Ruta: `MiApp  ›  Checkout  ›  CheckoutViewModel`. Los tramos van en `muted` y el último en `text` SemiBold; cada tramo es un botón.
4. Espacio flexible.
5. Buscador de 280 × 32 px con el texto de ejemplo `Buscar tipo, función, archivo…` y la tecla `/` a la derecha.
6. `94 % confirmado`, con el número en SemiBold y una barra de 64 × 6 px en `accent` sobre una pista `border` al 35 %.
7. `● En vivo: 3 cambios en la sesión`, con ● en `ok`.

**Fila 2 (36 px):**
- `Mostrar también`, en mayúscula inicial y `muted`, seguido de las casillas `pruebas`, `debug` y `otros targets`.
- El aviso de capa exacta, con fondo `surface-2` y borde `border` al 70 %:
  - con archivos viejos: `⧖ 2 archivos esperando confirmación (recompila en Xcode)`;
  - sin capa exacta: `◌ ` + `exact.reason`. Ejemplo de redacción para el motivo: `Sin índice de Xcode: compila el proyecto una vez para confirmar flechas`. Un aviso dice qué pasó y cómo arreglarlo (HIG `writing.md`: «Write clear error messages»).
- Espacio flexible.
- Botón secundario `Reiniciar línea base`.

**Banner de cambio de rama (40 px):**
- Relleno `surface-2` y borde izquierdo de 4 px en `accent`.
- Texto: `La rama cambió de etapa-1 a main. Los cambios resaltados se comparan con la foto de etapa-1.`
- Botones: `Reiniciar línea base` (principal) y `Mantener comparación` (secundario).
  - El plan dice `Mantener`. **Rubén aprobó el 2026-12-11 el texto completo**, porque un botón dice lo que hace (HIG `writing.md › Be action oriented`). La Tarea 13 usa `Mantener comparación`.

## 9. Inspector (Tarea 13)

**Cajetín** (bloque de identidad), con borde de tinta de 1 px y relleno de 12 px:
- Línea 1, en rotulación: `CLASS · PRESENTATION (ADIVINADA)`.
- Título en 19 SemiBold: `CheckoutViewModel`.
- Subtítulo en 13 `muted`: `Checkout · sin cambios en la sesión`. Si el nodo cambió, la parte del cambio va en naranja: `modificado hace 2 min`.

**Secciones** (encabezado en 13 SemiBold con mayúscula inicial y filas en 13 Regular):
- **Salud:** filas en el formato del plan, `${glifo} ${nombre} ${valor} · ${textoEstado}`. El glifo va en su color, el nombre y el valor en `text`, y `· estado` en `muted`. Ejemplo: `◌ Cobertura — · sin datos`.
- **Violaciones (N):** `✕ usa PaymentGateway · Data`, con ✕ en `red`. Si no hay ninguna: `Ninguna` en `muted`.
- **Conexiones:**
  - primera fila: `Usado por 2 · usa 7`;
  - debajo, una fila por confianza con una muestra de línea de 28 px: `4 confirmadas`, `2 probables` y `1 ambigua ?`.
- **Funciones:** una fila por función en Plex Mono, sin enlace en la etapa 1.

**Al pie:**
- Botón principal `Abrir en Xcode (línea 18)`, o `Abrir en el editor (línea N)` para otros editores. El texto no lleva flecha.
- Pista en 11 `muted`: `Tab recorre · / busca · Esc deselecciona`.

**Para un grupo:** el selector `Esta carpeta es la capa…` va debajo del cajetín, como un menú nativo `<select>`.

## 10. Accesibilidad (resumen verificable)

- Contraste: todas las parejas de la §2 cumplen AA en claro y en oscuro; los números son los de esa tabla. Hay además una variante de contraste aumentado.
- Ningún estado depende solo del color:
  - flechas: forma de línea + etiqueta;
  - salud: glifo + palabra;
  - cambios: `+`, `−`, halo + palabra.
- Tamaños: mínimo de 11 px y texto base de 13 px.
- Objetivos de clic de al menos 20 × 20 px.
- Teclado:
  - orden de tabulación: barra (de izquierda a derecha) → fila 2 → banner → lienzo → inspector;
  - `/` enfoca el buscador y `Esc` deselecciona;
  - el foco siempre se ve (`:focus-visible`).
- Movimiento opcional: el pulso es limitado y se apaga con `prefers-reduced-motion`.
- El tema sigue al sistema; no hay un selector propio.

## 11. Cambios aplicados tras la revisión

Revisión de A hecha con los skills `frontend-design` y `apple-design`. Las páginas de HIG se citan por archivo y sección.

| Hallazgo | Severidad | Cambio |
|---|---|---|
| La etiqueta `?` de la flecha ambigua medía unos 18 px; el mínimo en escritorio es 20 × 20 (`accessibility.md › Mobility`). Las casillas medían 14 px. | Crítico (arreglo pequeño) | Etiquetas clicables de al menos 20 × 20 px; casilla de 16 px con fila clicable de 24 px. |
| ✕ significaba riesgo, violación **y** eliminado; el verde significaba sano **y** agregado (`color.md`: «Avoid using the same color to mean different things»). | Alta | Eliminado usa `−`; agregado usa naranja (cambio de la sesión). El verde queda solo para «sano». |
| La retícula de 24 px competía con las líneas discontinuas y de puntos, que comunican la certeza. | Alta | Solo la retícula mayor de 120 px, al 14 %; desaparece con contraste aumentado. |
| El pulso de «modificado» era indefinido y repetitivo (`accessibility.md › Vision`, `motion.md`). | Alta | 3 latidos después de cada cambio y luego fijo. |
| Rótulos en mayúsculas espaciadas por toda la interfaz: un rasgo de plantilla según `frontend-design`. | Media | Mayúsculas solo en la rotulación del dibujo; la interfaz va en mayúscula inicial. |
| Texto secundario a 10,5 px y base a 12,5 px, por debajo del 13 por defecto en escritorio (`accessibility.md › Text display`). | Media | 11 px y 13 px. |
| Faltaba un estado de foco de teclado distinto de la selección (`focus-and-selection.md`). | Media | `outline` de 2 px en `accent` con `:focus-visible`; en el lienzo, el foco selecciona. |
| Sin variante de contraste aumentado (`accessibility.md › Vision`). | Media | §2, «Contraste aumentado». |
| Textos poco claros: «Capa exacta: …», «Mantener», «→ Flujo (etapa 3)» repetido y la flecha añadida a «Abrir en Xcode ↗». | Baja | Textos nuevos en §8 y §9. |
| Las fuentes podían cargarse de internet. | Baja | Fuentes empaquetadas (§3). |

Se conserva lo que funciona:
- el lenguaje de líneas como el de un plano;
- el cajetín como identidad del inspector;
- las franjas de capa con tinte suave;
- la paleta de cianotipo en oscuro, que se distingue del negro genérico de las herramientas de desarrollo.

`apple-design` se aplicó solo en sus fundamentos (accesibilidad, color, tipografía, movimiento, foco y redacción). Sus convenciones de plataforma (barra de menús, ventanas, Liquid Glass) no aplican a una web local en el navegador.

## 12. Ronda de UX 1: Observaciones + Corte (2026-12-14)

Rubén probó el mapa en su app. Encontró una violación real Domain → Data, pero no la entendió desde el mapa. La auditoría está en `docs/design/ronda-ux-1-auditoria.md`.

**Elegido por Rubén:** la opción 3, «Observaciones», como entrada, con el comportamiento de la opción 1, «Corte», en el mapa completo. En Figma, página «Ronda UX 1 — Violaciones y ruido»:
- `19:306`: Observaciones, con una observación elegida;
- `19:3`: Corte, el mapa completo con un tipo seleccionado.

La opción 2, «Trazado» (`19:150`), queda solo como referencia.

**Idea:** lo primero que se ve es qué hay que revisar, dicho con una frase. El mapa sirve para ubicar esa frase, no para descifrarla.

### 12.1 Distribución

Tres columnas a 1440 px:

| Columna | Ancho | Contenido |
|---|---|---|
| Panel de Observaciones | 320 px, borde derecho de 1 px en `border` | lista de lo que hay que revisar |
| Lienzo | el resto | vista aislada o mapa completo |
| Inspector | 336 px | igual que en la §9, con el contenido de la §12.4 cuando se elige una observación |

Por debajo de 1200 px de ancho, el panel se pliega a una barra de 44 px con `✕ 3` y se abre como superposición.

### 12.2 Panel de Observaciones

- **Cabecera:** `Para revisar (N)` en 15 SemiBold y, debajo, `<Nivel> · ordenadas por gravedad` en 11 `muted`.
- **Orden:**
  1. violaciones de capa;
  2. violaciones de llamadas sin resolver;
  3. ciclos.

  Dentro de cada tipo, primero las que tienen más referencias y después por nombre de archivo.
- **Alcance:** todo el proyecto que pasa los filtros de origen, no solo el nivel abierto. La cabecera dice qué nivel está abierto.
- **Cada observación** es un elemento de una lista (`role="listbox"`, elementos `role="option"`), con relleno 10/16:
  - **Línea 1** (13): glifo + `Origen` + verbo + `Destino`. Los nombres van en Plex Mono Medium.
    - El verbo sale de `VERB` (`usa`, `llama a`, `crea`, `implementa`, `hereda de`).
    - Si el origen es una propiedad o una función, se escribe `Tipo.miembro`, por ejemplo `CheckoutViewModel.backdoor`.
    - Glifos: ✕ en `red` para violaciones y ↻ en `text` para ciclos.
  - **Línea 2** (11):
    - violación: `Rompe capas: <Capa origen> usa <Capa destino> · ` en `red`, y `Archivo.swift:línea` en Plex Mono `accent` (botón que abre el editor);
    - violación con varias referencias: `· N referencias`, en lugar del archivo;
    - ciclo: `Ciclo · Archivo.swift:línea` de la primera arista.
  - **Línea 3** (11): una muestra de línea de 20 px con el estilo de la flecha, y la palabra de certeza (`confirmada`, `probable` o `ambigua`) en `muted`.
- **Observación elegida:** relleno `surface-2` y borde izquierdo de 3 px en `accent`.
- **Teclado:** ↑ y ↓ mueven, Intro elige y Esc vuelve al mapa completo.
- **Sección `Cambios en la sesión (N)`** debajo de la lista, con encabezado 13 SemiBold:
  - una fila por nodo agregado, modificado o eliminado, con el glifo y el color de la §6, por ejemplo `+ ExpressBanner agregado` y debajo `Presentation · hace 2 min`;
  - el botón secundario `Reiniciar línea base` se mueve aquí, al encabezado de la sección (sale de la barra).
- **Pie** (11 `muted`), solo si falta la capa exacta: `◌ VibeChecker detectó las N. Sus flechas son probables porque falta el índice de Xcode, que solo confirma a qué tipo apunta cada nombre.`
- **Sin observaciones:** `Nada que revisar` en 13 y, debajo en 11 `muted`, `Ninguna dependencia rompe capas y no hay ciclos.`

### 12.3 Vista aislada (al elegir una observación)

- **Rotulación** arriba a la izquierda: `VISTA AISLADA · OBSERVACIÓN 1 DE 3`.
- **Botón secundario** `Ver mapa completo` arriba a la derecha. Hace lo mismo que Esc.
- **Contenido:**
  - Las franjas de las dos capas implicadas, una junto a otra: la de origen a la izquierda.
  - El nodo de origen, seleccionado, y el de destino, con borde `red` de 1,5 px. Los dos alineados en la misma fila, y debajo de cada uno `origen` o `destino` en 11 `muted`.
  - Contexto: hasta 2 vecinos directos por lado (los que más aristas comparten), con opacidad 0,35 y sus flechas también a 0,35.
- **La flecha de la observación** usa el estilo de su confianza (§5) en rojo. Su etiqueta va **anclada al origen**, a 12 px del borde del nodo:
  - con una referencia: `usa · línea 29`;
  - con varias: `usa · N refs`.

  La etiqueta tiene fondo `red-bg`, borde `red` y 11 Medium.
- **Caja «Regla»** al pie del lienzo: borde de tinta de 1 px, rotulación `REGLA` y, en 13:
  - con capas adivinadas: `Domain no puede depender de Data. Capas adivinadas por carpeta: Sources/Domain y Sources/Data.`;
  - con capas declaradas: `… Capas definidas en .vibechecker.json.`
- **Ciclo:** los nodos del ciclo en una fila, con sus flechas ↻ y la etiqueta `↻ ciclo` en cada una. La caja dice `Estos tipos se usan entre sí; ninguno se puede probar ni cambiar por separado.`
- **Al entrar**, la vista se reencuadra en el contenido con 48 px de margen: 250 ms con animación, o al instante si hay `prefers-reduced-motion`.

### 12.4 Inspector de una observación

- **Cajetín:**
  - rotulación `OBSERVACIÓN 1 · ROMPE CAPAS` (o `· CICLO`);
  - título `Domain usa Data` (o `Cache ↻ Store`);
  - subtítulo en 13 `muted`: `Regla de capas de VibeChecker · flecha probable`.
- **Qué:** la frase completa en 13, con los nombres en Plex Mono: `PlaceOrderUseCase usa OrderRepositorying, que está declarado en Data.`
- **Dónde:**
  - el nombre del archivo en Plex Mono 11 `muted`;
  - un extracto de 3 líneas (`línea − 1` a `línea + 1`) en Plex Mono 11, con relleno `surface-2`, borde `border` al 60 % y el número de línea en `muted`;
  - la línea culpable con fondo `red-bg` y texto `red`.

  Con varias referencias: un extracto por referencia, hasta 3, y después `y N más` con un enlace a cada `Archivo.swift:línea`.
- **Certeza:** muestra de línea de 28 px + la palabra en 13 Medium + explicación en 11 `muted`:
  - `confirmada`: `Confirmada con el índice de Xcode.`
  - `probable`: `Se resolvió por nombre: coincide con un solo tipo del proyecto. El índice que Xcode genera al compilar confirmaría la referencia. La regla de capas siempre la revisa VibeChecker.`
  - `ambigua`: `El nombre coincide con N tipos: A, B y C. El índice de Xcode diría cuál es.`

  **Nunca se dice que Xcode revisa las capas.** Xcode solo aporta el índice, que confirma a qué tipo apunta un nombre.
- **Al pie:** botón principal `Abrir en Xcode (línea 29)` y botón secundario `Siguiente observación`.

### 12.5 Mapa completo: enfoque al seleccionar («Corte»)

- **Al seleccionar un tipo, un grupo o una flecha,** todo lo que no está a un salto de la selección baja a opacidad **0,28**: nodos, flechas y etiquetas. Lo relacionado se queda a tinta completa.
- **Chip** abajo a la izquierda del lienzo: `Enfocado en <Nombre> · Esc muestra todo`, con fondo `surface`, borde `border` y 11 px.
- **Nota de violación anclada al origen:** si la selección toca una flecha que rompe capas, su nota cuelga del nodo de origen.
  - Caja de 300 px: relleno `surface`, borde `red` de 1 px, barra izquierda `red` de 3 px y relleno 10/12/10/14.
  - Contenido:
    1. `✕ Rompe capas: Domain usa Data`, en 13 SemiBold `red`;
    2. la frase de la §12.4, en 13;
    3. `Archivo.swift:29` en Plex Mono `accent` + `· probable` en `muted`;
    4. la explicación de certeza corta, en 11 `muted`: `Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada.`
  - Guía de 1 px en `red` desde la caja hasta un punto de 7 px sobre la flecha, a 16 px del origen.
  - Una sola nota a la vez. Si la selección tiene más violaciones, la caja termina con `+N más en el inspector`.
  - Si la nota taparía otro nodo, se coloca en el lado libre más cercano: abajo, arriba, izquierda o derecha.
- **Sin selección,** no hay atenuación ni notas. Las flechas que rompen capas llevan la etiqueta corta anclada al origen (§12.6).

### 12.6 Cambios comunes (sustituyen partes de las §5, §8 y §9)

- **Etiqueta de violación en el lienzo:** `✕ usa · línea 29`, o `✕ 3 refs` en una flecha agregada. Va anclada al origen (`source-label` con `source-text-offset: 24` en Cytoscape), **no** a mitad de la flecha.
  - Se elimina el texto `✕ Presentation → Data (rompe capas)`: las capas ya las dicen las franjas y la explicación está en la nota.
- **`×N` pasa a `N refs`** en el lienzo y a `N referencias` en el inspector. Una flecha ambigua agregada dice `? · 3 refs`.
- **«Adivinada» una sola vez por pantalla:**
  - aparece en la rotulación del lienzo, arriba a la izquierda: `MIAPP › CHECKOUT · CAPAS ADIVINADAS POR CARPETA`, solo si alguna capa visible es adivinada;
  - las franjas dicen solo el nombre de la capa;
  - el cajetín dice `STRUCT · DOMAIN`, sin `(ADIVINADA)`;
  - el selector `Esta carpeta es la capa…` conserva su pista, porque ahí se corrige.
- **Al abrir o cerrar un grupo,** la vista se reencuadra en él con 48 px de margen. Así el contenido nunca queda fuera de pantalla ni bajo el inspector.
- **Barra superior en una sola fila de 52 px.** Desaparece la fila 2 de la §8. De izquierda a derecha:
  1. marca;
  2. `Estructura | Flujo`;
  3. ruta;
  4. espacio flexible;
  5. buscador de 220 px;
  6. **certeza**: una cápsula con fondo `surface-2` y borde `border` al 70 %, con `0 % confirmado · ◌ sin índice de Xcode`, o `94 % confirmado · ⧖ 2 archivos esperando índice`; con todo confirmado, solo `100 % confirmado`;
  7. botón secundario `Filtros`, que abre un panel con las casillas `pruebas`, `debug` y `otros targets` (con filtros activos dice `Filtros · 2`);
  8. `● En vivo`.

  El banner de cambio de rama se queda igual (§8).
- **Salud** en el inspector: las métricas sin datos se agrupan en una sola línea, `◌ Cobertura, CRAP y mutación · sin datos`. Las medidas siguen una por línea.
- **Accesibilidad:**
  - el panel es un `listbox` con nombre `Observaciones para revisar`;
  - la nota anclada se lee en la región `aria-live` del lienzo cuando aparece;
  - el enfoque y la vista aislada no cambian ningún color de la §2, solo la opacidad; el texto atenuado no necesita contraste AA porque está fuera del contenido activo y su información sigue en la lista;
  - el orden de tabulación es barra → panel → lienzo → inspector.
