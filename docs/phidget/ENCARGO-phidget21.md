# Encargo: fuente «Phidget» (placas InterfaceKit de Phidget21) en PitWall

> Documento de trabajo para implementar la fuente. Recoge lo investigado el 2026-12-07
> (código fuente de libphidget21 2.1.9, instalación local de PC Lap Counter 5.48i,
> web y foro de pclapcounter.be, y el código de PitWall v1.71.0).
> **Verificado** = visto en código o texto literal. **Inferido** = deducido.
> **No verificado** = sin prueba; hay que confirmarlo con una placa real.

## 1. Objetivo

Que un club que hoy usa **PC Lap Counter (PCLC) con una placa Phidget** pueda pasar a PitWall
con la misma placa y el mismo cableado, y hacer lo mismo que hacía:

- contar vueltas por carril,
- detectar entrada/salida de boxes,
- cortar/dar corriente (toda la pista y por carril),
- encender el semáforo y las luces por carril,
- usar botones externos (arrancar, pausa, reanudar, fin, corriente, bandera amarilla),

en **Windows, macOS y Linux**, sin instalar la librería de Phidgets.

## 2. Decisión técnica

- **No** usar la librería Phidget21 (solo Windows en la práctica para PCLC, 32 bits vía ActiveX, sin soporte)
  ni `phidget22` de npm (por USB solo abre placas PHIDUSB, no las HID antiguas).
- **Sí**: leer y escribir la placa **directamente por USB HID con `node-hid`**, que PitWall ya usa
  para el TicTac (`src/services/TicTacConnection.js`). Reimplementar el protocolo a partir de la
  especificación de la sección 4 (no copiar ni traducir código de libphidget21: es LGPLv3; citarlo como referencia).
- Placas objetivo (las que funcionan con PCLC): **8/8/8 (1018 hasta _2, PID 0x45)**, **0/16/16 (1012, PID 0x44)**,
  **0/0/4 (1014, PID 0x40)**, **0/0/8 (1017, PID 0x81)**. Las nuevas 1018_3 (PHIDUSB) **no** entran: tampoco funcionan con PCLC.
  La correspondencia SKU→PID es **inferida**; lo verificado es el PID y el nº de canales de la tabla.

## 3. Lo que hace PCLC con la Phidget (referencia de paridad)

Fuente: cadenas de `C:\Pc Lap Counter\rcclient.pbd` (ventana `w_phidget_setup`), `Language\WPLCENG.ini`,
web pclapcounter.be y foro. Funciona así: PowerBuilder → `PhidgetOcx.ocx` (propio, 32 bits) →
`Phidget21COM.dll` 2.1.8 → `phidget21.dll` → USB HID.

### 3.1 Placas e IO
- Hasta **4 placas** a la vez, identificadas por **número de serie** («`<tipo> SN:<serie>`»).
- Cada IO se nombra «Digital Input #n», «Analog Input #n», «Digital Output #n».
- Al guardar, avisa si una IO está repetida («already used for …»).
- Las entradas analógicas (8/8/8) también pueden ser detector, con «Sensitivity» 1 (alta)…1000 (baja).

### 3.2 Pantalla «Phidget card configuration» (pestañas)
| Pestaña | Filas | Columnas |
|---|---|---|
| Car Detection | carril 1..N | IO de entrada · sensibilidad (si es analógica) |
| | + casilla: «Pit IN si el coche está 1 s sobre el detector, Pit OUT al salir» | |
| Lane power | carril 1..N | IO de salida |
| Starting Lights | 5, 4, 3, 2, 1, GO, STOP, PaceCar | IO de salida |
| Other Lights (subpestañas) | carril 1..N | IO de salida, para: False start, Stop & Go, First place, Out of fuel, Low fuel, Max fuel, Pit stop |
| Pitstop detection | carril 1..N | IO PIT IN · sensibilidad · IO PIT OUT · sensibilidad |
| | + casilla: «Pit IN si el coche está 1 s sobre el detector de boxes, Pit OUT al salir» | |
| Track Call (comandos) | Start, Restart, Pause, Start-Pause-Restart, Power OFF, Power ON, Power ON-OFF, End race, Pace Car | IO de entrada |
| Driver Station | (RFID; fuera de alcance) | |

