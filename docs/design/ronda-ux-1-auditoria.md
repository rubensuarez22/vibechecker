# Ronda de UX 1 · Auditoría del mapa real

Fecha: 2026-12-14.

**Qué se revisó:** la interfaz compilada desde la rama `etapa-1`, con una copia de `fixtures/swift/Basic` sin índice de Xcode, a 1440 × 900 en tema oscuro.

**Con qué:** los skills `apple-design` (solo fundamentos: no es una app nativa) y `frontend-design`.

**Por qué:** Rubén encontró una violación real Domain → Data, pero no la entendió desde el mapa y tuvo que confirmarla fuera de la herramienta.

**Opciones en Figma:** archivo «VibeChecker · Propuestas visuales», página «Ronda UX 1 — Violaciones y ruido»: Corte `19:3`, Trazado `19:150` y Observaciones `19:306`.

## Lo que se vio

Con `Basic › Presentation` y `Basic › Data` abiertos:

1. La etiqueta de la violación dice `✕ Presentation → Data (rompe capas) · ? · ×3`. Nombra dos capas, pero no:
   - el símbolo culpable (`OrderRepository`);
   - la propiedad que lo usa (`backdoor`);
   - el archivo.

   Ese dato existe, pero solo aparece en el inspector del grupo (`crea OrderRepository · Data`) o al seleccionar la flecha (`backdoor crea OrderRepository · probable (línea 3)`). Ni ahí se ve el nombre del archivo.
2. Las etiquetas se colocan a mitad de la flecha. Dos violaciones de la misma pareja de grupos quedan una encima de otra, en medio del lienzo y lejos de su origen y de su destino.
3. Las flechas de Data → Domain pasan por encima de `Store` y entre los dos rótulos «↻ ciclo».
4. `×3` y `×2` no dicen que son referencias agrupadas. `?` junto a `×3` en la misma etiqueta suma dos signos sin explicación.
5. Sin índice, todas las flechas son probables, también la de la violación, y nada en pantalla explica qué significa eso. Lo detecta VibeChecker; Xcode no revisa las capas. «Probable» solo dice que la referencia se resolvió por nombre, con un solo candidato. El índice de Xcode confirmaría a qué tipo apunta, no si la regla se rompe.
6. «Adivinada» aparece cuatro veces en la misma pantalla:
   - en el rótulo del grupo raíz («capas adivinadas»);
   - en cada rótulo de capa («capa Data · adivinada»);
   - en el cajetín;
   - en el selector de capa.
7. Al abrir un subgrupo, la vista no se reencuadra: el contenido queda fuera de pantalla o cortado por el inspector, y hay que arrastrar el lienzo.
8. Seleccionar una flecha o un tipo no cambia nada en el lienzo: lo que no tiene relación con la selección sigue con el mismo peso.
9. La barra ocupa dos filas, y la segunda solo tiene tres casillas y un aviso.
10. El inspector repite tres líneas «sin datos» (Cobertura, CRAP, Mutación) en cada nodo.

## Hallazgos

| # | Hallazgo | Severidad | Pauta |
|---|---|---|---|
| 1 | La violación no dice qué la causa ni dónde. Lo más importante del caso no está en el lienzo. | Alta | `writing.md › Consider each screen's purpose`: «put the most important information first». `charting-data.md`: «Aid comprehension by adding descriptive text… highlight actionable takeaways». |
| 2 | Las etiquetas quedan lejos del dato que describen y las flechas cruzan otros nodos. | Alta | `layout.md › Visual hierarchy`: «Group related items». `feedback.md`: estado «near the items it describes». |
| 3 | Todo tiene el mismo peso: sin selección, sin enfoque ni atenuación, las 12 flechas compiten por la vista. | Alta | `charts.md`: «you want the data itself to be most prominent». `design-principles.md › Establish hierarchy`. `frontend-design`: «Spend your boldness in one place». |
| 4 | Una violación probable no aclara que la regla es de VibeChecker y que lo dudoso es solo la flecha (resuelta por nombre). Puede leerse como «quizá no sea violación» o como «Xcode lo revisa». | Media | `writing.md`: los mensajes dicen qué pasó y cómo arreglarlo. Principio del diseño §5.2: la certeza se declara. |
| 5 | Signos sin palabra: `×3`, `?` y `? · ×3` juntos. | Media | `writing.md`; `accessibility.md`: nada se transmite solo con un signo. |
| 6 | «Adivinada» repetida en cada nivel es ruido. Dicha una vez por pantalla informa igual. | Media | `frontend-design`: «Adding unnecessary typographic labels above content». `layout.md`: «progressive disclosure». |
| 7 | Al abrir un grupo, el contenido sale del encuadre. | Media | `design-principles.md › Establish hierarchy`: «understand where they are». |
| 8 | Barra en dos filas y tres líneas «sin datos» en cada inspector. | Baja | `layout.md`: «too much content and too many choices makes it harder to find information quickly». |

## Común a las tres opciones

Estos cambios no dependen del concepto que se elija:

- **La violación como frase:** «`Origen` usa `Símbolo`, declarado en `Capa` · `Archivo.swift:línea`». Todos los datos ya existen en el modelo:
  - `GraphEdge.from` y `GraphEdge.to`;
  - `GraphEdge.evidence.file` y `.line`;
  - la `layer` del nodo destino.
- **Una violación probable explica su certeza sin atribuírsela a Xcode:** «Regla de VibeChecker. La flecha es probable porque el nombre solo coincide con este tipo; con el índice de Xcode quedaría confirmada».
- **`×3` pasa a «3 refs»** en el lienzo y a «3 referencias» en el inspector.
- **«Adivinada» va una sola vez por pantalla:** en la rotulación del lienzo, «capas adivinadas por carpeta». Los rótulos de capa ya no la repiten.
- **Al abrir un grupo, la vista se reencuadra en él.**
- **Barra superior en una fila:**
  - las casillas de origen pasan a un botón «Filtros»;
  - el aviso de índice va junto al % confirmado.
- **Salud agrupa lo que no tiene dato:** «◌ Cobertura, CRAP y mutación · sin datos».
