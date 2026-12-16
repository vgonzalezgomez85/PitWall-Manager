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
// Un STOP (de la caja o de la pantalla) o «Repetir manga» ya no borra las
// vueltas: se guardan aparte y se pueden devolver mientras la manga no se haya
// vuelto a correr.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

const db            = require('../src/config/database');
const Manga         = require('../src/models/Manga');
const TimingService = require('../src/services/TimingService');
const SocketService = require('../src/services/SocketService');
const LapDiscard    = require('../src/services/LapDiscard');
const AutoBackup    = require('../src/services/AutoBackup');
const { crearPerfil, crearEquipoCatalogo, crearCarreraConManga } = require('./helpers/seed');

const MIN = 60000;

function apagarTimers() {
  clearInterval(TimingService._tickInt);      TimingService._tickInt = null;
  clearTimeout(TimingService._autoStopTimer); TimingService._autoStopTimer = null;
  clearTimeout(TimingService._outageReconcileTimer); TimingService._outageReconcileTimer = null;
  if (TimingService.session) {
    Object.values(TimingService.session.circuits).forEach(c => {
      if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }
    });
  }
  TimingService.session = null;
  TimingService._pendingSetup = null;
  TimingService._activeShiftsByLane = {};
}

const emitOrig = SocketService.emit, standingsOrig = SocketService.emitStandings, lapOrig = SocketService.emitLap;
SocketService.emit = () => {};
SocketService.emitStandings = () => {};
SocketService.emitLap = () => {};

after(() => {
  apagarTimers();
  SocketService.emit = emitOrig; SocketService.emitStandings = standingsOrig; SocketService.emitLap = lapOrig;
  limpiarBdTemporal();
});

beforeEach(() => {
  apagarTimers();
  for (const t of ['lap_discards', 'race_events', 'manga_circuits', 'driver_shifts', 'laps', 'manga_lanes', 'drivers', 'teams',
                   'mangas', 'tandas', 'races', 'teams_catalog_members', 'teams_catalog', 'driver_profiles']) {
    try { db.prepare(`DELETE FROM ${t}`).run(); } catch {}
  }
});

function enMarcha() {
  const perfiles = ['Ana', 'Caro'].map(n => ({ nombre: n, id: crearPerfil(n) }));
  perfiles.forEach((p, i) => crearEquipoCatalogo(`E${i + 1}`, [p]));
  const { raceId, mangaId } = crearCarreraConManga(
    perfiles.map((p, i) => ({ nombre: `E${i + 1}`, pilotos: [p] })),
  );
  const race  = db.prepare('SELECT * FROM races  WHERE id = ?').get(raceId);
  const manga = db.prepare('SELECT * FROM mangas WHERE id = ?').get(mangaId);
  TimingService.startManga(manga, race, Manga.getLanes(mangaId),
    db.prepare('SELECT * FROM teams   WHERE tanda_id = ?').all(manga.tanda_id),
    db.prepare('SELECT * FROM drivers WHERE tanda_id = ?').all(manga.tanda_id),
    60 * MIN);
  const t0 = TimingService.session.startTime;
  [9500, 9000, 9100, 9200].forEach((ms, i) => TimingService._onCrossing(1, t0 + (i + 1) * 9500, ms));
  [9800, 9300].forEach((ms, i) => TimingService._onCrossing(2, t0 + (i + 1) * 9800, ms));
  return { raceId, mangaId };
}

const vueltas = (mangaId) => db.prepare('SELECT id, lane, lap_number, lap_time_ms, is_warmup FROM laps WHERE manga_id = ? ORDER BY id').all(mangaId);
const eventos = (tipo) => db.prepare('SELECT * FROM race_events WHERE type = ?').all(tipo);

