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
// Aviso «→ carril N» al acabar la penúltima manga con 4 carriles y 6 pilotos:
// el que ya ha corrido todos sus carriles descansa con tarjeta FINAL (f1), no
// en la rueda de descansos (r1..). Si el servidor lo contaba en esa rueda, el
// que entra al carril 1 recibía un cardId (r2) que no existe en pantalla.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const Race       = require('../src/models/Race');
const Manga      = require('../src/models/Manga');
const TandaBatch = require('../src/services/TandaBatch');

after(() => limpiarBdTemporal());

test('4 carriles / 6 pilotos: en la penúltima manga solo descansa de verdad quien vuelve a correr', () => {
  const raceId = Race.create({
    name: 'R', type: 'club', format: 'individual', lanes_count: 4,
    lane_sequence: [1, 2, 3, 4], circuits: [4],
  });
  const race = Race.findById(raceId);
  const [tandaId] = TandaBatch.createTandas(race, [{ slots: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6'] }], 'rotate');
  const mangas = Manga.findByTanda(tandaId).sort((a, b) => a.number - b.number);
  assert.equal(mangas.length, 6);

  const penultima = mangas[4];
  const ultima    = mangas[5];
  const nameOf = l => l.driver_name;
  const resting = Manga.getLanes(penultima.id).filter(l => l.is_rest).map(nameOf).sort();
  assert.deepEqual(resting, ['D1', 'D2']);

  const after5 = Manga.entityKeysRacingAfter(penultima.id);
  const lanesPen = Manga.getLanes(penultima.id);
  const key = l => `d${l.driver_id}`;
  const d1 = lanesPen.find(l => nameOf(l) === 'D1');
  const d2 = lanesPen.find(l => nameOf(l) === 'D2');
  assert.equal(after5.has(key(d1)), false, 'D1 ya acabó: tarjeta FINAL');
  assert.equal(after5.has(key(d2)), true,  'D2 vuelve a correr: es r1');

  const enCarril1 = Manga.getLanes(ultima.id).find(l => !l.is_rest && l.lane === 1);
  assert.equal(nameOf(enCarril1), 'D2');

  assert.equal(Manga.entityKeysRacingAfter(ultima.id).size, 0);
});
