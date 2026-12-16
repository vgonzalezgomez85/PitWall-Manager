# Historial de versiones — PitWall

La versión vive en `package.json` y se muestra en el pie de la app (enlaza a `/changelog`).

**Criterio de numeración (vMAYOR.MENOR.PARCHE):**
- **v1.0.X** — correcciones y ajustes pequeños (fixes, retoques visuales, textos).
- **v1.X.0** — funcionalidades nuevas (una feature completa).
- **vX.0.0** — cambios muy grandes (rediseños, rupturas de compatibilidad).

Cada cambio que se mergea debe subir la versión y añadir aquí su entrada, en la
sección que toque: **Añadido** (nuevo), **Mejorado** (existente a mejor),
**Corregido** (bugs).

---

## [1.80.1] — 2026-12-16

### Corregido
- Con BART, la corriente de la pista se corta al acabar el tiempo, como al pulsar STOP: en el entreno libre, el entreno de competición y la manga. En la manga, cada cruce aplazaba el fin y la carrera no se cerraba mientras rodaran coches.

## [1.80.0] — 2026-12-16

### Añadido
- **Recuperar las vueltas de una manga cancelada**: el STOP (de la caja o de la pantalla), «Repetir manga», Diagnóstico y Race Link ya no borran las vueltas: se guardan aparte con el estado de la manga, el reloj de cada circuito y los turnos de piloto. Mientras la manga no se vuelva a correr, el directo ofrece recuperarlas:
  - **Parada a mitad (STOP)**: «Recuperar vueltas y seguir». La manga vuelve **en pausa con el tiempo que le quedaba** (el rato parado cuenta como pausa). Se sigue con *Reanudar* (simulación, BART), con *Reanudar* que manda a la caja un GO por los minutos que quedan, redondeados hacia arriba (TicTac, Arduino, Phidget), o con el **GO de la caja** (DS). PitWall no puede cortar la corriente de un DS, así que la franja dice a qué tiempo programar la caja (lo que queda, a 10 s, sin guardarlo en memoria: así vale solo para esa carrera). Si el GO llega con ese tiempo (±30 s), la manga acaba con el fin de la caja, que corta la pista. Si llega con otro (p. ej. el general), aviso rojo: PitWall cierra a su hora, avisa «pulsa STOP en la caja» hasta que la paren e ignora lo que la caja siga contando. Queda en Sucesos el tiempo con el que arrancó la caja. En esa manga no se cuadra con el contador de vueltas de la caja (volvió a empezar desde cero y repondría vueltas falsas). La 1ª vuelta tras el GO va desde el cruce anterior, sin la parada, y no cuenta como vuelta rápida.
  - **Repetir una manga terminada**: «Recuperar vueltas» la deja terminada como estaba.
- **Copia de la BD al acabar cada tanda y al completar la carrera** en `<datos>/_backups-carrera/` (las 6 últimas), aparte de las del arranque. Se hace pasada la vuelta de bandera y solo sin manga en pista.
- **Las correcciones de vueltas quedan en Sucesos** (borrar, editar tiempo con el antes y el después, añadir a mano, fantasma, recuperar, pasar a otro carril), igual que las vueltas guardadas aparte y las recuperadas.

### Mejorado
- **Ninguna vuelta se pierde con un corte de luz**: la BD pasa a `synchronous = FULL`. Con `NORMAL`, en WAL, un corte de luz o un cuelgue del sistema podía llevarse las vueltas escritas desde el último checkpoint.

### Corregido
- «Repetir manga» con otra manga en marcha daba un error 500 en vez del aviso.
- El corrector de vueltas solo toca vueltas de la manga que se está corrigiendo.
- Con un DS, un STOP durante la cuenta atrás del semáforo ya no deja que la manga arranque sola 5 s después.

## [1.79.0] — 2026-12-14

### Añadido
- **Gap al líder con o sin descansos** (gráfica y rejilla, en Resultados y en las estadísticas en vivo): selector «Descansos». *Con descansos* es lo de siempre, el gap al cierre de cada manga, donde el equipo que descansa se hunde hasta que descansan los demás. *Sin descansos* compara a igualdad de mangas corridas: el punto (o columna) k es cada equipo tras su k-ésima manga corrida frente al mejor tras la suya; al pasar el ratón sale la manga real. Una manga con carril asignado y sin vueltas (avería) cuenta como corrida. Si todos corren las mismas mangas, el último punto es el gap final real. Cada una recuerda su elección.

### Mejorado
- **Gráfico de ritmo de los entrenos**: la escala sale solo de las vueltas normales del carril (mediana + 3σ robusta, como mucho mediana × 1,15). Antes llegaba a mediana × 1,6 y una salida de pista dejaba varios segundos de eje para vueltas que se mueven en décimas: la línea quedaba plana. Ahora esas vueltas caen al fondo con una marca ▼ (el tiempo real sigue en la ayuda al pasar el ratón) y la línea de media es la de las vueltas normales.

## [1.78.0] — 2026-12-14

### Mejorado
- **Excel de resultados, más legible y aprovechable**:
  - Tiempos, medias, consistencia y recuentos van como **números con formato** (se pueden ordenar, filtrar y sumar) y con el mismo aspecto en todas las hojas: 3 decimales y el separador decimal del Excel de quien lo abre. Antes eran texto y cada hoja los escribía distinto (`7.09`, `7,095`…). Lo que acompaña al número (`(3)`, `(P6)`, `★`, `(2)` salidas) va en el formato de la celda.
  - **Resultados**: la pista de salida pasa del nombre a su columna «1ª pista»; la media es una sola cifra (la mejor media por pista, en negrita); salidas y pit-stops dan su total en la columna de totales y el `(n)` de salidas solo sale si las hubo. El nombre queda fijo al desplazarse.
  - **Clasificación**: diferencia en vueltas con el líder y con el anterior, consistencia, puesto dentro de la categoría («Pos. cat.», sin distinguir mayúsculas) si la carrera tiene categorías, y ★ en la vuelta rápida de la carrera.
  - **Hoja de cada participante**: resumen por pista arriba (vueltas, mejor, media limpia, salidas, pit-stops) y una sola tabla de tiempos coloreada respecto a la media limpia de su columna (verde más rápida, rosa más lenta, ★ la mejor, rojo salida, naranja pit-stop), con leyenda. Desaparece la segunda tabla de deltas, que repetía toda la carrera.
  - **Autofiltro** en las hojas de tabla plana (Clasificación, Clasif. por carril, Mejor vuelta, Por carril, Pilotos).
  - **Listo para imprimir**: A4 ajustado al ancho (horizontal si la hoja es ancha), cabecera de la tabla repetida en cada página, carrera y hoja arriba, y «página X / Y» abajo.

### Corregido
- **Excel «dañado» al abrirlo con Microsoft Excel**: ExcelJS escribe al revés las propiedades de una hoja con filas agrupadas y ajuste a página (la hoja Resultados), y Excel pedía recuperar el libro. `src/utils/exceljsFixes.js` corrige el orden para todas las exportaciones. Además, el tamaño de letra del encabezado de impresión va separado del texto: con un nombre de carrera que empieza por cifra («12h…») Excel leía un tamaño de 812.

## [1.77.0] — 2026-12-14

### Añadido
- **Página de resultados para PitWall Lap**: nueva ruta `GET /api/mobile/races/:id/results/export.html`, la misma página autocontenida de «Exportar para GitHub» (gráficos y datos dentro, funciona sin PitWall), solo de carreras terminadas. La app la guarda al acabar la carrera y la enseña sin conexión. La ruta de la web (`/races/:id/results/export.html`) la cierra al móvil el control de acceso por IP. El dossier que recibe la app lleva la ruta (`exportPath`).

## [1.76.0] — 2026-12-14

### Añadido
- **Excel de resultados para PitWall Lap**: nueva ruta `GET /api/mobile/races/:id/results/xlsx`, el mismo Excel comparativa de la web, solo de carreras terminadas. La app lo descargaba de `/races/:id/results/xlsx`, que es de la web, y con el control de acceso por IP activado (lo está por defecto) el móvil recibía un 403 y decía «Excel no disponible» estando conectado. El dossier que recibe la app al acabar la carrera ya apunta a la ruta nueva.

## [1.75.1] — 2026-12-14

### Mejorado
- **Excel de resultados con pasadas o repetición de carril**: en la hoja vuelta a vuelta de cada equipo, cada pasada va en su columna («Pista 1 · 1ª», «Pista 1 · 2ª»…, como en la hoja Resultados), con una fila que dice en qué manga fue. Antes se ponían seguidas en «Pista 1» las vueltas de todas sus mangas sin indicar cuál era cada una. La media y el delta son de cada pasada. Sin repetición de carril no cambia nada.

## [1.75.0] — 2026-12-13

### Mejorado
- **Dispersión por carril: comparar con rivales, elegir carril y ver los pases por separado** (en Resultados y en las estadísticas en vivo).
  - **Comparar con**: con un equipo o piloto elegido, añade hasta 3 rivales. Cada uno sale en su color y en su franja dentro de cada carril, con su mediana, y el resto queda en gris de fondo. Debajo, una tabla con la mediana de cada uno por carril, sus vueltas y la diferencia con el primero.
  - **Carril**: todos o uno solo, para verlo más grande.
  - **Pases por separado**: si en la carrera se repite carril (una resistencia con varias vueltas de rotación), cada carril se parte en su 1.er pase, 2.º… La tabla dice en qué manga fue cada uno. Así se ve si el carril o el coche fueron a mejor o a peor a lo largo de la carrera.
  - Las medianas se calculan con todas las vueltas aunque en las carreras muy largas se pinte una muestra.

## [1.74.0] — 2026-12-13

### Añadido
- **Estadísticas en vivo: pestaña «Gap por manga»**. La gráfica y la rejilla del gap al líder que ya había en Resultados, ahora también durante la carrera. Cuentan solo las mangas terminadas y se actualizan al acabar cada una o al corregir vueltas.
- **Dispersión de las vueltas por carril**, en las estadísticas en vivo y en Resultados. Cada carril es una columna de puntos (una vuelta cada uno) con una raya en la mediana de sus vueltas limpias. Se ve de un vistazo qué carril es más rápido y más regular. Puedes resaltar un equipo o piloto frente al resto y añadir las salidas (▲) y los pit-stops (◆). En carreras muy largas se pinta una muestra de las vueltas, y la gráfica lo avisa.
- **Ayuda en las etiquetas** de las estadísticas en vivo y de Resultados. Al pasar el ratón, al tocar en el móvil o con el teclado, sale una frase que explica qué es cada dato: pestañas, tarjetas, columnas de las tablas, destacados, Estadísticas avanzadas y panel de pilotos. Las etiquetas con ayuda llevan un subrayado punteado.

### Mejorado
- **Rejilla de gap** (en directo y en Resultados): nuevo selector para ver el gap **al líder** o **al de delante**.

### Corregido
- **Estadísticas en vivo desde otro dispositivo**: «Comparativa por carril» no se actualizaba al acabar cada manga si la página se miraba desde otra IP (un móvil o una pantalla de la red), porque esa consulta no era pública. Ahora sí se actualiza.

## [1.73.0] — 2026-12-09

### Añadido
- **QR de los pilotos de una carrera**: en la ficha de una carrera por equipos, el botón **«QR de los pilotos»** abre la hoja para imprimir solo los QR de esa carrera, agrupados por equipo y con el nombre de la carrera arriba. Salen los pilotos inscritos en la carrera o, si todavía no tiene tandas, los del equipo en el catálogo. Un piloto sin ficha en el catálogo sale marcado y sin QR. Hasta ahora solo se podían sacar los QR de todo el catálogo.

## [1.72.2] — 2026-12-09

### Corregido
- **Mac: la cámara no se activaba** para escanear los QR en Control de pilotos. A la app le faltaba el permiso de cámara de macOS y el sistema la bloqueaba sin preguntar. Ahora, la primera vez, macOS pide permiso para usarla.

## [1.72.1] — 2026-12-09

### Corregido
- **Control de pilotos** daba error 500 al entrar cuando la carrera tiene **tiempo mínimo por piloto**: al pintar la marca del mínimo en la barra de cada piloto se rompía la página. Ahora se ve con normalidad.

## [1.72.0] — 2026-12-07

### Añadido
- **Nueva fuente de datos: «Phidget»**. Para clubes que cuentan vueltas con **PC Lap Counter y una placa Phidget**: se puede pasar a PitWall con la misma placa y el mismo cableado. Valen las InterfaceKit antiguas: **8/8/8** (hasta la 1018_2), **0/16/16**, **0/0/4** y **0/0/8**. PitWall las lee directamente por USB en Windows, macOS y Linux, sin instalar la librería de Phidgets (en Linux hace falta la regla `udev` del README).
- En **Ajustes → Fuente de datos → Phidget** eliges cada placa por su **nº de serie**, cuántos carriles detecta y qué hace cada entrada y salida:
  - qué entrada detecta cada carril, y si cuenta al activarse o al desactivarse (para no tener que recablear los sensores). En la 8/8/8 también sirven las **entradas analógicas**, con un umbral.
  - qué entradas son **botones de la pista**: arrancar, pausa, reanudar, arrancar/pausa/reanudar, fin de carrera y corriente ON/OFF.
  - qué salidas dan la **corriente** y encienden el **semáforo** (5 luces, GO y STOP), con la opción de invertirlas como en PC Lap Counter. La corriente puede ir en otra placa, por ejemplo una 0/0/4 de relés.
  - Si una entrada o salida está usada dos veces, Ajustes te avisa al guardar.
- La placa solo avisa de los pasos por meta, así que **PitWall lleva la carrera**, igual que con el Arduino: GO con semáforo de 3 s, pausa, reanudar y STOP, y la manga se cierra justo al acabar el tiempo. Vale para mangas, pole, entrenos y warm-up.
- **Diagnóstico → Prueba de entradas y salidas Phidget**: ves cada entrada de la placa en vivo (pasa un coche y mira cuál se enciende) y puedes encender o apagar cada salida. Sirve para montar la pista. Con una sesión en pista las salidas no se pueden tocar.
- Si la placa no se puede abrir porque PC Lap Counter (u otro programa) la tiene abierta, la prueba de entradas y salidas lo dice. PitWall sigue buscándola y se engancha sola al cerrarlo o al volver a enchufarla.
- **Bandera amarilla** con el Arduino y la Phidget, como en PC Lap Counter: **pausa la manga**, corta la corriente, enciende la luz de STOP y además la **luz amarilla** (la de «pace car»). Se da con el botón del aparato (`[BT09]` en el Arduino, el botón «Bandera amarilla» de la placa Phidget) o con el botón **Amarilla** del directo, junto a PAUSE. Se quita con el mismo botón del aparato o con **Quitar amarilla** en el directo: semáforo de 3 s y sigue la manga, como una reanudación normal. En la Phidget, la luz amarilla se asigna en Ajustes como las del semáforo.

### Corregido
- **Guardar Ajustes con BART daba error** después de guardar: el aviso de confirmación usaba el nombre y la dirección del Master sin tenerlos. Ahora dice «BART (BLE) — buscando "…"» con los nombres de los Master, o «BART (TCP host:puerto)».
- **Directo con el Arduino**: los botones GO y STOP decían «Arrancar simulación» y «Parar simulación». Ahora dicen «Arrancar manga (Arduino)» y «Parar manga (Arduino)», y con una placa Phidget, «(Phidget)».

## [1.71.1] — 2026-12-07

### Corregido
- **Al acabar la penúltima manga no salía el «→ carril 1»** de quien entraba a ese carril (p. ej. 4 carriles y 6 pilotos). El que ya había corrido todos sus carriles (FINAL) se contaba entre los que descansan y descolocaba la numeración de las tarjetas de descanso. Ahora el aviso y el «Descanso n/N» cuadran también en la última rotación.
- **Con dos pantallas del directo, la segunda se ponía en la misma vista que la primera al arrancar la manga.** La vista (filas / tarjetas) y la clasificación al lado se guardan ahora por ventana, y al pasar a la manga siguiente se conservan `?view=` y `?side=`.

## [1.71.0] — 2026-12-06

### Añadido
- **Nueva fuente de datos: «Arduino (protocolo PC Lap Counter)»**. PitWall lee cualquier aparato que funcione con PC Lap Counter en modo «Arduino»: un Arduino del club, un convertidor USB de sensores o un puente DS sin caja. Se elige en **Ajustes → Fuente de datos → Arduino**, con el puerto COM, la velocidad (9600 por defecto) y el número de carriles (1 a 8).
- El aparato solo avisa de los pasos por meta, así que **PitWall lleva la carrera**: GO con semáforo de 3 s, pausa, reanudar y STOP desde la pantalla (y desde el teclado de macros), y la manga se cierra justo al acabar el tiempo. Vale para mangas, pole, entrenos y warm-up.
- Si el aparato tiene **luces o relés**, PitWall le manda el semáforo (las 5 luces una a una y la de GO al verde), la luz de STOP y le abre y corta la corriente de la pista. Si tiene **botones**, sirven para arrancar, pausar, reanudar y parar como los de la pantalla.
- Si el aparato manda su propio tiempo de vuelta, se usa el suyo; si no, PitWall lo mide al recibir cada paso. Los mensajes del aparato se ven en **Diagnóstico → Tramas** con la etiqueta «Arduino».

## [1.70.1] — 2026-11-22

### Corregido
- **Pantalla de tandas, modo «Escribir en el carril»: la lista «Del catálogo» del carril anterior se quedaba abierta** al tocar un carril de otra tanda. Se veían dos listas a la vez y era fácil meter a un piloto en la tanda equivocada. Ahora, al tocar un carril, se cierran las listas de los demás.

## [1.70.0] — 2026-11-21

### Añadido
- **Control remoto con un teclado de macros**: puedes dar **GO**, **pausa / reanudar** y **STOP** desde un teclado de macros USB (para el ordenador es un teclado normal que manda una combinación de teclas). En **Ajustes → Preferencias → «Control remoto»** lo activas y eliges la combinación de cada acción: pulsa **Grabar**, toca la combinación en tu teclado y ya está (valen también F1 a F24). **Por defecto** devuelve la de fábrica (`Ctrl+Alt+Mayús+G`, `P` y `S`; en Mac, `⌘+⌥+⇧`). PitWall no deja guardar combinaciones repetidas ni sin tecla.
- **Funciona con PitWall detrás de otras ventanas** (app de escritorio): la orden va a la ventana que tengas delante y, si esa no tiene botón de GO, a la última que usaste. Cubre el directo de la carrera, el entreno libre y el de competición, la pole y el warm-up.
- **Solo cuando PitWall da el GO** (TicTac, BART o simulación), igual que los botones de la pantalla. Con una caja DS manda la caja y la tecla no hace nada.
- **STOP pide pulsarlo dos veces** (avisa en grande «Pulsa STOP otra vez para parar» durante 3 segundos) para que un toque accidental no corte la manga. Al segundo toque para sin preguntar nada. GO, pausa y reanudar enseñan un aviso breve para ver que la orden ha llegado.
- Si otra aplicación (o otra copia de PitWall abierta) ya usa una combinación, al guardar Ajustes te dice cuál no se ha podido registrar. En el navegador las teclas solo funcionan con la página de PitWall delante.

## [1.69.3] — 2026-11-21

### Corregido
- **Apuntar equipos (o pilotos) ya creados en la tanda**: en el modo «Escribir en el carril» el catálogo solo aparecía al teclear dos letras, y parecía que no había equipos (se notaba sobre todo al crear una resistencia). Ahora, al tocar un carril vacío, sale la lista **«Del catálogo»** con los que aún no están en ninguna tanda; se elige con un toque y entra con sus pilotos. Al escribir se filtra desde la primera letra. Con teclado: Intro en un carril vacío sigue saltando al siguiente; flecha abajo + Intro elige; Esc cierra la lista.
- **Editar una tanda se veía muy estrecho**: la tarjeta ocupaba una columna de unos 330 px y dejaba el resto vacío. Ahora las tarjetas se reparten el ancho de la página: una sola ocupa todo el ancho; dos, la mitad cada una; tres, un tercio.

## [1.69.2] — 2026-11-21

### Mejorado
- **El selector «Tamaño de letra» (A / A+) sale también en el inicio** (en sus cinco diseños, junto a «Personalizar»; y en el inicio de invitado) **y en la pantalla de contraseña**, que no tienen la barra de arriba. La elección se guarda en el navegador y vale para todas las páginas. El directo, la TV y los paneles siguen con su propio zoom.

## [1.69.1] — 2026-11-21

### Corregido
- **Editar una tanda que ya tiene mangas corridas** (modo «solo renombrar») salía **vacía, sin carriles**, por un error del JavaScript de la pantalla nueva de tandas (el botón «Ver cómo quedan las mangas» no existe en ese modo). Ahora salen **todos los participantes** con nombre, categoría y coche (y los miembros en equipos) editables, con los detalles ya abiertos. Detectado con una carrera importada en Windows.

## [1.69.0] — 2026-11-21

### Añadido
- **Todas las tandas en una sola pantalla**: al crear la carrera, **«¿Cuántas tandas tiene la carrera?»** (con − y +) y una tarjeta por tanda; un solo botón **«Crear las tandas»** las guarda todas o ninguna (una tanda vacía da error y no se crea nada). Al quitar una tanda que ya tiene pilotos, pregunta antes. En una carrera con tandas ya creadas, añadir o editar sigue siendo de una en una, en la misma pantalla.
- **Dos formas de apuntar pilotos en la tanda**, a elegir en **Ajustes → Preferencias → «Cómo se apuntan los pilotos en la tanda»**: **Escribir en el carril** (por defecto; sugiere del catálogo al escribir, **Apuntar como nuevo** y el aviso «También en tanda N (se permite)») o **Arrastrar pilotos** (lista a la izquierda, arrastras a cualquier carril de cualquier tanda; si está ocupado se intercambian; también vale tocar el piloto y luego el carril; **Rellenar al azar**, **Vaciar** y **Añadir tanda**). En equipos, **Detalles** por carril con los miembros, y categoría y coche si la carrera los tiene. Sustituye al antiguo «tocar pilotos de una tanda».

### Mejorado
- **Asistente de nueva carrera con el estilo del resto del programa**: botón **← Inicio**, barra de pasos legible que solo muestra los pasos que tocan, tarjetas de opción con punto de radio y una barra de abajo con fondo y el resumen «Así queda…» (antes flotaba sin fondo y tapaba la tarjeta del circuito). Se conserva la letra grande.
- **Sprint viene preseleccionado**.
- **Sin pantalla «Comprobar» en el caso común**: sin pole y con el circuito elegido, **«Crear carrera y apuntar participantes»** crea la carrera directamente. Con pole o con el circuito a mano sigue habiendo Comprobar.

### Corregido
- Textos del asistente: los errores de participantes de la pole piden **al menos 2** (no «igual a carriles»), los carriles por circuito son **2-8**, y el campo se llama **«Vuelta mínima de la categoría»** (se confundía con Categoría/copa).

## [1.68.0] — 2026-11-19

### Añadido
- **Warm-up antes de cada manga (carreras sprint)**: nuevo botón **🔥 Warm-up** en el directo de una manga pendiente. Abre su propia ventana con cronómetro, vueltas y mejor vuelta de cada carril, con **GO, pausa, reanudar y terminar**. Es un calentamiento: **no se guarda ninguna vuelta** y la manga sigue pendiente, así que después das el GO de la manga y empieza de cero. Con un DS-300 el tiempo lo marca la caja (y para cortarlo antes hay que pulsar también STOP en ella); con BART, TicTac o simulación lo da PitWall. PitWall recuerda los minutos que usaste para proponerlos la próxima vez. Se activa en **Ajustes → Preferencias → «Warm-up antes de cada manga (sprint)»** (apagado por defecto) y solo en sprint individual.
- **Añadir pilotos durante la pole (sprint)**: si alguien llega tarde, el botón **➕ Añadir piloto** lo pone al final de la pole (nombre y, si la carrera los usa, categoría y coche). Sirve con la pole en marcha y también con la pole ya terminada: se reabre y el piloto nuevo sale el siguiente, siempre que aún no se hayan creado las tandas. No deja repetir un nombre. Se activa en **Ajustes → Preferencias → «Añadir pilotos durante la pole (sprint)»** (apagado por defecto).

### Mejorado
- **Resultados → Por carril, ordenable y con pilotos**: pulsa el título de una columna para ordenar la tabla. **Vueltas**, **Sector** y las vueltas de cada carril van primero de más a menos (▼) y, con otro clic, al revés (▲); el **mejor tiempo** de cada carril, primero el más rápido. **#** vuelve al orden de la clasificación general, y su número sigue siendo la posición en la general. Los empates quedan en el orden de la general y quien no tiene dato («—») va siempre al final. El PDF sale como siempre. En las carreras de resistencia, cada casilla de «Vueltas por carril» muestra además el **piloto o pilotos que corrieron ese carril con su puesto** entre todos los pilotos de ese carril (más vueltas; si empatan, mejor vuelta). El nombre se recorta si no cabe y el puesto queda siempre visible; al pasar el ratón sale, por ejemplo, «3º de 29 pilotos en el carril · 212 vueltas».
- **Resultados: en qué manga se corrió cada carril**: bajo las vueltas de cada casilla de la parrilla aparece la manga (M2) o, con varias tandas, tanda y manga (T1·M2), con su detalle al pasar el ratón.
- **El GO sabe de qué es el warm-up**: con un warm-up preparado o en pista, el aviso del directo y del entreno libre lo dice («el próximo GO es del warm-up»), no se confunde con otra carrera, y los cruces de la caja no arrancan el entreno libre. Sigue habiendo una sola sesión en pista: no se puede dar GO a una manga, pole o entreno con un warm-up en marcha.

## [1.67.0] — 2026-11-06

