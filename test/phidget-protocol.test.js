/*
 * PitWall — gestión y cronometraje de carreras de slot
 * Copyright (C) 2026 Víctor González Gómez <vgonzalezgomez@outlook.es>
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */
// Protocolo HID de las InterfaceKit de Phidget21. Los reports están hechos a mano
// según la especificación de docs/phidget/: aún no hay captura de una placa real.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/lib/phidgetProtocol');

const hex = s => Buffer.from(s.replace(/\s+/g, ''), 'hex');

test('versión desde bcdDevice: byte alto ×100 + byte bajo en binario', () => {
  assert.equal(P.versionDe(0x0821), 833);     // 8·100 + 0x21 (33)
  assert.equal(P.versionDe(0x0900 + 2), 902);
  assert.equal(P.versionDe(6), 600);          // < 0x100: ×100
  assert.equal(P.versionDe(undefined), 0);
});

test('formato por placa y versión', () => {
  assert.equal(P.formatoDe(0x45, 825), P.FORMATO.ANALOGICO_ANTIGUO);
  assert.equal(P.formatoDe(0x45, 902), P.FORMATO.ANALOGICO_NUEVO);
  assert.equal(P.formatoDe(0x45, 1000), null);
  assert.equal(P.formatoDe(0x7D, 150), P.FORMATO.ANALOGICO_ANTIGUO);
  assert.equal(P.formatoDe(0x7D, 250), P.FORMATO.ANALOGICO_NUEVO);
  assert.equal(P.formatoDe(0x7D, 300), null);
  assert.equal(P.formatoDe(0x36, 100), P.FORMATO.ANALOGICO_NUEVO);
  assert.equal(P.formatoDe(0x44, 602), P.FORMATO.DIGITAL_16);
  assert.equal(P.formatoDe(0x40, 704), P.FORMATO.SOLO_SALIDAS);
  assert.equal(P.formatoDe(0x81, 100), P.FORMATO.SOLO_SALIDAS);
  assert.equal(P.formatoDe(0x53, 100), P.FORMATO.DIGITAL_LCD);
  assert.equal(P.formatoDe(0x1234, 100), null);
});

test('eco de salidas y reenvío cada 200 ms según versión', () => {
  assert.equal(P.conEco(0x45, 820), false);
  assert.equal(P.conEco(0x45, 821), true);
  assert.equal(P.conEco(0x44, 600), false);
  assert.equal(P.conEco(0x44, 601), true);
  assert.equal(P.conEco(0x40, 703), false);
  assert.equal(P.conEco(0x40, 704), true);
  assert.equal(P.reenviaSalidas(0x45, 820), false);
  assert.equal(P.reenviaSalidas(0x45, 950), true);
  assert.equal(P.reenviaSalidas(0x7D, 120), true);
  assert.equal(P.reenviaSalidas(0x44, 602), false);
  assert.equal(P.emiteContinuo(0x45), true);
  assert.equal(P.emiteContinuo(0x44), false);
});

