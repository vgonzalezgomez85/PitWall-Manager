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
// Fuente «Phidget»: la conexión con una placa InterfaceKit por un HID falso (búsqueda
// por nº de serie, cruces por cambio de estado, semáforo y corriente en las salidas,
// botones, salidas en otra placa) y su encaje con SerialService.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();

const { test, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const SerialService     = require('../src/services/SerialService');
const ControlCarrera    = require('../src/services/ControlCarrera');
const PclcConnection    = require('../src/services/PclcConnection');
const PhidgetConnection = require('../src/services/PhidgetConnection');

const conexionesOriginales = SerialService._connections;
const tiemposOriginales = { ...ControlCarrera.TIEMPOS };
const linkOriginal = SerialService.getLinkStatus.bind(SerialService);
const espera = ms => new Promise(r => setTimeout(r, ms));

// 8/8/8 v902 (formato nuevo) y 0/0/4 v704 (relés, con eco).
const P888 = { vendorId: 0x06C2, productId: 0x45, release: 0x0902, serialNumber: '123456', path: 'hid-888', interface: 0 };
const P004 = { vendorId: 0x06C2, productId: 0x40, release: 0x0704, serialNumber: '654321', path: 'hid-004', interface: 0 };

function hidFalso(presentes = []) {
  const estado = { presentes: [...presentes], abiertos: [], noAbre: false };
  class HID extends EventEmitter {
    constructor(path) {
      super();
      if (estado.noAbre) throw new Error('could not open device');
      this.path = path; this.escrito = []; this.cerrado = false;
      estado.abiertos.push(this);
    }
    write(datos) { this.escrito.push([...datos]); }
    close() { this.cerrado = true; }
  }
  const modulo = {
    HID,
    devices() {
      return [{ vendorId: 0x046d, productId: 0xc52b, path: 'raton' },
              { ...P888, interface: 1, path: 'hid-888-lcd' },   // otra interfaz: no es la de datos
              ...estado.presentes];
    },
  };
  const abierto = path => estado.abiertos.filter(d => d.path === path && !d.cerrado).pop();
  return { modulo, estado, abierto };
}

// Report de una 8/8/8 nueva: entradas activas (lógica positiva) y, si se da, la muestra del sensor 0.
let contador = 0;
function report({ activas = [], ai0 = null } = {}) {
  let inv = 0xFF;
  for (const i of activas) inv &= ~(1 << i);
  const b0 = ((contador++ & 3) << 6);
  if (ai0 == null) return Buffer.from([b0, inv, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const raw = Math.round(ai0 * 4.095 / 1.001);
  return Buffer.from([b0, inv, 0x00, 0x10, 0x00, 0x00, 0x00, raw & 0xFF, (raw >> 4) & 0xF0]);
}

// Último estado de salidas escrito en una placa (sin el byte de report ID).
const salidasDe = dev => {
  const ultimo = dev.escrito[dev.escrito.length - 1];
  return ultimo ? [...Array(8)].map((_, i) => !!(ultimo[1] & (1 << i))) : null;
};

const CFG = {
  serial: '123456', lanes: 4,
  entradas: {
    vuelta: { 1: 'DI0', 2: 'DI1', 3: 'DI2', 4: 'AI0' },
    botones: { arrancarPausa: 'DI6', fin: 'DI7' },
    flanco: { DI2: 'bajada' },
    umbral: { AI0: 600 },
  },
  salidas: {
    corriente: { todos: 'DO0' },
    semaforo: { 1: 'DO1', 2: 'DO2', 3: 'DO3', 4: 'DO4', 5: 'DO5', GO: 'DO6', STOP: 'DO7' },
  },
  invertir: { corriente: true },
};

const abiertas = [];
let senales;

function placa({ cfg = CFG, laneOffset = 0, i = 0 } = {}) {
  const cruces = [];
  const emitir = ev => d => senales.push(ev + (d != null && ev === 'race_go' ? ':' + d : ''));
  const conn = new PhidgetConnection(
    i, laneOffset, d => cruces.push(d),
    emitir('race_started'), emitir('race_stopped'), emitir('race_paused'), emitir('race_resumed'),
    emitir('race_go'), emitir('race_finished'), emitir('race_resume_signal'),
    () => {}, () => {}, () => {},
  );
  conn._startScan = () => {};   // los tests llaman a _scanOnce a mano
  abiertas.push(conn);
  return { conn, cruces, cfg };
}

beforeEach(() => {
  senales = [];
  contador = 0;
  Object.assign(ControlCarrera.TIEMPOS, { semaforo: 30 });
});

afterEach(async () => {
  for (const c of abiertas.splice(0)) await c.close();
  Object.assign(ControlCarrera.TIEMPOS, tiemposOriginales);
  PhidgetConnection.setHidLoader();
  SerialService._connections = conexionesOriginales;
  SerialService.getLinkStatus = linkOriginal;
});

after(limpiarBdTemporal);

test('la fuente Arduino y la Phidget comparten la máquina de carrera y sus tiempos', () => {
  assert.equal(PclcConnection.TIEMPOS, ControlCarrera.TIEMPOS);
  assert.ok(new PclcConnection(0, 0, () => {}) instanceof ControlCarrera);
  assert.ok(new PhidgetConnection(0, 0, () => {}) instanceof ControlCarrera);
});

test('lista las placas Phidget21 conectadas con modelo, versión y nº de serie', () => {
  const fake = hidFalso([P888, P004, { ...P888, release: 0x0A00, serialNumber: '9', path: 'nueva' }]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { available, devices } = PhidgetConnection.listDevices();
  assert.equal(available, true);
  assert.deepEqual(devices.map(d => [d.serial, d.modelo, d.version, d.soportada]), [
    ['123456', 'InterfaceKit 8/8/8', 902, true],
    ['654321', 'InterfaceKit 0/0/4', 704, true],
    ['9', 'InterfaceKit 8/8/8', 1000, false],
  ]);
});

test('sin node-hid la lista avisa y la conexión no revienta', async () => {
  PhidgetConnection.setHidLoader(() => { throw new Error('Cannot find module node-hid'); });
  assert.equal(PhidgetConnection.listDevices().available, false);
  const { conn } = placa();
  await conn.connect(CFG);
  assert.equal(conn.connected, false);
  assert.match(conn.usbError, /node-hid/);
});

test('se engancha a la placa de su nº de serie cuando aparece y escribe el estado inicial', async () => {
  const fake = hidFalso([P004]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  assert.equal(conn.connected, false, 'la 0/0/4 no es la suya');

  fake.estado.presentes.push(P888);
  conn._scanOnce();
  assert.equal(conn.connected, true);
  assert.equal(conn.path, 'hid://06c2:0045/123456');
  const dev = fake.abierto('hid-888');
  // Sin estado previo: pista con corriente. Corriente invertida → DO0 físico a 0.
  assert.equal(salidasDe(dev)[0], false);
  assert.equal(dev.escrito[0][0], 0x00, 'report ID 0 delante');
  assert.equal(dev.escrito[0].length, 9);
});

test('si la placa está ocupada (PC Lap Counter abierto) lo dice y sigue buscando', async () => {
  const fake = hidFalso([P888]);
  fake.estado.noAbre = true;
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  assert.equal(conn.connected, false);
  assert.match(conn.usbError, /No se pudo abrir/);
  fake.estado.noAbre = false;
  conn._scanOnce();
  assert.equal(conn.connected, true);
  assert.equal(conn.usbError, null);
});

test('cruces por cambio de estado: el estado inicial no cuenta, el rebote tampoco', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn, cruces } = placa({ laneOffset: 8 });
  await conn.connect(CFG);

  conn._onReport(report({ activas: [0] }), 1000);      // coche parado encima al abrir: no es un cruce
  conn._onReport(report(), 1100);
  conn._onReport(report({ activas: [0] }), 5000);      // primer cruce: salida
  conn._onReport(report(), 5050);
  conn._onReport(report({ activas: [0] }), 5200);      // rebote (< 500 ms)
  conn._onReport(report(), 5250);
  conn._onReport(report({ activas: [0] }), 9000);      // vuelta de 4 s
  conn._onReport(report({ activas: [0, 1] }), 9010);   // el carril 2 entra mientras el 1 sigue encima

  assert.deepEqual(cruces, [
    { lane: 9,  timestamp: 5000, lapTimeMs: null },
    { lane: 9,  timestamp: 9000, lapTimeMs: 4000 },
    { lane: 10, timestamp: 9010, lapTimeMs: null },
  ]);
});

test('flanco de bajada: el cruce es al soltar la entrada', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn, cruces } = placa();
  await conn.connect(CFG);
  conn._onReport(report({ activas: [2] }), 0);
  conn._onReport(report({ activas: [2] }), 100);
  conn._onReport(report(), 200);
  assert.deepEqual(cruces.map(c => c.lane), [3]);
});

test('entrada analógica: cruce al pasar el umbral, con histéresis', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn, cruces } = placa();
  await conn.connect(CFG);
  conn._onReport(report({ ai0: 100 }), 0);
  conn._onReport(report({ ai0: 610 }), 1000);   // por debajo de 600 + histéresis: aún no
  conn._onReport(report({ ai0: 700 }), 1010);   // cruce
  conn._onReport(report({ ai0: 590 }), 1020);   // oscila en el umbral: sigue activa
  conn._onReport(report({ ai0: 650 }), 1030);
  conn._onReport(report({ ai0: 100 }), 1040);
  conn._onReport(report({ ai0: 800 }), 3000);
  assert.deepEqual(cruces.map(c => [c.lane, c.lapTimeMs]), [[4, null], [4, 1990]]);
});