### Mejorado
- **Crear una carrera, más fácil**: el primer paso son solo tres preguntas en frase (nombre, circuito y si hay pole). Si en Ajustes la caja ya tiene un circuito, sale puesto en una línea con «Cambiar circuito»: un paso menos. Categoría y coche, reglas de resistencia, pasadas y repetir carril van plegados en «Opciones avanzadas» (se abren solos si ya traen algo).
- **Comprobar, en frases**: el resumen antes de crear dice lo que va a pasar («Se corre en EL SOT: 6 carriles…») con un «Cambiar» en cada línea. Ya no enseña la duración de manga de relleno (99 minutos) ni el formato.
- **De la carrera a los participantes sin buscar**: sin pole, «Crear carrera y apuntar participantes» lleva directo a la primera tanda. La barra de pasos lo anuncia («La carrera · Comprobar · Apuntar participantes»).
- **Tanda de equipos con un clic**: pulsar un equipo lo pone en el primer carril libre y pulsarlo otra vez lo saca; cada equipo dice en qué carril está. Botones «Mezclar al azar» y «Vaciar». Un equipo nuevo creado desde la tanda entra solo en el primer hueco. Arrastrar sigue funcionando.
- **Varias tandas seguidas**: «Crear y apuntar otra tanda» guarda la tanda y vuelve al formulario para la siguiente; los equipos que ya corren en otra tanda llevan «Ya en tanda N». El botón principal pasa a llamarse **«Finalizar»**: guarda la tanda y lleva a la carrera, y con el formulario vacío (ya no quedan más tandas) va a la carrera sin dar error.

### Añadido
- **«Así quedan las mangas»** al crear una tanda (equipos y pilotos): tabla de mangas por carriles con los nombres, quién descansa y qué carriles no se usan. Se actualiza al momento y sale del mismo cálculo que las mangas que se guardan.
- **Botón de tamaño de letra (A / A+)** en la barra de arriba: agranda las páginas para quien ve peor. Se recuerda en ese equipo.

## [1.66.5] — 2026-11-06

### Corregido
- **La app de escritorio ya abre con PitWall atado a una red concreta**: con «Interfaz de red» elegida en Ajustes, el servidor solo escuchaba en esa IP y la ventana del programa (que abre 127.0.0.1) se quedaba en «Timeout» sin forma de volver atrás. Ahora también responde en 127.0.0.1.

## [1.66.4] — 2026-11-02

### Mejorado
- **Mejor, media y récord del entreno, más grandes en la TV**: en la vista con historial van ahora uno debajo de otro, a lo ancho de la tarjeta, y el tiempo sale casi el doble de grande; en una fila de tres no se leían a varios metros. En la vista compacta siguen en fila, pero ocupan todo su hueco.

## [1.66.3] — 2026-11-02

### Mejorado
- **Cada señal de la caja va a una sola sesión**: el GO, la pausa, el STOP, el fin y las vueltas llegan solo a la que toca (manga, pole, entreno de competición o entreno libre). Con una caja DS y un entreno de competición preparado, el GO ya no arranca además el entreno libre: arranca solo el de competición.

### Corregido
- **Solo una sesión en pista a la vez** (lo detectó Alessandro De Siro). Con BART, TicTac o simulación, dar el GO a una manga en una ventana y a la pole en otra arrancaba las dos, y el carril de la pole contaba vueltas en ambas. Ahora, mientras haya en pista una manga, un piloto de la pole o un entreno de competición, ni las otras ni el entreno libre pueden arrancar: el GO no sale y el directo, la pole o la pantalla de entreno dicen qué hay en pista. La pole avisa «⛔ Hay una manga o un entreno de competición en pista: la pole podrá seguir cuando acabe» y sigue sola al terminar. Si la pole solo esperaba el GO, se aparta y la manga arranca; y un entreno libre en pista se para solo al empezar una manga, una pole o un entreno de competición.
- **Con una caja DS, la pole que esperaba el GO ya no reacciona a las señales de la manga**: el fin de una manga cerraba el intento del piloto de turno sin tiempo (y el cambio automático lo saltaba), el STOP la volvía a armar y el GO de otra caja (multicircuito) la arrancaba. Ahora la pole solo arranca con un GO que sea suyo, y el fin y el STOP solo afectan al piloto que está en pista.
- **Con la pole sin terminar ya no se pueden crear tandas a mano**: la tanda corría con participantes distintos de los de la pole. El botón **Nueva tanda** no aparece en la ficha hasta acabar la pole, y la primera tanda sale de **Asignar carriles de salida**, como estaba pensado.
- **El entreno de competición ya no se mezcla con una manga que corra a la vez**: recibía las vueltas de la manga y el fin o el STOP de la manga cerraba su tanda de entreno. Ahora cada señal de la caja (GO, pausa, STOP, fin y cruces) va solo a la sesión que está en pista. Y si la pole y un entreno de competición esperan el GO a la vez, el GO es de la pole.

## [1.66.2] — 2026-10-25

### Corregido
- **Borrar una tanda ya no deja pilotos ni equipos sueltos en la carrera**: al borrarla se quitaban sus mangas, pero sus pilotos y equipos se quedaban en la carrera sin tanda y las vueltas de sus mangas sin manga. Ahora se borra todo junto (tanda, mangas, vueltas, pilotos y equipos), y la clasificación y el directo se actualizan sin esas vueltas.

## [1.66.1] — 2026-10-24

### Corregido
- **Ajustes → Actualizaciones en italiano**: el apartado entero (botones, mensajes de estado, confirmación de instalar y avisos del pie) salía en español. Traducidos sus 27 textos.

## [1.66.0] — 2026-10-24

### Añadido
- **Sectores finales al acabar cada tanda** (idea de Emanuele Palena). Con la coma en manual (Ajustes → Preferencias), al terminar la última manga de una tanda aparece el botón **Sectores**: en el directo, en la ficha de la carrera (arriba y en cada tanda acabada) y en la franja de la carrera en curso del inicio. Abre una pantalla con las vueltas de cada piloto o equipo por manga, las de la tanda y el total de la carrera (solo lectura) y una casilla para escribir su **sector final**, dónde se quedó el coche al acabarse el tiempo. El sector automático sale en gris como sugerencia; vacío = automático. Al salir de cada casilla se reordena la tanda, Intro pasa a la siguiente y avisa si solo se han rellenado algunos. A igualdad de vueltas, el sector escrito manda en el desempate, como la coma corregida a mano.
- **Sectores por vuelta** (Ajustes → Preferencias, sale al poner la coma en manual): 100 por defecto, la escala de Area Corse; de 2 a 1000. Los sectores van de 0 a ese número menos 1 y, si se cambia, los ya escritos se reescalan en proporción. El CSV para Area Corse la usa por defecto (`?settori=` sigue mandando).
- **Pestaña «Por carril» en Resultados** (idea de Emanuele Palena): en el orden de la clasificación, cada participante con sus vueltas, su sector y, carril a carril, las vueltas que dio y su mejor tiempo. El mejor tiempo de cada carril entre todos sale resaltado y el sector en azul si se escribió a mano.
- **Hoja «Clasif. por carril» en el Excel de resultados**, con lo mismo que la pestaña.
- **Aviso de nombres repetidos al crear o editar una tanda** (idea de Emanuele Palena). Si un piloto o equipo sale dos veces en la misma tanda, no deja guardar (no se sabría quién es quién). Si ya está en otra tanda de la carrera, avisa con la lista de nombres y tandas y deja **Guardar igualmente**, porque a veces es lo correcto (por ejemplo, los mismos equipos en dos sesiones de entreno). No distingue mayúsculas, acentos ni espacios de más.
- **Copia de seguridad automática al arrancar** (idea de Emanuele Palena): antes de tocar la base de datos, PitWall guarda una copia en `_backups-auto`, junto a ella. Se conservan las 5 últimas y, con la misma versión, como mucho una cada 6 horas; con una versión nueva, siempre. Tarda unas décimas de segundo, si falla nunca impide arrancar, y se puede desactivar con `PITWALL_NO_AUTOBACKUP=1`.
- **Vista del directo «Tarjetas fijas por carril»** (idea de Emanuele Palena; botón «Vista»). Las tarjetas con todos los datos, pero cada carril siempre en su sitio: lo que cambia con la rotación es el nombre, no la posición. A la derecha, la clasificación de la manga (vueltas, mejor vuelta y gap con el líder) y, debajo, la general. Quien descansa sale en una línea bajo la clasificación de la manga. `?view=4` la fuerza sin guardarla.

### Mejorado
- Resultados enseña la coma de la última manga en sectores (`+45` en vez de `+0,45`), en azul si se escribió a mano.

### Eliminado
- La casilla de coma de «Corrección de vueltas» (y su ruta): la sustituye la pantalla de sectores de la tanda. Las comas ya corregidas a mano se conservan y siguen mandando.

## [1.65.0] — 2026-10-22

### Añadido
- **Actualizaciones desde el propio programa** (Ajustes → Actualizaciones). PitWall mira en pitwall.es si hay una versión nueva al arrancar y cada 6 horas, y avisa en el pie de página. Se descarga con un botón y se instala con «Reiniciar e instalar»: PitWall se cierra, se actualiza y se vuelve a abrir.
  - Nunca se instala con una manga, un entreno o una pole en marcha.
  - Antes de instalar guarda una copia de la base de datos junto a ella (`_backup-pre-update-<versión>-<fecha>`; se conservan las 3 últimas). Las carreras y los ajustes no se tocan.
  - Se instala solo en Mac, en Windows con el instalador y en Linux con el AppImage. El portable de Windows y el .deb avisan y abren la página de descarga.
  - Solo en la app de escritorio. Instalar cierra todas las copias de PitWall abiertas en ese equipo.
- El instalador de Windows pasa a llamarse `PitWall-Setup-<versión>.exe`, el nombre que espera el actualizador.

## [1.64.4] — 2026-10-22

### Mejorado
- **«Corrección de vueltas» a mano en más sitios.** Botón nuevo en la ficha de la carrera (junto a Resultados) y en cada fila de «Carreras recientes» del inicio. En la franja de la carrera en curso del inicio sale ya siempre, también antes de correr la primera manga. Abre la manga en curso; si no hay, la última corrida; si no, la primera.

## [1.64.3] — 2026-10-22

### Corregido
- **El entreno arranca solo aunque el GO se diera antes de abrir PitWall.** Con un DS, si alguien daba el GO en la caja y luego abría el programa, ese GO no llegaba nunca y el entreno se quedaba esperando con los coches rodando. Ahora el primer cruce con tiempo de vuelta pone en marcha el entreno libre (el reloj cuenta hacia arriba, porque la duración venía en el GO perdido) y se cierra con el fin o el STOP de la caja. No arranca si el GO es de una carrera o una pole, con un entreno de competición preparado, con la caja en pausa ni en los 30 s siguientes a un fin o STOP de la caja (cruces por inercia tras la bandera). Con BART, simulación o TicTac no cambia nada: ahí el GO lo da PitWall.

## [1.64.2] — 2026-10-21

### Mejorado
- **API móvil: colores de carril en la carrera.** `/api/mobile/races/...` incluye `race.laneColors` (los del circuito, índice 0 = carril 1), para que PitWall Lap pinte la selección de piloto/equipo con el color del carril en el que corre cada uno.
- **Instaladores de Mac firmados y notarizados por Apple.** Se abren sin el aviso «PitWall está dañado y no se puede abrir» al descargarlos de la web. Firma Developer ID con *hardened runtime* (`build/entitlements.mac.plist`) y notarización con el perfil del llavero `pitwall` (`npm run dist:mac`).

## [1.64.1] — 2026-10-21

### Corregido
- **La carrera simulada guarda los tiempos bien**: al reproducir un registro de tramas, las vueltas se guardaban con una hora imposible. La primera vuelta de cada carril salía con 0 ms, la **coma** de todos los carriles era la misma y el **desempate por quién cruzó antes** no funcionaba. Las gráficas por minuto y por hora también salían mal. Ahora la manga simulada sigue el reloj de las tramas, a la velocidad elegida (×1–×10), y las vueltas, la coma y los desempates salen como en la carrera real.
- **Las pausas de la caja dentro del registro se respetan**: si el DS pausó la carrera, la reproducción ya no descuenta ese tiempo de la manga y la vuelta partida por la pausa ya no cuenta el tiempo parado (antes, a ×10, solo se le restaba la décima parte). La **Pausa** del panel congela la reproducción sin restar tiempo a la manga y **Reanudar** solo reanuda los circuitos que estaban corriendo.
- **Ya no se pierden las vueltas de bandera del último circuito**: cada manga simulada se cortaba en la trama de fin y se perdían las vueltas que cruzaban justo después (19 en la 24h de Italia). Ahora se esperan durante la ventana de **vuelta de bandera** de Ajustes, como en la carrera real.
- **La carrera simulada lee los registros de TicTacSlot**: los ficheros TXT de TicTacSlot (`HH:MM:SS.mmm` y la trama, sin columna DS1/DS2/DS3) daban «ninguna trama válida». Ahora se leen como una sola caja.
- **Las salidas abortadas ya no crean mangas de más**: un GO que la caja paró antes de acabar la manga (salida en falso, stop) ya no se cuenta como manga, igual que en la carrera real, donde esa manga se repite. Antes el asistente creaba mangas de más y la rotación de carriles quedaba desfasada desde ese punto. La duración de manga detectada sale de la primera manga que se corrió de verdad.
- **En el asistente se pueden dejar carriles sin coche**: en el orden de carril, una **línea vacía** es un carril vacío (antes se borraban y no se podía poner, por ejemplo, dos pilotos en los carriles 5 y 6). Con huecos y sin descansos, los huecos rotan como en la tanda real. Probado con un registro de TicTacSlot del club: mismas vueltas, carril a carril, y misma mejor vuelta que el resultado oficial de TicTac.
- **Volver al DS después de una simulación ya no deja la manga con el reloj parado**: el reloj de las tramas solo se usa mientras se reproduce la carrera simulada. Antes solo se quitaba con **Parar**: si una simulación acababa sola o se dejaba a medias y se volvía al DS desde **Ajustes** sin reiniciar, la manga real podía medir con un reloj congelado. Además, al volver al hardware ya sale otra vez el aviso **«Sin señal del DS»**, que tras una simulación no aparecía nunca.

## [1.64.0] — 2026-10-19

### Añadido
- **PitWall da y corta la corriente de la pista con el interface TicTac**: hasta ahora, con TicTac PitWall contaba bien las vueltas pero la corriente había que darla y cortarla a mano. Ahora los botones **GO**, **PAUSA**, **REANUDAR** y **STOP** (directo de carrera, entreno libre y de competición, y pole) mandan la orden al aparato: el **semáforo lo hace el propio interface** (el de la pantalla sigue al suyo), al ponerse en verde **da corriente** y arranca la manga, la **pausa la corta** y reanudar la devuelve, y al **acabar el tiempo** o pulsar **STOP** la corta. La vuelta que queda partida por una pausa no suma el tiempo parado. El entreno libre sin tiempo se le manda como una sesión larga (9 h) porque el aparato siempre necesita uno.
- **Si el interface no contesta, la manga no se pierde**: si el aparato no responde a una orden (o no está conectado), PitWall sigue como antes, con su propio semáforo de 3 s y su cronómetro (la corriente, entonces, a mano). Probado con el emulador; **falta probarlo con el aparato del club**, y los interfaces que van con el programa TicTac antiguo podrían no admitir estas órdenes.

### Mejorado
- **Textos del TicTac al día**: la explicación de la fuente TicTac en **Ajustes** ya no dice que solo manda cruces, y el visor de tramas ya no dice que PitWall ignora sus eventos (semáforo, GO, pausa, fin): ahora son los que mueven la carrera en la pista.

## [1.63.2] — 2026-10-17

### Corregido
- **Los descansos ya no se renumeran al añadir pilotos en el formulario de tanda**: con más pilotos que carriles, cada «Añadir piloto» cambiaba las etiquetas de los descansos (el que habías puesto en DSC1 pasaba a DSC2 y el nuevo salía DSC1), y era fácil creer que alguien estaba en un descanso cuando ya estaba en otro. Ahora, al crear y al editar una tanda, salen DSC1, DSC2, DSC3… en el orden en que los añades y una fila ya rellenada no cambia de etiqueta. El orden de carrera es el de siempre: DSC1 es el primero que vuelve a pista y el último DSC, el último.

## [1.63.1] — 2026-10-17

### Corregido
- **El arranque de cada manga se iba frenando hasta congelar PitWall varios segundos**: la consulta de la mejor vuelta por carril (al arrancar la manga y al abrir el directo) dependía de las estadísticas que SQLite recoge al arrancar el programa. Si arrancaba con la carrera aún vacía, SQLite elegía un camino que recalculaba la mejor vuelta por cada vuelta de la carrera, y el coste crecía en cada manga (en el PC del club, de 6 a 20 s en una tanda: el GO no arrancaba la manga a tiempo y se perdió una). Solo un reinicio lo arreglaba. Ahora la consulta fija su orden y tarda lo mismo siempre (~1 ms en vez de ~2 s con 3.400 vueltas). Reproducido con las tramas reales del club.

## [1.63.0] — 2026-10-16

### Añadido
- **Actualizar una carrera importada desde PitWall Control**: si Control reenvía las tandas de una prueba que ya se importó (`race_id` en el envío), PitWall actualiza esa carrera en vez de crear otra. Las tandas que ya han rodado (alguna manga empezada o con vueltas) no se tocan; las pendientes se rehacen con los nuevos equipos, pilotos, carriles, categoría y coche; las nuevas se crean y las que ya no vienen se borran si no se han corrido. Las tandas creadas a mano en PitWall nunca se tocan. Con pole, se reemplazan los participantes mientras la pole no haya empezado. Cada tanda importada guarda su número de Control (`tandas.control_numero`) para casarla en los reenvíos.

## [1.62.3] — 2026-10-16

### Corregido
- **Las carreras importadas desde PitWall Control (sin pole) no arrancaban con el GO del DS**: llegaban como «Pendiente» y, desde la v1.57.0, el GO solo valía para una carrera «En curso». El directo enseñaba el semáforo, pero el GO se lo llevaba el entreno y la pantalla se quedaba en verde. Ahora la importación deja la carrera «En curso», igual que al crear la tanda a mano. Además, abrir el directo de una manga pendiente (o pulsar **Recuperar el GO**) también vale con la carrera «Pendiente», y al arrancar su primera manga pasa sola a «En curso». Las importadas con pole no cambian: se activan al asignar los carriles tras la pole.
- **El semáforo del directo ya no se queda clavado en verde**: el directo solo lo enseña si el GO es para su carrera (si no, sigue la franja «El GO lo tiene…»), y si la manga no llega a arrancar se quita solo a los pocos segundos.
- **Diagnóstico del GO**: cada GO del DS deja en la consola y en el registro de depuración (`go_owner`) para quién fue y por qué.

## [1.62.2] — 2026-10-14

### Mejorado
- **Lectura de tramas DS más robusta**: las tramas se buscan en el chorro de bytes, como hace TicTacSlot (inicio, final y checksum), en vez de separarlas por los silencios del cable. Una trama partida en dos lecturas, varias tramas pegadas o un momento en que el ordenador va cargado ya no pueden partir tramas ni inventar cruces.
- **Retransmisiones**: el DS manda cada trama 2-3 veces; ahora se reconocen aunque las copias lleguen separadas.
- **Un solo lector**: el cronometraje, el visor de tramas y el importador de carreras simuladas leen las tramas con el mismo código; el visor ya no puede decir una cosa y el cronometraje hacer otra. El visor muestra cada trama por separado y marca las retransmisiones y los bytes descartados.
- **Registro de depuración**: guarda además los bytes tal y como llegan del cable, para poder reproducir una sesión exactamente.

### Corregido
- **Nueva tanda sin modo de carriles vacíos**: si el formulario no lo enviaba, se guardaba «No pasar por los últimos carriles vacíos» aunque la opción marcada por defecto es «Pasar por todos los carriles». Ahora coinciden. Las tandas que llegan por otras vías (Control, pole, carrera simulada) siguen con el reparto de siempre.

### Eliminado
- **Ajuste «FRAME_GAP_MS»** (Ajustes → Fuente de datos → avanzado): ya no hace falta, la lectura no depende de los silencios.

## [1.62.1] — 2026-10-14

### Corregido
- **El GO de cualquier caja DS arranca la manga**: PitWall solo reconocía el GO del DS-300 (y la variante `0x3A`); con otras cajas, como el GO por vueltas, la trama se leía como un cruce de carriles inventados y la manga no arrancaba. Ahora las tramas se leen como lo hace TicTacSlot, que funciona con todas las cajas: cruce o evento lo decide el byte 7, el GO vale con cualquier clase y el verde basta por sí solo para arrancar o reanudar tras una pausa.
- **Duración de la manga en cajas antiguas**: el DS antiguo del club manda la duración en otro formato. PitWall leía 0 min (o 60 en vez de 6) y usaba la duración de la carrera; ahora lee la de la caja (comprobado: 10 min en las 14 mangas del entreno del 13 de octubre).
- **Vueltas de más de 4 minutos**: se descartaban en directo y al cerrar la manga se reponían como estimadas. Ahora cuentan en directo con su tiempo real, como en la caja.

### Mejorado
- **Tramas con ruido**: se comprueba el checksum de cada trama y se descartan las que llegan dañadas (más probable a 4800 baudios).
- **Visor de tramas**: lee igual que el cronometraje (GO de cualquier clase con su duración, verde sin aviso previo, checksum incorrecto).

## [1.62.0] — 2026-10-14

### Añadido
- **Carriles libres donde tú quieras**: al crear la tanda se pueden dejar huecos en cualquier carril del tablero (p. ej. 8 carriles sin el 1 ni el 8), no solo al final. La 1ª manga respeta esa colocación.
- **Modo «No pasar por los carriles vacíos»**: los carriles que se dejan sin participante no se usan en toda la tanda; la rotación va solo por los ocupados.

### Mejorado
- **Opciones de carriles vacíos más claras**: «Pasar por todos los carriles» (el hueco rota y todos corren en todos; ahora es la opción por defecto), «No pasar por los carriles vacíos» y «No pasar por los últimos carriles vacíos» (la de siempre: no se usan los libres del final; un hueco en medio sí rota).
- **Editar una tanda conserva sus huecos**: al rehacer el horario, cada participante sigue en los carriles de la 1ª manga.
- **Italiano**: unos 110 textos posteriores a la traducción de Emanuele, traducidos.

## [1.61.1] — 2026-10-14

### Corregido
- **El botón «Carreras» vuelve al modo básico**: el inicio en básico solo enseñaba entreno libre, carrera sprint y resultados, y para abrir una carrera ya creada había que buscarla en la tabla. Ahora sale entre «Carrera sprint» y «Resultados», con el contador de carreras en curso.
- **Ventanas por pantalla (app de escritorio)**: el directo, la pole, la TV, Le Mans y el entreno se abrían en la pantalla 1 aunque en Ajustes → Ventanas y pantallas tuvieran otra asignada. La regla solo se aplicaba al crear la ventana, y el directo casi siempre llega navegando (la ventana de la carrera pasa a /live al dar el GO). Ahora se aplica también al navegar: la ventana salta a su pantalla y modo, saliendo antes de pantalla completa si hace falta.
- **Con el inicio en «abrir aquí»**, esas mismas páginas ya no se cargan en la ventana principal cuando tienen pantalla asignada: se abren aparte, en su pantalla, y la principal se queda para el operador.

## [1.61.0] — 2026-10-14

### Añadido
- **«Destacados» en los resultados**: un bloque con las conclusiones de una línea sacadas de datos que ya existían — más regular, mejor manga, racha más larga sin salidas, menos salidas, mayor remontada desde la pole y más rápido en cada pista. No hay nada nuevo que registrar ni cronometrar.
- **Categoría y coche desde PitWall Control**: al importar una tanda, la carrera hereda los interruptores «activar categoría» y «activar coche», y cada participante llega con su categoría/copa y su coche (desde las verificaciones). En los resultados, bajo el nombre de cada participante, sale «Categoría: … · Coche: …» cuando la carrera los tiene activados.

### Mejorado
- **La pestaña «Comparativa» se llama ahora «Resultados»** (en la pantalla y en la hoja del Excel), un nombre más claro para la matriz de clasificación.
- **Comparación A/B por pista**: al comparar dos participantes en las estadísticas avanzadas, cada pista muestra la media de ambos (antes solo del primero). La tarjeta ancha pasa de «Evolución por carril» a «Media por carril», que es lo que enseña de verdad, y el eje Y del gráfico se titula «Segundos».

## [1.60.1] — 2026-10-12

### Corregido
- **La pestaña «Pilotos» se quedaba con el nombre viejo**: su columna decía «Const.» mientras el resto de la app ya decía «Consistencia». Ahora también ahí —con su ayuda, que explica el cálculo nuevo— y en la hoja «Pilotos» del Excel.
- **«Δ consistencia» pasa a llamarse «Δ media-mejor»** en las estadísticas del directo y en las estadísticas avanzadas de resultados: la etiqueta engañaba, porque ese número es la media menos la mejor vuelta (el margen de ritmo), no una diferencia de consistencia.

## [1.60.0] — 2026-10-12

### Mejorado
- **La consistencia ahora distingue de verdad.** Antes medía tu *variación* (el clásico coeficiente de variación) y salía entre 96% y 99% casi para todo el pelotón; además, una sola vuelta de tráfico desmadraba el número y las mangas se mezclaban entre sí. Ahora mide **qué porcentaje de tus vueltas limpias caen dentro del ±1,5% de tu tiempo típico (la mediana) de esa manga**: «el 85% de mis vueltas fueron a mi ritmo, el 15% se me fue». Se calcula **manga a manga** (cambiar de coche o de carril no cuenta como inconsistencia) y se agrega por vueltas, así que es robusta: una vuelta loca se queda fuera de la banda y no te estropea el número. Cuenta vueltas limpias de la 2ª en adelante (sin cruce de salida, sin salidas ni pits, sin fantasmas y sin repuestas automáticas).
- **Los niveles van con la nueva escala**: **excelente** desde 90%, **buena** desde 75%, **irregular** desde 60% y **errática** por debajo. Se acabó el «96 en todo el pelotón».
- **El ±DE en segundos es ahora robusto.** Junto al % sigues viendo el dato de apoyo (*±0,13 s*), pero calculado para que **una vuelta mala aislada no lo infle**: es lo que de verdad oscilas, vuelta a vuelta, respecto a tu ritmo de esa manga.
- **En los resultados la fila se llama «Consistencia»** (antes «Const. sin») en la pantalla y en el Excel (hoja «Comparativa»). La web y el Excel usan la misma cifra que las estadísticas en vivo, en la manga y en la clasificación proyectada.
- **Fuera el conmutador «Sin salidas / Con salidas»** de la vista de estadísticas en vivo: con la métrica nueva solo hace falta un número, siempre sobre vueltas limpias. En el JSON de `/race-stats/:id/json` desaparecen los campos `consistencyAll*` y `raceConsistencyAll*` — aviso por si algún cliente externo (la app PitWall Lap, p. ej.) los leyera.