Opciones generales relacionadas (ventana de opciones de PCLC):
- «Reject laps less than» (vuelta mínima global).
- Corriente: LPT / K8000 / **Phidget** / ninguna, con **Invert Output**. Luces: ídem, con su propio Invert. «Other lights»: Invert propio.
- «Let all countdown lights BLINK during trackcall», «Set all countdown lights ON during pause» (inferido).
- «When power go OFF wait N sec before stop detection».
- «Set lane power OFF during pitstop and ON after refueling».
- No hay inversión de **entradas**: la polaridad se resuelve con el cableado (ver 3.4).

Configuración guardada en `phidget.ini` / `phidget_sn.ini` (secciones «Car detection», «Lane Power»,
«Starting Lights», «Pitin detection», «Pitout detection», «Remote control», luces…; claves `LANE_n`,
`LANEPOWER_n`, `LIGHTS_5..1|GO|STOP|PaceCar`, `PITI_`, `PITO_`, `CMDD_`, `L_FS_`, `L_SG_`, `L_FP_`, `L_OF_`,
`L_LF_`, `L_MF_`, `L_PI_`). Formato exacto del valor: **no verificado** (en este PC el fichero está vacío).

### 3.3 Comportamiento
- **Boxes**: tres modos: (a) entradas PIT IN y PIT OUT separadas por carril; (b) un detector de boxes con la regla de 1 s;
  (c) el propio detector de vuelta con la regla de 1 s. PCLC lo usa para el combustible (repostar entre PIT IN y PIT OUT),
  contar paradas, cortar la corriente del carril mientras reposta (opción), y stop & go.
- **Corriente**: global (Power ON/OFF, pausa, fin) y **por carril** (repostaje, sin combustible, stop & go: «cut the power of the lane … during 10 seconds»).
- **Semáforo**: 5 luces + GO + STOP + PaceCar; cuenta atrás de `startsec` (5 s por defecto).
- **Bandera amarilla / Pace car**: botón «Pace Car» alterna; enciende la luz PaceCar; en analógico «will just cut the power».
- **Botones**: los comandos de la tabla de 3.2.

### 3.4 Cableado típico (foro PCLC)
Fototransistor con pull-up de 4,7 kΩ a +5 V en el colector, emisor a masa. Esquema recomendado:
entrada a 0 en reposo y a 1 con el coche encima (activo alto). Con el esquema sencillo es al revés.
→ PitWall **sí** debe permitir elegir el flanco/polaridad por entrada (PCLC no lo hace, pero evita recablear).

## 4. Protocolo USB HID (de libphidget21 2.1.9, `cphidgetinterfacekit.c`)

Tarball oficial: https://www.phidgets.com/downloads/phidget21/libraries/linux/libphidget/libphidget_2.1.9.20190409.tar.gz
(extraído en el scratchpad de la sesión que hizo este encargo; volver a descargarlo si hace falta consultar).

### 4.1 Identificación
| Placa | VID | PID | Interfaz | Analógicas | Entradas | Salidas |
|---|---|---|---|---|---|---|
| 8/8/8 | 0x06C2 | 0x0045 | 0 | 8 | 8 | 8 |
| 8/8/8 con LCD | 0x06C2 | 0x007D | 0 (LCD en la 1) | 8 | 8 | 8 |
| 0/16/16 | 0x06C2 | 0x0044 | 0 | 0 | 16 | 16 |
| 0/0/4 | 0x06C2 | 0x0040 | 0 | 0 | 0 | 4 |
| 0/0/8 | 0x06C2 | 0x0081 | 0 | 0 | 0 | 8 |
| 2/2/2 | 0x06C2 | 0x0036 | 0 | 2 | 2 | 2 |
| 0/8/8 con LCD | 0x06C2 | 0x0053 | 0 | 0 | 8 | 8 |
| 0/5/7 con LCD | 0x06C2 | 0x0051 | 0 | 0 | 5 | 7 |

- **Nº de serie**: string descriptor USB estándar, decimal ASCII → `serialNumber` de `HID.devices()`.
- **Versión** (`deviceVersion`) desde `bcdDevice` → `release` en node-hid:
  `v = bcd < 0x100 ? bcd*100 : (bcd>>8)*100 + (bcd & 0xff)` (byte bajo en binario, no BCD).
