'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLaneScatter } = require('../src/lib/laneScatter');

const lap = (lane, ms, key, extra = {}) => ({ lane, ms, key, mangaIdx: 0, lap: 1, exit: false, pit: false, ...extra });

test('agrupa por carril con mediana y mejor de las limpias', () => {
  const r = buildLaneScatter({
    laps: [
      lap(2, 9000, 'A'), lap(1, 8000, 'A'), lap(1, 8400, 'B'), lap(1, 30000, 'B', { exit: true }),
      lap(1, 8200, 'A'), lap(2, 15000, 'B', { pit: true }),
    ],
    names: { A: 'Ana', B: 'Bruno' },
  });
  assert.deepEqual(r.lanes.map(l => l.lane), [1, 2]);
  const l1 = r.lanes[0];
  assert.equal(l1.total, 4);
  assert.equal(l1.cleanCount, 3);
  assert.equal(l1.medianMs, 8200);
  assert.equal(l1.bestMs, 8000);
  assert.deepEqual(r.lanes[1].medianMs, 9000);
  assert.deepEqual(r.entities, [{ key: 'A', name: 'Ana' }, { key: 'B', name: 'Bruno' }]);
  // [ms, entidad, manga, vuelta, tipo, pase]
  assert.deepEqual(l1.laps[2], [30000, 1, 0, 1, 1, 1]);
  assert.equal(r.lanes[1].laps[1][4], 2);
  assert.equal(r.sampled, false);
});

test('mediana par = media de las dos centrales', () => {
  const r = buildLaneScatter({ laps: [lap(1, 8000, 'A'), lap(1, 9000, 'A')] });
  assert.equal(r.lanes[0].medianMs, 8500);
});

test('descarta carril 0 y tiempos no válidos', () => {
  const r = buildLaneScatter({ laps: [lap(0, 8000, 'A'), lap(1, 0, 'A'), lap(1, null, 'A')] });
  assert.deepEqual(r.lanes, []);
});

test('por encima del tope se muestrea, pero salidas y pits se guardan todas y la mediana usa todas', () => {
  const laps = [];
  for (let i = 0; i < 1000; i++) laps.push(lap(1, 8000 + i, 'A'));
  laps.push(lap(1, 40000, 'A', { exit: true }), lap(1, 20000, 'A', { pit: true }));
  const r = buildLaneScatter({ laps, maxPoints: 100, minPerLane: 10 });
  assert.equal(r.sampled, true);
  const l = r.lanes[0];
  assert.equal(l.total, 1002);
  assert.equal(l.laps.filter(p => p[4] === 0).length, 100);
  assert.equal(l.laps.filter(p => p[4] !== 0).length, 2);
  assert.equal(l.medianMs, 8499.5);
});

test('el presupuesto se reparte entre carriles, con un mínimo por carril', () => {
  const laps = [];
  for (let lane = 1; lane <= 4; lane++) for (let i = 0; i < 500; i++) laps.push(lap(lane, 8000 + i, 'A'));
  const r = buildLaneScatter({ laps, maxPoints: 800, minPerLane: 50 });
  assert.deepEqual(r.lanes.map(l => l.laps.length), [200, 200, 200, 200]);
  const r2 = buildLaneScatter({ laps, maxPoints: 80, minPerLane: 50 });
  assert.deepEqual(r2.lanes.map(l => l.laps.length), [50, 50, 50, 50]);
});

test('numera los pases de cada entidad por carril y da sus medianas exactas', () => {
  const laps = [
    lap(1, 8000, 'A', { mangaIdx: 0 }), lap(1, 8200, 'A', { mangaIdx: 0 }),
    lap(1, 9000, 'B', { mangaIdx: 1 }),
    lap(1, 7000, 'A', { mangaIdx: 3 }), lap(1, 7400, 'A', { mangaIdx: 3 }), lap(1, 20000, 'A', { mangaIdx: 3, pit: true }),
    lap(2, 9500, 'A', { mangaIdx: 1 }),
  ];
  const r = buildLaneScatter({ laps });
  const l1 = r.lanes[0];
  assert.equal(l1.passCount, 2);
  assert.deepEqual(l1.laps.map(p => p[5]), [1, 1, 1, 2, 2, 2]);
  assert.deepEqual(l1.passes, [
    { pass: 1, cleanCount: 3, medianMs: 8200, bestMs: 8000 },
    { pass: 2, cleanCount: 2, medianMs: 7200, bestMs: 7000 },
  ]);
  // [entidad, pase, manga, limpias, mediana, mejor]; pase 0 = todos
  assert.deepEqual(l1.groups, [
    [0, 0, null, 4, 7700, 7000],
    [0, 1, 0, 2, 8100, 8000],
    [0, 2, 3, 2, 7200, 7000],
    [1, 0, null, 1, 9000, 9000],
    [1, 1, 1, 1, 9000, 9000],
  ]);
  assert.equal(r.lanes[1].passCount, 1);
});

test('las medianas por entidad no dependen de la muestra', () => {
  const laps = [];
  for (let i = 0; i < 1000; i++) laps.push(lap(1, 8000 + i, i % 2 ? 'A' : 'B'));
  const r = buildLaneScatter({ laps, maxPoints: 50, minPerLane: 10 });
  assert.equal(r.sampled, true);
  const a = r.lanes[0].groups.find(g => g[0] === 1 && g[1] === 0);
  assert.equal(a[3], 500);
});