## [1.59.1] — 2026-10-12

### Corregido
- **Directo con «Orden del directo» en «Vueltas reales»**: a igualdad de vueltas, las tarjetas y filas desempataban por menor tiempo total e ignoraban la **coma**, así que salían en distinto orden que la clasificación estimada y los resultados. Ahora aplican el **mismo desempate** que la clasificación: en la manga en curso, delante quien cruzó antes; si no, manda la coma corregida a mano, después quien cruzó antes en la misma manga final y, por último, la coma de la última manga.
- El texto del ajuste lo dice: «Vueltas reales (a igualdad, desempate de la clasificación: coma)».

## [1.59.0] — 2026-10-12

### Añadido
- **Nombre y logo del club** (Ajustes → Preferencias): escribe el nombre del club, sube su logo (PNG, JPG, SVG o WebP; se reduce solo) y activa el interruptor. Salen junto al logo de PitWall en los **Excel** de resultados, puntos y turnos de piloto, en los **resultados** (pantalla, imprimir/PDF y exportación HTML), en el **informe de turnos**, en la cabecera de la **pantalla de TV** y en los **QR** de pilotos y equipos. Los CSV no cambian.
- El logo se guarda en la base de datos, así que entra en las **copias de seguridad** y funciona igual en la app de escritorio.

### Mejorado
- **La app ya está en italiano.** Traducción de **Emanuele Palena** — ¡grazie mille! Pasan al italiano 1.569 textos; solo siguen en español los añadidos después de su traducción (los avisos de quién tiene el GO, el panel de pilotos y el nombre y logo del club).

## [1.58.0] — 2026-10-11

### Añadido
- **Resultados → pestaña «Pilotos»** (resistencias por equipos con fichaje QR): qué hizo cada piloto dentro de su equipo — tiempo al volante, mangas, vueltas, vueltas por hora al volante, mejor vuelta, media, consistencia, salidas y pit-stops. Vista **por equipo** (en el orden de la clasificación, con la mejor vuelta de cada equipo resaltada) y **todos los pilotos** en una tabla que se ordena pulsando las columnas. Las vueltas de los pilotos suman exactamente las del equipo, con las mismas reglas que el total. Si el fichaje no cubrió toda la carrera, lo dice («Fichaje QR: 6 de 24 mangas») y esas vueltas salen como «Sin fichar». También en los resultados públicos y en la exportación HTML.
- **Excel: hoja «Pilotos»** con los mismos datos.

### Mejorado
- Las **exportaciones** de resultados (Excel, puntos, Control, area-corse, GitHub) van en un único menú **Exportar**, con lo que hace cada una a la vista. El PDF sigue aparte.

### Corregido
- **Progresión: el piloto de cada vuelta podía salir equivocado** con relevos a mitad de manga: la hora del fichaje se leía como hora local en vez de UTC, y se buscaba por carril (en la 24 h de Llinars el turno quedó a veces apuntado al carril de la manga siguiente). Ahora usa el mismo reparto que la pestaña Pilotos: por manga y equipo, con la hora real del cruce.
- Ponía «1 tandas».

## [1.57.2] — 2026-10-11

### Corregido
- **La pole terminada podía engancharse al siguiente GO.** Al pasar del último piloto sin haber dado GO, la pole se cerraba pero seguía esperando un GO: el siguiente arrancaba a la vez esa pole fantasma y la manga (o se quedaba el GO del entreno). Ahora «Siguiente» la desarma, y una pole cerrada ya no cuenta como dueña del GO.
- **Textos del arranque del entreno** (aviso del inicio y Ajustes → Ventanas y pantallas): ya no dicen que basta con una carrera en curso para no abrirlo; no se abre si el próximo GO es de una carrera con una tanda a medias o de una pole.
- Kit de traducción (`traducciones/`) regenerado con los textos nuevos.

## [1.57.1] — 2026-10-11

### Corregido
- **El aviso al poner una segunda carrera «En curso» ya no es cierto desde la v1.57.0**: decía que el GO del DS va a la primera manga pendiente de cualquier carrera en curso. Ahora dice que lo coge la carrera cuyo directo de la manga que toca abras en el ordenador de la pista (o la que tenga una tanda a medias).

## [1.57.0] — 2026-10-11

### Mejorado
- **Quién se lleva el GO de la caja: una sola regla.** El GO es del **entreno** salvo que una carrera lo pida (abrir el directo de la manga que toca, «▶ Tanda N», «Repetir», «Recuperar el GO»), haya una **tanda a medias** o una **pole** en marcha. La carrera solo arranca si además hay un directo abierto en el ordenador de la pista. Si la carrera no puede arrancar, el GO es del entreno: ya no se pierde.
- **Al acabar una tanda el GO vuelve al entreno solo**, aunque el directo se haya quedado abierto. Para seguir la carrera hay que pulsar «▶ Tanda N» (también tras reiniciar PitWall).
- **Entrar al entreno** desde el ordenador de la pista le da el GO, salvo con manga en marcha, tanda a medias o pole.
- **Aviso del entreno** solo cuando el GO no es suyo, con el motivo y, si se puede, el botón **Ceder el GO al entreno**. Sustituye al aviso fijo «Hay una carrera activa…».
- **Franja en el directo** cuando el GO no es de esa carrera, con **Recuperar el GO** (o «pulsa ▶ Tanda N» al acabar una tanda).
- La app de escritorio abre el entreno al arrancar salvo que el GO sea de una carrera o de una pole.

### Corregido
- **Al acabar una tanda el GO del DS no arrancaba nada** (ni la carrera ni el entreno) hasta reiniciar PitWall.
- **Mirar la ficha de una carrera preparada dejaba el entreno sin GO**: preparaba su manga 1 sin avisar.
- **El entreno de competición podía arrancar a la vez que una manga oficial o una pole** con el mismo GO.

## [1.56.2] — 2026-10-11

### Corregido
- **La pole no cantaba los tiempos.** La pantalla de cronometraje de la pole no tenía voz (solo el directo y el entreno). Ahora canta cada vuelta del piloto en pista: «Nueva pole, 11 con 85» si bate la pole, «Mejor vuelta, …» si mejora la suya y, si no, solo el tiempo. Interruptor **Cantar tiempos** en la barra superior, activo por defecto y recordado en cada navegador (también para los invitados).

## [1.56.1] — 2026-10-11

### Mejorado
- **`GET /api/mobile/training` lista todos los participantes del entreno de competición**, también los que descansan en el heat actual, con el carril que ocupan (`null` si descansan). La app móvil los sigue por nombre: en competición los equipos rotan de carril en cada heat y antes la app se quedaba fija en el carril elegido.

## [1.56.0] — 2026-10-11

### Añadido
- **Los entrenos de competición se pueden descargar a la app móvil.** Dos endpoints nuevos: `GET /api/mobile/competition-trainings` (sesiones guardadas, la más reciente primero; la que está montada ahora no sale hasta que se cierre) y `GET /api/mobile/competition-trainings/:id` (clasificación de la sesión y, heat a heat, mejor vuelta, media y vueltas de cada carril). La app los guarda en el móvil para consultarlos sin conexión.

## [1.55.2] — 2026-10-11

### Corregido
- **La app móvil no veía el entreno de competición.** Al conectarse a PitWall solo ofrecía el entreno libre: `GET /api/mobile/training` y `GET /api/mobile/session` miraban solo `TrainingService` y nunca `CompetitionTrainingService`, así que con un entreno de competición en marcha la app decía «sin actividad». Ahora lo ofrecen igual que el libre, también en standby entre heats (el piloto se conecta mientras espera su turno), y `/training` añade `competition`, `heat` y el `participantName` de cada carril.

## [1.55.1] — 2026-10-10

### Mejorado
- **Entreno libre más legible de lejos.** Mejor, Media y Récord de cada carril salen bastante más grandes, sin dejar de ir en una fila. La diferencia de la última vuelta con la mejor del carril (el «+3,106» debajo del tiempo grande) es más grande y lleva el mismo color que la última vuelta: verde si es la mejor, blanco si va por debajo de la media, ámbar a menos de un 5 % de la mejor, rojo si es peor. El número de vueltas del carril también es más grande.

### Corregido
- **En el entreno libre, el GO después de un STOP forzado no empezaba de cero** con el botón GO de PitWall (simulación, BART, TicTac): seguían las vueltas, la media y el ritmo de antes. Ahora hace lo mismo que cuando se acaba el tiempo: los datos se quedan a la vista hasta el siguiente GO, que los borra todos menos el **récord** de cada carril. Con un DS ya funcionaba así.

## [1.55.0] — 2026-10-10

### Añadido
- **Cada ventana en su pantalla (app de escritorio).** En Ajustes → **Ventanas y pantallas** se elige en qué monitor y cómo (ventana, maximizada o pantalla completa) se abren el **Entrenamiento libre**, el **Directo**, la **TV**, la **Pole en directo** y **Le Mans**. Por ejemplo: el operador en el portátil y el Directo a pantalla completa en la pantalla del público, sin arrastrar nada. Vale igual si la ventana se abre desde el inicio o desde el propio directo.
  - Las pantallas se numeran (1 = la principal, el resto de izquierda a derecha) y el botón **Identificar pantallas** muestra 3 segundos el número en cada una.
  - Si la pantalla elegida no está conectada (el portátil sin el monitor), la ventana se abre en la principal y en modo ventana, nunca en un monitor que ya no está ni tapando al operador.
  - Solo se aplica al abrir: una ventana que ya está abierta se trae al frente donde esté, así que se puede seguir moviendo a mano.
  - Se guarda en el ordenador, no en la base de datos: al llevarse una carrera a otro equipo no viaja la colocación de monitores de este.
- **El entrenamiento libre puede abrirse solo al iniciar PitWall**, en su pantalla y modo. Si al arrancar hay una carrera o una pole en curso no se abre (el próximo GO es de la carrera) y el inicio lo avisa.

## [1.54.0] — 2026-10-10

### Mejorado
- **Toda la app sale ya del diccionario de idiomas.** Quedaban unos 480 textos fijos en español: el Lap web del móvil entero, el asistente de carrera simulada, la importación de tandas, las estadísticas en directo, los resultados avanzados, el diagnóstico y el visor de tramas, los `confirm()` y avisos del navegador y los mensajes de error del servidor. Ahora todos se traducen, y en inglés salen en inglés. Para el italiano el diccionario completo (2.266 textos) está en el kit de `traducciones/`; los que aún no se han traducido salen en español.
- **Los errores de la importación de tandas se traducen por código**, no por frase: cambiar el texto en español ya no rompe la traducción.
- **El EULA se puede leer en italiano** (resumen; pendiente de revisión por un nativo).
- **Las exportaciones CSV de la manga y el Excel de turnos** ponen las cabeceras en el idioma pedido.

### Corregido
- **La lista de pilotos daba error en italiano** (`/drivers` con la app en italiano): los nombres de categoría (Platino, Oro, Plata, Bronce) estaban en un mapa con solo español e inglés.
- **23 textos tenían el español y el inglés cruzados** (el inglés salía con la app en español y al revés): la contraseña incorrecta, varios avisos del directo (vuelta ignorada, salida de pista, pausa, manga recuperada…) y algunos de Ajustes (búsqueda BART, agrupador DS-300, contraseña).
- **El registro de sucesos de la carrera** mezclaba idiomas en los modos y en la vuelta de bandera.
- **Textos con apóstrofo** dentro de los scripts de varias pantallas ya no salen como `&#39;`.

## [1.53.3] — 2026-10-10

### Corregido
- **Más de 60 textos del navegador salían como clave cruda** (`client.pole-timing.on`, `client.shifts-live.…`). Los textos que pinta el navegador viajan en un diccionario que el servidor arma buscando en las pantallas las claves que usan, y esa búsqueda no reconocía las secciones con guion en el nombre. Afectaba a la pantalla de **Control de pilotos** (33 textos), a la de **nueva tanda** (11), a la **pole** (16) y a los paneles del directo. Ya se detectan, y un test comprueba que toda clave que pide el navegador existe y llega.
- **Con TicTac o BART, las vueltas repuestas ya no pueden salir como récord en los entrenamientos.** Una vuelta repuesta tras perderse un cruce lleva un tiempo estimado; el entrenamiento libre y el de competición la contaban como una vuelta medida y podía quedar como mejor tiempo. Ahora las ignoran, como la pole. Con un DS pasa lo mismo si se pierde un cruce por un corte del cable.

### Mejorado
- **Los textos ya no dan por hecho que el cronometraje es un DS-300.** El aviso «Sin señal del DS-300» del directo pasa a «Sin señal del cronometraje», la pole espera «el GO del DS», y los textos de Ajustes y de Diagnóstico hablan de «DS» o del cronometraje en general. Con un TicTac o un BART conectado ya no mandan a buscar el fallo al aparato equivocado.
- **Los manuales llevan las capturas nuevas:** Fuente de datos (con las tarjetas «DS» y «TicTac») y el cronometraje de la pole con el botón GO.

## [1.53.2] — 2026-10-10

### Mejorado
- **La vuelta de bandera se cuenta igual con todos los dispositivos.** La ventana de «Espera de cruces tras el final» (Ajustes → Preferencias) ya solo la usaban los DS y el TicTac; ahora también BART y la simulación: el coche que cruza la meta justo después de acabar el tiempo suma esa vuelta con su tiempo real. Con 0 en Ajustes se apaga para todos. Con BART y TicTac no hay reposición por contador (como sí hay con el DS), así que un cruce fuera de la ventana no suma.
- **El TicTac repone las vueltas de cruces que no llegan.** Si se pierde un cruce (un corte del USB, una trama que no llega), la vuelta ya no desaparece: se cuenta para el total. Como del aparato solo se conoce la hora de dos cruces recibidos, el tiempo de cada vuelta perdida es desconocido: las vueltas del tramo salen **marcadas como estimadas** con el ritmo típico del carril (mediana de sus últimas vueltas reales), así que no deforman la media ni pueden salir como mejor vuelta, y se pueden revisar o borrar en las correcciones. Solo se repone con tres pruebas a la vez: el número de vuelta del aparato salta, el contador de secuencia de sus tramas confirma que faltaron tramas, y el tiempo cuadra con las vueltas que faltan; si no, se cuenta una vuelta normal. En la pole las vueltas repuestas se ignoran. Comprobado con la captura real del club: ni una reposición falsa, y quitando una trama se detecta el hueco. Una vuelta de salida o de parada de un carril con muy pocas vueltas de referencia hace que, por prudencia, no se reponga.
- **Los textos nuevos del TicTac y de la pole con GO manual están traducidos al italiano** (modelo de DS, estado de detección, botones GO/PAUSE, etc.).

### Corregido
- **Los instaladores de Windows, Linux y macOS podían llevar el lector USB del TicTac de otra plataforma.** `npm run dist:*` limpiaba entre plataformas el módulo de SQLite pero no `node-hid`, así que se reutilizaba el binario de la plataforma anterior y la lectura USB no habría cargado. Ahora se limpian los dos y se vuelven a reconstruir para desarrollo al terminar. Comprobado con compilaciones de Linux x64, Windows x64 y macOS x64 y arm64: cada instalador lleva el binario de su plataforma.

## [1.53.1] — 2026-10-10

### Mejorado
- **El indicador de estado del pie y de la portada nombra la fuente real.** Antes ponía siempre «DS-300 ×N», aunque el cronometraje viniera de un TicTac, un BART o un DS de otro modelo. Ahora dice «DS-300 ×2», «DS-200», «BART», «TicTac» o, si se combinan, «DS-300 + TicTac».
- **Manuales, README y guía para agentes al día** con los modelos de DS, la fuente TicTac, que PitWall dirige la carrera con ella y la pole con GO manual.

## [1.53.0] — 2026-10-10

### Añadido
- **Con el interface TicTac, PitWall dirige la carrera.** El aparato solo manda cruces (sin GO, pausa, stop ni fin), así que ahora esas señales las genera PitWall: en el directo y en el entrenamiento aparecen los botones GO (con semáforo y duración), PAUSE/RESUME y STOP, igual que con BART o la simulación. Al dar el GO cada carril empieza de cero (el primer cruce cuenta como vuelta de salida), la pausa descuenta su duración del primer cruce posterior, y la manga se cierra **justo al agotar el tiempo**; la vuelta de bandera cuenta si el cruce cae dentro de la ventana de «cruce de bandera» de Ajustes, igual que con el resto de dispositivos. Probado con el emulador de principio a fin (manga de 1 minuto con pausa y reanudación, 12 vueltas por carril a ~5,0 s); **no probado con el aparato físico**.
- **La pole position también se puede gestionar con BART, TicTac o simulación.** Antes solo arrancaba con el GO de una caja DS, así que con estas fuentes el piloto se quedaba esperando un GO que nunca llegaba. Ahora la pantalla de pole muestra **GO** (con el mismo semáforo de 3 s que el directo), **PAUSE** y **REANUDAR**; la pole termina sola al agotar el tiempo y guarda la mejor vuelta, y STOP, «Saltar» y «Siguiente piloto» funcionan como siempre. Con una caja DS no cambia nada: manda la caja y los botones nuevos no aparecen. Probado con el emulador (pole de 1 minuto con pausa).

## [1.52.3] — 2026-10-10

### Mejorado
- **Los textos con números dentro salen ya del diccionario.** Los que llevan un dato en medio («12 coches creados», «Vuelta ignorada pista 5») tenían el texto repartido alrededor del número, y por eso se habían quedado fuera. Ahora van al diccionario con un hueco —`{{n}} coches creados`— que se rellena al pintarlo. Eran 52, casi todos avisos de importación y de la voz del directo.
- **Las fechas y las horas usan un solo formato por idioma.** Cada pantalla llevaba su locale escrito a mano, y estaban mezclados: en inglés unas usaban formato británico (día/mes) y otras americano (mes/día). Ahora salen de un único sitio (`src/utils/locale.js`), que es lo que permitirá añadir el italiano. **Ojo para quien use la app en inglés**: las pantallas que enseñaban la fecha al estilo americano pasan al británico, que era el que usaba la mayoría.

## [1.52.2] — 2026-10-10

### Mejorado
- **Los avisos que fabrica el servidor salen ya del diccionario.** Son los mensajes que no están en ninguna plantilla porque no existen hasta que pasa algo: «Esta carrera ya está en este PC» al importar una carrera, «Selecciona un archivo .db.», «No se puede exportar a Excel mientras hay una manga en curso», los errores de creación de coches y categorías, y los avisos de sincronización del catálogo. Eran 110 en el código del servidor. Lo que se ve en español y en inglés no cambia: verificado con las 148 pantallas.

## [1.52.1] — 2026-10-10

### Mejorado
- **Ya no queda ningún ternario de idioma en el código.** Los 96 últimos —los que estaban partidos en varias líneas y se iban a hacer a mano— pasan también al diccionario: son los textos largos de ayuda y de aviso (los avisos de la importación de coches, las descripciones de los escenarios, las condiciones de la pole). Con esto **todo el texto de la app sale del mismo diccionario**, que es lo que permite traducirla de verdad. Lo que se ve en español y en inglés no cambia: verificado con las 148 pantallas.

## [1.52.0] — 2026-10-10

### Añadido
- **Modelo de DS en Ajustes: DS-300, DS-200, DS-030 y DS-080.** La tarjeta de la fuente de datos pasa a llamarse «DS». Cada circuito tiene ahora un selector de modelo (Ajustes → Fuente de datos → DS). Al elegir uno la velocidad pasa a la suya (56000 baudios el DS-300, 4800 el resto) y se puede cambiar a mano. El DS-200 (2 carriles) codifica el carril de otra forma y PitWall ya la entiende; el DS-080 lleva **dos circuitos por un solo puerto** y sus carriles salen como 1–8 y 9–16. El visor de tramas también respeta el modelo. **Sin probar con aparatos reales:** los tres modelos nuevos siguen el documento de protocolo sacado de TicTacSlot; el DS-300 funciona exactamente igual que antes y es el valor por defecto.
- **Nueva fuente de datos «TicTac»: lee los cruces del interface TicTacSlot (Cuentavueltas) por USB.** Ajustes → Fuente de datos → TicTac. El aparato es USB HID (no crea ningún puerto COM), así que PitWall lo **detecta solo** por su identificador USB: basta con enchufarlo, aunque PitWall ya esté arrancado, y si se desenchufa se marca como caído y se reengancha al volver a conectarlo. Ajustes muestra si lo ve («✓ TicTacSlot detectado por USB»). La opción «Puerto serie» queda para el emulador (`emulador-tictac`) o su puente `hid-bridge.js`. PitWall decodifica la trama de 16 bytes y saca el tiempo de vuelta restando el **reloj del propio aparato** entre dos cruces del mismo carril (más preciso que la hora de llegada al PC); el primer cruce de cada carril, o el que llega tras más de 4 minutos de silencio, no trae tiempo. El visor de tramas también lo muestra. La lectura USB usa el módulo opcional `node-hid`: si no está disponible en una instalación, la fuente avisa y el resto de PitWall funciona igual. En macOS puede pedir permiso de «Monitorización de entrada». **Por ahora solo lee:** el aparato no manda GO, pausa, stop ni fin, y esa parte (que sea PitWall quien dirija la carrera con este aparato) llega en la siguiente fase, así que de momento no se puede correr una manga con él. Probado con el emulador y con tramas de la captura real del club; **la lectura USB directa no se ha probado con el aparato físico**.
- El vigilante del latido de 60 s solo se aplica al DS-300: en los otros modelos no está confirmado que lo emitan, y un silencio normal habría cerrado el puerto como si fuera una avería.

## [1.51.1] — 2026-10-10

### Mejorado
- **Los textos que pinta el navegador salen ya del diccionario.** El directo, la pantalla de TV, Lap, los paneles y el entrenamiento construyen buena parte de lo que se ve desde JavaScript, y esos 297 textos seguían con ternarios de idioma. Ahora usan el mismo diccionario que el resto de la app: se acabó la última vía por la que un idioma nuevo se quedaba a medias. El diccionario viaja en la página (5,8 KB, solo las claves que esa pantalla necesita). Lo que se ve en español e inglés **no cambia**.

## [1.51.0] — 2026-10-10

### Añadido
- **Piloto(s) por carril en la parrilla de resultados.** En carreras por equipos, cada celda de la matriz muestra bajo el número de vueltas **quién iba al volante** en ese carril en esa manga, tomado de los fichajes de turno; si hubo relevo a mitad de manga salen los dos nombres. También en la impresión. En carreras sin control de turnos la tabla no cambia.
- **Preparación del italiano como tercer idioma.** La app ya reconoce el italiano (navegador en italiano, selector del pie y `?lang=it`) y muestra los textos en español mientras no esté traducido, en vez de claves o huecos en blanco. Falta la traducción en sí.

### Mejorado
- **El separador decimal es la coma en toda la app.** El directo y la pantalla de TV sacaban el punto (`12.06`) mientras los resultados y las estadísticas ya usaban la coma (`12,06`): el mismo tiempo se veía distinto según la pantalla. Ahora es la coma en todas. Los campos numéricos del asistente siguen con punto, que es lo que exige el navegador.
- **Cambiar de idioma ya no pierde lo que estabas viendo.** El selector del pie conserva el resto de la dirección (filtros, orden, pestaña), y la lista de idiomas sale de los ficheros de traducción, así que añadir uno no obliga a tocar el pie.
- **Todos los textos de la app salen ya de un único diccionario.** Antes convivían tres sistemas —el diccionario, ternarios de idioma escritos a mano en cada vista y textos sueltos en español— que además solo entendían dos idiomas. Es el trabajo de base que hace posible el italiano. Lo que se ve en español y en inglés **no cambia**: se ha verificado que las pantallas salen idénticas.

## [1.50.0] — 2026-10-08

### Añadido
- **Exportar los resultados para area-corse.it (Italia).** La página de **Resultados** de una carrera estrena un botón, **area-corse**, junto a los de Excel, Puntos, Control y GitHub: descarga la **clasificación general** en el formato CSV que importa la plataforma italiana **Area Corse**, para llevar las carreras del club a sus campeonatos. El archivo lleva las **vueltas**, los **sectores** de la vuelta en curso al caer la bandera, la **mejor vuelta** y la **posición oficial** de cada participante.
- **El emparejado se hace por el nombre.** El identificador de piloto que exporta PitWall es el **interno** del programa, así que el CSV incluye también el **nombre** del piloto o equipo, que es por donde Area Corse reconoce cada resultado. El resto de exportaciones —**Excel**, **Puntos**, **Control** y **GitHub**— no cambian.

## [1.49.1] — 2026-10-08

### Corregido
- **El arranque ya funciona en las unidades DS-300 que mandan el GO con clase `0x3A`.** Algunas unidades (detectado en un club que probaba PitWall) emiten la primera trama del GO con `byte7=0x3A` en vez de `0x3E`, con el mismo `byte8=0xA1` y el checksum válido sobre el byte real. PitWall solo reconocía `0x3E`: la señal no enganchaba el arranque, el «verde» posterior se ignoraba —el visor de tramas lo mostraba como «Verde sin GO pendiente» y pintaba la trama de GO como un cruce a 0 s— y **la carrera no empezaba al dar al GO**. Ahora el parser y el visor de tramas aceptan ambas clases.

## [1.49.0] — 2026-10-08