- Filtrar `vendorId === 0x06C2 && interface === 0` (en la 0x7D la interfaz 1 es el LCD; en Windows/mac `interface` puede venir -1: usar `usagePage`/`path` si hace falta — **no verificado**).

### 4.2 Variantes por versión
- 8/8/8: `<821` sin eco de salidas · `821–899` con eco · `900–999` **formato nuevo** · `≥1000` no soportado.
- 8/8/8 LCD: `<120` · `120–199` · `200–299` formato nuevo · `≥300` no soportado.
- 0/16/16: `<601` sin eco (solo envía al cambiar) · `601` eco con bits de `b[3]` en orden invertido · `602–699` normal.
- 0/0/4: `<704` sin eco · `704–799` con eco.

### 4.3 Report de entrada (sin byte de ID; `b[0]` = primer byte de datos)
- **8/8/8 formato antiguo** (8 bytes, inferido): dos paquetes alternos según `b[0] & 1` (0 → sensores 0-3, 1 → 4-7;
  bits 4-7 de `b[0]` = eco de salidas 0-3 o 4-7 si v≥821). **`b[1]` = entradas digitales, bit i = entrada i, INVERTIDO**
  (bit a 1 = entrada FALSE). Sensores 12 bits: `S0=b2|(b3&0x0F)<<8`, `S1=b4|(b3&0xF0)<<4`, `S2=b5|(b6&0x0F)<<8`, `S3=b7|(b6&0xF0)<<4`. Cada 16 ms.
- **8/8/8 formato nuevo**: `b[0]` bits 7-6 contador de paquete (detectar pérdidas), bit 4 eco ratiométrico;
  **`b[1]` entradas, INVERTIDO**; `b[2]` eco de salidas; luego overruns, contadores por canal y muestras de 12 bits
  empaquetadas (ver `dataInput`, líneas 323-859). Cada 8 ms. Longitud: leer de lo que llega (no verificado; ≈64).
- **0/16/16**: `b[0]`,`b[1]` = entradas 0-7 y 8-15, **lógica directa**; `b[2]`,`b[3]` = eco de salidas (v601–699).
- **0/0/4, 0/0/8**: `b[0]` = eco de salidas.
- Valor de sensor = `round(raw/4.095)` (0..1000).
- **Sin latch**: cada report trae solo el estado actual. Un pulso más corto que el periodo (8/16 ms) se pierde.
  Detectar cruces por **cambio de estado respecto al report anterior** (como hace la librería).
- Las 8/8/8 envían continuamente (un silencio de 500 ms es error → reconectar). La 0/16/16 <601 solo envía al cambiar.
- Al abrir: leer unos reports para tener el estado inicial **antes** de contar cruces.

### 4.4 Report de salida (siempre el estado completo de todas las salidas)
- 8/8/8 antiguo: `buf[0]` bit k = salida k; `buf[3]` = ratiométrico (la librería lo fuerza a 1 al abrir).
- 8/8/8 nuevo: `buf[0]` salidas; `buf[1..4]` data rate por par de sensores (`min(ms,8)-1` por nibble); `buf[5]` ratiométrico.
- 0/16/16: `buf[0]` salidas 0-7, `buf[1]` salidas 8-15.
- 0/0/4, 0/0/8: `buf[0]`.
- 0/8/8 y 0/5/7 LCD: `buf[0]` salidas y `buf[7] = 0x10`.
- **Reenviar el paquete cada 200 ms** en 8/8/8 v821–999 y LCD v120–299 (la librería lo hace «to help with pre v902 bug»).
- Con node-hid: `write([0x00, ...buf])` (report ID 0) — igual que TicTac. Longitud del buffer = la del report de salida
  (8 en las placas antiguas: **no verificado**; node-hid 2.2.0, la instalada, no tiene `getReportDescriptor()`).

### 4.5 Plataformas
- **Windows**: driver HID del sistema; nada que instalar.
- **macOS**: IOHIDManager vía node-hid; puede pedir permiso de «Monitorización de entrada» (ya documentado para TicTac).
- **Linux**: regla udev para `/dev/hidraw*` (sugerida, no viene en el tarball):
  `KERNEL=="hidraw*", ATTRS{idVendor}=="06c2", MODE="0666"`. Documentarla junto a la del TicTac (`README.md`).