test('el STOP de la caja guarda las vueltas aparte y se pueden devolver tal cual', () => {
  const e = enMarcha();
  const antes = vueltas(e.mangaId);
  assert.equal(antes.length, 6);

  TimingService.cancelManga({ reason: 'box_stop' });
  assert.equal(vueltas(e.mangaId).length, 0, 'la manga queda sin vueltas');
  assert.equal(Manga.findById(e.mangaId).status, 'pending');

  const d = LapDiscard.restorableFor(e.mangaId);
  assert.ok(d, 'hay un descarte recuperable');
  assert.equal(d.lap_count, 6);
  assert.equal(d.reason, 'box_stop');
  assert.equal(JSON.parse(eventos('laps_discarded')[0].payload_json).count, 6);
  assert.equal(TimingService._pendingSetup.manga.id, e.mangaId, 'el STOP deja la manga armada para el siguiente GO');

  assert.ok(d.remainingMs > 59 * MIN, 'sabe cuánto le quedaba');

  const r = LapDiscard.restore(d.id);
  assert.equal(r.count, 6);
  assert.equal(r.continued, true);
  assert.deepEqual(vueltas(e.mangaId), antes, 'mismas filas, mismos ids');
  const m = Manga.findById(e.mangaId);
  assert.equal(m.status, 'active', 'parada a mitad: vuelve a la pista');
  assert.equal(m.finished_at, null);
  assert.ok(m.started_at, 'conserva la hora de inicio');
  assert.equal(TimingService.activeMangaId, e.mangaId);
  assert.equal(TimingService.isPaused, true, 'en pausa hasta el GO');
  assert.ok(TimingService.remainingAfterStopMs() > 59 * MIN, 'con el tiempo que le quedaba');
  assert.ok(Math.abs(TimingService.getRemainingMs() - TimingService.remainingAfterStopMs()) < 1000, 'el reloj del directo marca lo mismo');
  assert.equal(TimingService.getStandings().standings.find(x => x.lane === 1).lapCount, 4, 'contadores rehechos de la BD');
  assert.equal(TimingService._pendingSetup, null, 'el siguiente GO ya no la arranca de cero');
  assert.equal(LapDiscard.restorableFor(e.mangaId), null, 'no se puede devolver dos veces');
  assert.equal(eventos('laps_restored').length, 1);
});

test('tras recuperarla, el GO de la caja la reanuda y la 1ª vuelta va desde el cruce anterior', async () => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
  const antes = TimingService.remainingAfterStopMs();

  require('../src/services/MangaBoxHandlers').race_started({ circuit: 0 });
  assert.equal(TimingService.isRunning, true, 'GO = reanudar');
  assert.ok(TimingService.remainingAfterStopMs() <= antes, 'el reloj sigue, no vuelve a empezar');
  assert.ok(TimingService.remainingAfterStopMs() > 59 * MIN);

  // La caja arrancó de nuevo: su primer cruce llega sin tiempo.
  const ld = TimingService.session.laneMap[1];
  TimingService._onCrossing(1, ld.lastCrossing + 12000, null);
  await new Promise(r => setImmediate(r));   // el cruce sin tiempo se guarda en diferido
  const v = db.prepare('SELECT lap_number, lap_time_ms, is_warmup FROM laps WHERE manga_id = ? AND lane = 1 ORDER BY id DESC LIMIT 1').get(e.mangaId);
  assert.equal(v.lap_number, 5, 'sigue la numeración');
  assert.ok(Math.abs(v.lap_time_ms - 12000) < 200, `vuelta desde el cruce anterior, no desde el inicio (${v.lap_time_ms})`);
  assert.equal(v.is_warmup, 1, 'no cuenta como vuelta rápida');

  TimingService._onCrossing(1, ld.lastCrossing + 9100, 9100);
  const v2 = db.prepare('SELECT lap_number, is_warmup FROM laps WHERE manga_id = ? AND lane = 1 ORDER BY id DESC LIMIT 1').get(e.mangaId);
  assert.equal(v2.lap_number, 6);
  assert.equal(v2.is_warmup, 0, 'la siguiente vuelta ya es normal');
});

test('tras recuperarla, un primer cruce de la caja a menos de 3 s también cuenta', async () => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
  require('../src/services/MangaBoxHandlers').race_started({ circuit: 0 });

  const ld = TimingService.session.laneMap[1];
  const pausa = ld.pendingPauseAdjustMs;
  const ts = ld.lastCrossing + pausa + 800;
  TimingService._onCrossing(1, ts, null);
  await new Promise(r => setImmediate(r));
  const v = db.prepare('SELECT lap_number, lap_time_ms, elapsed_ms, is_warmup FROM laps WHERE manga_id = ? AND lane = 1 ORDER BY id DESC LIMIT 1').get(e.mangaId);
  assert.equal(v.lap_number, 5, 'el coche estaba pegado a la línea: la vuelta cuenta');
  assert.ok(Math.abs(v.lap_time_ms - 800) < 200, `sin la parada (${v.lap_time_ms})`);
  const c = TimingService.session.circuits[0];
  assert.ok(Math.abs(v.elapsed_ms - (ts - c.startTime)) < 5, 'en su momento de la manga, no al principio');

  TimingService._onCrossing(1, ts + 9100, 9100);
  const v2 = db.prepare('SELECT lap_number, is_warmup, is_exit FROM laps WHERE manga_id = ? AND lane = 1 ORDER BY id DESC LIMIT 1').get(e.mangaId);
  assert.equal(v2.lap_number, 6);
  assert.equal(v2.is_warmup, 0);
});