### Añadido
- **Categoría/copa y coche por equipo o piloto (opcional).** Cada carrera estrena dos interruptores —**Categoría / copa** y **Coche**— en el **asistente de nueva carrera** (paso 1) y en **Editar carrera**, para anotar por participante la copa en la que corre y el coche con el que participa. Con ellos activos, al **inscribir** los equipos o pilotos (en el asistente, carreras con pole, y en la pantalla de **nueva tanda**) aparecen dos campos de texto libre que se pueden dejar vacíos; al inscribir un **equipo del catálogo**, su categoría y su coche se copian como punto de partida. Después se pueden **editar desde la tanda**, también con mangas ya corridas. Si el dato de la carrera está vacío, se sigue leyendo el del **catálogo** por nombre, así que las carreras anteriores a esta versión se ven igual que siempre.
- **La categoría se ve en el directo, ahora también en sprint.** La categoría acompaña al nombre en las tarjetas, las filas, la clasificación, la TV, las mejores vueltas y las estadísticas en vivo; en las carreras **sprint** (de pilotos) ahora también aparece la de cada piloto, donde antes no salía ninguna. El **coche** no se muestra en el directo: se ve en la vista **Le Mans**.
- **Excel de resultados con Categoría y Coche junto al nombre.** Con los interruptores activos, las hojas **Clasificación**, **Mejor vuelta** y **Comparativa** añaden esas dos columnas justo al lado del nombre. El CSV de Control no cambia.
- **Apagados por defecto y reversibles.** Con los dos interruptores apagados nada cambia respecto a la versión anterior, y se pueden encender o apagar en cualquier momento —también con la carrera en marcha—: no afectan al cronometraje ni al calendario. Al apagarlos, lo ya anotado **no se borra**: si los vuelves a encender, reaparece.

## [1.48.0] — 2026-10-08

### Añadido
- **Corregir a mano la coma (opcional).** La **coma** —la fracción de vuelta que llevaba cada coche al caer la bandera— se sigue calculando sola, y por defecto nada cambia. Pero si el automatismo engaña (un coche que se sale o se queda parado y sigue «avanzando» en la estimación), ahora puedes arreglarlo: en **Ajustes → Preferencias → «Corrección manual de la coma»** eliges **Automática (recomendado)** o **Permitir corregirla a mano**. Se guarda al momento y el cambio reordena al instante las clasificaciones ya calculadas. Con el ajuste activo, en la pantalla de **Correcciones** de una manga **ya terminada** cada carril tiene un control **Coma**: escribes la fracción (**de 0 a 0,99**, con coma o punto) y **guardas**, o la dejas **vacía** (o pulsas el botón de **volver a la automática**) para recuperar el cálculo de siempre. Los carriles corregidos se marcan **a mano** (azul) con la automática de referencia; en mangas que no son la última que corrió esa entidad, una etiqueta **«no decide»** avisa de que ahí la corrección no cambia el desempate (solo la coma acumulada de referencia que se exporta).
- **La coma corregida manda en el desempate.** A igualdad de vueltas, si alguno de los implicados tiene la coma corregida a mano, manda ella por delante de «gana quien cruzó antes la meta»: el instante del cruce es justo el dato que engaña si el coche se quedó parado. Sin ninguna corrección, sigue decidiendo el instante del cruce igual que antes. Se aplica al orden de clasificación, la clasificación estimada en directo, los resultados (allí el badge de la coma sale en **azul** y avisa «corregida a mano»), el podio y las exportaciones a Excel/CSV.
- **Apagado por defecto y reversible.** Con el ajuste en automática, las comas corregidas se ignoran al momento (vuelve el cálculo automático) pero **no se borran**: al reactivarlo, reaparecen. Al **repetir una manga** (o tras un stop forzado que la devuelve a pendiente), sus comas corregidas se borran, porque la manga se vuelve a correr. El control solo aparece en mangas cerradas.

## [1.47.0] — 2026-10-08

### Añadido
- **La vuelta de bandera va con su tiempo real.** Cuando termina una manga, el último paso de cada coche por meta llega un instante después del final: antes se descartaba y PitWall reponía esa vuelta con la **media del carril** (una estimación). Ahora PitWall sigue esperando ese cruce unos segundos y lo guarda como **vuelta de bandera cronometrada**, con el **tiempo real del DS-300**, así la última vuelta y el orden de llegada son los de verdad. Si el cruce no llega, la vuelta se repone con la media como hasta ahora; en el **registro de sucesos** se distingue si quedó **cronometrada** o **repuesta**.
- **A igualdad de vueltas, gana quien cruzó antes la meta.** Cuando dos pilotos o equipos empatan a vueltas y acabaron en la **misma manga**, ahora desempata el **instante de su último cruce**: va delante quien pasó antes por meta. Si acabaron en mangas distintas o no hay dato (carreras antiguas), sigue decidiendo la **coma de la última manga** como siempre. Se aplica en el directo, los resultados, las clasificaciones y las exportaciones a Excel/CSV.
- **Nuevo ajuste «Espera de cruces tras el final (s)»** en **Ajustes → Preferencias**: los segundos que se sigue esperando, tras el final de la manga, el cruce que cronometra la vuelta de bandera (de **0 a 10 s**; por defecto **1,5 s**). Con **0** se desactiva y la vuelta vuelve a reponerse con la media. Se guarda al momento y se aplica desde la siguiente manga.

## [1.46.0] — 2026-10-06

### Añadido
- **Modo básico / avanzado.** En **Ajustes → Preferencias → «Modo de la app»** (o en **Personalizar** del inicio) puedes dejar el inicio con lo justo para un club: **Entreno libre**, **Carrera sprint** y **Resultados**, más **Categorías**, **Escenarios** y **Ajustes** (para volver al avanzado). En básico las carreras ya creadas se abren desde la tabla de carreras recientes del inicio. El modo avanzado sigue mostrándolo todo. Se guarda al momento y no corta el cronometraje.
- **Contraseña de acceso** (Ajustes → **Seguridad**), para que quien no conoce el programa no toque lo que no debe. Protege los botones de **Sistema** (Ajustes, Base de datos, Sincronizar catálogo, Sincronizar carrera, Conexión ecosistema, Solución de problemas) y de **Catálogo** (Pilotos, Equipos, Coches, Categorías, Escenarios), también en el propio ordenador y en la app de escritorio. El inicio y todo lo de Competición (carreras, entrenos, resultados, directo, correcciones) siguen sin contraseña. En el inicio, esos botones llevan un candado y la cabecera muestra **Entrar** o **Bloquear** (cerrar la sesión al dejar el ordenador). Tras 5 intentos fallidos, esa IP espera 30 s (el propio ordenador de PitWall nunca se bloquea). La contraseña sigue activa tras reiniciar PitWall; lo que se cierra es la sesión. Si se olvida, arranca PitWall con `PITWALL_DISABLE_PASSWORD=1` y ponla de nuevo.
- **Entrenos: «Las 10 mejores».** En **Ajustes → Preferencias → «Historial de vueltas en entrenos»** eliges si la vista **Con historial** de cada carril muestra las 10 últimas vueltas (la más reciente arriba) o las 10 mejores, de mejor a peor, siempre con su número de vuelta. Vale para entreno libre y de competición.

### Mejorado
- **Nueva carrera más sencilla.** Si entras por **Carrera sprint** o **Carrera resistencia**, el asistente ya no pregunta el tipo: el título lo dice y hay un enlace para cambiar al otro. El primer paso queda en nombre, circuito y pole; con un circuito guardado, sus carriles y la vuelta mínima se resumen en una línea. **Pasadas** y **Repetir carril** pasan a **Más opciones** (plegado), y las reglas de resistencia solo salen en resistencia. **Volver** desde los pasos siguientes ya no borra lo que habías rellenado.
- **Botones separados en el inicio:** **Carrera sprint** y **Carrera resistencia** abren el asistente con el tipo ya marcado, y **Entreno libre** y **Entreno de competición** sustituyen al antiguo «Entrenamientos».
- **Resultados rediseñados:** buscador (carrera, circuito, equipo o piloto del podio), pestañas **Todas / Sprint / Resistencia** y la última carrera destacada arriba. Cada tarjeta muestra tipo, fecha, circuito, pilotos o equipos, mangas, el podio con sus vueltas y la vuelta rápida. Abre al instante aunque haya carreras de 24 h guardadas.

### Corregido
- **Corregir vueltas con la manga en marcha se ve al momento en el directo.** Antes el cambio no aparecía hasta el siguiente cruce, y tras añadir una vuelta a mano la siguiente salía con un número de vuelta repetido. Ahora el directo y la clasificación se actualizan en cuanto guardas la corrección y la numeración sigue bien.

## [1.45.2] — 2026-10-06

### Corregido
- **Pantalla completa del directo en Windows:** el botón ponía la ventana en pantalla completa pero luego no salía de ella. Ahora entra y sale con el mismo botón, también en las ventanas abiertas aparte.

## [1.45.1] — 2026-10-05

### Corregido
- **PitWall no arrancaba en Windows («No se pudo iniciar el servidor») ni en Linux.** Los instaladores de Windows y Linux se generaban con la base de datos preparada para Mac y el servidor interno no podía abrirla. Ahora cada sistema lleva la suya.
- **La app de escritorio arranca mucho más rápido.** La librería de exportar a Excel ya no se carga al abrir PitWall, sino la primera vez que exportas. El servidor interno pasa de unos 4 s a menos de medio segundo en estar listo.
- **Si el servidor no arranca, ahora se ve el motivo.** Antes salía solo «No se pudo iniciar el servidor: Timeout» tras 15 s. Ahora el aviso muestra el error real en cuanto el servidor se cierra, se espera hasta 60 s a un arranque lento y la salida se guarda en `logs/server.log` dentro de la carpeta de datos de PitWall.

## [1.45.0] — 2026-10-05

### Añadido
- **Colores de carril personalizables.** Cada circuito puede tener sus propios colores de carril (ficha del circuito → **«Colores de los carriles»** → «Usar colores propios en este circuito»), para que la pantalla coincida con los colores pintados en la pista. Además hay una **paleta global** en **Configuración → Preferencias → Colores de carril**, que se usa cuando no hay circuito o el circuito no tiene colores propios. Se aplican en todas las pantallas: directo, TV, paneles, entrenos, pole, tandas, resultados y control de pilotos. La paleta global se guarda al momento y no reinicia la conexión del cronometraje.
- **Número del carril legible en cualquier color:** en las tarjetas del directo y del entreno el número sale en negro o en blanco según lo claro que sea el color.

## [1.44.2] — 2026-10-05

### Mejorado
- **Entrenamiento libre: los datos de la tanda se quedan a la vista al terminar.** Al acabar la tanda (fin del DS-300 o fin automático por tiempo) ya no se borran las vueltas, la media, la mejor ni el gráfico de ritmo de cada carril: se borran al dar el **siguiente GO**. El récord de pista sigue igual (solo se borra con **Reset**).
- **Vuelta a vuelta del entrenamiento más grande.** Los tiempos de la lista de vueltas de cada tarjeta crecen con el ancho de la tarjeta, así que con 6 carriles se leen casi al tamaño de Mejor / Media / Récord.

## [1.44.1] — 2026-10-04

### Corregido
- **Directo de entrenamiento:** con 6 o más carriles, Mejor / Media / Récord ya no se cortan («12....»); el gráfico de ritmo ocupa todo el alto libre de la tarjeta y la vista compacta mete 6 carriles por fila en una pantalla de 1440 px.

## [1.44.0] — 2026-10-04

### Añadido
- **Inicio personalizable.** El botón **«Personalizar»** del inicio deja elegir entre los diseños del boceto: **A + C · Mando con lanzador** (el de siempre, por defecto), **A · Centro de mando**, **B · Menú lateral + panel**, **C · Lanzador compacto** y **D · Mando con menú lateral**. La elección se guarda en el PitWall, así que la app de escritorio y cualquier navegador ven el mismo inicio.

### Mejorado
- **«Abrir enlaces en» (Ventana nueva / Esta ventana) pasa a la cabecera del inicio**, al lado de «Personalizar», en todos los diseños.

## [1.43.1] — 2026-10-04

### Añadido
- **Cambiar el estado de una carrera a mano.** En la ficha de la carrera, junto a la etiqueta de estado, el botón **«Cambiar estado»** permite pasarla a **Pendiente**, **En curso** o **Completada**. No deja cambiarlo mientras una manga de esa carrera está en marcha, y avisa si ya hay otra carrera en curso (el GO del DS va a la primera manga pendiente de cualquier carrera en curso).

## [1.43.0] — 2026-10-04

### Añadido
- **Buscador en los catálogos de pilotos, equipos y coches.** Escribe para filtrar al momento (en pilotos también por categoría), con el contador de resultados a la vista. La tecla `/` lleva al buscador y Esc lo limpia; al volver de editar una ficha, el filtro sigue puesto.
- **Gráfico de ritmo en el directo de entrenamiento.** Cada carril muestra su ritmo vuelta a vuelta, con líneas de mejor vuelta y media; al pasar por encima ves el número de vuelta, el tiempo y lo que le falta a la mejor.

### Mejorado
- **Inicio más claro y sin menú lateral.** Cabecera con un buscador **«Ir a…»** (`⌘K` / `Ctrl K`; Intro abre el primer resultado, Esc lo limpia) y el estado del DS y la IP del servidor; debajo, la franja de la carrera en curso y los accesos en mosaicos de **Competición**, **Catálogo** (con cuántos tienes de cada) y **Sistema**, el interruptor **«Abrir enlaces en»** y la tabla de **Carreras recientes**. Una barra fija abajo lista las **ventanas abiertas** para traerlas al frente o cerrarlas. Mayús + clic abre en la misma ventana.
  - La franja de la carrera en curso añade el botón **Corrección de vueltas** (de la manga en curso o la última terminada); el **líder estimado** es el mismo que el de la Clasificación estimada del directo y se actualiza en vivo; **Mangas** cuenta ya la manga que se está corriendo (1/10 desde que arranca la primera).
  - El inicio se actualiza solo cuando arranca una carrera o cambia su estado, sin recargar a mano.
- **Directo de entrenamiento renovado.** Los botones de arriba son los mismos que en el directo de carrera (GO, pausa, STOP, voz, Vista, reiniciar, pantalla completa, Volver). Cada tarjeta muestra la última vuelta y su diferencia con la mejor, la fila Mejor / Media / Récord y solo las **10 últimas vueltas**, cada una con su número. La vista compacta también enseña la última vuelta con su diferencia, Mejor / Media / Récord y el ritmo en miniatura.
- **Formulario del entreno de competición más cómodo.** Pasos numerados, buscador en el catálogo de equipos (Intro añade el primero), subir o bajar un participante de carril, **Sortear carriles**, **Vaciar todo**, aviso de nombres repetidos, botón **Orden natural** en la secuencia y una barra fija con el resumen (carriles · en pista · reserva) y **Preparar sesión**.
- **Nueva carrera más guiada.** El primer paso del asistente se ordena en bloques numerados (Datos, Pista, Formato y, solo en resistencia, Reglas de resistencia), con iconos claros. Antes de enviar avisa si falta el nombre o el tipo, o si algún circuito no tiene entre 2 y 8 carriles, y una barra fija abajo resume la carrera con el botón **Siguiente**.

### Corregido
- **En la app de escritorio, algunas secciones no se abrían desde el inicio** (por ejemplo Entrenamientos o Ajustes) si su ventana ya existía pero se había vuelto al inicio desde ella: había que cerrarla o reiniciar la app. Ahora esa ventana vuelve a la sección pedida y se trae al frente, aunque esté minimizada.

## [1.42.2] — 2026-10-04

### Corregido
- **La pantalla completa del directo se perdía en cada actualización** (al acabar el semáforo, al terminar o pausar la manga…) y había que volver a pulsar. En la app de escritorio, el botón de pantalla completa pone ahora **la ventana** en pantalla completa, que se mantiene aunque el directo se recargue. Esc y «Volver» siguen saliendo de ella. En el navegador no cambia: ahí la recarga siempre la quita y el primer toque la recupera.

## [1.42.1] — 2026-10-04

### Corregido
- **Error 500 al recibir verificaciones de PitWall Control.** Con muchas verificaciones con fotos, el envío pasaba del límite de 8 MB y fallaba («request entity too large»). Ahora las importaciones de PitWall Control (`/import/…`) admiten hasta 100 MB.

## [1.42.0] — 2026-10-04

### Añadido
- **Inicio rediseñado para el operador.** Menú lateral siempre visible con todas las secciones (Competición, Catálogo y Sistema, con sus contadores) y, arriba del todo, una **franja con la carrera en curso**: manga X de Y, tanda, **reloj de la manga en vivo**, mangas hechas, líder estimado y botones directos a **Directo, Pantalla TV, Estadísticas en vivo, Control de pilotos, Neumáticos, Registro de sucesos** y Gestionar carrera. Debajo, cuatro accesos rápidos (Nueva carrera, Entrenamientos, Resultados, Lap) y una **tabla con las últimas carreras** y su acción directa (Directo, Abrir o Resultados).
  - Sin carrera en marcha, la franja muestra la pole en curso o, si no hay, «Nueva carrera» y «Entreno libre».
  - Al empezar, terminar o pausar una manga, la página se actualiza sola.
- **Las secciones se abren en ventanas aparte**, para seguir trabajando con una manga en marcha. Cada destino tiene su propia ventana: si ya está abierta, se trae al frente sin recargarla. Un interruptor en el menú («Ventana nueva / Esta ventana») elige el comportamiento, y en la cabecera se ve cuántas ventanas hay abiertas.
  - En la app de escritorio, las ventanas nuevas se abren como la principal (sin barra de menú y con el sonido del semáforo), y los enlaces externos (GitHub, manuales) van al navegador del sistema.

## [1.41.0] — 2026-10-04

### Añadido
- **Exportar e importar una sola carrera** (Base de datos → «Exp. / Imp. carrera»). Para llevarte a tu PC la carrera que has corrido en otro club sin mover la base de datos entera. Se descarga un archivo **.pwrace** con todo: equipos, pilotos, tandas, mangas, vueltas, turnos de piloto, neumáticos, sucesos, verificaciones con fotos, pole y categorías. Al importarlo entra como **carrera nueva, al momento y sin reiniciar**, sin tocar el resto de carreras; si su circuito no existe en el PC, se crea. Una 24 h de 150.000 vueltas ocupa unos 3 MB y se importa en menos de un segundo.
  - No se puede importar dos veces la misma carrera: avisa y enlaza a la que ya tienes.
  - No se exporta una carrera con una manga sin cerrar (ciérrala o cancélala en Solución de problemas), y una carrera que venía «en curso» entra como pendiente, para que nunca se quede con el GO del DS-300 de este PC.
  - Exportar e importar esperan a que no haya una manga en marcha, como la exportación a Excel.
- **Resumen de la base de datos:** cuántas carreras, equipos, pilotos, circuitos y vueltas hay, además del tamaño del fichero.

### Mejorado
- **Configuración rediseñada con menú lateral:** Fuente de datos, Preferencias, Red local, Seguimiento online, Integraciones y Diagnóstico. Cada sección en su pantalla, con puntos de estado en el menú (cronómetro, túnel, modo debug), y vuelve a la última sección tras guardar.
  - **Barra fija de guardado** que avisa de **cambios sin guardar** y de cuáles **necesitan reiniciar** PitWall (solo la interfaz de red y HTTPS; el resto se aplica al guardar).
  - Infolap ya no dice que requiere reiniciar: se activa y desactiva al momento.
- **Mismo estilo en Base de datos** (menú: Resumen, Exp. / Imp. carrera, Copia de seguridad, Restaurar copia), **Solución de problemas** (menú: Estado, Cronometraje, Cronómetro, Mangas atascadas, Conexiones; «Estado» lista las incidencias con un botón para ir a cada una), **Sincronizar carrera** (menú: Enlace maestro/esclavo, Desde el maestro, Desde fichero, Comparar DS↔BART), **Conexión ecosistema** y **Sincronizar catálogo** (con barra fija «Se aplicará a N carreras»).
- Subir una copia de la base de datos completa usa ahora el botón rojo de peligro, para no confundirlo con descargarla.

### Corregido
- **Los avisos de Solución de problemas no se veían** («Boundary de tanda limpiado», «Manga reseteada»…).
- **Los avisos salían repetidos** en Configuración, Base de datos, Sincronizar carrera, Conexión ecosistema y Sincronizar catálogo.

## [1.40.0] — 2026-10-04

### Añadido
- **Tarjetas del directo rediseñadas, legibles de lejos.** La **última vuelta** va en grande con el **total de vueltas** al lado, y debajo mejor vuelta, media, Gap V y vueltas de la manga. Las cifras se ajustan solas al tamaño de cada tarjeta, así que no se pisan con 6, 24 o 40 equipos. La última vuelta sale en **morado con «RÉCORD CARRERA»** si es la vuelta rápida de la carrera y en **azul con «BOXES»** si fue una parada (antes salía en rojo como una vuelta lenta).
- **Piloto al volante en las tarjetas**, con una **barra del tiempo que lleva conducido en la carrera** frente al máximo por piloto (ámbar desde el 85 %, rojo si lo pasa). Si un carril no ha fichado, aparece **«SIN PILOTO»** mientras la manga está en marcha.
- **Avisos en cada tarjeta:** salidas, **paradas en boxes («PIT 2»)** y **juegos de neumáticos usados sobre el total («4/12»)**. Una parada o un cambio de neumáticos recién hechos se resaltan durante unos segundos.
- **Vista por filas a dos columnas** cuando los equipos no caben en una: se ven **todos a la vez** (hasta 40 en una pantalla de 1080p), cada columna con su cabecera, y los que descansan en su posición. En carreras con control de pilotos, cada fila lleva **el piloto fijo debajo del equipo** (ya no se alterna con el nombre del equipo).
- **Clasificación estimada al lado también en la vista de tarjetas**, con el mismo botón que en filas. Con el panel abierto, las tarjetas quitan mejor, media y Gap V (ya están en la clasificación) y mantienen las **vueltas de la manga** bajo el total.
- **Ajustes → «Orden del directo»:** ordenar tarjetas y filas por **clasificación estimada** (como hasta ahora) o por **vueltas reales** (a igualdad, menos tiempo total). Con vueltas reales, el Gap V no se muestra en tarjetas ni filas.

### Mejorado
- **Cabecera del directo más compacta:** relojes, tanda, manga y estado en una sola línea y botones solo con icono (salvo PAUSE, STOP, GO, REANUDAR y «Tanda N»). Pasa de 143 a 80 px de alto, que ganan las tarjetas y las filas.
- **Nuevo aspecto de la clasificación estimada:** podio oro/plata/bronce, flecha que compara la posición estimada con la de vueltas reales, bandera y nombre en fuente estrecha, y atenuados los que no corren esta manga. **Caben siempre todos los equipos** sin pasar de página.
- **Se quita la vista «Cuadrícula compacta»:** era igual que «Tarjetas con detalles» con menos datos. Quien la tuviera elegida, o un enlace con `?view=2`, abre las tarjetas.
- **Tarjetas de descanso** con una disposición fija (posición, equipo, vueltas y «DESCANSO x/y»).
- **Gap V sin ceros de relleno:** «-6» y «-0.5» en lugar de «-6.00» y «-0.50».

### Corregido
- **Tras recargar el directo en pantalla completa, los botones necesitaban dos clics:** el primero solo volvía a pantalla completa. Ahora un clic en un botón hace su acción a la primera; la pantalla completa vuelve al tocar una zona sin botones o pulsar una tecla.
- **La bandera vasca salía como texto («_SVG_EUS_») en el directo**, y las demás banderas no se veían en Windows. Ahora se pintan como imagen.
- **«Tarjetas con detalles» con pocos carriles** mostraba las cifras diminutas dentro de cajas enormes.

## [1.39.2] — 2026-10-04

### Corregido
- **En modo simulación la manga no terminaba nunca.** Al acabar el tiempo seguía en carrera indefinidamente. Ahora se cierra **justo al agotarse el tiempo**, como en una carrera real. Con la caja DS-300 y con la carrera simulada a partir de una grabación no cambia nada.
- **En simulación y con BART no aparecía el botón GO al terminar una manga**, así que no había forma de arrancar la siguiente desde el directo. Ahora la manga terminada muestra el **GO (con su duración)** para la **siguiente manga pendiente**, también si es la primera de la tanda siguiente, y al ponerse verde el semáforo la pantalla salta sola a ella.

## [1.39.1] — 2026-10-03

### Corregido
- **El Registro de sucesos mezclaba las mangas de tandas distintas.** En carreras con varias tandas, la caja «Manga 1» juntaba las mangas 1 de todas las tandas (y así con cada número), así que parecía que solo salían las de la primera tanda y la hora no decía de qué día era. Ahora hay **una caja por manga real**, titulada **«Tanda N · Manga M»** cuando la carrera tiene más de una tanda, con el **día y la hora de arranque** (p. ej. «vie 2/10 · 21:07»), ordenadas de la más reciente a la más antigua; se abre desplegada la manga que está en marcha.

## [1.39.0] — 2026-10-03

### Añadido
- **Clasificación estimada al lado de las filas, como en TicTac.** En el directo de la manga, un botón nuevo en la barra (junto a «Vista», con icono de panel lateral) abre y cierra la clasificación estimada acoplada a la derecha. Funciona en la vista **«Filas horizontales»** y PitWall recuerda si la dejaste abierta en cada carrera.
- **El panel se ajusta solo.** De entrada usa el **ancho justo** para que se lean los nombres enteros (como mucho el 40% de la pantalla), con las columnas **#, participante, V. Proy.** (vueltas estimadas), **Total** (vueltas reales) y **Media**. La letra se adapta al alto para que quepan todos; si aun así no caben, pasa de página cada 20 s. Si **arrastras el borde** eliges tú el ancho (y, si sobra sitio, aparecen también **Gap V** y la tendencia); con **doble clic en el borde** vuelve al ancho automático.
- **Enlaces para pantallas fijas de sala o TV:** añadiendo `?side=standings` (panel abierto) o `?side=none` (cerrado) y `?view=1`, `?view=2` o `?view=3` (vista) a la dirección del directo, esa pantalla arranca siempre así, sin cambiar lo que tengas guardado.

### Mejorado
- **«Filas horizontales» se ve bien a cualquier tamaño de ventana.** El tamaño de letra se calcula según el espacio real de cada columna: las cifras ya no se pisan entre sí (antes, a media pantalla, se solapaban) y el **nombre del piloto tiene prioridad** y se ve entero (antes se cortaba aunque sobrara sitio). En ventanas muy estrechas se ocultan primero **Gap V**, luego **VLT** y luego **ÚLTIMA**.
- **Barra de botones más compacta en pantallas de menos de 1400 px de ancho:** Repetir, voz, Vista y Volver se quedan solo con su icono para que la barra no se desborde.