test('GO: corta la corriente, enciende el semáforo luz a luz y al verde da corriente y GO', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  const dev = fake.abierto('hid-888');

  conn.sendGo(180000);
  assert.deepEqual(senales, ['race_go:180000']);
  assert.equal(salidasDe(dev)[0], true, 'corriente cortada (invertida: relé a 1)');
  assert.equal(salidasDe(dev)[6], false);

  await espera(20);
  const aMedias = salidasDe(dev);
  assert.ok(aMedias.slice(1, 6).some(Boolean), 'alguna luz del semáforo encendida');

  await espera(40);
  const verde = salidasDe(dev);
  assert.deepEqual(verde, [false, false, false, false, false, false, true, false]);
  assert.deepEqual(senales, ['race_go:180000', 'race_started']);
  assert.equal(conn.estado, 'corriendo');
});

test('pausa y STOP: corriente cortada y luz de STOP; los ecos de TimingService no repiten', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  const dev = fake.abierto('hid-888');
  conn.sendGo(0);
  await espera(50);

  conn.sendPause();
  conn.sendPause();
  assert.deepEqual(senales.filter(s => s === 'race_paused'), ['race_paused']);
  assert.deepEqual(salidasDe(dev), [true, false, false, false, false, false, false, true]);

  conn.sendResume();
  await espera(50);
  assert.equal(conn.estado, 'corriendo');
  assert.ok(senales.includes('race_resume_signal') && senales.includes('race_resumed'));

  conn.sendStop();
  assert.deepEqual(salidasDe(dev), [true, false, false, false, false, false, false, true]);
  assert.equal(conn.estado, 'reposo');
});