- Una placa la abre **un solo programa a la vez**: avisar en la UI si no se puede abrir (¿PCLC abierto?).

## 5. Estado actual de PitWall (v1.71.0) relevante

- Fuentes en `SerialService.js`: `serial_mode` ∈ `simulation|serial|serial_agg|bart|tictac|pclc`; `circuits_serial` (JSON) con
  una entrada por aparato → `circuitIndex` y `laneOffset` acumulado. Contrato de conexión: ver `PclcConnection.js`
  (constructor con 13 posiciones, `connect/close/_setConnected/reconexión`, `sendGo/sendPause/sendResume/sendStop/sendStart`,
  `setExternalRaceState`, `exportLaneState/importLaneState`, getters `connected/path/lastHeartbeatTs/rawLog`).
- **La fuente más parecida es `PclcConnection`**: el aparato solo da cruces y botones; PitWall hace el semáforo de 3 s,
  lleva la carrera (`remoteGo`, `softwareGo`, `endsByTimer`) y manda luces y corriente. **Phidget debe comportarse igual**
  (mismos flags, misma máquina de estados `_estado`, mismos guardas contra los ecos de `TimingService`).
- Uso de HID a copiar: `TicTacConnection` (loader inyectable `setHidLoader`, `listDevices()`, escaneo cada 2 s con hot-plug,
  `_releaseUsb`, `path` tipo `hid://…`).
- **Lo que NO existe hoy en el motor** (huecos de paridad):
  - Boxes por hardware: `[PInn]/[POnn]` se decodifican y se ignoran (`PclcConnection.js:335-339`). Las paradas se **deducen**
    del tiempo de vuelta (`TimingService.js` ~53-54 y ~1834, `is_pit_stop`).
  - Corriente por carril: el helper lo permite pero solo se manda «todas» (`[PW00x]`).
  - Bandera amarilla: `BT09` se decodifica pero `_onBoton` no la trata; la luz amarilla (`LUZ.AMARILLA=8`) nunca se envía.
  - Track call, salida falsa, stop & go, combustible: no existen.
  - Ojo: en el código «box/caja» = el aparato de cronometraje (DS), no el pit.
- Flujo de cruces: `onCrossing({lane, timestamp, lapTimeMs})` → `lane_crossing` → `GoOwnerService` → `TimingService._onCrossing`.
  **`lapTimeMs: null` = cruce de salida** (vuelta desde el GO): emitir `null` solo en el primer cruce tras el GO
  (`sendStart()` limpia la referencia), nunca a mitad de manga. Rebote de la conexión 500 ms; el motor añade 3000 ms y la vuelta mínima de la carrera.
- Reloj: marcas con `performance.timeOrigin + performance.now()` (como PCLC/TicTac).

## 6. Qué hay que hacer

### Fase 1 — Vueltas, semáforo, corriente global y botones (paridad con la fuente Arduino)
1. `src/lib/phidgetProtocol.js` (PURO, con tests): tabla de modelos (PID → nombre, nº entradas/salidas/analógicas),
   `versionDe(release)`, `formatoDe(pid, version)`, `decodificarEntrada(pid, version, buf, previo) → {entradas:[bool], sensores:[0..1000], salidasEco, contador}`,
   `paqueteSalida(pid, version, salidas:[bool], {ratiometrico}) → Buffer`. Cubrir con buffers de ejemplo de cada formato
   (incluidos la inversión de `b[1]` en 8/8/8, el orden invertido de la 0/16/16 v601 y los dos paquetes alternos del formato antiguo).