### Corregido
- **«Volver» activaba la pantalla completa en vez de volver** cuando se había salido de pantalla completa con Esc o con el botón de la ventana.
- El botón de **pantalla completa mostraba sus dos iconos a la vez**.
- Con muchos carriles en filas, **la última fila de cada página salía cortada**.
- Los **nombres se cortaban con «…» en plena carrera** al aparecer el aviso ⚠ de salidas (o 🔧 / 🛞).

## [1.38.3] — 2026-10-03

### Corregido
- **El tiempo total de la 1ª manga ya respeta los atascos en la salida.** Para que el tiempo total sea justo, PitWall cambia el primer cruce (el tramo desde la parrilla hasta la línea) por la media normal del piloto. Lo hacía siempre, también cuando el coche se había quedado atascado en parrilla: en Modena llegó a convertir **468 s perdidos de verdad en unos 10 s**. Ahora solo hace ese cambio si la salida es **más corta que la vuelta mínima de la pista** (o, si la pista no tiene vuelta mínima, que la media del piloto); una salida más larga es tiempo perdido de verdad y se cuenta tal cual.
- Solo afecta al cruce de salida de la 1ª manga (no a la primera vuelta tras una pausa) y se nota en el **tiempo total** y en los **desempates a igualdad de vueltas**.

## [1.38.2] — 2026-10-03

### Corregido
- **En Windows, los campos de texto dejaban de admitir escritura** al azar en cualquier pantalla y había que cerrar y volver a abrir la ventana. Lo provocaba un fallo de Electron: después de cualquier ventana de confirmación («¿Seguro que…?»), la ventana se quedaba sin foco de teclado, y se notaba más tarde, a menudo ya en otra página. Ahora PitWall devuelve el foco a la ventana en cuanto se cierra la confirmación. En macOS no pasaba y no cambia nada.

## [1.38.1] — 2026-10-03

### Mejorado
- **«Editar tanda» muestra los participantes ordenados por carril** (1, 2, 3…), con los **descansos al final**. Antes salían en el orden de la rotación de carriles (p. ej. 1, 3, 5, 6, 4, 2), lo que hacía difícil encontrar a cada uno. Solo cambia cómo se ven: al guardar, cada participante sigue en el mismo carril que tenía.

## [1.38.0] — 2026-10-03

### Mejorado
- **Las salidas de pista ahora cuentan igual que las «vueltas lentas» de TicTac.** Es **salida** toda vuelta que tarde **más que la vuelta rápida de ese piloto en ese carril durante la manga + 1,5 s**, incluida la primera vuelta (antes se comparaba con la media limpia + 1,7 s). Si además tarda el doble de su media limpia o más, sigue siendo **parada en boxes (🔧)**. Las vueltas que repone PitWall (bandera, caída de conexión) nunca cuentan como salida. Comparado con TicTac en **RESISLEMANS 1**, las salidas pasan a coincidir casi pista a pista.
- **En directo, las salidas pueden aparecer en vueltas ya pasadas.** Como la vuelta rápida va bajando durante la manga, cuando un piloto la mejora PitWall revisa sus vueltas anteriores en ese carril y marca como salida las que ahora quedan por encima del límite (p. ej. con mejor 10,20 s una vuelta de 11,50 s no es salida; si luego hace 9,80 s, sí lo es). Al cerrar la manga se repasa todo con la vuelta rápida definitiva. Esto cambia el número de salidas en el directo, en Resultados y en PitWall Lap, y las cifras «limpias / sin salidas» (media limpia, ritmo limpio, consistencia).
- **La coma y el desempate no cambian**, y **las carreras ya corridas se quedan como estaban**: la regla nueva vale para las próximas.

## [1.37.3] — 2026-10-03

### Corregido
- **Vueltas de más en algunos arranques de manga con el DS-300.** Cuando todos los coches cruzan a la vez al empezar, el DS-300 manda una ráfaga de avisos que a veces llegaba partida a PitWall. En esos casos PitWall podía **contar una vuelta de más** (incluso anotar cruces en carriles que no existen) o **perder cruces** que luego reponía al final como vueltas de bandera. Ahora PitWall recompone bien esas ráfagas, descarta los trozos sueltos y no cuenta dos veces un mismo aviso repetido.
- **Una vuelta fantasma pasada a otro carril podía acabar contando para los dos.** Al cerrar la manga (o tras una caída de conexión), PitWall reponía en el carril de origen una vuelta de bandera que en realidad ya se había asignado al otro carril. Ahora esa vuelta cuenta solo para el piloto al que se asignó.
- Se detectó comparando con **TicTac** los resultados de **RESISLEMANS 1** (PitWall daba 9 vueltas más). Las carreras ya corridas no cambian: el arreglo vale para las próximas.

## [1.37.2] — 2026-10-03

### Corregido
- **Al traer los resultados a PitWall Control, llegaban las posiciones de cada tanda en vez de la clasificación final.** Cada tanda empezaba otra vez desde el 1, así que Control daba los puntos del ganador (y del segundo, del tercero…) a un piloto de cada tanda. Ahora «Traer resultados de PitWall» recibe la **posición en la clasificación final de la carrera**, la misma que ves en Resultados (con el desempate oficial), y Control reparte los puntos correctamente. La vista previa sigue mostrando en qué tanda corrió cada uno.

## [1.37.1] — 2026-10-02

### Corregido
- **La ventana «Clasificación General» se quedaba atrasada al acabar la manga.** Mostraba hasta 4 vueltas menos que el directo y que los resultados para quien corría la última manga: le faltaba la última vuelta y las vueltas de bandera que PitWall repone al cerrar (las que el DS-300 contó con el circuito ya cerrado). Ahora la ventana se recarga sola al terminar la manga y también cuando se reponen vueltas, así que muestra el total real. Los resultados guardados siempre fueron correctos.

## [1.37.0] — 2026-10-02

### Añadido
- **Seguimiento de rivales en PitWall Lap.** En el panel del equipo hay una sección nueva, **«Seguimiento · mangas terminadas»**, con una tarjeta para tu equipo (marcada **Tú**) y otra por cada rival que sigas (hasta **5**). Cada tarjeta muestra, carril a carril y en total: **vueltas**, vuelta **rápida**, **media** (con salidas) y media **limpia** (sin salidas). Solo cuentan las mangas ya terminadas: la que está en curso no entra hasta que se cierra.
- Los rivales se eligen en **«Elegir equipos a seguir (hasta 5)»** y se guardan **para todo el equipo**: todos los móviles del mismo box ven la misma lista y se actualizan solos cuando alguien la cambia.
- La **app móvil PitWall Lap** también puede leer el seguimiento y cambiar la lista (`/api/mobile/races/:id/tracking`). Para cambiarla pide el **PIN del equipo** de la hoja de PINs, salvo que la carrera tenga el PIN desactivado.

## [1.36.2] — 2026-09-13

### Corregido
- **Vuelta fantasma asignada al carril equivocado con varios circuitos.** Con el agrupador DS-300 o varios Masters BART (varias pistas físicamente independientes en la misma carrera), la asignación automática de un cruce "vuelta fantasma" podía certificarse con el fantasma de OTRO circuito, algo físicamente imposible (los carriles de cada pista no se cruzan entre sí). Ahora solo se emparejan fantasma y cruce si son del mismo circuito.

## [1.36.1] — 2026-09-11

### Corregido
- **Vuelta rápida de la carrera de prueba «Llinars 24h simulada».** Aparecía una vuelta imposible de 11,670s que en realidad era ruido del sensor (vuelta fantasma), no una vuelta real. Ajustado el umbral que descarta estas vueltas al reconstruir la carrera a partir de las tramas originales; ahora la vuelta rápida sale correcta (14,348s, coincide exacto con el registro oficial de la carrera real). No afecta a la clasificación general.

## [1.36.0] — 2026-09-11

### Añadido
- **La rejilla de gap ya muestra la hora real de cada manga.** En Resultados → *Gap (rejilla)*, debajo de cada cabecera «M1», «M2»... ahora aparece la hora a la que arrancó esa manga (en tu hora local; al pasar el ratón se ve la fecha y hora completas). En carreras largas (24h) que cruzan la medianoche, la cabecera de la manga donde cambia el día se resalta en **dorado** para verlo de un vistazo. Pensado para poder cruzar la rejilla con sucesos reales conocidos por hora.

### Corregido
- **Zona horaria de la carrera de prueba «Llinars 24h simulada».** El script que la genera guardaba la hora local de Llinars (verano, UTC+2) como si ya fuera UTC, así que las horas se veían 2h adelantadas. Ya guarda la hora correcta.

## [1.35.1] — 2026-09-11

### Corregido
- **«Exportar para GitHub» ya dibuja las gráficas.** La exportación de resultados a un HTML autocontenido (para publicarlo en GitHub Pages u otro sitio sin depender del servidor de PitWall) buscaba una versión antigua de Chart.js que ya no se usa, así que nunca la encontraba y el gráfico se quedaba con una referencia a un fichero que solo existe dentro de la app —resultado: ninguna gráfica se dibujaba (gap al líder, progresión, posiciones). Ahora se inserta el Chart.js correcto y también se retira una referencia a las fuentes del servidor que tampoco existía en el export, así que el HTML exportado ya no depende de nada externo.

## [1.35.0] — 2026-09-08

### Mejorado
- **La exportación a Excel ya no puede frenar el cronometraje.** Generar el Excel de resultados de una carrera larga es la operación más pesada de la app (decenas de miles de filas con formato más la compresión del fichero), y hasta ahora corría en el mismo hilo que atiende al cronómetro: hacerlo con una manga en marcha podía partir una trama y perder un cruce. Ahora:
  - **No se deja exportar a Excel mientras hay una manga viva** (corriendo o en pausa). Los tres botones de Excel —resultados, puntos de clasificación e informe de turnos— avisan de que hay que detener la manga o esperar a que termine la carrera. Con la manga parada o la carrera finalizada funcionan igual que siempre.
  - **Si una exportación estaba en curso y arranca una manga** (por ejemplo se lanzó entre mangas y llega el GO del cronómetro), esa exportación se cancela automáticamente para dejar el hilo libre para las vueltas. Quien la pidió recibe el aviso y puede repetirla al acabar.

## [1.34.2] — 2026-09-07

### Mejorado
- **Nuevo índice en la base de datos para los cálculos de estadísticas de toda la carrera.** Las consultas que recorren todas las vueltas para sacar el ritmo medio, la consistencia y el progreso manga a manga de cada equipo tenían que leer fila por fila la tabla completa. Con un índice que ya las cubre, sobre una carrera de 24 h con 160.000 vueltas bajan a la mitad o menos (p. ej. la del progreso, de 78 ms a 35 ms). Ayuda sobre todo en PCs poco potentes: el hilo auxiliar recalcula más rápido y los datos van más frescos. El índice se crea solo al arrancar (ocupa ~1/3 de lo que ocupa la tabla de vueltas).

## [1.34.1] — 2026-09-07

### Mejorado
- **En equipos poco potentes, el arranque de cada manga tampoco da un tirón.** Los tres cálculos que solo se hacen una vez por manga (la corrección de la vuelta de salida, la clasificación proyectada y los agregados de toda la carrera) se preparaban en el primer cruce; en un PC lento eso podía ser un parón de más de un segundo justo al empezar. Ahora se preparan durante la cuenta atrás del semáforo —cuando no hay ningún coche cruzando— y el hilo auxiliar tiene los datos listos antes de la primera vuelta. En la prueba de estrés simulando una máquina a media potencia (24 h, 160.000 vueltas, ~140 dispositivos) no queda **ningún** parón capaz de perder un cruce (antes quedaba 1, el del arranque).

## [1.34.0] — 2026-09-07

### Mejorado
- **La página de estadísticas en vivo tampoco frena ya el cronometraje.** Siguiendo lo que se empezó en la v1.33.0 con la clasificación proyectada: los cálculos que recorren toda la carrera para las estadísticas en vivo (ritmo medio, consistencia y progreso manga a manga de cada equipo) —la otra operación pesada, ~250 ms sobre una carrera de 24 h— pasan también al hilo aparte. El hilo principal sirve el último resultado y pide uno nuevo en segundo plano, sin quedarse bloqueado aunque haya muchas pantallas de estadísticas abiertas a la vez. En la misma prueba de estrés (24 h, 160.000 vueltas, ~140 dispositivos) los parones capaces de perder un cruce bajan de 5 a 1 (y ese único parón es el arranque, no ocurre en carrera). El resultado que ve el espectador es idéntico al de antes. Si el hilo auxiliar no está disponible, todo se calcula como hasta ahora.

## [1.33.1] — 2026-09-07

### Corregido
- **El filtro «Completada» de la lista de carreras ya cuenta bien.** La lista comparaba el estado de la carrera con `completed`, pero PitWall guarda las carreras terminadas como `finished`: el contador de la pestaña salía siempre en 0, el filtro no mostraba ninguna carrera y la etiqueta de la tarjeta enseñaba el texto crudo «finished» en vez de «Completada». Ahora los tres puntos usan el estado real.

## [1.33.0] — 2026-09-07

### Mejorado
- **El cálculo de la clasificación proyectada ya no frena el cronometraje cuando hay muchas pantallas conectadas.** La estimación de "dónde va a acabar cada equipo" (que suma vueltas reales más el tiempo restante dividido por la media) es la operación más pesada de PitWall en una carrera larga, y hasta ahora se hacía en el mismo hilo que atiende al DS-300: con decenas de móviles, paneles de Lap web y pantallas de estadísticas pidiéndola a la vez, esos cálculos podían durar lo bastante como para partir una trama del cronómetro y perder algún cruce. Ahora ese cálculo corre en un hilo aparte y el hilo principal solo sirve el último resultado ya calculado, así que el cronometraje sigue fino aunque toda la sala esté mirando la clasificación. En una prueba de estrés equivalente a una carrera de 24 h con 160.000 vueltas y ~140 dispositivos conectados, los parones capaces de perder un cruce bajaron de 44 a 5.
- **Menos trabajo repetido al registrar cada vuelta.** La corrección de la vuelta de salida repasaba toda la carrera en cada cruce aunque el dato no hubiera cambiado; ahora ese repaso solo se rehace cuando de verdad puede haber cambiado algo, lo que aligera aún más el proceso en carreras con muchas vueltas.

## [1.32.0] — 2026-09-07

### Añadido
- **Sincronizar catálogo con carreras pendientes.** Nueva página `Sistema → Sincronizar catálogo` (y atajo «Actualizar desde catálogo» en el menú de la ficha de carrera) que vuelca los cambios del catálogo de equipos —pilotos y país— a las carreras que **aún no han arrancado ninguna manga**, sin tener que pasar por «Editar tanda». Empareja equipos por nombre, deja la plantilla de la carrera idéntica al catálogo (añade y quita pilotos) y muestra un diff antes de aplicar. No toca la parrilla ni añade/elimina equipos, y solo actúa sobre carreras en formato equipos. La categoría no se sincroniza porque ya se lee siempre del catálogo.
- **El PIN de acceso de Lap web se puede desactivar por carrera.** Interruptor en la hoja de PINs (`/lap/:raceId/pins`): con el PIN desactivado, cada equipo abre su panel de timing solo eligiéndose en la lista, sin teclear PIN (útil en eventos internos). Los PINs se conservan por si se reactiva. El ajuste viaja también al esclavo BART al sincronizar la carrera.

### Mejorado
- **La ficha de una carrera es accesible mientras hay una manga en curso.** Antes redirigía siempre al directo; ahora muestra el estado de la carrera con un enlace «Manga N» para entrar al directo cuando se quiera. Se mantienen los demás candados (no se puede arrancar una segunda manga con otra corriendo, y al dar GO desde la ficha sigue saltando sola al directo).

### Corregido
- **En el control de pilotos, el check verde tras escanear un QR desaparecía al instante.** La propia estación se recargaba ~300 ms después de escanear (por el eco del fichaje vía socket), cortando la confirmación grande. Ahora ese ✓ dura 7 s y la recarga de la estación que ha escaneado se aplaza hasta que termina; las demás pantallas se refrescan a los 2,5 s.

## [1.31.0] — 2026-08-25

### Añadido
- **El asistente de carrera simulada admite repetición de carril y varias pasadas**, igual que el flujo normal de creación de carreras. Al confirmar el análisis de las tramas se pueden indicar "Pasadas" y "Repetir carril" (mismos campos `race.passes`/`race.lane_repeat` de siempre), de modo que resultados, live-stats y la exportación a Excel desglosan las vueltas por manga/pasada sin ningún cambio adicional. El asistente valida que el nº de mangas resultante (carriles + descansos × pasadas × repetir carril) coincida con el nº de GO detectados en las tramas antes de crear nada, porque el reproductor indexa cada manga por su turno de rotación y una descuadre le haría perder la correspondencia.

## [1.30.3] — 2026-08-24

### Corregido
- **La exportación a Excel sumaba en una sola celda las vueltas de un carril repetido**, en vez de separarlas por manga como ya hacía la pantalla de resultados. Las hojas "Por carril" y "Comparativa" del Excel ahora reproducen el mismo desglose por ocurrencia (carril × manga) que la web cuando la carrera tiene repetición de carril o varias pasadas.
- **Las tandas creadas desde el flujo de pole ignoraban la repetición de carril de la carrera.** Al generar el calendario no se le pasaban `race.passes`/`race.lane_repeat`, así que una carrera con repetición de carril activada generaba solo la mitad de las mangas necesarias si la tanda se creaba por pole en vez de por el flujo normal de "Nueva tanda".

## [1.30.2] — 2026-08-24

### Corregido
- **El corrector de vueltas y el registro de sucesos no distinguían la vuelta "de final de bandera" de una reposición por caída de conexión.** Cuando el DS-300 cuenta un cruce justo al caer la bandera (llega con el circuito ya cerrado y se descartaba en directo), PitWall la repone con la media del carril igual que hace con las vueltas perdidas en una caída — pero son dos situaciones distintas: una es un corte real, la otra pasa en toda manga normal. Ahora el corrector las separa en dos categorías ("repuestas (estimadas)" en morado vs. "final de bandera" en azul) y la de final de bandera también queda registrada en el registro de sucesos de la manga (antes ninguna de las dos aparecía ahí).

## [1.30.1] — 2026-08-20

### Corregido
- **Con BART, un entrenamiento que se acababa el tiempo se quedaba "activo" para siempre.** El DS-300 avisa solo cuando se agota el tiempo de una sesión (para volver a standby y poder pulsar GO de nuevo), pero BART no manda ese aviso (lleva su propio reloj interno). Ahora el entrenamiento (libre y de competición) tiene su propio respaldo por tiempo, igual que ya tenía el modo Carrera, así que con BART también vuelve solo a standby al agotarse el tiempo.
- **Tras ese auto-fin (o tras rotar sola de tanda en un entrenamiento de competición), el botón GO no reaparecía** aunque el servidor ya estuviera listo para arrancar de nuevo — había que recargar la página a mano. Ahora la pantalla se refresca sola en ese momento, igual que ya hacía al pulsar GO.

### Mejorado
- **El campo de duración del GO en entrenamiento recuerda el último valor usado**, en vez de volver siempre a "10" minutos.
- Se etiqueta con el texto "Tiempo" el campo de duración del GO en entrenamiento, antes solo tenía un tooltip.

## [1.30.0] — 2026-08-20

### Añadido
- **Soporte para varios cronómetros BART independientes en la misma carrera.** Con más de un Master BART físico (por ejemplo `BART_TRACK1`, `BART_TRACK2`, `BART_TRACK3`, cada uno cronometrando su propio tramo de carriles), Ajustes solo dejaba configurar uno y los carriles de los demás nunca recibían cruces. Ahora la sección BART de Ajustes es una lista: añade una fila por cada Master con su nombre BLE y su nº de carriles, y PitWall se conecta a todos y numera los carriles de corrido (Master 1 → 1-8, Master 2 → 9-16…), igual que ya hacía con varias cajas DS-300.

### Corregido
- **Con varios Master BART activados a la vez, ninguno llegaba a conectar.** El escaneo Bluetooth es un único recurso compartido del proceso; al intentar conectar a varios Master en paralelo, cada uno se pisaba el escaneo de los demás y todos se quedaban reintentando sin encontrar nunca su cronómetro. Ahora el escaneo BLE se coordina entre todos los Master configurados, así que cada uno encuentra el suyo sin interferir con el resto. Verificado con hardware real: tres Master BART conectando a la vez y cruces correctos en sus 24 carriles.

## [1.29.1] — 2026-08-17

### Mejorado
- **El aviso de vuelta al público ahora se agrupa bajo mucha carga, en vez de disparar uno por cruce.** Con mucho público conectado, cada cruce de meta enviaba su propio aviso en el acto por el directo; ahora, si el servidor está ocupado, varios cruces cercanos se agrupan en un mismo aviso (nunca se pierde ninguno, solo puede llegar con un pequeño retraso agrupado con otros). Con poco público, el comportamiento es idéntico a antes: cada cruce llega al instante. No afecta al cronometraje ni al recuento de vueltas.
- **El resumen de equipo de Lap web, en el sondeo de respaldo, pasa de 5 a 10 segundos.** Ese sondeo es solo la red de seguridad por si falla el aviso en directo; como el aviso en directo ya refresca al instante, no hacía falta comprobarlo cada 5 segundos.

## [1.29.0] — 2026-08-17

### Añadido
- **Pole: saltar a quien no está en su turno.** Nuevo botón "No se presenta" en la pantalla de cronometraje de pole: al primer salto, el participante se manda al final de la cola y tendrá otra oportunidad cuando le vuelva a tocar; si se le vuelve a saltar sin haber llegado a correr, se marca como **Ausente** de verdad. Los ausentes ya no compiten por la pole con un 0.00 como si fuera la vuelta más rápida: aparecen en su propio bloque, separado, tanto en la clasificación en vivo como en los resultados finales.

## [1.28.6] — 2026-08-17

### Corregido
- **El "Gap V" de las tarjetas del directo ya no podía divergir del que se ve en la tabla "Clasificación" del sidebar.** Eran dos cálculos distintos que en algún caso raro no coincidían y hacían que el líder (P.1) no mostrara "—" como cabía esperar. Ahora las tarjetas usan el mismo gap ya calculado para la tabla, así que siempre son el mismo número.

## [1.28.5] — 2026-08-17

### Mejorado
- **Lap web y live-stats aguantan mejor bien avanzada una carrera de 24h.** Dos vistas (el resumen de equipo de Lap web y el "Gap de vueltas" de live-stats) recalculan un agregado de TODA la carrera acumulada hasta ahora, no solo de la manga en curso — cuanto más avanzada la carrera, más caro ese cálculo. Ambas ya tenían caché, pero con un tiempo de vida fijo de 1 segundo: bien al principio, insuficiente pasadas muchas mangas, cuando recalcular una vez por segundo por sí solo puede saturar el proceso. Ahora el tiempo de vida de la caché crece con el número de mangas ya corridas (hasta 10 s con muchas), sin que se note en pantalla. Detectado con un perfil de CPU (`node --prof`) bajo una carrera de 48 mangas/24 carriles con 30-180 espectadores simulados en Lap web: eliminó los errores HTTP y redujo a la mitad la latencia típica de live-stats bajo esa carga. No afecta al cronometraje ni al recuento de vueltas.

## [1.28.4] — 2026-08-16

### Mejorado
- **Menos trabajo de sesión en cada petición, bajo mucha carga de espectadores.** Un middleware interno tocaba (y por tanto reescribía) la sesión en TODAS las peticiones, aunque el 99,9% nunca tenían un mensaje pendiente que mostrar — con el polling de Lap web y live-stats (cientos de peticiones por segundo con muchos espectadores conectados a la vez) eso suponía muchas escrituras de sesión de sobra, identificado con un perfil de CPU bajo carga simulada de 600 espectadores. Ahora solo se toca la sesión cuando de verdad hay algo que mostrar; el comportamiento para el usuario es idéntico. No afecta al cronometraje.

## [1.28.3] — 2026-08-15

### Corregido
- **El margen de la v1.28.2 no bastaba con congestión severa.** Verificado contra la máquina real de la 24h de Llinars con 600 espectadores simulados: con picos de latencia de hasta ~31s (red real, no en local), el margen fijo de 15s del temporizador de auto-fin se quedaba corto y se seguían perdiendo vueltas. Ahora, además del margen, **cada cruce real de un circuito reinicia su propio temporizador de auto-fin** — así el respaldo por tiempo agotado cuenta el tiempo desde el ÚLTIMO cruce visto de ese circuito, no desde el inicio de la manga, y nunca dispara mientras sigan llegando cruces (aunque lleguen tarde). Solo se activa tras un silencio real del circuito, sea cual sea el nivel de congestión del servidor. Reverificado en local (24 carriles, 600 espectadores): recuento de vueltas idéntico con y sin carga.

## [1.28.2] — 2026-08-15

### Corregido
- **Cronometraje: ya no se puede perder la última vuelta de un circuito al final de una manga.** Cada circuito tiene un temporizador de seguridad que lo cierra por tiempo si su caja nunca manda la trama de fin (para que una caja averiada no cuelgue la manga para siempre) — pero corría contra el reloj real del servidor, compitiendo con la llegada de la trama de fin de verdad. Si el procesado de esa trama se retrasaba aunque fueran unos segundos (por ejemplo con mucha gente conectada a estadísticas en directo a la vez), el temporizador de seguridad podía adelantarse, cerrar el circuito, y la última vuelta legítima que llegaba justo después se descartaba sin ningún aviso. Ahora ese temporizador tiene un margen de 15 segundos: la trama de fin real siempre gana esa carrera salvo que el circuito esté genuinamente parado. Detectado y verificado con una prueba de estrés de 24 carriles y 600 espectadores simulados en los tres canales (app, Lap web, estadísticas en directo).
- Corregido también un fallo relacionado en "carrera simulada" (la función de pruebas sin hardware DS-300): al reponer vueltas perdidas por un corte de cable usaba el reloj del servidor en vez del de la propia trama, lo que bajo carga podía descuadrar el recuento de vueltas de la simulación.