test('botones de la placa: arrancar/pausa alterna y fin para la carrera', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  const pulsar = (bit, ts) => { conn._onReport(report({ activas: [bit] }), ts); conn._onReport(report(), ts + 50); };

  conn._onReport(report(), 0);
  pulsar(6, 1000);
  assert.deepEqual(senales, ['race_go']);
  await espera(50);
  pulsar(6, 2000);
  assert.equal(conn.estado, 'pausa');
  pulsar(7, 3000);
  assert.equal(conn.estado, 'reposo');
  assert.deepEqual(senales, ['race_go', 'race_started', 'race_paused', 'race_stopped']);
});

test('botón de bandera amarilla: pausa con su luz encendida y se quita con el mismo botón', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const cfg = { ...CFG,
    entradas: { ...CFG.entradas, botones: { amarilla: 'DI5' } },
    salidas: { ...CFG.salidas, semaforo: { GO: 'DO6', STOP: 'DO7', AMARILLA: 'DO5' } } };
  const { conn } = placa({ cfg });
  await conn.connect(cfg);
  const dev = fake.abierto('hid-888');
  const pulsar = ts => { conn._onReport(report({ activas: [5] }), ts); conn._onReport(report(), ts + 50); };
  conn._onReport(report(), 0);
  conn.sendGo(0);
  await espera(50);

  pulsar(1000);
  assert.equal(conn.estado, 'pausa');
  assert.deepEqual(salidasDe(dev), [true, false, false, false, false, true, false, true]);
  pulsar(2000);
  assert.equal(salidasDe(dev)[5], false);
  await espera(50);
  assert.equal(conn.estado, 'corriendo');
  assert.deepEqual(senales, ['race_go:0', 'race_started', 'race_paused', 'race_resume_signal', 'race_resumed']);
});

