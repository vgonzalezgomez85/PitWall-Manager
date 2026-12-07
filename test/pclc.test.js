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
// Fuente «Arduino (protocolo PC Lap Counter)»: el lector de mensajes, la conexión
// (cruces, semáforo, luces y corriente, botones del aparato) y su encaje con
// SerialService / TimingService / el GO de la manga.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();

const { test, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/database');
const P  = require('../src/lib/pclcProtocol');
const Manga             = require('../src/models/Manga');
const SerialService     = require('../src/services/SerialService');
const TimingService     = require('../src/services/TimingService');
const GoOwnerService    = require('../src/services/GoOwnerService');
const PclcConnection    = require('../src/services/PclcConnection');
const SessionController = require('../src/controllers/SessionController');
const { crearPerfil, crearEquipoCatalogo, crearCarreraConManga } = require('./helpers/seed');

const conexionesOriginales = SerialService._connections;
const tiemposOriginales = { ...PclcConnection.TIEMPOS };
const linkOriginal = SerialService.getLinkStatus.bind(SerialService);
const SENALES = ['race_go', 'race_started', 'race_paused', 'race_resumed', 'race_finished',
                 'race_stopped', 'race_resume_signal'];
const espera = ms => new Promise(r => setTimeout(r, ms));

function apagarTimers() {
  clearInterval(TimingService._tickInt);      TimingService._tickInt = null;
  clearTimeout(TimingService._autoStopTimer); TimingService._autoStopTimer = null;
  clearTimeout(TimingService._outageReconcileTimer); TimingService._outageReconcileTimer = null;
  clearTimeout(TimingService._lateCloseTimer);      TimingService._lateCloseTimer = null;
  clearTimeout(TimingService._flagReconcileTimer);  TimingService._flagReconcileTimer = null;
  if (TimingService.session) {
    Object.values(TimingService.session.circuits).forEach(c => {
      if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }
    });
  }
  TimingService._detachLapHandler();
  TimingService.session = null;
  TimingService._lateWindows.clear();
}

// Un Arduino conectado como en producción: sus señales salen por SerialService
// (los callbacks de connectMultiple) y lo que se le escribe queda en `escrito`.
function arduino({ lanes = 4, laneOffset = 0 } = {}) {
  const i = 0;
  const cruces = [];
  const conn = new PclcConnection(
    i, laneOffset,
    d => { cruces.push(d); SerialService.emit('lane_crossing', { circuit: i, ...d }); },
    ()   => SerialService.emit('race_started',       { circuit: i }),
    ()   => SerialService.emit('race_stopped',       { circuit: i }),
    ()   => SerialService.emit('race_paused',        { circuit: i }),
    ()   => SerialService.emit('race_resumed',       { circuit: i }),
    ms   => SerialService.emit('race_go',            { circuit: i, durationMs: ms }),
    ()   => SerialService.emit('race_finished',      { circuit: i }),
    ()   => SerialService.emit('race_resume_signal', { circuit: i }),
    ()   => {}, () => {}, () => {},
  );
  const escrito = [];
  conn._lanes = lanes;
  conn._port = { isOpen: true, path: 'COM9', write: s => escrito.push(s), close: cb => cb && cb() };
  conn._connected = true;
  const msg = (m, ts) => conn._processMessage(m, ts);
  // Lo escrito, partido en mensajes sueltos.
  const salida = () => escrito.join('').match(/\[[^\]]*\]/g) || [];
  return { conn, cruces, escrito, salida, msg };
}

let senales, escuchas, a;

beforeEach(async () => {
  await new Promise(r => setImmediate(r));
  apagarTimers();
  for (const t of ['manga_circuits', 'driver_shifts', 'laps', 'manga_lanes', 'drivers', 'teams',
                   'mangas', 'tandas', 'races', 'teams_catalog_members', 'teams_catalog', 'driver_profiles', 'settings']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch {}
  }
  senales = [];
  escuchas = SENALES.map(ev => {
    const fn = d => senales.push(ev === 'race_go' ? `${ev}:${d.durationMs}` : ev);
    SerialService.on(ev, fn);
    return [ev, fn];
  });
  Object.assign(PclcConnection.TIEMPOS, { semaforo: 30 });
  a = arduino();
  SerialService._connections = [a.conn];
  SerialService.getLinkStatus = () => ({ ...linkOriginal(), simulating: false });
});

afterEach(() => {
  for (const [ev, fn] of escuchas) SerialService.off(ev, fn);
  for (const c of SerialService._connections) c?._limpiarEspera?.();
  Object.assign(PclcConnection.TIEMPOS, tiemposOriginales);
  GoOwnerService._remoteGo = null;
  SerialService.getLinkStatus = linkOriginal;
});