2. `src/services/PhidgetConnection.js`, mismo contrato que `PclcConnection` y `isPhidget = true`:
   - Una conexión = **una placa** (por nº de serie) = un circuito. Varias placas → varias entradas en `circuits_serial`
     (así se cubren las «hasta 4 placas» de PCLC y varias pistas).
   - Abrir por `serialNumber` (o la primera placa si no se indica), leer estado inicial, escaneo/reconexión como TicTac.
   - Asignación configurable (ver 6-Config): entrada → carril (vuelta), con flanco (subida/bajada) por entrada; entradas analógicas
     como detector con umbral (sensibilidad 1..1000, como PCLC).
   - Cruces por cambio de estado; rebote 500 ms como PCLC; tiempo de vuelta = diferencia de marcas del PC.
   - Semáforo, pausa, reanudación, stop y botones: **misma máquina de estados que `PclcConnection`** (extraer lo común a un
     módulo compartido si merece la pena, sin romper `pclc.test.js`).
   - Salidas: semáforo (5,4,3,2,1, GO, STOP), corriente global; **Invert** por grupo (corriente / luces / otras luces), como PCLC.
   - Escritura del estado completo de salidas; reenvío cada 200 ms en las versiones que lo necesitan.
   - Botones por entrada: Start, Restart, Pause, Start-Pause-Restart, Power OFF, Power ON, Power ON-OFF, End race, Pace Car.
   - `rawLog`, `FrameMonitor.push('phidget', …)` con un decodificador propio (entradas/salidas en texto), `DebugLogger` con categorías `phidget_*`.
3. `SerialService.js`: añadir el modo a la lista de `init()` (~720), `source` (~769), rama `type === 'phidget'` (~820),
   flags `isPhidget` e inclusión en `remoteGo`, `softwareGo`, `endsByTimer` (~1129-1149, **no** `isBart`), etiqueta en `getLinkStatus` (~1202).
4. Ajustes (`views/settings/index.ejs` + `SettingsController`): tarjeta «Phidget», panel con la lista de placas detectadas
   (endpoint `GET /api/settings/phidget-devices` como `tictacDevices`), y el editor de asignación (ver abajo). Añadir el modo
   a la condición de reconexión (~413) y al mensaje (~434).
5. `live.ejs:55-60`: títulos de los botones GO/STOP para esta fuente (hoy PCLC también cae en «arrancar_simulacion»; arreglar los dos).
6. `diagnostico-tramas.js`: chip «Phidget». Página de diagnóstico: **prueba de IO** como `d_phidget_io_check` de PCLC
   (ver en vivo cada entrada y poder encender/apagar cada salida) — imprescindible para montar la pista.

**Config (propuesta)** — entrada de `circuits_serial`:
```json
{ "type": "phidget", "serial": 123456, "lanes": 8,
  "entradas": { "vuelta": {"1": "DI0", "2": "DI1"}, "pitIn": {}, "pitOut": {},
                "botones": {"arrancar": "DI8"}, "flanco": {"DI0": "subida"},
                "umbral": {"AI0": 500} },
  "salidas":  { "corriente": {"todos": "DO0", "1": null}, "semaforo": {"1": "DO1", "GO": "DO6", "STOP": "DO7"},
                "luces": {"pit": {"1": "DO8"}} },
  "invertir": { "corriente": true, "luces": false, "otras": false },
  "pitPorPermanencia": { "vuelta": false, "box": false, "ms": 1000 },
  "esperaTrasCorteMs": 0 }
```
Avisar de IO repetidas al guardar (como PCLC). Con varias placas, una salida de otra placa (p. ej. un 0/0/4 de relés para la
corriente) se referencia con su nº de serie: valorar `"DO2@654321"`.

### Fase 2 — Boxes y corriente por carril (motor)
7. Eventos de boxes por hardware: `pit_in` / `pit_out` por carril desde la conexión (entradas PIT IN/PIT OUT, o regla de
   permanencia de 1 s sobre el detector de vuelta o de boxes). Propuesta: nuevo evento en `SerialService` (`lane_pit`),
   enrutado por `GoOwnerService`, y en `TimingService`: registrar la parada (inicio/fin/duración), marcar la vuelta como
   parada por hardware **en vez de** deducirla cuando la fuente lo dé, mostrarlo en live (🔧 ya existe) y en estadísticas.
   Reutilizar para PCLC `[PInn]/[POnn]` (hoy ignorados) — mismo evento.
8. Corriente por carril: API en la conexión (`ponerCorrienteCarril(carril, on)`) y usos: fin de carrera del carril
   (al terminar su manga), y opción «cortar corriente durante la parada» (como `PitCutpower`). Para PCLC, `[PWnn]` por carril.
9. Luz de boxes por carril (Other Lights → Pit stop) encendida entre pit in y pit out.