test('la corriente en una placa de relés aparte (DO0@654321)', async () => {
  const fake = hidFalso([P888, P004]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const cfg = { ...CFG, salidas: { ...CFG.salidas, corriente: { todos: 'DO0@654321' } }, invertir: {} };
  const reles = placa({ cfg: { serial: '654321', lanes: 0 }, i: 1 });
  const { conn } = placa({ cfg });
  await reles.conn.connect(reles.cfg);
  await conn.connect(cfg);
  const dev004 = fake.abierto('hid-004');

  conn.sendGo(0);
  assert.equal(dev004.escrito[dev004.escrito.length - 1][1] & 1, 0, 'corriente cortada en el relé');
  await espera(50);
  assert.equal(dev004.escrito[dev004.escrito.length - 1][1] & 1, 1, 'al verde, corriente');
  assert.equal(salidasDe(fake.abierto('hid-888'))[0], false, 'la DO0 de la 8/8/8 no se toca');
});

test('desenchufada: se suelta, y al volver se reabre con el estado de las salidas', async () => {
  const fake = hidFalso([P888]);
  PhidgetConnection.setHidLoader(() => fake.modulo);
  const { conn } = placa();
  await conn.connect(CFG);
  conn.sendStop();
  const dev = fake.abierto('hid-888');
  dev.emit('error', new Error('device disconnected'));
  assert.equal(conn.connected, false);
  assert.equal(dev.cerrado, true);

  conn._scanOnce();
  const nuevo = fake.abierto('hid-888');
  assert.notEqual(nuevo, dev);
  assert.deepEqual(salidasDe(nuevo), [true, false, false, false, false, false, false, true]);
});

test('IO repetidas entre placas', () => {
  const rep = PhidgetConnection.ioRepetidas([
    { serial: '1', entradas: { vuelta: { 1: 'DI0' }, botones: { fin: 'DI0' } }, salidas: { corriente: { todos: 'DO0@2' } } },
    { serial: '2', salidas: { semaforo: { GO: 'DO0' } } },
  ]);
  assert.deepEqual(rep.map(r => [r.io, r.usos.map(u => u.tipo)]), [
    ['DI0@1', ['vuelta', 'boton']],
    ['DO0@2', ['corriente', 'luz']],
  ]);
});

test('con una placa Phidget, PitWall da el GO, termina por tiempo y no es BART', () => {
  SerialService._connections = [placa().conn];
  assert.equal(SerialService.isPhidget, true);
  assert.equal(SerialService.remoteGo, true);
  assert.equal(SerialService.softwareGo, true);
  assert.equal(SerialService.endsByTimer, true);
  assert.equal(SerialService.isBart, false);
  assert.equal(SerialService.isPclc, false);
  assert.equal(linkOriginal().circuits[0].label, 'Phidget');
  assert.equal(linkOriginal().circuits[0].isPhidget, true);
});