after(() => {
  apagarTimers();
  SerialService._connections = conexionesOriginales;
  TimingService.clearPendingManga();
  limpiarBdTemporal();
});

// ── Lector de mensajes ───────────────────────────────────────────────────────

test('separa los mensajes aunque lleguen troceados, con saltos de línea o con ruido', () => {
  let r = P.extraerMensajes('[SF01]\r\n[SF0');
  assert.deepEqual(r, { mensajes: ['SF01'], resto: '[SF0' });
  r = P.extraerMensajes(r.resto + '2]basura[BT01]');
  assert.deepEqual(r, { mensajes: ['SF02', 'BT01'], resto: '' });
  assert.deepEqual(P.extraerMensajes('[SF0[SF03]').mensajes, ['SF03'], 'un «[» nuevo abandona el roto');
  assert.deepEqual(P.extraerMensajes('ruido sin corchetes'), { mensajes: [], resto: '' });
  assert.equal(P.extraerMensajes('[' + 'x'.repeat(200)).resto, '', 'un «[» sin cerrar no crece sin fin');
});

test('entiende los cruces en sus tres formas, como el PDF del protocolo', () => {
  assert.deepEqual(P.decodificar('SF02'),         { tipo: 'cruce', lane: 2, lapTimeMs: null, clockMs: null });
  assert.deepEqual(P.decodificar('SF02$65287'),   { tipo: 'cruce', lane: 2, lapTimeMs: 65287, clockMs: null });
  assert.deepEqual(P.decodificar('SF04?13:20:15.123'),
                   { tipo: 'cruce', lane: 4, lapTimeMs: null, clockMs: ((13 * 60 + 20) * 60 + 15) * 1000 + 123 });
  assert.equal(P.decodificar('SFxx'), null);
  assert.equal(P.decodificar('SF02$abc'), null);
});

test('entiende pit, botones, stop & go, RFID y transpondedor', () => {
  assert.deepEqual(P.decodificar('PI03'), { tipo: 'pit', lane: 3, entra: true });
  assert.deepEqual(P.decodificar('PO03'), { tipo: 'pit', lane: 3, entra: false });
  assert.deepEqual(P.decodificar('BT04'), { tipo: 'boton', codigo: 4, nombre: 'arrancar/pausa/reanudar' });
  assert.equal(P.decodificar('BT42'), null);
  assert.deepEqual(P.decodificar('SG02'), { tipo: 'stopgo', lane: 2 });
  assert.deepEqual(P.decodificar('RF1abc1e111'), { tipo: 'rfid', tag: '1abc1e111' });
  assert.deepEqual(P.decodificar('TR02$65287'), { tipo: 'transponder', id: '02', lapTimeMs: 65287, clockMs: null });
  assert.equal(P.decodificar('ZZ01'), null);
});

test('las órdenes de salida tienen el formato del PDF', () => {
  assert.equal(P.luz(1, false), '[SL010]');
  assert.equal(P.luz(P.LUZ.GO, true), '[SL061]');
  assert.equal(P.corriente(0, true), '[PW001]');
  assert.equal(P.corriente(3, false), '[PW030]');
});

test('la vuelta por horas del aparato pasa la medianoche', () => {
  assert.equal(P.deltaHora(P.horaAms('23:59:55.000'), P.horaAms('00:00:07.500')), 12500);
});

// ── Cruces ───────────────────────────────────────────────────────────────────

test('sin tiempo del aparato, la vuelta es la resta de las horas de llegada', () => {
  a.msg('SF01', 1000);
  a.msg('SF01', 13250);
  assert.deepEqual(a.cruces.map(c => c.lapTimeMs), [null, 12250]);
});

test('con «$ms» manda el tiempo del aparato; con «?hora», la resta de sus horas', () => {
  a.msg('SF01$9999', 1000);
  a.msg('SF01$12345', 13000);
  a.msg('SF02?10:00:00.000', 1000);
  a.msg('SF02?10:00:11.876', 13050);
  assert.deepEqual(a.cruces.map(c => c.lapTimeMs), [null, 12345, null, 11876]);
});

test('un rebote no cuenta ni mueve la referencia', () => {
  a.msg('SF01', 1000);
  a.msg('SF01', 1200);
  a.msg('SF01', 13000);
  assert.deepEqual(a.cruces.map(c => c.lapTimeMs), [null, 12000]);
});

test('carril fuera de los configurados: se descarta; el carril sale con el desplazamiento del circuito', () => {
  const b = arduino({ lanes: 2, laneOffset: 8 });
  b.msg('SF03', 1000);
  b.msg('SF02', 1000);
  assert.deepEqual(b.cruces.map(c => c.lane), [10]);
});