### Fase 3 — Bandera amarilla y resto de luces
10. Bandera amarilla / pace car: botón (Phidget «Pace Car», PCLC `BT09`) y botón en la UI → corta corriente de todos y
    enciende la luz PaceCar (y opcionalmente parpadeo del semáforo); al quitarla, semáforo y corriente. Decidir con el
    responsable si se modela como pausa de PitWall (lo más simple: es lo que hace PCLC en analógico).
11. Luz de primer puesto por carril (FP): encender la del líder según la clasificación en vivo.
12. Salida falsa, stop & go y combustible (FS, SG, OF/LF/MF): **fuera de alcance** salvo que se pida; PitWall no tiene esas
    funciones. Dejar las salidas configurables reservadas o no mostrarlas.

### Fase 4 — Migración desde PCLC (opcional)
13. Importar `phidget.ini` + `phidget_sn.ini` de PCLC a la config de 6-Config. Requiere ver un fichero real primero.

## 7. Pruebas
- `npm test` (`node --test`). Plantillas: `test/pclc.test.js` (máquina de estados, órdenes, flags, integración con
  `TimingService` y `SessionController`) y el HID falso de `test/tictac.test.js` (`setHidLoader`, `devices()`, `emit('data')`, `emit('error')`).
- Tests del protocolo con buffers construidos a mano para cada formato y placa.
- Sin hardware no hay emulador posible por HID: añadir un **modo simulado** de la conexión (inyectar reports) o un script en
  `scripts/` que alimente la conexión por un transporte alternativo, para probar la UI y la carrera.
- **Imprescindible** antes de publicar: probar con placas reales **1018_2 (8/8/8)** y **1012_2 (0/16/16)** en Windows, macOS
  y Linux: lectura de serie y versión, longitudes reales de los reports, polaridad de las entradas, escritura de salidas,
  hot-plug, y que no se pierden cruces con coches rápidos.

## 8. Convenciones del repo (AGENTS.md)
- Cabecera AGPL en cada `.js` (copiar de `PclcConnection.js`). Identificadores y comentarios en español; comentarios solo del porqué.
- Textos visibles con i18n en `src/locales/es.json`, `en.json`, `it.json` (en `it.json` el texto en español como provisional).
- Usar `softwareGo/remoteGo/endsByTimer`, nunca `isBart`, para decidir quién lleva la carrera. Las sesiones van por `GoOwnerService`.
- `node-hid` ya es dependencia opcional y está en `asarUnpack`; **no** hacer `npm install` (lock desactualizado, ver AGENTS.md).
- Al terminar cada fase: CHANGELOG + versión (fase 1 → 1.72.0), tabla «Fuentes de datos» de AGENTS.md, README (regla udev),
  y el agente `docs-expert` para manuales y memoria. Documentar el protocolo en `docs/phidget/` (este encargo) o en un `Phidget21-protocolo.md` en la raíz como los demás.

## 9. Fuera de este encargo (encontrado de paso)
- `SettingsController.js:429-430` usa `bartName/bartHost/bartPort` sin definir: guardar con `serial_mode === 'bart'`
  lanzaría un ReferenceError tras guardar y reconectar (no verificado en ejecución).

## 10. Fuentes
- libphidget21 2.1.9: `cphidgetinterfacekit.c` (`initAfterOpen`, `dataInput`, `getPacket`), `cphidgetconstants.c`, `linux/cusblinux-1.0.c`, `cthread.c`, `udev/99-phidgets.rules`.
- PCLC: https://www.pclapcounter.be/en/hardware/analogue/phidget-interface/ · https://www.pclapcounter.be/en/download/ ·
  https://www.pclapcounter.be/en/guide/fuel-management-analogic/ · foro https://pclapcounter.forumotion.com/t265-schema-to-connect-detector-to-phidget-0-16-16 ·
  https://pclapcounter.forumotion.com/t554-phidget-0-16-16-wiring · instalación local `C:\Pc Lap Counter\` (rcclient.pbd, Language\WPLCENG.ini).
- Phidgets: https://www.phidgets.com/docs/Language_-_JavaScript · https://www.phidgets.com/?prodid=1198 (1018_3, PHIDUSB) · https://www.phidgets.com/?prodid=7 (1012).
