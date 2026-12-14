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
// Excel y página de resultados por la API móvil (/api/mobile/races/:id/results/…):
//   · carrera terminada → el mismo .xlsx que la web,
//   · en curso → 409; inexistente → 404,
//   · el dossier que recibe la app apunta a esta ruta (la de la web la cierra
//     el control de acceso por IP al móvil).

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();
process.env.PITWALL_NO_WORKER = '1';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/database');
const Lap = require('../src/models/Lap');
const MobileController = require('../src/controllers/MobileController');

after(() => limpiarBdTemporal());

function seedRace(status) {
  const raceId = db.prepare(`
    INSERT INTO races (name, type, format, status, lanes_count, lane_sequence, circuits_config, manga_duration_minutes, min_lap_ms)
    VALUES ('movil', 'championship', 'team', ?, 2, '[1,2]', '[2]', 10, 4000)
  `).run(status).lastInsertRowid;
  const tandaId = db.prepare('INSERT INTO tandas (race_id, number) VALUES (?, 1)').run(raceId).lastInsertRowid;
  const teams = ['Uno', 'Dos'].map(n =>
    db.prepare('INSERT INTO teams (race_id, tanda_id, name, lane) VALUES (?, ?, ?, 0)').run(raceId, tandaId, n).lastInsertRowid);
  const mid = db.prepare('INSERT INTO mangas (tanda_id, race_id, number) VALUES (?, ?, 1)').run(tandaId, raceId).lastInsertRowid;
  db.prepare("UPDATE mangas SET status='finished', started_at='2020-01-01 00:00:00', finished_at='2020-01-01 00:10:00', actual_duration_ms=600000 WHERE id=?").run(mid);
  let n = 0;
  teams.forEach((tid, i) => {
    const ln = i + 1;
    db.prepare('INSERT INTO manga_lanes (manga_id, lane, team_id, is_rest) VALUES (?,?,?,0)').run(mid, ln, tid);
    for (let k = 0; k < 6; k++) {
      Lap.create({
        race_id: raceId, manga_id: mid, team_id: tid, driver_id: null, lane: ln,
        lap_number: ++n, lap_time_ms: 9000 + i * 200 + k * 10,
        elapsed_ms: 9000 * (k + 1), is_exit: 0,
      });
    }
  });
  return raceId;
}

function mockReq(raceId) {
  return { params: { id: String(raceId) }, query: { lang: 'es' }, t: (s) => s };
}
function mockRes() {
  const res = {
    statusCode: 200, headers: {}, body: null, json_: null, rendered: null, headersSent: false,
    status(c) { res.statusCode = c; return res; },
    setHeader(k, v) { res.headers[k] = v; },
    render(view, locals) { res.rendered = { view, locals }; res.headersSent = true; return res; },
    send(b) { res.body = b; res.headersSent = true; return res; },
    json(o) { res.json_ = o; res.headersSent = true; return res; },
  };
  return res;
}

test('carrera terminada: devuelve el .xlsx', async () => {
  const raceId = seedRace('finished');
  const res = mockRes();
  await MobileController.racesResultsXlsx(mockReq(raceId), res);
  assert.equal(res.statusCode, 200);
  assert.ok(Buffer.isBuffer(res.body), 'devuelve un Buffer');
  assert.equal(res.body.slice(0, 2).toString('latin1'), 'PK', 'cabecera de fichero ZIP/xlsx');
});

test('carrera en curso: 409 y sin fichero', async () => {
  const raceId = seedRace('active');
  const res = mockRes();
  await MobileController.racesResultsXlsx(mockReq(raceId), res);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.json_, { error: 'race_not_finished' });
  assert.equal(res.body, null);
});

test('carrera que no existe: 404', async () => {
  const res = mockRes();
  await MobileController.racesResultsXlsx(mockReq(999999), res);
  assert.equal(res.statusCode, 404);
});

test('el dossier de la app apunta al Excel de la API móvil', () => {
  const raceId = seedRace('finished');
  MobileController._resetCache();
  const snap = MobileController.buildStatsSnapshot(raceId);
  assert.equal(snap.excelPath, `/api/mobile/races/${raceId}/results/xlsx`);
});

// ── Página de resultados autocontenida (/api/mobile/races/:id/results/export.html)

test('exportación: carrera terminada → la página autocontenida de la web', async () => {
  const SessionController = require('../src/controllers/SessionController');
  const orig = SessionController.exportResults;
  let llamada = null;
  SessionController.exportResults = (req, res) => { llamada = req; return res.send('<html>'); };
  try {
    const raceId = seedRace('finished');
    const res = mockRes();
    await MobileController.racesResultsExport(mockReq(raceId), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '<html>');
    assert.equal(llamada.params.id, String(raceId));
  } finally {
    SessionController.exportResults = orig;
  }
});

test('exportación: en curso 409, inexistente 404', async () => {
  const enCurso = mockRes();
  await MobileController.racesResultsExport(mockReq(seedRace('active')), enCurso);
  assert.equal(enCurso.statusCode, 409);
  assert.deepEqual(enCurso.json_, { error: 'race_not_finished' });
  const noExiste = mockRes();
  await MobileController.racesResultsExport(mockReq(999999), noExiste);
  assert.equal(noExiste.statusCode, 404);
});

test('el dossier de la app apunta a la exportación de la API móvil', () => {
  const raceId = seedRace('finished');
  MobileController._resetCache();
  const snap = MobileController.buildStatsSnapshot(raceId);
  assert.equal(snap.exportPath, `/api/mobile/races/${raceId}/results/export.html`);
});