test('sin manga, más de 240 s es otra sesión; con manga viva, es una vuelta', () => {
  a.msg('SF01', 0);
  a.msg('SF01', 300000);
  assert.equal(a.cruces[1].lapTimeMs, null);
  a.conn.setExternalRaceState(true);
  a.msg('SF01', 600000);
  assert.equal(a.cruces[2].lapTimeMs, 300000);
});

test('los mensajes troceados por el puerto llegan enteros', () => {
  a.conn._onData(Buffer.from('[SF0'));
  a.conn._onData(Buffer.from('1]\r\n[SF02]'));
  assert.deepEqual(a.cruces.map(c => c.lane), [1, 2]);
});

// ── Carrera: semáforo, luces y corriente ─────────────────────────────────────

test('GO: corta la corriente, hace el semáforo con las luces y al verde abre la pista', async () => {
  a.msg('SF01', 1000);
  SerialService.sendGo(5 * 60000);
  assert.deepEqual(senales, ['race_go:300000'], 'el semáforo de la pantalla sale en el acto');
  assert.equal(a.salida()[0], '[PW000]');
  await espera(45);
  assert.deepEqual(senales, ['race_go:300000', 'race_started']);
  const s = a.salida();
  for (let n = 1; n <= 5; n++) assert.ok(s.includes(`[SL0${n}1]`), `luz ${n} encendida`);
  assert.deepEqual(s.slice(-3), ['[SL070]', '[SL061]', '[PW001]']);
  a.msg('SF01', 20000);
  assert.equal(a.cruces[1].lapTimeMs, null, 'primer cruce tras el GO: vuelta de salida');
});

test('un segundo GO durante el semáforo no arranca dos veces', async () => {
  SerialService.sendGo(60000);
  SerialService.sendGo(60000);
  await espera(45);
  assert.deepEqual(senales, ['race_go:60000', 'race_started']);
});

test('pausa, reanudación y STOP desde PitWall: corriente y luces', async () => {
  SerialService.sendGo(60000);
  await espera(45);
  a.escrito.length = 0;
  SerialService.sendPause();
  SerialService.sendPause();
  assert.deepEqual(a.salida(), ['[PW000]', '[SL060]', '[SL071]']);
  SerialService.sendResume();
  await espera(45);
  assert.deepEqual(senales, ['race_go:60000', 'race_started', 'race_paused', 'race_resume_signal', 'race_resumed']);
  assert.equal(a.salida().at(-1), '[PW001]');
  a.escrito.length = 0;
  SerialService.sendStop();
  assert.deepEqual(a.salida().filter(m => !m.startsWith('[SL0') || m === '[SL071]'), ['[PW000]', '[SL071]']);
  SerialService.sendStop();
  assert.equal(senales.includes('race_stopped'), false, 'el STOP de PitWall no se reenvía como señal');
});

test('los botones del aparato arrancan, pausan, reanudan y paran', async () => {
  a.msg('BT04', 0);
  assert.deepEqual(senales, ['race_go:null'], 'GO desde el aparato: la duración de la carrera');
  await espera(45);
  a.msg('BT04', 0);
  a.msg('BT02', 0);
  await espera(45);
  a.msg('BT07', 0);
  assert.deepEqual(senales, ['race_go:null', 'race_started', 'race_paused', 'race_resume_signal', 'race_resumed', 'race_stopped']);
  a.msg('BT07', 0);
  assert.equal(senales.filter(s => s === 'race_stopped').length, 1);
  a.escrito.length = 0;
  a.msg('BT06', 0); a.msg('BT08', 0);
  assert.deepEqual(a.salida(), ['[PW001]', '[PW000]']);
});

test('bandera amarilla (BT09): pausa con la luz amarilla y se quita con el mismo botón', async () => {
  a.msg('BT09', 0);
  assert.deepEqual(senales, [], 'parado: no hace nada');
  a.conn.sendGo(60000);
  await espera(45);
  a.escrito.length = 0;
  a.msg('BT09', 0);
  assert.equal(a.conn.amarilla, true);
  assert.deepEqual(a.salida(), ['[PW000]', '[SL060]', '[SL071]', '[SL081]']);
  a.conn.sendPause();   // eco de TimingService: no repite
  a.escrito.length = 0;
  a.msg('BT09', 0);
  assert.equal(a.salida()[0], '[SL080]', 'al quitarla se apaga la amarilla y empieza el semáforo');
  await espera(45);
  assert.equal(a.conn.amarilla, false);
  assert.deepEqual(senales, ['race_go:60000', 'race_started', 'race_paused', 'race_resume_signal', 'race_resumed']);
});

