# Fuente «Phidget» (placas InterfaceKit de Phidget21)

Implementado en la v1.72.0 (fase 1 del [encargo](ENCARGO-phidget21.md)): vueltas, semáforo,
corriente general, botones y bandera amarilla. **Sin probar todavía con placas reales.**

| Pieza | Qué hace |
|---|---|
| `src/lib/phidgetProtocol.js` | Reports HID (puro): modelos, versión, formato, entrada → estado, estado → salida |
| `src/services/ControlCarrera.js` | Máquina de carrera común con la fuente Arduino |
| `src/services/PhidgetConnection.js` | Una placa = un circuito: búsqueda por nº de serie, cruces, salidas |
| `src/services/PhidgetIoTest.js` | Prueba de IO de Diagnóstico |
| `public/js/phidget-settings.js` | Editor de Ajustes → `settings.phidget_config` y `circuits_serial` |
| `test/phidget-protocol.test.js`, `test/phidget.test.js` | Reports hechos a mano y un HID falso |

## Protocolo USB HID

Reimplementado a partir de libphidget21 2.1.9 (`cphidgetinterfacekit.c`: `initAfterOpen`,
`dataInput`, `getPacket`). La librería es LGPLv3, así que **no se copia código**: esto es la
especificación.

### Identificación
VID `0x06C2`. Interfaz 0 (en la 8/8/8 LCD la 1 es el LCD; en Windows sin nº de interfaz se
descarta la ruta con `mi_01`).

| Placa | PID | Analógicas | Entradas | Salidas |
|---|---|---|---|---|
| 8/8/8 | 0x45 | 8 | 8 | 8 |
| 8/8/8 LCD | 0x7D | 8 | 8 | 8 |
| 0/16/16 | 0x44 | 0 | 16 | 16 |
| 0/0/4 | 0x40 | 0 | 0 | 4 |
| 0/0/8 | 0x81 | 0 | 0 | 8 |
| 2/2/2 | 0x36 | 2 | 2 | 2 |
| 0/8/8 LCD | 0x53 | 0 | 8 | 8 |
| 0/5/7 LCD | 0x51 | 0 | 5 | 7 |

Versión desde `release` (bcdDevice) de node-hid: `bcd < 0x100 ? bcd·100 : (bcd >> 8)·100 + (bcd & 0xFF)`.
El nº de serie es el string descriptor (`serialNumber`).

### Report de entrada (sin byte de ID)

- **8/8/8 antigua** (< 900; LCD < 200), cada 16 ms. Dos paquetes alternos según `b[0] & 1`
  (0 → sensores 0-3, 1 → 4-7). `b[1]` = entradas **invertidas** (bit a 1 = inactiva).
  Sensores de 12 bits: `S0 = b2 + (b3 & 0x0F)·256`, `S1 = b4 + (b3 & 0xF0)·16`,
  `S2 = b5 + (b6 & 0x0F)·256`, `S3 = b7 + (b6 & 0xF0)·16`. Eco de salidas en los bits 4-7
  de `b[0]` desde la 821.
- **8/8/8 nueva** (900-999; LCD 200-299; 2/2/2), cada 8 ms.
  - `b[0]`: bits 7-6 contador de paquete (+1 módulo 4; si salta, se perdió uno), bit 5 sobrecorriente,
    bit 4 eco ratiométrico, bits 0-3 un byte de desbordes por cada bit (pares de canales).
  - `b[1]` entradas **invertidas**, `b[2]` eco de salidas.
  - Tras los desbordes, el nº de muestras por canal en nibbles (alto = canal par, bajo = impar;
    se avanza un byte tras cada impar).
  - Muestras entrelazadas por índice de muestra y canal, alternando dos empaquetados:
    `raw = b[i] + (b[i+1] & 0xF0)·16` (avanza 2) y `raw = b[i] + (b[i−1] & 0x0F)·256` (avanza 1).
    Después `raw = min(0xFFF, round(raw·1,001))`.
