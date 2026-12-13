'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildGapByManga } = require('../src/lib/gapByManga');

const mangas = [
  { id: 10, status: 'finished', started_at: '2026-12-13T10:00:00Z' },
  { id: 11, status: 'finished', started_at: '2026-12-13T10:20:00Z' },
  { id: 12, status: 'pending' },
  { id: 13, status: 'active', started_at: '2026-12-13T10:40:00Z' },
];
const lapTotals = [
  { manga_id: 10, key: 'A', laps: 50, pits: 0 },
  { manga_id: 10, key: 'B', laps: 48, pits: 1 },
  { manga_id: 11, key: 'A', laps: 49, pits: 0 },
  { manga_id: 11, key: 'B', laps: 52, pits: 0 },
  { manga_id: 11, key: 'C', laps: 40, pits: 0 },
  { manga_id: 13, key: 'C', laps: 30, pits: 2 },
];

test('gap acumulado frente al que más vueltas lleva a cada cierre', () => {
  const g = buildGapByManga({ mangas, lapTotals });
  // M1: A 50, B 48 · M2: A 99, B 100, C 40 · M3: C 70
  assert.deepEqual(g.points.A, [{ x: 1, y: 0, pit: 0 }, { x: 2, y: -1, pit: 0 }, { x: 3, y: -1, pit: 0 }]);
  assert.deepEqual(g.points.B, [{ x: 1, y: -2, pit: 1 }, { x: 2, y: 0, pit: 0 }, { x: 3, y: 0, pit: 0 }]);
  // C entra en la 2ª manga disputada: sin punto antes.
  assert.deepEqual(g.points.C.map(p => [p.x, p.y]), [[2, -60], [3, -30]]);
  assert.equal(g.points.C[1].pit, 2);
  assert.equal(g.maxManga, 3);
});

test('la manga sin vueltas no ocupa columna', () => {
  const g = buildGapByManga({ mangas, lapTotals });
  assert.deepEqual(Object.keys(g.mangaTimes), ['1', '2', '3']);
  assert.equal(g.mangaTimes[3], '2026-12-13T10:40:00Z');
});

test('en directo solo cuentan las mangas acabadas', () => {
  const g = buildGapByManga({ mangas, lapTotals, onlyFinished: true });
  assert.equal(g.maxManga, 2);
  assert.deepEqual(g.points.C.map(p => [p.x, p.y]), [[2, -60]]);
});

test('con entityKeys se ignoran las demás y se devuelve hueco para quien no corrió', () => {
  const g = buildGapByManga({ mangas, lapTotals, entityKeys: ['B', 'C', 'D'] });
  // Sin A, el líder es B.
  assert.deepEqual(g.points.B.map(p => p.y), [0, 0, 0]);
  assert.deepEqual(g.points.C.map(p => p.y), [-60, -30]);
  assert.equal(g.points.A, undefined);
  assert.deepEqual(g.points.D, []);
});

test('sin datos', () => {
  assert.deepEqual(buildGapByManga({}), { points: {}, mangaTimes: {}, maxManga: 0 });
});