## [1.28.1] — 2026-08-13

### Corregido
- **El instalador de macOS ya muestra el icono de PitWall en Finder.** El fichero `.dmg` generado al construir la app para Mac se veía en Finder con el icono genérico de "imagen de disco", aunque el icono de PitWall sí aparecía correctamente al abrirlo (dentro del volumen montado). Ahora el propio instalador `.dmg` también lleva el icono de la app.

## [1.28.0] — 2026-08-12

### Añadido
- **Elegir equipos del catálogo con un toque, en dos sitios más.** Además del autocompletado de texto que ya sugería equipos al escribir, ahora aparece un panel con una **tarjeta por cada equipo del catálogo** (nombre y nº de pilotos) para añadirlo de un clic, sin teclear nada:
  - En el paso **Participantes** del asistente de nueva carrera (cuando la carrera tiene **Pole**), un clic en una tarjeta rellena el siguiente hueco libre con el nombre del equipo **y sus pilotos**.
  - En **Entrenamiento de competición**, un clic en una tarjeta pone al equipo en el siguiente carril libre.
  Las tarjetas ya usadas se atenúan y dejan de poder pulsarse; si el equipo no está en el catálogo, se sigue pudiendo escribir su nombre a mano (el botón pasa a llamarse **"+ Añadir equipo a mano"** en el asistente, para dejar claro que el catálogo es ahora el camino más rápido).

## [1.27.0] — 2026-08-12

### Añadido
- **Restaurar una copia de seguridad desde la propia app.** La tarjeta "Importar copia" de `/database` (Base de datos) ya no es un aviso de "próximamente": ahora se puede subir un archivo `.db` (descargado antes con "Descargar copia de seguridad", de este PC o de otro) para restaurar todos los datos. La subida se valida al momento (tiene que ser realmente una base de datos SQLite) y queda pendiente sin tocar nada: se aplica en el siguiente arranque de PitWall —hay que cerrarlo del todo y volver a abrirlo—, momento en el que se guarda automáticamente una copia de seguridad de los datos que había antes, por si hace falta deshacer. Se puede cancelar una importación pendiente en cualquier momento antes de reiniciar.

### Corregido
- **Las banderas de país de los equipos ya se ven en Windows.** Desde la v1.26.0, en algunos PC con Windows solo se veían la senyera de Catalunya y la ikurriña de Euskadi: el resto de banderas (~99 países) no aparecían porque Windows, salvo en builds muy recientes, no compone el emoji de bandera y muestra el código de dos letras en texto o nada. Ahora esas banderas se dibujan siempre como icono (igual que ya pasaba con Catalunya y Euskadi), así que se ven igual en cualquier sistema operativo.

## [1.26.0] — 2026-08-12

### Añadido
- **Bandera de Euskadi (ikurriña), junto a la de Catalunya.** El selector de país de los equipos no tenía forma de representar la ikurriña —no existe como emoji Unicode, igual que la senyera—, así que se añade como una segunda "bandera dibujada" en el mismo selector: al elegir "Euskadi" aparece la ikurriña (fondo rojo, aspa verde, cruz blanca) en la ficha del equipo, en la tabla de `/teams`, en el importador CSV (también reconoce "país vasco", "euskadi", "euskal herria", "vascongadas" o "basque country" al importar) y en las pantallas de entrenos y de asignación de carriles.
- **Exportar los QR de los pilotos agrupados por equipo.** Nuevo botón «Exportar QR» en `/teams` que abre en una pestaña nueva una página lista para imprimir con el código QR de cada piloto del club, agrupados por equipo (nombre y categoría como cabecera de cada bloque). Los equipos sin pilotos se marcan como «Sin pilotos», y los miembros de equipo que todavía no tienen un piloto del club vinculado se marcan «⚠️ sin perfil» en vez de mostrar un QR. Complementa a la exportación ya existente de todos los pilotos sin agrupar.

### Mejorado
- **Las categorías de equipo, en `/teams`, ya se distinguen por color.** El indicador de categoría de cada equipo era siempre morado, sin distinción; ahora usa la misma paleta de colores por categoría que ya pinta el directo y la clasificación Le Mans (el mismo color para la misma categoría en toda la app).
- **La columna de país de `/teams` ya no se queda en blanco.** Los equipos sin país asignado mostraban esa celda vacía; ahora muestran un icono 🌐 atenuado a modo de aviso, para distinguir de un vistazo "sin país" de "cargando".

## [1.25.11] — 2026-08-11

### Añadido
- **Estadísticas en vivo: carril y piloto en la clasificación de la manga actual.** La tabla "Clasificación de manga actual" de `/races/:id/live-stats` muestra ahora el carril de cada participante y, en carreras por equipos, el piloto que lleva el carril ahora mismo (el turno más reciente registrado en esta manga, mismo origen que el directo). En carreras individuales no aparece la columna de piloto, porque el participante ya lo es.

## [1.25.10] — 2026-08-11

### Corregido
- **Estadísticas en vivo: al dar el GO, la pantalla ya no se quedaba mostrando la manga anterior como "finished".** La caché de `/races/:id/live-stats.json` daba por buena una respuesta de hasta 1 segundo de antigüedad sin comprobar si mientras tanto la manga había pasado de no-activa a activa (p.ej. al relanzar una manga ya corrida) — si la petición llegaba justo en ese salto, se servía el payload viejo ("finished", reloj a 00:00) aunque la manga ya estuviera corriendo de verdad. Ahora la caché también guarda si la respuesta se calculó con la manga activa o no, y solo se reutiliza si coincide con el estado actual.
- **Estadísticas en vivo: la pestaña "Comparativa por carril" no aparecía si se abría la página antes de la primera vuelta de la carrera.** Esa sección solo se genera en el servidor si ya hay algún carril con datos, así que si no había corrido ni una vuelta, ni siquiera existía en el HTML y ningún refresco por socket podía rellenarla. Ahora, en ese caso concreto, la página se recarga sola una vez en cuanto se da el primer GO de la carrera para que el servidor la incluya ya completa; el resto de mangas siguen refrescándose sin recargar, como hasta ahora.

## [1.25.9] — 2026-08-11

### Mejorado
- **El "Gap V" de las tarjetas del directo ahora es el gap REAL, no el estimado.** Antes mostraba la diferencia proyectada a fin de carrera (podía dar valores enormes, tipo "-33.60", en una 24h con muchas mangas por delante). Ahora muestra las vueltas de distancia YA corridas respecto al que va delante ahora mismo, con un decimal que afina con la fracción de vuelta en curso de cada uno (tiempo desde su último cruce ÷ su media). Si van a la par en vueltas enteras, muestra en su lugar el gap real en segundos entre sus últimos cruces de esta manga, para hacerse una idea de lo lejos que están en pista.

## [1.25.8] — 2026-08-11

### Corregido
- **Los botones del directo (clasificación general, minimapa, Le Mans, corrección de vueltas, registro de sucesos) ya no se abren en pantalla completa ni se quedan "bloqueados".** Antes unos usaban `target="_blank"` (en muchos navegadores abre en pestaña de la MISMA ventana: con el directo en pantalla completa, parecía que se había cerrado) y otros ya abrían ventana aparte pero, al estar el directo en pantalla completa, la ventana nueva se abría también a pantalla completa o quedaba oculta detrás sin poder interactuar con ella. Ahora los 5 pasan por un `openPanel()` común que sale de pantalla completa ANTES de abrir la ventana emergente (tamaño fijo, sin pantalla completa), dejando el directo detrás tal cual estaba; al volver a esa pestaña, el primer toque restaura la pantalla completa solo (mismo mecanismo de la v1.25.7).

## [1.25.7] — 2026-08-11

### Corregido
- **La pantalla completa del directo ya no se pierde con cada recarga.** La vista `/live` se recarga sola varias veces durante una manga (tras el semáforo, fin de manga, pausa/reanudación...) y el navegador sale de pantalla completa en cada una — es una restricción de seguridad del propio navegador que ninguna web puede evitar por JavaScript (reentrar exige un gesto del usuario). Ahora, si se salió de pantalla completa por una recarga (no por Esc o el botón), el primer toque/clic/tecla que dé el director en la página nueva la restaura sola, sin tener que volver a buscar el icono.

## [1.25.6] — 2026-08-11

### Mejorado
- **Clasificación en vivo de la pole más legible en pantalla grande.** En `/pole/timing`, el panel "🏆 Clasificación en vivo" ya no recorta con "…" los nombres de equipo largos: la vista ahora aprovecha toda la pantalla (antes se quedaba encorsetada en el ancho del resto del sitio) y calcula sobre la marcha cuántas columnas hacen falta, estirándolas para llenar el hueco vacío que antes quedaba a la derecha en monitores anchos.
- **Categoría del equipo, también en la pole.** La clasificación en vivo de la pole muestra ahora la categoría de cada equipo junto a su nombre, coloreada igual que en el directo de carrera (mismo color para la misma categoría en ambas pantallas).

## [1.25.5] — 2026-08-11

### Corregido
- **La pole ya no se quedaba "congelada" tras un stop forzado.** Al parar a un piloto a mitad de tanda (botón ⏹ "Parar" o stop físico del DS-300), si el siguiente GO físico llegaba antes de pulsar manualmente "Iniciar" en pantalla, el sistema lo descartaba en silencio: el piloto seguía marcado "EN PISTA" en la lista pero el panel se quedaba en "PREPARADO" sin responder a ningún clic. Ahora el stop forzado re-arma al mismo piloto en el acto, así el siguiente GO ya no se pierde. Verificado en caliente durante una carrera real; no tiene relación con el interruptor de cambio automático de piloto.

## [1.25.4] — 2026-08-10

### Corregido
- **El anuncio mDNS ya no dice "voltrace-manager".** El `type` del servicio Bonjour pasa de `'voltrace-manager'` a `'pitwall-manager'` (decisión explícita: se rompe a propósito el descubrimiento de la app Android "Infolap" desactualizada que dependía del nombre viejo; el cliente soportado hoy es PitWall Lap). Cambio coordinado con el cliente móvil, que ahora busca `_pitwall-manager._tcp`.

## [1.25.3] — 2026-08-10

### Corregido
- **Últimos restos del nombre "SloTime" en el código.** Variables de entorno (`SLOTIME_DATA`→`PITWALL_DATA`, `SLOTIME_RAW_DUMP`→`PITWALL_RAW_DUMP`), claves de `localStorage` del navegador (con migración automática del valor guardado, sin perder preferencias), el autor grabado en los `.xlsx` exportados, el secreto de sesión por defecto, el nombre interno del paquete npm y los scripts/documentación de desarrollo. Se deja intacto adrede el `type: 'voltrace-manager'` del anuncio mDNS (lo usa la app Android "Infolap" para descubrir el servidor) y el nombre de la carpeta legacy "Voltrace Manager" en la migración de datos de Electron.

## [1.25.2] — 2026-08-10

### Corregido
- **Limpieza de código muerto en el servidor.** Métodos de modelos, exports y wrappers que ya no llamaba nadie (Car, Driver, DriverShift, Lap, Race, Team, el lado "master" nunca usado del protocolo BART, SerialService, `isLocalRequest`, `DebugLogger.logError`).
- **El fichero de la base de datos pasa a llamarse `pitwall.db`** (antes `slotime.db`, nombre heredado de antes del cambio de marca). Migración automática al arrancar: si no hay `pitwall.db` pero sí `slotime.db`, se renombra en sitio (con `-wal`/`-shm`) sin perder datos; cubre también la migración legacy de instalaciones "Voltrace Manager".

## [1.25.1] — 2026-08-10

### Añadido
- **Botón «Pines Lap» en la ficha de la carrera.** Antes solo se llegaba a la hoja de PINs dando un rodeo por `/lap/<id>` → enlace de organización; ahora hay un acceso directo junto a Turnos/Neumáticos/Sucesos (solo en carreras por equipos).

### Mejorado
- **La hoja de PINs se ve entera sin hacer scroll.** Con carreras grandes (24 equipos o más) se repartía en una sola columna y se salía de la pantalla; ahora se ajusta sola al alto de la ventana, repartiendo los equipos en tantas columnas como haga falta.

## [1.25.0] — 2026-08-10

### Añadido
- **Los invitados ya pueden seguir la pole en directo.** El tablero de cronometraje de pole (antes solo visible para el operador) es ahora accesible sin restricción de IP, en modo solo lectura: se ocultan los controles (iniciar/parar/siguiente) y se ve en tiempo real quién está en pista, el orden de salida y la clasificación provisional. Accesible desde «Estadísticas en vivo» y con una tarjeta nueva en la home de invitado cuando hay una pole en marcha.
- **PitWall Lap funciona durante la propia pole, no solo tras terminarla.** Los equipos (con su PIN) se crean ya al confirmar el asistente de carrera, en vez de esperar a asignar los carriles al final de la pole. Cada equipo ve en su panel si le toca ahora, un cronómetro en vivo de su intento, sus vueltas y su mejor tiempo, con la voz cantando cada vuelta igual que en carrera; al terminar la pole, el panel pasa solo a mostrar su resultado (posición y tiempo).

### Corregido
- **La estrategia de neumáticos de Lap podía mostrar un número de juegos disparatado.** El widget usaba un contador local del propio móvil (4 juegos por defecto) sin relación con la dotación configurada en la carrera ni con las entregas reales registradas por la organización. Ahora, si la carrera lleva control de neumáticos, usa siempre ese dato real (y bloquea la configuración manual, que queda solo de respaldo para las carreras sin control).
- **La pantalla de pole podía quedarse con el nombre del piloto anterior.** Estaba pensada para que solo la viera el operador, que siempre recargaba la página al pasar de piloto; con un espectador que se queda varios pilotos seguidos (el tablero nuevo de invitados, o Lap), el piloto en pista y el orden de salida se quedaban congelados en el primero. Se corrige actualizándose por socket sin recargar.

### Mejorado
- **La vista de Lap donde eliges la carrera** usa ahora el mismo estilo del resto de la web (cabecera, botón de volver) en vez de su propia página independiente.
- **«Cambiar equipo» en el panel de Lap** se ve como un botón, no como un enlace de texto suelto.

## [1.24.1] — 2026-08-10

### Mejorado
- **Línea separadora entre filas en las vistas «Cuadrícula compacta» y «Tarjetas con detalles» del directo.** Ahora se distingue de un vistazo dónde termina una fila de tarjetas y empieza la siguiente, útil con muchos carriles en pantalla.

## [1.24.0] — 2026-08-10

### Añadido
- **Registro de sucesos de carrera.** Nueva página «🗒️ Sucesos» (accesible desde la ficha de la carrera y con un botón nuevo en la cabecera del directo) que muestra, manga a manga, todo lo que va pasando durante la sesión en formato fácil de leer: **GO** (también cuando se da en varias cajas por separado, circuito a circuito, algo que antes no quedaba registrado), **pausa y reanudado** por circuito, **fin de manga**, **cancelación**, **recuperación tras un corte**, **vueltas fantasma/ignoradas** y su **reasignación** al carril correcto, **salidas retroactivas** y los **fichajes de piloto** (QR, cambio en caliente o corrección manual). Las mangas se muestran compactadas por defecto —solo la que está en marcha aparece abierta— y se despliegan con un clic en su cabecera; un checkbox permite ocultar los fichajes de piloto rutinarios previos al GO cuando solo interesa el resto de sucesos. Disponible en español e inglés.
- **Se refresca en vivo.** Con la manga en marcha, la página va sumando los sucesos nuevos según ocurren, sin recargar.

## [1.23.0] — 2026-08-10

### Añadido
- **La lista de pole ya se puede reordenar arrastrando.** En «Configurar Pole Position», los participantes se muestran en una cuadrícula numerada (1, 2, 3…) que se ajusta sola al ancho de la pantalla y rellena por columnas —coincidiendo con los grupos de circuito C1/C2/C3—, y ahora se pueden arrastrar a mano para cambiar el orden de paso, además del botón «Aleatorio» que ya existía.
- **Cambio automático de piloto en pole.** Nuevo interruptor «Cambio automático de piloto» junto al de «Omitir 1er cruce»: con la casilla activa, al terminar el intento de un piloto el botón «Siguiente piloto» hace una cuenta atrás de 3 segundos y avanza solo, sin esperar el clic manual. Es una preferencia del puesto de control (se guarda en el propio navegador), no de la carrera.

### Corregido
- **«Editar tiempos» de resultados de pole podía desplazar los tiempos a otro piloto, en silencio.** Al guardar el formulario de tiempos de la pole, si entre los participantes había un piloto cuyo identificador interno era el primero de la lista, el tiempo se desplazaba al piloto siguiente sin ningún aviso —un fallo del formato con el que viajaban los campos del formulario—. Confirmado y corregido de cara a la 24h de Llinars.
- **La página de tiempos de pole podía quedarse rota tras terminar un intento.** Un error de JavaScript en el cliente al marcar un intento como terminado dejaba inservibles el resto de botones de la página hasta recargarla. Ya no ocurre.

## [1.22.0] — 2026-08-09

### Añadido
- **«Conexión ecosistema»: interruptor para permitir o bloquear PitWall Control.** Nueva página en el menú Sistema (`/ecosystem`) con un único interruptor que decide si PitWall Control puede conectarse a este equipo desde la red local: enviar tandas (protegido con PIN) y leer los resultados de cada tanda. Desactivado, se rechaza cualquier conexión de Control desde otro dispositivo de la LAN; este equipo y las IPs de la allowlist de Ajustes no se ven afectados. Activado por defecto, para no cambiar el comportamiento de las instalaciones existentes. La misma página muestra el PIN de emparejamiento.
- **Verificaciones técnicas de PitWall Control, visibles en la carrera.** Con «Conexión ecosistema» activada, PitWall Control puede enviar por LAN (con el mismo PIN) el snapshot de las verificaciones técnicas de cada equipo por manga: pesos, motor, piñón/corona, llantas, trencilla, suspensión, bancada, chasis, neumático, validado y observaciones (con fotos). Dentro de la carrera aparece un botón «🔍 Verificaciones» en cuanto llega el primer envío, con una pantalla agrupada por manga. Es de **solo consulta**: en PitWall no se edita nada, cada envío de Control sustituye por completo las verificaciones de esa carrera.

### Mejorado
- **La categoría del equipo acompaña a su nombre en mejor vuelta y panel en vivo.** Cuando el equipo tiene categoría en el catálogo del club, la mejor vuelta de la manga y de la carrera, y las etiquetas del panel de pista en vivo, muestran ahora «Nombre - Categoría» en vez de solo el nombre.
- **El tiempo mínimo de vuelta se resincroniza al vuelo.** Si se corrige el `Pt` (tiempo mínimo de vuelta) de un circuito o de una de sus categorías, todas las carreras ya asignadas a ese circuito se actualizan automáticamente — antes se quedaban con el valor que tenían copiado desde que se les asignó el circuito, y podían acabar desincronizadas de la caja DS-300 real, marcando como vuelta fantasma tiempos que eran perfectamente válidos. El cambio se nota al instante, sin reiniciar la manga en curso.

### Corregido
- **«Eliminar pending setup» ya no da por terminadas carreras de paso.** Este botón de Diagnóstico completaba de paso cualquier carrera activa con una manga pendiente que no fuera la que estaba corriendo en ese momento — pero eso incluía carreras «huérfanas» (activas, con mangas de verdad por correr, simplemente sin nada corriendo en el motor en ese instante, por ejemplo tras un corte de serie). Ahora el botón solo libera el aviso interno del próximo GO, sin tocar el estado de ninguna carrera.
- **PitWall Lap ya no avisa por voz de «Último minuto» con la manga en pausa.** El motor de voz del cliente del equipo seguía extrapolando el tiempo restante por reloj de pared aunque la manga estuviera parada, así que el aviso de «Último minuto» o «Últimos 30 s» podía sonar tarde o no sonar al reanudar. Ahora se calla mientras dura la pausa y, al reanudar, resincroniza el reloj con el tiempo restante real del servidor.

## [1.21.0] — 2026-08-09

### Añadido
- **«Control de pilotos» ya es visible para invitados.** La home de invitado (IP externa no autorizada) suma una tarjeta «Control de pilotos» bajo «Carreras activas», que enlaza a `/control/shifts` (nueva ruta pública de solo lectura). El invitado ve las tarjetas de carril tal cual, pero sin ningún botón de acción: se ocultan la barra de cámara/escaneo, el lápiz de «Corregir tiempo» de cada carril y el enlace «Histórico» — los POST de fichaje/corrección siguen bloqueados por IP de todos modos.

## [1.20.0] — 2026-08-09

### Añadido
- **«Estadísticas en vivo» ya avisa de los cambios de neumático.** En resistencia con control de neumáticos activado, la columna «Salidas» de «Manga actual» y «Sal./Pit Total» de «Clasificación proyectada» añaden ahora, junto a las salidas/pit-stops, los cambios de neumático del equipo con el mismo indicador **🛞** que ya usa la pantalla en directo — el de la manga que se está viendo en la primera tabla, el TOTAL de la carrera en la segunda. Se refresca al instante con el socket `tires:changed`, igual que el resto del control.

## [1.19.1] — 2026-08-09

### Mejorado
- **La home de invitado agrupa sus accesos por título.** El acceso público (visitante externo sin IP autorizada) ahora separa sus tarjetas bajo dos secciones: «Carreras activas» (Estadísticas en vivo y Lap) y «Carreras pasadas» (Resultados), en vez de una única fila sin etiquetar.

## [1.19.0] — 2026-08-09

### Añadido
- **Cambio de posición con transición, en toda la app.** Cuando un equipo adelanta o es adelantado en la clasificación, la tarjeta o fila ya no salta de golpe a su puesto nuevo: se desliza hasta él y destella en **verde** (sube) o **rojo** (baja). Aplica a las **5 vistas** que reordenan una clasificación en vivo: las tarjetas del directo (las 3 variantes de vista), el pop-up «Clasificación General», el pop-up «Vueltas rápidas», la pantalla **TV** y la pantalla **Le Mans**. Respeta «reducir movimiento» del sistema.
- **Gap al siguiente, además del gap al líder.** Tanto en el directo como en «Estadísticas en vivo» (clasificación proyectada y clasificación de la manga actual), ahora se ve el hueco (en vueltas, o en tiempo si van empatados) respecto al que va **justo delante**, no solo respecto al líder de la general.
- **«Estadísticas en vivo» ya no depende de qué manga tengas seleccionada arriba.** La clasificación proyectada, el total de salidas/pit-stops y el tiempo perdido pasan a ser siempre de **toda la carrera** (mangas finalizadas + la que está en marcha), y el desplegable de manga/equipo y el check «Con salidas» —que no pintaban nada ahí— ahora solo se ven en la pestaña «Manga actual».
- **El equipo que descansa ya no desaparece.** En «Manga actual» sale igualmente, marcado como «💤 Descansando esta manga»; en la clasificación proyectada, quien esté descansando en la manga realmente en marcha lleva la misma marca junto a su nombre.
- **La cabecera del directo y del pop-up ya avisan de la pausa.** Antes se quedaban clavados en «En carrera» aunque la manga estuviera parada; ahora muestran «Pausada» (punto naranja) en cuanto se pausa, y vuelven a «En carrera» al reanudar.

### Corregido
- **El pop-up de clasificación dejaba de congelar el reloj al pausar.** El evento de reanudación del propio pausado («standings», que llega constantemente) volvía a poner en marcha el contador un instante después de que la pausa lo congelara — el reloj seguía bajando con la carrera parada. Ahora solo `manga:paused`/`manga:resumed` deciden si corre.
- **El aviso de «⏸ PAUSA» tapaba los botones de la cabecera.** Cubría toda la pantalla y bloqueaba clics en «Vista», «Sin voz», mapa, editar, Volver… Ahora cubre solo el área de tarjetas.
- **Al ver una manga ya finalizada, el orden de las tarjetas no cuadraba con el pop-up.** Sin manga activa, el directo recalculaba su propia proyección aproximada en el cliente en vez de usar la del servidor; ahora usa siempre la misma (`TimingService.buildRaceProjection`) que el pop-up y el resto de vistas.

## [1.18.0] — 2026-07-27

### Añadido
- **La app del piloto ya conoce el control de neumáticos de la carrera.** El detalle de carrera que consume la app móvil (**PitWall Lap**) incluye ahora la **dotación de juegos por equipo** (`tirePairsPerTeam`; **0** = la carrera no lleva control de neumáticos, y la app se queda con su configuración manual). Y hay un **endpoint nuevo** —`GET /api/mobile/races/:id/tires`— que devuelve, por equipo (**canónico por nombre**, igual que en la web), los **juegos usados y disponibles** y el **historial de cambios** en orden cronológico: **número de juego** (1, 2, 3…), **manga** y **minuto:segundo de carrera** de cada entrega. La app casa a su piloto y a los rivales **por nombre** para poblar la estrategia de goma sin llevar la cuenta a mano, y se refresca al recibir el socket `tires:changed`. Solo lectura; no toca ni las estadísticas ni el Control.

### Añadido
- **La pantalla en directo avisa cuando un equipo cambia de neumáticos.** En cada tarjeta de equipo, junto al nombre, aparece ahora un indicador **🛞 con el número de juegos que lleva usados** ese equipo —igual que los avisos de **salidas (⚠️)** y **pit-stops (🔧)**—. En cuanto se anota un cambio en el control de neumáticos, el indicador **se actualiza al instante** en la live (sin recargar) y **destella** para que se vea que se acaba de hacer. Funciona con la manga **en marcha o en espera**, y solo aparece en carreras de **resistencia con control de neumáticos**.

## [1.16.0] — 2026-07-24