- **0/16/16**: `b[0]`, `b[1]` entradas 0-7 y 8-15 en lógica **directa**. Eco en `b[2]`, `b[3]`
  (601-699); la **601** manda `b[3]` con los bits al revés. Antes de la 601 solo envía al cambiar.
- **0/0/4** (eco desde la 704) y **0/0/8**: `b[0]` = eco de salidas.
- **0/8/8 y 0/5/7 LCD**: `b[0]` entradas directas.
- Valor de sensor = `round(raw / 4,095)` (0-1000).

No hay latch: un pulso más corto que el periodo del report (8 o 16 ms) se pierde. Los cruces
son cambios de estado respecto al report anterior; el primer report solo fija el estado.

### Report de salida (estado completo)
Se escribe con `write([0x00, ...buf])` (report ID 0). Longitud 8 (**no verificado**).

- 8/8/8 antigua: `buf[0]` salidas, `buf[3]` = ratiométrico (1).
- 8/8/8 nueva y 2/2/2: `buf[0]` salidas; un byte de tasa por par de sensores
  (`min(ms, 8) − 1` en cada nibble, el impar en el alto: 8 ms → `0x77`); detrás, el ratiométrico.
- 0/16/16: `buf[0]`, `buf[1]`. 0/0/4 y 0/0/8: `buf[0]`. 0/8/8 y 0/5/7 LCD: `buf[0]` y `buf[7] = 0x10`.
- La librería reenvía las salidas **cada 200 ms** en la 8/8/8 821-999 y la LCD 120-299 (fallo de
  firmware anterior a la 902). PitWall hace lo mismo.

## Configuración (`circuits_serial`)

```json
{ "type": "phidget", "serial": "123456", "lanes": 4,
  "entradas": { "vuelta":  { "1": "DI0", "2": "DI1", "3": "AI0" },
                "botones": { "arrancarPausa": "DI6", "fin": "DI7" },
                "flanco":  { "DI1": "bajada" },
                "umbral":  { "AI0": 600 } },
  "salidas":  { "corriente": { "todos": "DO0@654321" },
                "semaforo":  { "1": "DO1", "2": "DO2", "3": "DO3", "4": "DO4", "5": "DO5", "GO": "DO6", "STOP": "DO7" } },
  "invertir": { "corriente": true, "luces": false } }
```

- `flanco`: `subida` (por defecto) = cuenta cuando la entrada se activa. `bajada` = cuando se
  desactiva. En las analógicas, `subida` = activa por encima del umbral (500 por defecto),
  con una histéresis de ±20.
- Botones: `arrancar`, `reanudar`, `pausa`, `arrancarPausa`, `corrienteOff`, `corrienteOn`,
  `corrienteOnOff`, `fin`, `amarilla` (los comandos «Track Call» de PC Lap Counter; `amarilla` = «Pace Car»).
- Luces: `1`-`5`, `GO`, `STOP` y `AMARILLA` (la de «PaceCar»).
- `DOn@serie` = salida de otra placa de la lista. Una placa solo de salidas va con `lanes: 0`.
- Rebote de 500 ms por carril y de 300 ms por botón. Tiempo de vuelta = resta de horas de llegada al PC.
- Al abrir sin estado previo: pista con corriente.
- Las placas que emiten sin parar (con analógicas) se dan por perdidas tras 1,5 s callada.

## Pendiente

- **Probar con placas reales** 1018_2 (8/8/8) y 1012_2 (0/16/16) en Windows, macOS y Linux:
  - serie y versión;
  - longitud real de los reports;
  - polaridad de las entradas;
  - escritura de salidas;
  - hot-plug;
  - que no se pierden cruces con coches rápidos.
- Fase 2: boxes por hardware y corriente por carril.
- Fase 3: luz de primer puesto. (La bandera amarilla ya está: es una pausa de PitWall con la luz `AMARILLA`; botón `amarilla`, `[BT09]` en el Arduino y botón «Amarilla» del directo.)
- Fase 4: importar `phidget.ini` de PC Lap Counter.
