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
// QR de los pilotos de UNA carrera (/races/:id/qr-export): solo sus equipos,
// sus pilotos (los de la carrera o, sin tandas, los del catálogo) y el QR del
// perfil que reconoce el escáner de turnos.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();                       // ← antes de cualquier require de la BD

const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/database');
const TeamCatalogController = require('../src/controllers/TeamCatalogController');
const { crearPerfil, crearEquipoCatalogo, crearCarreraConManga } = require('./helpers/seed');

after(limpiarBdTemporal);

beforeEach(() => {
  for (const t of ['driver_shifts', 'manga_lanes', 'drivers', 'teams', 'mangas', 'tandas', 'races',
                   'teams_catalog_members', 'teams_catalog', 'driver_profiles']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
});

function pedir(raceId) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      render(view, locals) { resolve({ status: this.statusCode, view, locals }); },
    };
    TeamCatalogController.qrByRace({ params: { id: String(raceId) }, t: k => k }, res, reject);
  });
}

const perfil = nombre => ({ id: crearPerfil(nombre), nombre });

test('solo salen los equipos y pilotos de la carrera, con el QR de su perfil', async () => {
  const ana = perfil('Ana'), bea = perfil('Bea'), otro = perfil('Otro');
  crearEquipoCatalogo('Equipo A', [ana, bea]);
  crearEquipoCatalogo('Equipo de otra carrera', [otro]);
  const { raceId } = crearCarreraConManga([
    { nombre: 'Equipo A', pilotos: [ana, { nombre: 'Sin ficha' }] },
  ]);

  const { status, view, locals } = await pedir(raceId);
  assert.equal(status, 200);
  assert.equal(view, 'teams/qr-by-team');
  assert.equal(locals.heading, 'Test 24h');
  assert.deepEqual(locals.groups.map(g => g.team.name), ['Equipo A']);

  const [conQr, sinQr] = locals.groups[0].items;
  assert.equal(locals.groups[0].items.length, 2, 'los pilotos de la carrera, no todo el equipo del catálogo');
  assert.equal(conQr.name, 'Ana');
  assert.ok(conQr.qr_code, 'el perfil recibe su código si no lo tenía');
  assert.match(conQr.qrDataUrl, /^data:image\/png/);
  assert.equal(conQr.qr_code, db.prepare('SELECT qr_code FROM driver_profiles WHERE id = ?').get(ana.id).qr_code);
  assert.equal(sinQr.name, 'Sin ficha');
  assert.equal(sinQr.qrDataUrl, null, 'sin perfil en el catálogo no hay QR');
});

test('sin tandas todavía, los pilotos salen del equipo del catálogo', async () => {
  const ana = perfil('Ana'), bea = perfil('Bea');
  crearEquipoCatalogo('Equipo A', [ana, bea]);
  const raceId = db.prepare(`INSERT INTO races (name, type, format, lanes_count, lane_sequence)
                             VALUES ('1000 km', 'championship', 'team', 2, '[1,2]')`).run().lastInsertRowid;
  db.prepare("INSERT INTO teams (race_id, name, lane) VALUES (?, 'Equipo A', 0)").run(raceId);
  db.prepare("INSERT INTO teams (race_id, name, lane) VALUES (?, 'Equipo A', 0)").run(raceId);

  const { locals } = await pedir(raceId);
  assert.equal(locals.groups.length, 1, 'un equipo inscrito dos veces sale una vez');
  assert.deepEqual(locals.groups[0].items.map(i => i.name), ['Ana', 'Bea']);
  assert.ok(locals.groups[0].items.every(i => i.qrDataUrl));
});

test('carrera que no existe → 404', async () => {
  const { status, view } = await pedir(999999);
  assert.equal(status, 404);
  assert.equal(view, 'error');
});