### Añadido
- **El control de neumáticos ya tiene su historial completo de la carrera.** En la cabecera de la pantalla de neumáticos (tanto en `/races/:id/tires` como en el kiosco `/control/tires`), junto a la dotación, hay un botón nuevo **«🗒️ Historial de cambios»** que abre el **registro global** de toda la carrera —no el de un solo equipo— **en una pestaña nueva**, presentado como una **tabla por mangas repartida en columnas** que aprovecha el ancho de la pantalla para verlo casi sin scroll. Los cambios salen **agrupados por manga**: se listan **todas las mangas** de la carrera, y las que no tuvieron ningún cambio de neumáticos aparecen igualmente marcadas como **«— sin cambios de neumáticos —»**, para que se vea de un vistazo dónde hubo movimiento y dónde no. Dentro de cada manga, cada entrega muestra el **equipo** (con su punto de color y su nombre), **qué número de juego era** para ese equipo (**juego N de la dotación**, contando por orden cronológico —1, 2, 3…—, y en **rojo** si se pasó de lo que le tocaba) y el **minuto:segundo de carrera** en que se hizo. Si algún cambio se guardó sin manga asignada, va a un grupo **«Sin manga»** al final.
- **Es solo para consultar, y se actualiza en vivo.** El historial global es de **solo lectura** —para borrar, editar o añadir un cambio a mano se sigue usando el lápiz de cada equipo, como hasta ahora—. Y si lo dejas abierto mientras se dan neumáticos, **se refresca solo** en cuanto se anota un cambio en cualquier pantalla.

## [1.15.0] — 2026-07-24

### Añadido
- **Ya puedes ajustar los turnos y los neumáticos de una resistencia después de crearla.** Hasta ahora, las **reglas de turnos por piloto** (mínimo y máximo por piloto, máximo de turnos y bloqueo del final de manga) y los **neumáticos por equipo** solo se fijaban al crear la carrera, en el asistente: si te equivocabas en un número, tocaba rehacer la carrera entera. Ahora, desde **Editar carrera**, en las carreras de **resistencia** puedes cambiar todos esos valores con calma **antes de que ruede la primera manga**.
- **Con una manga rodada, esos campos se bloquean solos.** En cuanto empieza la primera manga, los ajustes de turnos y neumáticos aparecen **bloqueados y con un candado 🔒** —para no descuadrar el control de turnos ni la dotación de neumáticos de una carrera ya en marcha—. El **nombre** y el **escenario** siguen editándose con sus reglas de siempre. Y si pones un **máximo por piloto menor que el mínimo**, PitWall te avisa en vez de guardar un disparate.

## [1.14.0] — 2026-07-24

### Añadido
- **Control de neumáticos para las carreras de resistencia.** Nueva página para repartir y llevar la cuenta de los **juegos de neumáticos** de cada equipo durante una carrera larga. Cada equipo parte de la **misma dotación**, la que fijas al crear la carrera (asistente, paso 1, **«Neumáticos por equipo»**); un **0** deja el control apagado, como hasta ahora. La pantalla es una **rejilla con todos los equipos**, y cada casilla muestra dos números: **Disponibles** y **Usados**. **Un clic en el equipo = entregar un juego**: baja uno los disponibles, sube uno los usados y queda anotado **en qué manga y en qué minuto:segundo de carrera** se hizo el cambio (se sella con la manga en marcha y su reloj; si en ese momento no hay ninguna corriendo, se guarda la manga sin tiempo). Todo se sincroniza al instante entre las pantallas que tengas abiertas.
- **Historial por equipo, para arreglar lo que haga falta.** El **lápiz** de cada casilla abre el detalle de ese equipo, donde puedes **borrar** un registro (el juego vuelve a Disponibles), **editar** su manga y su tiempo (mm:ss) o **añadir uno a mano** (manga, tiempo y una nota). Los contadores no se guardan a pelo: se **calculan** a partir de los registros (dotación menos entregas), así que deshacer nunca deja descuadres. Si un equipo se pasa de su cupo, sus Disponibles pueden quedar en **negativo y en rojo** —pensado para cuando das un juego extra fuera de dotación.
- **Dos formas de abrirlo.** Desde la propia carrera, con el botón **🛞 Neumáticos** (aparece solo en resistencia y con dotación mayor que 0); y como **kiosco** en `/control/tires`, que **detecta solo** la carrera de resistencia que esté en marcha —igual que el kiosco de turnos— y tiene su tarjeta en la pantalla de inicio, para dejarlo abierto en una tablet junto al box.

## [1.13.0] — 2026-07-23

### Añadido
- **Ya puedes crear una tanda con menos participantes que carriles.** Hasta ahora, si tu pista tiene 8 carriles, hacía falta rellenar los 8 sí o sí: PitWall no te dejaba empezar con 5 equipos. Ese candado se ha quitado — ahora basta con **un participante como mínimo** y los carriles que sobran se quedan libres, sin coche fantasma que ensucie las vueltas ni la clasificación. Perfecto para cuando falla gente a última hora o simplemente sois menos que carriles.
- **Y eliges qué pasa con los carriles que sobran.** Al crear la tanda aparece un selector con dos opciones:
  - **Sobran los últimos** (por defecto): los carriles de mayor número quedan vacíos toda la carrera y nadie rueda por ellos. Es el comportamiento de siempre, ahora disponible aun sin llenar la pista.
  - **El hueco rota**: el carril (o carriles) libre va rotando manga a manga, de modo que **todos los participantes acaban pasando por los mismos carriles**. Así nadie se lleva de gratis el carril bueno ni carga con el malo — la pista queda igual de justa que con la rejilla completa.

## [1.12.0] — 2026-07-21