test('8/8/8 antigua: entradas de b[1] invertidas y dos paquetes alternos de sensores', () => {
  // Paquete par: sensores 0-3, salidas 0-3 en b[0] bits 4-7 (v≥821).
  // b[1] = 0xFA → bits 0 y 2 a cero → entradas 0 y 2 activas.
  // S0 = 0x0FF (255), S1 = 0x123, S2 = 0x800, S3 = 0xFFF.
  const par = Buffer.from([0x50, 0xFA, 0xFF, 0x10 | 0x00, 0x23, 0x00, 0xF0 | 0x08, 0xFF]);
  const a = P.decodificarEntrada(0x45, 830, par);
  assert.deepEqual(a.entradas, [true, false, true, false, false, false, false, false]);
  assert.deepEqual(a.sensores.slice(0, 4), [62, 71, 500, 1000]);
  assert.deepEqual(a.sensores.slice(4), [null, null, null, null]);
  assert.deepEqual(a.salidasEco, [true, false, true, false, false, false, false, false]);

  // Paquete impar: sensores 4-7; los 0-3 y las salidas 0-3 se heredan.
  const impar = Buffer.from([0x81, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const b = P.decodificarEntrada(0x45, 830, impar, a);
  assert.deepEqual(b.entradas, new Array(8).fill(false));
  assert.deepEqual(b.sensores, [62, 71, 500, 1000, 0, 0, 0, 0]);
  assert.deepEqual(b.salidasEco, [true, false, true, false, false, false, false, true]);
});

test('8/8/8 antigua anterior a la 821: sin eco de salidas', () => {
  const r = P.decodificarEntrada(0x45, 820, Buffer.from([0xF0, 0xFF, 0, 0, 0, 0, 0, 0]));
  assert.equal(r.salidasEco, null);
});

// Muestras de dos canales consecutivos empaquetadas en 3 bytes: [bajo par, alto par<<4 | alto impar, bajo impar].
const par3 = (rawPar, rawImpar) => [rawPar & 0xFF, ((rawPar >> 4) & 0xF0) | ((rawImpar >> 8) & 0x0F), rawImpar & 0xFF];
const comp = raw => Math.round(Math.min(0xFFF, Math.round(raw * 1.001)) / 4.095);

test('8/8/8 nueva: contador, entradas invertidas, eco, cuentas y muestras entrelazadas', () => {
  const raws = [0x000, 0x7FE, 0x123, 0xFFF, 0x400, 0x0AB, 0xC00, 0x001];
  const buf = Buffer.from([
    0x40 | 0x10,             // paquete 1, ratiométrico
    0xFE,                    // entrada 0 activa
    0x05,                    // salidas 0 y 2
    0x11, 0x11, 0x11, 0x11,  // una muestra por canal
    ...par3(raws[0], raws[1]), ...par3(raws[2], raws[3]),
    ...par3(raws[4], raws[5]), ...par3(raws[6], raws[7]),
  ]);
  const r = P.decodificarEntrada(0x45, 902, buf);
  assert.equal(r.contador, 1);
  assert.equal(r.perdido, false);
  assert.deepEqual(r.entradas, [true, false, false, false, false, false, false, false]);
  assert.deepEqual(r.salidasEco, [true, false, true, false, false, false, false, false]);
  assert.deepEqual(r.sensores, raws.map(comp));
  assert.equal(r.sensores[1], 500);
  assert.equal(r.sensores[3], 1000);   // 0xFFF·1,001 se recorta a 0xFFF
});

test('8/8/8 nueva: bytes de desborde, varias muestras (vale la última) y paquete perdido', () => {
  // Desborde en el par 0-1: un byte más antes de las cuentas. Canal 0 con 2 muestras,
  // canal 1 con 1, el resto con 0. Orden: c0[0], c1[0] (j=0) y c0[1] (j=1).
  const buf = Buffer.from([
    0x00 | 0x01,             // paquete 0, desborde en el par 0
    0xFF, 0x00,
    0x21,                    // desbordes (ignorados)
    0x21, 0x00, 0x00, 0x00,  // cuentas: c0=2, c1=1
    ...par3(0x100, 0x200),   // j=0: c0, c1
    0x34, 0x03,              // j=1: c0 sin giro → 0x034 + (0x03&0xF0)<<4 = 0x034
  ]);
  const previo = { contador: 2, entradas: null, sensores: [9, 9, 9, 9, 9, 9, 9, 9], salidasEco: null };
  const r = P.decodificarEntrada(0x45, 950, buf, previo);
  assert.equal(r.perdido, true);   // tras el 2 tocaba el 3
  assert.equal(r.sensores[0], comp(0x034));
  assert.equal(r.sensores[1], comp(0x200));
  assert.deepEqual(r.sensores.slice(2), [9, 9, 9, 9, 9, 9]);
});

test('8/8/8 nueva: un report corto no rompe la lectura', () => {
  const buf = Buffer.from([0x40, 0xFF, 0x00, 0x11, 0x11, 0x11, 0x11, 0x10]);
  const r = P.decodificarEntrada(0x45, 902, buf);
  assert.deepEqual(r.sensores, new Array(8).fill(null));
});

test('2/2/2: formato nuevo con dos canales', () => {
  const buf = Buffer.from([0x80, 0xFD, 0x02, 0x11, ...par3(0x800, 0x000)]);
  const r = P.decodificarEntrada(0x36, 100, buf);
  assert.equal(r.contador, 2);
  assert.deepEqual(r.entradas, [false, true]);
  assert.deepEqual(r.salidasEco, [false, true]);
  assert.deepEqual(r.sensores, [comp(0x800), 0]);
});

test('0/16/16: entradas en lógica directa y eco de salidas', () => {
  const r = P.decodificarEntrada(0x44, 602, hex('01 80 03 81'));
  assert.equal(r.entradas[0], true);
  assert.equal(r.entradas[15], true);
  assert.equal(r.entradas.filter(Boolean).length, 2);
  assert.deepEqual(r.salidasEco.map((v, i) => v ? i : -1).filter(i => i >= 0), [0, 1, 8, 15]);
});

test('0/16/16 v601: las salidas 8-15 llegan con los bits al revés', () => {
  const r = P.decodificarEntrada(0x44, 601, hex('00 00 00 01'));
  assert.deepEqual(r.salidasEco.map((v, i) => v ? i : -1).filter(i => i >= 0), [15]);
});

test('0/16/16 anterior a la 601: sin eco', () => {
  const r = P.decodificarEntrada(0x44, 600, hex('00 00'));
  assert.equal(r.salidasEco, null);
});

test('0/0/4: eco en b[0] desde la 704; no tiene entradas', () => {
  const r = P.decodificarEntrada(0x40, 704, hex('09'));
  assert.deepEqual(r.salidasEco, [true, false, false, true]);
  assert.deepEqual(r.entradas, []);
});

test('0/8/8 LCD: entradas directas en b[0]', () => {
  const r = P.decodificarEntrada(0x53, 100, hex('81'));
  assert.deepEqual(r.entradas, [true, false, false, false, false, false, false, true]);
});

test('placa o versión desconocida: null', () => {
  assert.equal(P.decodificarEntrada(0x1234, 100, hex('00')), null);
  assert.equal(P.decodificarEntrada(0x45, 1000, Buffer.alloc(8)), null);
  assert.equal(P.paqueteSalida(0x45, 1000, []), null);
});

test('paquete de salida: 8/8/8 antigua lleva ratiométrico en buf[3]', () => {
  const s = [true, false, false, false, false, false, false, true];
  assert.deepEqual([...P.paqueteSalida(0x45, 830, s)], [0x81, 0, 0, 1, 0, 0, 0, 0]);
  assert.deepEqual([...P.paqueteSalida(0x45, 830, s, { ratiometrico: false })], [0x81, 0, 0, 0, 0, 0, 0, 0]);
});

test('paquete de salida: 8/8/8 nueva con tasa de 8 ms por par y ratiométrico tras ellas', () => {
  const s = [false, true, false, false, false, false, false, false];
  assert.deepEqual([...P.paqueteSalida(0x45, 902, s)], [0x02, 0x77, 0x77, 0x77, 0x77, 1, 0, 0]);
  assert.deepEqual([...P.paqueteSalida(0x36, 100, [true, true])], [0x03, 0x77, 1, 0, 0, 0, 0, 0]);
});

test('paquete de salida: 0/16/16, 0/0/4 y LCD digitales', () => {
  const s16 = new Array(16).fill(false); s16[0] = true; s16[9] = true;
  assert.deepEqual([...P.paqueteSalida(0x44, 602, s16)], [0x01, 0x02, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...P.paqueteSalida(0x40, 704, [false, false, true, true])], [0x0C, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...P.paqueteSalida(0x53, 100, [true])], [0x01, 0, 0, 0, 0, 0, 0, 0x10]);
});

test('nombres de IO', () => {
  assert.deepEqual(P.parseIO('DI3'), { tipo: 'DI', n: 3, serie: null });
  assert.deepEqual(P.parseIO(' ai0 '), { tipo: 'AI', n: 0, serie: null });
  assert.deepEqual(P.parseIO('DO2@654321'), { tipo: 'DO', n: 2, serie: '654321' });
  assert.equal(P.parseIO('X1'), null);
  assert.equal(P.parseIO(''), null);
  assert.equal(P.nombreIO(P.parseIO('do7@12')), 'DO7@12');
});
