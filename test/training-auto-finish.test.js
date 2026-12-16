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
// Con BART (o cualquier fuente sin reloj propio) nadie avisa del fin del entreno:
// el temporizador de PitWall es el fin y tiene que cortar la corriente, como STOP.

const { usarBdTemporal, limpiarBdTemporal } = require('./helpers/db');
usarBdTemporal();

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const SerialService = require('../src/services/SerialService');
const TrainingService = require('../src/services/TrainingService');
const CompetitionTrainingService = require('../src/services/CompetitionTrainingService');

after(limpiarBdTemporal);

function conBart(fn) {
  const antes = SerialService._connections;
  let stops = 0;
  SerialService._connections = [{ connected: true, isBart: true, sendStop: () => { stops++; } }];
  try { fn(() => stops); } finally { SerialService._connections = antes; }
}

for (const [nombre, svc] of [['entreno libre', TrainingService], ['entreno de competición', CompetitionTrainingService]]) {
  test(`${nombre} con BART: al agotarse el tiempo se manda STOP, sin margen`, (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    conBart((stops) => {
      svc._durationMs = 60000;
      svc._startedAt = Date.now();
      svc._scheduleAutoFinish();
      t.mock.timers.tick(59999);
      assert.equal(stops(), 0);
      t.mock.timers.tick(1);
      assert.equal(stops(), 1, 'a la hora justa');
    });
  });
}