### Añadido
- **La distancia al líder ya lleva la coma, y además se dice en segundos.** Hasta ahora el hueco se mostraba en **vueltas enteras** (**«+3 vlts.»**), así que dos coches separados por 2,8 vueltas y otros dos separados por 3,0 se veían exactamente igual, y al caer la bandera se perdía por completo **quién iba más adelantado en pista**. Ahora la distancia incluye la **coma** —la fracción de vuelta ya rodada— y se acompaña de su equivalente **en segundos**, calculado con el **ritmo del que persigue**: la etiqueta pasa de **«+3 vlts.»** a **«a 2,8 v (35,5")»**, que es justo lo que canta TicTac. Con la manga en marcha la coma es **viva** (lo que llevas rodado desde tu último cruce); con la manga terminada o descansando se usa la **coma con la que cruzaste la bandera**, la misma que ya desempata en los resultados. En una carrera real el hueco entre dos equipos pasaba de un «+3 vlts.» que no era cierto a los **2,8 vueltas ≈ 35,5 segundos** reales.
- **La clasificación estimada avisa cuando todavía no es firme.** Al principio de la **primera manga** de un equipo, PitWall aún no tiene una referencia sólida de su ritmo de salida, y su estimada puede moverse. Mientras esa manga no pasa del **60 %** de su duración, la proyección de ese equipo sale marcada con un **asterisco naranja** —con su explicación al pasar el ratón— en la **clasificación Le Mans** y en las **estadísticas en vivo**. Pasado ese punto el asterisco desaparece y la referencia queda fijada. Es una forma de no leer como definitivo un número que todavía se está asentando.

### Corregido
- **La media de carril vuelve a cuadrar al milisegundo con TicTac.** El **cruce de salida** —el de la rejilla a la línea, con el coche arrancando parado— no es una vuelta de verdad y por eso no se promedia. El problema es que, además de ese cruce, PitWall descartaba también la **primera vuelta completa**, que sí es ritmo real y que TicTac sí cuenta. Resultado: la media salía unas **14 milésimas por debajo** y con **una vuelta menos** en el reparto, y esa primera vuelta tampoco podía optar a **mejor vuelta** aunque lo fuera. Ahora entra donde debe —**media y mejor vuelta**—, y se comporta igual si el programa se reinicia a mitad de manga.
- **El tiempo total ya no se queda corto por el arranque desde parado.** En la **primera manga de cada equipo**, ese cruce de salida trae un tiempo artificialmente corto (poco más de un segundo: es media pista, no una vuelta), y eso dejaba el **tiempo total** acumulado unos **11 segundos por debajo** del real. Como el tiempo total es el **último criterio de desempate**, podía alterar el orden entre dos que empataran en vueltas y en coma. Ahora, **solo para el total y el desempate**, ese cruce se sustituye por el ritmo con el que ese equipo rodó de verdad al empezar (la media de sus vueltas completas del primer 60 % de su primera manga). Las **mangas siguientes no se tocan**, y la **media de carril tampoco**: esa sigue siendo, al milisegundo, la de TicTac.
- **El panel en directo y la tabla de resultados ya no pueden desempatar distinto.** El tiempo total que mostraba el **directo** dejaba fuera la vuelta de calentamiento de la manga en curso, mientras que el de la **tabla** la incluía. Con dos equipos empatados a vueltas, el orden podía no ser el mismo en una pantalla que en la otra. Ahora los dos salen del **mismo cálculo** y con la misma corrección de salida: una sola verdad en toda la aplicación.

## [1.11.0] — 2026-07-20

### Añadido
- **Ya se puede ver, en directo, lo que llega por el cable del cronometraje.** Nueva pantalla **«Visor de tramas»** (`/diagnostico/tramas`), a la que se entra desde **Solución de problemas**. Muestra **cada trama que manda el hardware** según va llegando, ya **traducida a lenguaje normal**: hora, circuito, fuente y una etiqueta que se entiende —**«Cruce — carril 3»**, **«GO — arranque de manga»**, **«Fin de manga»**, **«Latido»**, **«Stop forzado»**…— con los datos que importan ya formateados (carril, tiempo de vuelta, número de vuelta, duración de la manga) y, debajo, la trama completa en hexadecimal. Sirve para lo que hasta ahora había que hacer a ciegas: saber si el **DS-300** o el **BART** están hablando, qué están diciendo y si el problema es del cable, de la caja o de PitWall. Vale para **las dos fuentes**, incluido el **agrupador** de varias cajas.
- **Se ve qué parte del protocolo entiende PitWall y cuál no.** Los bytes que PitWall **no interpreta** salen **atenuados** en la trama: en un cruce del DS-300 son **10 de 21**, casi la mitad. Es lo que permite ir descifrando lo que queda del protocolo con hardware real delante, en vez de a base de suposiciones.
- **Salen a la luz las tramas que antes se descartaban en silencio.** El visor **marca** lo que el cronometraje tira sin decir nada: cruces con un tiempo **fuera de rango** (un rebote o un coche parado), tramas **truncadas** y tramas que el lector **ignora por no tener sentido en ese momento** (por ejemplo, un semáforo en verde sin un GO previo). También señala las **ráfagas de retransmisión** de los adaptadores PL2303 —los que repiten la misma trama 2 o 3 veces—, indicando **cuántas copias se descartaron por duplicadas** y dejando ver las sub-tramas reales anidadas. Hasta ahora nada de esto se veía.
- **Pensado para mirar con una carrera en marcha.** Botones de **Pausar/Reanudar** (congela el pintado sin desconectar nada), **Limpiar**, y filtros **«Ocultar latidos»** y **«Solo cruces»**, más los contadores de **tramas totales** y **tramas por segundo**. Muestra las **últimas 500** tramas: es un visor en vivo, no un registro histórico.
- **Con la pantalla cerrada no cuesta absolutamente nada.** PitWall solo decodifica y envía tramas **mientras alguien tiene el visor abierto**. Con la página cerrada no se decodifica ni se manda nada por la red — importante para que ese chorro de tramas no acabe llegando a los móviles de los equipos.

## [1.10.2] — 2026-07-19

### Mejorado
- **La pantalla de Ajustes queda más limpia al configurar los puertos.** En cada circuito DS-300 (y en el modo Agrupador), las propiedades técnicas del puerto COM —**Data bits, Paridad, Stop bits y Control de flujo**, que casi nunca se tocan— ahora viven dentro de un desplegable **«Opciones avanzadas del puerto»**, plegado por defecto. El campo para escribir el path del puerto a mano también se oculta tras un enlace **«Escribir el path a mano»**, que solo aparece cuando de verdad hace falta (y se abre solo si el puerto guardado no está en la lista detectada). Así, de un vistazo, cada circuito muestra únicamente **Puerto** y **Baud rate**.
- **El «Baud rate» vuelve a ser un desplegable de verdad.** Antes era un campo de texto con sugerencias que en algunos navegadores no llegaban a mostrarse al pulsar; ahora es una lista desplegable con las velocidades habituales (igual que el resto de campos del formulario), con un enlace **«Escribir a mano»** por si hiciera falta un valor fuera de lo común. Aplica también al modo Agrupador.
- **El cronómetro BART usa BLE por defecto.** Al elegir la fuente **BART**, el transporte preseleccionado pasa de TCP (puente/emulador) a **BLE (directo)**, que es lo normal con hardware real. El TCP sigue disponible en el desplegable para pruebas con el emulador o un puente BLE→TCP.

## [1.10.1] — 2026-07-18

### Corregido
- **PitWall ya no necesita internet para NADA.** Las páginas cargaban sus **tipografías** desde Google (`fonts.googleapis.com`), la última cosa que aún dependía de tener línea. En un circuito sin conexión no era grave —el navegador usaba una fuente del sistema y todo funcionaba—, pero la letra no se veía como debe. Ahora las fuentes las sirve el **propio PitWall** desde el ordenador (igual que ya se hizo con las gráficas en la 1.8.2), así que el aspecto es idéntico haya o no internet. Se incluyen los subconjuntos latin y latin-ext, que cubren el español, inglés, francés e italiano (acentos, ñ, ç…). Con esto, **la versión de escritorio no hace una sola petición a internet** en toda su operación.

## [1.10.0] — 2026-07-17

### Añadido
- **La cámara del escáner QR ya funciona en los móviles y tablets de la red.** El escáner de QR del **control de pilotos** usa la cámara, y los navegadores solo la permiten en «localhost» o por **HTTPS**. En el ordenador del operador (localhost) siempre fue bien, pero cualquier dispositivo que entraba por la IP de la red (192.168.x.x) se encontraba la cámara **bloqueada** por el navegador, con el aviso «La cámara necesita HTTPS o localhost». Ahora PitWall puede servir **HTTPS en la red local** para que esos dispositivos escaneen sin problemas.
- **HTTPS con certificado propio, sin instalar nada y sin internet.** PitWall crea su **propia autoridad raíz (CA)** y firma con ella el certificado del servidor. Sin instalar nada, el navegador avisa **una sola vez** («conexión no privada → continuar») y, al aceptar, la cámara funciona. Si se instala la **CA de PitWall** en el dispositivo, el aviso desaparece del todo. Y si cambia la IP de la red, PitWall solo reemite el certificado del servidor —la CA sigue siendo la misma—, así que **los dispositivos que ya confiaron no vuelven a avisar**. Todo se genera en el propio ordenador, sin conexión a internet, algo clave en un circuito.
- **Corre en paralelo al PitWall de siempre.** El HTTP del puerto 3000 no cambia en nada; el HTTPS abre un **puerto aparte** (por defecto **3443**). El operador sigue trabajando en `http://localhost` y solo quien escanea usa el enlace `https://`.
- **Nueva sección en Ajustes → «HTTPS local (cámara del escáner QR)».** Un interruptor para activarlo (abre un puerto nuevo, así que pide **reiniciar** el servidor), el puerto configurable, los **enlaces `https://IP:3443/control/shifts`** listos para cada dirección de la red, un botón para **descargar la CA** con su guía de instalación, y la **huella SHA-256** de la CA para cotejarla.
- **Página nueva `/cert` con la guía de instalación de la CA.** Explica paso a paso cómo instalar la CA de PitWall en **iPhone/iPad, Android y Windows**; `/cert/ca` descarga el certificado (`PitWall-CA.crt`). Son páginas públicas a propósito: el certificado no lleva clave privada y los dispositivos de la red necesitan poder bajarlo.
- **El aviso de la cámara ahora da el enlace directo.** Si abres el control de pilotos por HTTP en un dispositivo de la red y el HTTPS local está activado, el propio mensaje te ofrece el **enlace `https://`** a esa misma pantalla, ya en modo seguro.

## [1.9.0] — 2026-07-17

### Añadido
- **Los entrenos competitivos ya guardan sus resultados.** Una sesión de entreno por tandas con rotación de carriles solo existía **mientras estaba en marcha**: al pararla, los tiempos de **todos** los heats desaparecían y no quedaba rastro de quién había rodado ni cuánto. Ahora, **al caer la bandera de cada heat**, PitWall guarda una fila por cada carril que ha rodado con su **participante**, sus **vueltas**, su **mejor vuelta** y su **media**. Los participantes que **descansan** y los carriles **sin cruces** no dejan fila. Un **stop forzado no guarda nada**: ese heat se descarta y se repite entero, igual que se comportaba hasta ahora.
- **Pantalla nueva de entrenos guardados.** Desde el setup del entreno competitivo, el enlace **«Ver entrenos guardados»** abre la lista de sesiones guardadas —**fecha**, **nº de heats**, **participantes**, **vueltas** y **mejor vuelta**—, con la más reciente arriba. Cada sesión se puede **borrar** desde su propio detalle.
- **Detalle de una sesión, con clasificación y heat a heat.** El detalle de cada entreno trae dos bloques: la **Clasificación** de la sesión —gana quien **más vueltas suma** en todos sus heats y, a igualdad, quien tenga la **mejor vuelta**— y el desglose **heat a heat**. La **media** que se muestra es la de **todas** las vueltas del participante, ponderada por heat: un heat de 40 vueltas pesa lo que debe frente a uno de 3, cosa que no pasaría promediando las medias.
- **Al parar la sesión, se acaba en los resultados.** Si la sesión llegó a guardar algún heat, el botón de **STOP** lleva directamente a **sus** resultados en vez de devolverte al setup.
- **Las vueltas fantasma no ensucian los resultados del entreno.** El setup del entreno competitivo tiene ahora un campo **«Vuelta mínima (Pt)»** (en segundos): cualquier cruce por debajo de ese tiempo se descarta como vuelta fantasma —no cuenta vuelta, no entra en la media y no puede ser la mejor vuelta—, igual que en la carrera. Se precarga con el mínimo del circuito elegido; en un montaje de varias cajas DS se teclea a mano; y un **0** desactiva el filtro. Sin esto, un doble disparo del puente o un adaptador que repite la trama podía colarse como «mejor vuelta» de milésimas y falsear el desempate.

## [1.8.2] — 2026-07-16

### Añadido
- **Una prueba de esfuerzo para saber si un ordenador aguanta una carrera larga.** Antes de montar un evento de 24 horas no había forma de saber si el ordenador que se va a llevar al circuito da la talla, más allá de probarlo el día de la carrera. Ahora hay un banco de pruebas que levanta PitWall **de verdad** sobre una **copia desechable** de la base de datos (nunca toca la buena), con una manga en marcha y cruces entrando por el camino real, y le echa encima la carga de un evento grande: **100 móviles** conectados, los equipos en la app **Lap** y, si se quiere, pantallas de estadísticas en vivo abiertas. Al terminar dice si esa máquina se bloqueó lo bastante como para perder algún cruce. Se lanza con `DUR_S=60 N_APP=100 node scripts/stress-24h.js`.

### Mejorado
- **Las estadísticas en vivo ya no cuestan más cuanto más gente las mira.** Cada vez que alguien tenía esa página abierta, PitWall le preparaba los datos **desde cero** (259 milésimas y 213 KB **por petición**), y el navegador se los volvía a pedir en **cada cruce**: unas cinco peticiones por segundo. Cada espectador se comía así medio segundo de CPU por cada segundo de carrera, y con dos pantallas puestas el programa se quedaba sin aire. Ahora los datos se preparan **una sola vez y se reparten** a todos los que estén mirando: la petición baja de **259 a 1,54 milésimas**, y **10 espectadores** pidiendo a la vez pasan de casi **2,6 segundos** de cola a **13 milésimas**.
- **La página de estadísticas en vivo pide los datos con más cabeza.** Se los pedía al servidor con cada aviso de vuelta y con cada aviso de clasificación, sin ningún freno. Ahora espera **400 milésimas** antes de pedir —el mismo criterio que ya usaba la app **Lap** del móvil, y nadie nota esa diferencia en una pantalla de estadísticas— y no lanza una petición nueva mientras la anterior sigue en camino.
- **Los resultados en el móvil se preparan una sola vez para todos.** El dossier de resultados costaba **69 milésimas** y se rehacía para cada móvil que lo pidiera; al caer la bandera, con **100 móviles** consultando los resultados a la vez, eso eran unos **7 segundos** de cola. Ahora se calcula una vez y se reparte.
- **PitWall deja de escribir una línea de registro por cada petición.** Con la carrera en marcha son unas **55 peticiones por segundo**, y en la aplicación de escritorio cada una de esas líneas tenía que cruzar de un proceso a otro. Era trabajo constante a cambio de un registro que nadie lee: ahora solo se escribe cuando se está desarrollando.
- **La instalación ocupa 29 MB menos y ya no compila nada innecesario.** PitWall arrastraba dos componentes de gráficas que **no usaba** (las gráficas se dibujan en el navegador), y uno de ellos obligaba a compilar un módulo nativo en cada instalación para nada. Fuera.
- **Lo que todavía no está resuelto (queda pendiente para otra versión).** Rehacer la vista de estadísticas en vivo **sigue costando unas 200 milésimas**, y eso ocurre una vez por segundo mientras alguien la tenga abierta con una manga en curso. Con el banco de pruebas nuevo, en un Apple M4 Pro: **sin** pantallas de estadísticas, **ningún** bloqueo por encima del hueco entre tramas del DS-300 (máximo 20,1 milésimas); con **2** pantallas abiertas, **18 bloqueos** y un máximo de **222,8 milésimas**. Es decir: la caché quita el problema de que la cosa empeore con cada espectador, pero tener abierta la página de estadísticas durante una carrera, en una máquina justa, todavía puede costar algún cruce.

### Corregido
- **Las gráficas de los resultados ya no necesitan internet.** La página de resultados se descargaba la librería de gráficas desde internet cada vez que se abría, y en un circuito no siempre hay línea — sin conexión, las gráficas sencillamente no salían. Ahora esa librería la sirve el propio PitWall, igual que ya hacía la vista de estadísticas en vivo. (Queda otra dependencia menor de internet: las **tipografías de Google Fonts**; si no hay línea, el navegador usa una fuente del sistema y todo sigue funcionando.)
- **Los carriles sin equipo asignado ya no falsean los resultados en el móvil.** Las vueltas de los carriles sin equipo se agrupan en una fila aparte que, en los resultados que se ven en el móvil, podía colarse en la clasificación e incluso salir como **líder**, falseando las vueltas de diferencia de **todos** los equipos. Ahora se descarta, igual que en el resto de pantallas (es el mismo fallo que ya se corrigió en la app **Lap**).
- **La app Lap de los equipos ya no satura PitWall en carreras largas.** Cada móvil, en cada refresco, obligaba a recalcular desde cero la clasificación, la proyección, las paradas y la última vuelta leyendo **todas** las vueltas de la carrera: unas **266 milésimas por equipo** sobre las 160.569 vueltas reales de la carrera de 24 horas de Modena. Con 22 equipos pidiendo a la vez, el resultado era **idéntico para todos** pero se calculaba 22 veces. Ahora se calcula **una sola vez por carrera y se reparte** a todos los equipos, y se rehace al instante en cuanto entra una vuelta nueva o se corrige alguna. En una prueba con los 22 móviles reales, PitWall pasa de atender 4,2 peticiones por segundo —con esperas de hasta 20 segundos— a **53,7, respondiendo en 5 milésimas**. Lo más importante: ese bloqueo podía partir en dos una trama del DS-300 y **perder un cruce real**; ya no ocurre.
- **Tener abierta una carrera antigua ya no frena a la que se está corriendo.** PitWall solo guardaba los cálculos de **una** carrera: si alguien dejaba abierta en el móvil una carrera ya terminada, cada refresco suyo tiraba los cálculos de la carrera **en curso** y el siguiente cruce volvía a pagarlos enteros (unas 100 milésimas). Ahora recuerda varias carreras a la vez y ninguna estorba a las demás. Entre mangas y en una carrera acabada, además, deja de rehacer cuentas que ya no cambian.
- **Los carriles sin equipo asignado ya no falsean las vueltas de diferencia en la app Lap.** Las vueltas de los carriles que no tienen equipo se agrupan en una fila aparte; en la app Lap esa fila podía colarse en la clasificación e incluso salir como **líder**, con lo que el hueco en vueltas que se mostraba a **todos** los equipos era erróneo. Ahora se descarta, igual que ya hacían las demás pantallas.
- **Arrancar una manga ya no frena a PitWall lo bastante como para perder un cruce.** Al dar el GO de cada manga, PitWall tenía que releer las vueltas de las mangas anteriores —**153.000** de las 160.569 de la carrera de 24 horas de Modena— y las recorría **tres veces seguidas** para sacar tres datos que salen todos de la misma lectura. Ahora las lee **una sola vez**. Con esto, y con lo demás de esta versión, la pausa al arrancar una manga baja de **275 a 59,55 milésimas**: por debajo del hueco entre tramas del DS-300, así que ya no queda ningún punto del camino capaz de partir una trama y perder un cruce con la carrera en marcha.
- **PitWall busca mejor las vueltas en carreras muy largas.** Las consultas que resumen una carrera entera estaban tomando un atajo que no ahorraba nada (un índice que no descarta ninguna vuelta), y salía más caro que leer los datos de frente. Ahora, al arrancar, PitWall mide su propia base de datos y elige bien. Sobre la carrera de Modena: la **mejor vuelta por carril** pasa de 78 a **18 milésimas**, el resumen de la carrera de 63 a **30**, y el de las mangas anteriores de 71 a **39**. Arrancar cuesta unas **45 milésimas** más, una sola vez.
- **La página de estadísticas en vivo dejó de rehacer la clasificación estimada en cada cruce.** Esa vista se pedía de nuevo con **cada vuelta que entra** y cada vez recalculaba la proyección desde cero (**68 milésimas** en una carrera de 24 horas), saltándose los cálculos ya hechos —el mismo fallo que tenía la app Lap—. Ahora aprovecha los del motor.
- **Comprobado en el escenario real de las 24 horas de agosto.** Con el servidor de verdad, cruces reales entrando (22 carriles a ~2,2 por segundo), **100 móviles** con la app nativa conectados y **22 equipos** en la app Lap web a la vez: PitWall responde en **1,1 milésimas** de media (5,2 en el peor 1%, 59,3 como máximo) y **ninguna** de las 4.295 medidas superó el límite a partir del cual podría perderse un cruce. La app Lap web atiende **53,5 peticiones por segundo**, respondiendo en 11,9 milésimas de media y 27,4 en el peor caso.

## [1.8.1] — 2026-07-15

### Corregido
- **Las cajas DS-300 que repiten la trama ya no cuentan vueltas de más.** Con varias cajas conectadas, algunos adaptadores entregaban **cada cruce repetido 2-3 veces** en el mismo instante y PitWall lo contaba como varias vueltas (×2, ×3). Ahora, al separar una ráfaga de tramas pegadas, **descarta las copias idénticas consecutivas** (mismo carril y mismo contador) y cuenta el cruce **una sola vez**. Los cruces simultáneos de carriles **distintos** se siguen respetando (que es justo lo que esa separación recupera). El montaje de **una caja por puerto** no se ve afectado.
- **Reasignación de vueltas fantasma por certificación (ya no adivina).** Al detectar una vuelta fantasma (por debajo del Pt), antes se reasignaba «al vuelo» al carril que más tardaba —y a veces se la daba a un carril que no era—. Ahora la **retiene** y solo se la asigna al carril que **de verdad se saltó un cruce**, cuando ese carril lo **confirma al cruzar** (su vuelta sale ~el doble de su media). Si nadie lo confirma, se queda como fantasma para **revisión manual** en el corrector. El carril de origen **nunca** la cuenta.
- **Aviso de voz de la reasignación, sin repetir «Vuelta ignorada».** Al asignar la vuelta al carril que tocaba se decía «Vuelta ignorada pista X» **otra vez** (ya se había dicho al detectar el fantasma) y luego «Vuelta asignada pista Y». Ahora solo se anuncia la **asignación**; la «ignorada» se dice **una única vez**, al detectar el fantasma. Vale para el directo y para la app **Lap** del piloto.

## [1.8.0] — 2026-07-15

### Añadido
- **Nueva fuente de datos «DS-300 agrupador».** En **Ajustes → Fuente de datos** hay una cuarta opción para los montajes en los que un aparato **agrupador** junta **varias cajas DS-300 (de 2 a 4) en un solo puerto COM**. Basta con indicar el **puerto**, el **baud** (57600, 8N1) y el **nº de cajas** (2, 3 o 4 → 16, 24 o 32 carriles). Antes PitWall daba por hecho «una caja por puerto»; ahora también entiende varias cajas por un único cable.
- **Carriles numerados de forma global con el agrupador.** PitWall separa cada caja por su identificador de trama y numera los carriles de corrido: caja 1 → carriles **1–8**, caja 2 → **9–16**, caja 3 → **17–24** y caja 4 → **25–32**. No hay que configurar nada más: cada carril aparece con su número global en toda la app.
- **Una sola señal de salida arranca todos los circuitos del agrupador.** Como el agrupador comparte un único director, un **GO** arranca, pausa, reanuda o finaliza **a la vez** todas las cajas que cubre (igual que la simulación o BART), y el **STOP** cancela la manga completa. Funciona tanto en carrera con mangas multi-circuito (p.ej. 8+8+8+8) como en **Entrenos competitivos**.

### Corregido
- **El modo de una caja por puerto no cambia.** La opción **DS-300** de siempre (una caja = un puerto) se comporta exactamente igual que antes; el agrupador es una vía nueva y separada, no la sustituye.

## [1.7.1] — 2026-07-13

### Añadido
- **Botón de pantalla completa en el directo.** La barra superior del marcador en directo tiene ahora un botón que pone la vista a pantalla completa (y otro para salir); el icono cambia según el estado. Combinado con el auto-ajuste, el marcador ocupa toda la pantalla del dispositivo sin bordes del navegador. También se puede usar la tecla del navegador (F11 en Windows/Linux, Ctrl+Cmd+F en Mac).
- **Panel «Todas las tarjetas» en el control de pilotos.** Un botón nuevo abre en otra ventana la vista con las tarjetas de los 24 carriles a la vez, sin el pase de hojas: útil para tener toda la parrilla de un vistazo en una pantalla dedicada. Ese panel tiene también su propio botón de pantalla completa y se actualiza en vivo igual que la vista normal.

### Cambiado
- **En la vista «detalles» del directo, el Δ de cada tarjeta pasa a ser el «Gap V».** Antes ese hueco mostraba la consistencia (media − mejor vuelta). Ahora muestra el mismo **Gap V** de la clasificación estimada: las vueltas proyectadas que le separan del que va justo por delante en la general (el líder muestra «—»). Así el dato de la tarjeta coincide con el de la clasificación y se ve de un vistazo la distancia proyectada al rival de delante.
- **El control de pilotos mantiene al piloto que corre al cambiar de manga.** Al terminar una manga ya no baja del coche al piloto que iba conduciendo: se le pre-arma automáticamente en el nuevo carril de su equipo para la manga siguiente (un piloto puede rodar varias mangas seguidas). Solo lo sustituye un fichaje nuevo. Si el equipo descansa la manga siguiente, no se arrastra.
- **El panel de fichaje (pre-arme) sigue visible con la manga en marcha.** Antes desaparecía al dar el GO; ahora se mantiene durante la manga (y en pausa) para ver de un vistazo qué carril no ha fichado todavía.

### Mejorado
- **En el control de pilotos, el total del piloto se actualiza al momento mientras corre.** Con un piloto en pista, su «Total piloto» —tanto el de la cabecera de la tarjeta como el de su fila en la lista de pilotos— va subiendo en tiempo real junto al cronómetro del turno, sin esperar al fin del turno.
- **El marcador en directo llena la pantalla en montajes grandes.** En carreras con más de 8 carriles (varias cajas), el marcador de directo pasa a una rejilla de tarjetas. Antes las tarjetas tenían un tamaño tope y quedaban pequeñas y centradas, con una franja negra arriba en pantallas grandes; en pantallas pequeñas, en cambio, sobraban carriles y aparecía scroll. Ahora la rejilla se ajusta sola a la resolución del dispositivo: calcula cuántas columnas y qué alto de tarjeta hacen que **todas** las tarjetas quepan y llenen la pantalla sin scroll, y el tamaño de letra crece o mengua con la tarjeta. Se recalcula al cambiar de resolución o de tamaño de ventana.

---

## [1.7.0] — 2026-07-10

### Añadido
- **Colocar a cada piloto en su carril arrastrándolo.** Tras la pole, la elección de carriles se hace colocando a cada piloto o equipo en un carril concreto: lo arrastras desde la bolsa de arriba hasta el carril que quieras, o tocas primero al piloto y luego el carril. Puedes moverlo entre carriles o entre tandas, o devolverlo a la bolsa tocándolo. Ya no hay que seguir el orden de pole: colocas a cada uno donde decidas.
- **Reparto de la carrera en varias tandas.** Puedes dividir la carrera indicando el «Nº de tandas», con tandas del tamaño que quieras; la misma forma de colocar sirve tanto para una sola tanda como para varias. El botón «+ descanso» añade plazas de descanso a una tanda.
- **Carriles en orden y agrupados por circuito.** Los carriles se muestran siempre en orden numérico. Si el montaje tiene varias cajas —por ejemplo tres cajas de ocho, 24 carriles— se agrupan y rotulan por circuito: «Circuito 1» (1-8), «Circuito 2» (9-16) y «Circuito 3» (17-24), para no perderse en montajes grandes.
- **Todas las tandas se crean de una sola vez.** Al confirmar se generan de golpe todas las tandas con cada piloto en el carril donde lo colocaste; antes solo se creaba la primera y las demás había que añadirlas a mano.
- **Recuperación de una manga tras un corte.** Si PitWall se reinicia (o se corta la corriente) con una manga en marcha, al volver a arrancar retoma esa manga automáticamente en vez de darla por perdida, siempre que la caja confirme que sigue rodando. Las vueltas que ocurrieron durante el corte se reponen con la media del carril y quedan **marcadas** en el corrector, para poder revisarlas o quitarlas a mano. El tiempo del corte se cuenta como conducido en el control de turnos.
- **Aviso de qué caja DS se ha quedado sin señal.** Con varias cajas, si una pierde la conexión el aviso indica **cuál** (por ejemplo «Sin señal · caja 2»), en la vista de directo y en el pie del kiosco de turnos. Antes, con una caja caída y las demás vivas, el aviso podía no salir.

### Cambiado
- **Nueva regla de desempate a igualdad de vueltas: la coma de la última manga.** Cuando dos participantes terminan con el mismo número de vueltas, ahora desempata **quién iba más adelantado en pista al caer la bandera de la última manga** — su «coma» (la fracción de la vuelta en curso en ese momento) más alta. Se mide como los segundos entre el último cruce del coche y el final de la manga, respecto a su media de vuelta. Si un coche descansó la última manga, cuenta la última que sí corrió. El tiempo total pasa a ser un criterio secundario, solo por si empataran también en esa coma. **Este cambio puede alterar el orden de la clasificación** respecto a versiones anteriores en los empates a vueltas. El nuevo criterio es coherente en todas las pantallas: marcador en directo, vista Le Mans, resultados y la app Lap ordenan igual.

### Mejorado
- **El panel de vueltas rápidas ahora se adapta a ventanas pequeñas.** El panel a pantalla completa era una tabla fija de tres columnas que estiraba el tamaño de letra para llenar el alto; al encoger la ventana quedaba estrecho e incómodo de leer. Ahora usa las mismas píldoras de colores que el marcador de «VUELTAS RÁPIDAS» del directo, que se recolocan solas en varias filas según el ancho disponible. Así se puede dejar el panel en una ventana pequeña junto al directo sin que se desborde ni se descuadre.

### Corregido
- **La misma vuelta ya no muestra un tiempo distinto en el panel y en el directo.** El panel de vueltas rápidas redondeaba a milésimas mientras que el resto de PitWall trunca a centésimas, así que una misma vuelta podía verse como `8.09` en el panel y `8.08` en el directo. Ahora el panel usa exactamente el mismo formato que el directo y los tiempos coinciden.
- **PitWall ya no se queda sin memoria al desconectar una caja DS.** Al perder la conexión con una caja mientras corría una manga, en algunos casos el consumo de memoria crecía sin parar hasta tumbar el programa. Ahora el enlace caído se detecta y se cierra correctamente, y el consumo se mantiene estable.

## [1.6.2] — 2026-07-09

### Corregido
- **La vuelta de la bandera se recuperaba mal en los coches más rápidos.** Cuando cae la bandera, la última vuelta que la caja DS-300 sí contó puede llegar demasiado tarde y perderse; PitWall la repone comparando su propio recuento con el contador de la caja. Pero ese contador solo cuenta hasta 99 y vuelve a empezar, así que en cuanto un coche pasaba de 100 vueltas en una manga la comparación salía negativa y la recuperación se desactivaba en silencio — justo para los coches que más vueltas dan. Ahora se reconstruye el número real de vueltas.
- **La «coma» de la caja que termina antes.** La coma es la fracción de vuelta que un coche llevaba recorrida cuando cayó la bandera, y desempata a igualdad de vueltas. Con varias cajas DS, la que termina antes que las demás veía la coma de sus carriles disparada al máximo, porque se calculaba con el momento en que terminó la **última** caja. Ahora se usa el fin real de cada caja.
- **Desempate coherente entre pantallas.** La clasificación proyectada (panel y Le Mans) desempataba por la suma de comas y la pantalla de resultados por la coma media de cada manga. Dos equipos empatados a vueltas podían aparecer en orden opuesto según la pantalla que se mirara. Ahora las dos usan la misma regla: la coma media por manga. En las carreras ya guardadas el orden no cambia.
- **Una manga parada ya no cuenta como si estuviera corriendo.** Al detener una manga y devolverla a pendiente, se conservaba su hora de inicio, así que la clasificación estimada la seguía tratando como una manga en marcha y a la vez la excluía de las que quedan por correr. Los cálculos quedaban mal en toda la ventana entre el stop y la nueva salida.

## [1.6.1] — 2026-07-09

### Corregido
- **El marcador ya no se atasca en las últimas horas de una carrera larga.** Cada vez que un coche cruzaba la meta, PitWall recalculaba la clasificación y la proyección leyendo **todas** las vueltas de la carrera. En una prueba de 24 horas eso son más de 160.000 vueltas, y el cálculo llegaba a tardar 174 milésimas por cruce: con 24 carriles cruza un coche cada 0,8 segundos, así que el programa pasaba más del 20% del tiempo bloqueado justo en la hora en la que se decide la carrera. Ese bloqueo retrasaba el cronómetro y —lo más grave— podía partir en dos una trama del DS-300 y perder una vuelta.
- **Ahora las mangas ya terminadas se calculan una sola vez y se reutilizan**, y solo se recalcula la manga en curso: el coste baja de 174 a 2 milésimas por cruce y deja de crecer con las horas de carrera. Comprobado sobre las 160.569 vueltas reales de la carrera de 24 horas de Modena, la clasificación resultante es idéntica, equipo a equipo, en las 22 mangas.

## [1.6.0] — 2026-07-09

### Corregido
- **Un cable suelto ya no deja ciega una caja DS.** Si una trama de cruce llegaba partida (un tirón del cable USB, un pico de latencia), el programa fallaba al interpretarla y se quedaba atascado releyendo la misma trama rota: esa caja —sus ocho carriles— dejaba de registrar vueltas el resto de la manga, y nadie se enteraba porque el programa seguía aparentemente vivo. Ahora la trama rota se descarta y el cronometraje continúa.
- **Aviso cuando una caja DS se queda muda.** El DS-300 envía una señal de vida cada minuto mientras la manga corre. Si dejaba de enviarla pero el puerto seguía abierto (caja colgada, fallo del USB), PitWall mostraba el enlace en verde y esos ocho carriles no contaban vueltas durante horas. Ahora, si pasan más de 75 segundos sin señal con la manga en marcha, se marca el enlace como caído y se intenta reconectar. Con la manga parada el silencio es normal y no se avisa.
- **Un fallo del disco al cerrar una manga ya no contamina la siguiente.** Si al terminar una manga fallaba la grabación (disco lleno, base de datos ocupada), el cronometraje quedaba en un estado a medias: la manga constaba como terminada pero el motor seguía creyéndola activa, y el siguiente GO del DS no arrancaba la manga nueva. Ahora el cierre se completa siempre, aunque la grabación falle.
- **Retirados los atajos de prueba que podían borrar la carrera.** Existían unas direcciones internas de prueba que simulaban las señales del DS. Una de ellas cancelaba la manga activa y borraba todas sus vueltas —horas de carrera— sin pedir confirmación, y bastaba con abrir cierta página en el ordenador de cronometraje para dispararla sin querer. Ya no están disponibles salvo que se active expresamente el modo banco de pruebas.
- **El botón «Eliminar pending setup» ya no cierra la carrera en curso.** En una carrera larga siempre hay mangas futuras pendientes; ese botón de la pantalla de diagnóstico las daba por terminadas junto con la propia carrera, que a partir de ese momento dejaba de encadenar mangas y se paraba sin avisar. Ahora nunca toca la carrera que se está corriendo.

## [1.5.2] — 2026-07-08

### Corregido
- **Parar una manga que se quedó colgada tras reiniciar el programa:** si PitWall se cierra o se reinicia mientras una manga está corriendo, la manga sigue marcada como activa aunque el cronometraje ya no esté en marcha. Al pararla, se borraban las vueltas y la manga volvía a pendiente, pero los turnos de los pilotos se quedaban con el tiempo acumulado y sin cerrar: el piloto arrastraba tiempo de una manga anulada y no podía volver a fichar su QR. Ahora parar una manga da el mismo resultado tanto si el cronometraje sigue vivo como si se perdió al reiniciar: se descarta el tiempo de esa manga (el de las mangas anteriores no se toca), se conserva qué piloto está en cada carril y todos quedan listos para el siguiente GO sin tener que reescanear. Lo mismo se aplica al reseteo de mangas desde la pantalla de diagnóstico.

## [1.5.1] — 2026-07-08

### Añadido
- **Reglas de turnos a la vista** en la pantalla de control de pilotos: en la cabecera, junto al nombre de la carrera, ahora se muestran el tiempo mínimo y el máximo que puede rodar cada piloto, el número máximo de turnos y los minutos finales en los que ya no se admiten cambios de piloto. Estaban configuradas en la carrera pero no aparecían en ninguna parte de la pantalla. Los puntos de color son los mismos de la leyenda de carriles (morado el mínimo, rojo el máximo). Los límites que estén sin poner no se muestran.

### Mejorado
- **Lista de pilotos por tiempo más legible:** se quita el punto de categoría (oro, plata, bronce) que iba delante de cada nombre en la pantalla de control de pilotos. Despistaba, porque en esa pantalla los colores significan estado del turno (ámbar «a punto», rojo «pasado»). La categoría sigue estando en el histórico de turnos y en el informe final. De paso, los nombres largos ganan sitio y dejan de cortarse.

## [1.5.0] — 2026-07-08

### Añadido
- **Panel de pre-arme** en la pantalla de control de pilotos, visible mientras la manga aún no ha arrancado: una casilla por carril, agrupadas por circuito, **verde** si el equipo ya ha pasado su QR y **ámbar a rayas** si falta. Arriba, el contador «21/24 fichados». A la derecha de cada circuito aparece el nombre de los equipos que faltan. Cuando fichan todos, el panel se pone verde y avisa de que están listos para el GO. Se ve entero aunque la lista de carriles esté paginada, que es donde antes se perdía de vista el equipo que faltaba. Los equipos en descanso no cuentan.

### Mejorado
- **Tarjetas de carril más compactas**, para que quepan más de una vez en pantalla.
- La altura de las tarjetas **se ajusta sola** al equipo con más pilotos de la manga: antes tenía una altura fija y a un equipo de seis pilotos se le cortaba el último de la lista.
- Los **nombres largos de piloto** se encogen en lugar de cortarse con puntos suspensivos; los muy largos se parten en dos líneas.

## [1.4.1] — 2026-07-08

### Añadido
- **Ensayo automático de extremo a extremo del control de turnos** sobre tres cajas DS emuladas (24 carriles) con tramas reales: salida escalonada, cambio de piloto en caliente, pausa de una sola caja, stop forzado, nueva salida y fin escalonado. Comprueba además que el informe final no se deja a ningún piloto.

### Corregido
- **Hora de entrada con varias cajas DS:** cada caja arranca cuando le llega su propia señal de salida (el GO es escalonado), pero la hora de entrada de los pilotos se anotaba con la salida de la **primera** caja. En la cronología del informe, los pilotos de la segunda y la tercera caja aparecían entrando varios segundos antes de que su caja hubiera arrancado. Ahora cada caja anota a sus pilotos con su propia salida. El tiempo acumulado ya era correcto; lo que fallaba era la hora que se mostraba.
- **Pilotos de una caja que nunca sale:** un piloto cuya caja no llega a recibir su señal de salida ya no consta como que rodó — queda sin hora de entrada y con 0 de tiempo.
- Medido sobre el ensayo, la desviación del cronómetro de cada piloto queda en **0,5 segundos en 24 horas** (antes eran unos 89 segundos, siempre a la baja).

## [1.4.0] — 2026-07-08

### Añadido
- **Informe final de turnos:** botón «Informe final» en el histórico de turnos de la carrera. Un informe completo con el tiempo total y el número de turnos de cada piloto, las reglas aplicadas, las infracciones marcadas y la cronología turno a turno de cada manga. Se puede imprimir, descargar como HTML autónomo (para adjuntar a una reclamación) y exportar a Excel. Los turnos con el tiempo corregido a mano por el staff aparecen señalados.
- **Pruebas automáticas del control de turnos** (50 pruebas) que recorren el ciclo completo: pre-arme antes del GO, cambio de piloto en caliente, pausa y reanudación, stop forzado y fin de manga, incluido el arranque escalonado de tres cajas DS.

### Mejorado
- **Stop forzado:** antes borraba todos los turnos de la manga y obligaba a volver a escanear todos los QR. Ahora solo descarta el tiempo acumulado **en esa manga** (lo registrado en mangas anteriores no se toca), conserva qué piloto está en cada carril y los contadores vuelven a arrancar solos con el siguiente GO.
- **Pausa y reanudación:** la pausa congela el contador de todos los pilotos y al reanudar no se les cobra el tiempo parado.

### Corregido
- **Tiempo de cada piloto exacto:** el cronómetro sumaba un segundo por cada tic de reloj en vez de medir el tiempo real y, como los tics llegan tarde, siempre contaba de menos — unos **89 segundos perdidos por piloto en 24 horas** medidos en banco. Ahora el tiempo se calcula por marcas de tiempo y tampoco se pierde la fracción de segundo al abrir y cerrar cada turno.
- Un piloto que estuviera en **dos equipos del catálogo** veía su tiempo y sus turnos multiplicados (×2 con dos equipos), lo que con un tiempo máximo por piloto provocaba infracciones falsas.
- Dos pilotos con el **mismo nombre** en equipos distintos se cruzaban el tiempo entre ellos.
- Un turno cuyo piloto se hubiera **borrado del catálogo** desaparecía del total del equipo.
- Si el staff pre-armaba a un piloto y lo **sustituía antes del GO**, el sustituido se llevaba igualmente un turno de 0 segundos que contaba contra el máximo de turnos permitidos.
- El histórico de turnos **no mostraba a los pilotos que nunca ficharon**, que es justo la infracción más grave (no llegar al tiempo mínimo): sencillamente no aparecían.
- El **límite de número de turnos** se calculaba pero no se aplicaba: un piloto que se pasaba de turnos salía como «OK».
- El aviso de **«último turno»** nunca saltaba si el máximo de turnos era 1.
- Los **tiempos largos** se mostraban mal: 4 horas se pintaban como «240:00» en vez de «4:00:00».
- Con **varias cajas DS**, un circuito que terminaba antes que los demás seguía sumando tiempo a sus pilotos.
- Un **carril sin caja asignada** sumaba tiempo aunque no estuviera corriendo.

## [1.3.1] — 2026-07-07

### Corregido
- **«Arrancar túnel» sin guardar antes:** el botón aplicaba el modo guardado (no el elegido en pantalla) y avisaba «El túnel está desactivado» aunque acabaras de seleccionar un modo. Ahora arrancar guarda primero la configuración que ves (modo, token, dominio, autoarranque) y arranca con ella.

## [1.3.0] — 2026-07-07

### Añadido
- **Instalador de cloudflared integrado:** si el binario no está en el sistema, la sección del túnel ofrece el botón «Instalar cloudflared», que descarga el release oficial de Cloudflare para tu sistema (macOS/Windows/Linux, Intel/ARM) a la carpeta de datos de PitWall — sin permisos de administrador y solo si el club lo quiere.
- **Guía de configuración del modo «Cloudflare propio»:** pasos numerados con enlaces al dashboard Zero Trust y a la documentación oficial para crear el túnel del club y obtener el token.

## [1.2.0] — 2026-07-07

### Añadido
- **Seguimiento público por internet configurable por club:** nueva sección en Ajustes para publicar las vistas públicas (directo, resultados, Lap) mediante un túnel de Cloudflare **propio de cada instalación** — ya no depende de ninguna cuenta central. Dos modos: **Rápido** (URL temporal `*.trycloudflare.com`, sin cuenta ni dominio) y **Cloudflare propio** (token del túnel del club con su dominio). PitWall arranca/para el túnel desde Ajustes (con estado y URL en vivo) y puede autoarrancarlo con el servidor. El control de la app sigue bloqueado desde fuera (403).

## [1.1.2] — 2026-07-07

### Mejorado
- **Editar carrera:** ahora se puede **asignar, cambiar o quitar el escenario** de cualquier carrera sin vueltas registradas (antes solo se podía cambiar si ya tenía uno). Al asignarlo se heredan carriles, secuencia y vuelta mínima y se regeneran las tandas pendientes; al quitarlo la carrera pasa a manual conservando su configuración.

## [1.1.1] — 2026-07-07

### Mejorado
- **Importar tanda con pole:** el orden de carril del envío se ignora y no se crean tandas — solo la carrera y la sesión de pole con todos los equipos; la parrilla se asigna después de correr la pole (flujo nativo de PitWall).

## [1.1.0] — 2026-07-07

### Añadido
- **Puente con PitWall Control (ida):** importar tandas desde un fichero JSON (`pitwall.tanda/v1`) o directamente por WiFi/LAN. La carrera y sus tandas se crean automáticamente con cada equipo en su carril de salida; los descansos (D1, D2…) se colocan y rotan con el motor de resistencia. Pantalla «Importar tanda» con PIN de emparejamiento para los envíos desde la red.
- **Puente con PitWall Control (vuelta):** nuevo endpoint `/link/races/:id/results.json` con los resultados por tanda (posición dentro de cada tanda) para que Control construya la clasificación del campeonato con su propia tabla de puntos.
- **Pole en la importación:** el contrato de tanda acepta `pole: true` y la pantalla de import tiene el checkbox «Esta carrera tiene pole»; se crea la sesión de pole con todos los equipos como participantes.
- **Historial de versiones visible:** la versión aparece en el pie de todas las páginas y enlaza a esta página de historial (`/changelog`).

### Mejorado
- **Excel de resultados:** la hoja «Comparativa» es idéntica a la web — orden de posición por carril «(n)», carril de la vuelta rápida, «Media gen / Mejor med» y fila de consistencia «Const. sin».

### Corregido
- Los descansos «D1..Dk» de Control ya no chocan con los carriles numéricos al importar una tanda (antes «D1» y el carril «1» daban *carril repetido*).

## [1.0.0] — julio 2026

Versión base de PitWall como software libre (AGPLv3):
- Cronometraje de carreras de slot con DS-300 y BART (resistencia por tandas/mangas con rotación de carriles y descansos, sprint, pole).
- Directo con proyección de clasificación, vista Le Mans, TV y estadísticas en vivo; seguimiento público por internet mediante túnel.
- Cliente web «Lap» por equipo (PIN, voz, estrategia de neumáticos).
- Resultados con media TicTac verificada, consistencia, comparativas y exportaciones (Excel con logo y estilo, HTML, CSV para Control).
- Carrera simulada desde tramas DS-300 (×1/×2/×5/×10).
- Race Link maestro↔esclavo (provisión de carrera + estado por LAN).