test('repetir una manga terminada: al recuperar queda terminada como estaba', () => {
  const e = enMarcha();
  TimingService.stopManga(true);
  apagarTimers();
  const fin = Manga.findById(e.mangaId).finished_at;
  LapDiscard.discardManga(e.mangaId, 'repeat');
  Manga.updateStatus(e.mangaId, 'pending');
  const d = LapDiscard.restorableFor(e.mangaId);
  assert.equal(d.remainingMs, null, 'no sigue: ya había terminado');
  const r = LapDiscard.restore(d.id);
  assert.equal(r.continued, false);
  const m = Manga.findById(e.mangaId);
  assert.equal(m.status, 'finished');
  assert.equal(m.finished_at, fin, 'con su hora de fin');
  assert.equal(TimingService.session, null);
});

test('si la manga se vuelve a correr, el descarte ya no se puede devolver', () => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  const d = LapDiscard.restorableFor(e.mangaId);
  db.prepare('INSERT INTO laps (race_id, manga_id, lane, lap_number, lap_time_ms) VALUES (?, ?, 1, 1, 9000)').run(e.raceId, e.mangaId);
  assert.equal(LapDiscard.restorableFor(e.mangaId), null);
  assert.throws(() => LapDiscard.restore(d.id), err => err.code === 'not_restorable');
});

test('no se devuelven vueltas con una sesión en pista', () => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  const d = LapDiscard.restorableFor(e.mangaId);
  TimingService._pendingSetup = null;
  enMarcha();   // otra carrera arrancada
  assert.throws(() => LapDiscard.restore(d.id), err => err.code === 'session_running');
});