test('bandera amarilla: «reanudar» o STOP también la quitan', async () => {
  a.conn.sendGo(60000);
  await espera(45);
  a.msg('BT09', 0);
  a.escrito.length = 0;
  a.conn.sendStop();
  assert.ok(a.salida().includes('[SL080]'));
  assert.equal(a.conn.amarilla, false);
  a.conn.sendGo(60000);
  await espera(45);
  a.msg('BT09', 0);
  a.msg('BT02', 0);
  assert.equal(a.conn.amarilla, false);
});

// ── SerialService ────────────────────────────────────────────────────────────

test('con el Arduino, PitWall da el GO, termina por tiempo y no es BART ni TicTac', () => {
  assert.equal(SerialService.isPclc, true);
  assert.equal(SerialService.remoteGo, true);
  assert.equal(SerialService.softwareGo, true);
  assert.equal(SerialService.endsByTimer, true);
  assert.equal(SerialService.isBart, false, 'compensación de pausa como en un DS: la vuelta incluye la pausa');
  assert.equal(SerialService.isTicTac, false);
  assert.equal(linkOriginal().label, 'Arduino');
  assert.equal(linkOriginal().circuits[0].isPclc, true);
});

// ── TimingService y GO de la manga ───────────────────────────────────────────

function unEquipo() {
  const p = { nombre: 'Ana', id: crearPerfil('Ana') };
  crearEquipoCatalogo('E1', [p]);
  const { raceId, mangaId } = crearCarreraConManga([{ nombre: 'E1', pilotos: [p] }], { circuitsConfig: [1] });
  const race  = db.prepare('SELECT * FROM races  WHERE id = ?').get(raceId);
  const manga = db.prepare('SELECT * FROM mangas WHERE id = ?').get(mangaId);
  return { raceId, mangaId, race, manga };
}
function darGo(e, durMs) {
  const lanes   = Manga.getLanes(e.mangaId);
  const teams   = db.prepare('SELECT * FROM teams   WHERE tanda_id = ?').all(e.manga.tanda_id);
  const drivers = db.prepare('SELECT * FROM drivers WHERE tanda_id = ?').all(e.manga.tanda_id);
  TimingService.startManga(e.manga, e.race, lanes, teams, drivers, durMs);
}

test('en la manga: el primer cruce tras el GO es la salida y luego cuentan las vueltas', () => {
  const e = unEquipo();
  a.msg('SF01', 1000);
  darGo(e, 60 * 60000);
  a.msg('SF01', 5000);
  a.msg('SF01', 17500);
  assert.deepEqual(a.cruces.map(c => c.lapTimeMs), [null, null, 12500]);
  assert.equal(TimingService.session.laneMap[1].lapCount, 2);
});

test('la manga cierra justo al agotar el tiempo', async () => {
  const e = unEquipo();
  darGo(e, 300);
  await espera(600);
  assert.equal(TimingService.session, null);
  assert.equal(db.prepare('SELECT status FROM mangas WHERE id = ?').get(e.mangaId).status, 'finished');
});

test('GO de la manga con el Arduino: deja la manga lista para el verde y hace el semáforo', () => {
  const e = unEquipo();
  db.prepare('UPDATE races SET manga_duration_minutes = 8 WHERE id = ?').run(e.raceId);
  const out = { body: null };
  const req = { params: { id: String(e.raceId), mangaId: String(e.mangaId) }, body: {}, t: k => k, xhr: true, get: () => '' };
  const res = { status() { return res; }, json(b) { out.body = b; }, redirect() {}, render() {} };
  SessionController.start(req, res);
  assert.deepEqual(out.body, { ok: true, semaphore: true });
  assert.deepEqual(senales, ['race_go:480000']);
  assert.equal(TimingService.isRunning, false, 'la manga arranca con el verde, no al pulsar');
  assert.equal(TimingService._pendingSetup.manga.id, e.mangaId);
  assert.equal(GoOwnerService.decide().owner, 'race');
  TimingService.clearPendingManga();
});

test('botón «Amarilla» del directo: pausa la manga con la luz amarilla y «reanudar» la quita', async () => {
  const e = unEquipo();
  darGo(e, 60 * 60000);
  a.conn._estado = 'corriendo';
  a.escrito.length = 0;
  const req = { params: { id: String(e.raceId), mangaId: String(e.mangaId) }, body: {}, t: k => k, xhr: false, get: () => '' };
  const res = { status() { return res; }, json() {}, redirect() {}, render() {} };
  await SessionController.yellow(req, res);
  assert.equal(TimingService.isPaused, true);
  assert.equal(SerialService.amarillaActiva, true);
  assert.ok(a.salida().includes('[SL081]'));
  SessionController.resume(req, res);
  assert.equal(SerialService.amarillaActiva, false);
  assert.ok(a.salida().includes('[SL080]'));
  await espera(45);
  assert.equal(TimingService.isPaused, false);
});