test('una manga sin vueltas no deja descarte', () => {
  const perfiles = ['Ana'].map(n => ({ nombre: n, id: crearPerfil(n) }));
  crearEquipoCatalogo('E1', [perfiles[0]]);
  const { mangaId } = crearCarreraConManga([{ nombre: 'E1', pilotos: [perfiles[0]] }]);
  assert.equal(LapDiscard.discardManga(mangaId, 'repeat'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM lap_discards').get().n, 0);
});

test('los turnos de piloto vuelven a como estaban', () => {
  const e = enMarcha();
  const turnos = () => db.prepare('SELECT lane, team_id, driver_id, driving_ms, pre_armed FROM driver_shifts WHERE manga_id = ? ORDER BY id').all(e.mangaId);
  db.prepare('INSERT INTO driver_shifts (manga_id, race_id, lane, team_id, driver_id, driver_name, driving_ms, pre_armed) VALUES (?, ?, 1, NULL, NULL, ?, 120000, 0)')
    .run(e.mangaId, e.raceId, 'Ana');
  const antes = turnos();
  TimingService.cancelManga({ reason: 'manual_stop' });
  LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
  assert.deepEqual(turnos(), antes);
});

test('copia de la carrera: carpeta propia y se guardan las últimas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-bk-'));
  try {
    for (let i = 0; i < AutoBackup.RACE_KEEP + 2; i++) {
      const f = AutoBackup.raceSnapshot(db, { raceId: 7, label: `t${i}`, dataDir: dir, now: Date.UTC(2026, 0, 1, 10, i), force: true });
      assert.ok(f && fs.existsSync(f));
      fs.utimesSync(f, new Date(Date.UTC(2026, 0, 1, 10, i)), new Date(Date.UTC(2026, 0, 1, 10, i)));
    }
    const quedan = AutoBackup.listRace(dir);
    assert.equal(quedan.length, AutoBackup.RACE_KEEP);
    assert.ok(quedan.every(x => /^pitwall-r7-t\d+-\d{8}-\d{6}\.db$/.test(x.file)));
    assert.equal(AutoBackup.list(dir).length, 0, 'no se mezcla con las copias del arranque');
    assert.equal(AutoBackup.raceSnapshot(db, { raceId: 7, label: 'fin', dataDir: dir }), null, 'en los tests no copia sin force');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── DS: PitWall no corta la corriente; manda el tiempo de la caja si cuadra ──
function comoDS(fn) {
  const SerialService = require('../src/services/SerialService');
  Object.defineProperty(SerialService, 'softwareGo', { get: () => false, configurable: true });
  Object.defineProperty(SerialService, 'remoteGo',   { get: () => false, configurable: true });
  try { return fn(); }
  finally { delete SerialService.softwareGo; delete SerialService.remoteGo; }
}

function goDeLaCaja(durationMs) {
  const H = require('../src/services/MangaBoxHandlers');
  H.race_go({ durationMs });
  H.race_started({ circuit: 0 });
}

test('DS programado con lo que quedaba: la manga acaba con la caja', () => comoDS(() => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
  const quedan = TimingService.remainingAfterStopMs();
  const prog = Math.round(quedan / 10000) * 10000;   // la caja va a 10 s

  const avisos = [];
  const emit = SocketService.emit;
  SocketService.emit = (ev, d) => { if (ev.startsWith('afterstop:')) avisos.push({ ev, d }); };
  try { goDeLaCaja(prog); } finally { SocketService.emit = emit; }

  assert.equal(TimingService.isRunning, true);
  assert.equal(TimingService.session.boxTimed, true);
  assert.ok(Math.abs(TimingService.remainingAfterStopMs() - prog) < 1000, 'el fin es el de la caja');
  assert.ok(Math.abs(TimingService.getRemainingMs() - prog) < 1000, 'y el reloj del directo también');
  assert.equal(avisos[0].d.match, true);
}));

test('DS con el tiempo general: cierra PitWall a su hora y avisa', () => comoDS(() => {
  const e = enMarcha();
  TimingService.cancelManga({ reason: 'box_stop' });
  LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
  const quedan = TimingService.remainingAfterStopMs();

  const avisos = [];
  const emit = SocketService.emit;
  SocketService.emit = (ev, d) => { if (ev.startsWith('afterstop:')) avisos.push({ ev, d }); };
  try { goDeLaCaja(quedan + 30 * MIN); } finally { SocketService.emit = emit; }

  assert.equal(TimingService.isRunning, true);
  assert.equal(TimingService.session.boxTimed, false);
  assert.ok(TimingService.remainingAfterStopMs() <= quedan, 'el fin sigue siendo el de PitWall');
  assert.equal(avisos[0].ev, 'afterstop:box');
  assert.equal(avisos[0].d.match, false);
  assert.equal(eventos('box_time').length, 1);
}));

test('DS con el tiempo general: al acabar, «para la caja» hasta que la paren', async () => {
  const SerialService = require('../src/services/SerialService');
  Object.defineProperty(SerialService, 'softwareGo', { get: () => false, configurable: true });
  Object.defineProperty(SerialService, 'remoteGo',   { get: () => false, configurable: true });
  const avisos = [];
  const emit = SocketService.emit;
  SocketService.emit = (ev) => { if (ev.startsWith('afterstop:')) avisos.push(ev); };
  try {
    const e = enMarcha();
    TimingService.cancelManga({ reason: 'box_stop' });
    LapDiscard.restore(LapDiscard.restorableFor(e.mangaId).id);
    goDeLaCaja(TimingService.remainingAfterStopMs() + 30 * MIN);

    const c = TimingService.session.circuits[0];
    c.durationMs = TimingService._circuitElapsedMs(0) + 20;   // se agota ya
    TimingService._scheduleCircuitAutoFinish(0);
    await new Promise(r => setTimeout(r, 80));

    assert.equal(Manga.findById(e.mangaId).status, 'finished', 'PitWall cierra la manga');
    assert.equal(TimingService._boxDraining, true, 'la caja sigue: sus cruces se ignoran');
    assert.ok(avisos.includes('afterstop:stop_box'));

    SerialService.emit('race_stopped');
    assert.equal(TimingService._boxDraining, false);
    assert.ok(avisos.includes('afterstop:box_stopped'));
  } finally {
    SocketService.emit = emit;
    delete SerialService.softwareGo; delete SerialService.remoteGo;
    clearTimeout(TimingService._flagReconcileTimer);
  }
});
