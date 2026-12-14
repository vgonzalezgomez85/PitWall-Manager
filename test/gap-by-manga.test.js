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
  assert.deepEqual(buildGapByManga({}), { points: {}, racedPoints: {}, mangaTimes: {}, maxManga: 0, maxRaced: 0 });
});

// 3 equipos, 2 carriles: cada manga descansa uno (rotación A-B, B-C, C-A).
const rot = [1, 2, 3].map(id => ({ id, status: 'finished' }));
const rotLaps = [
  { manga_id: 1, key: 'A', laps: 50 }, { manga_id: 1, key: 'B', laps: 48 },
  { manga_id: 2, key: 'B', laps: 49 }, { manga_id: 2, key: 'C', laps: 51 },
  { manga_id: 3, key: 'C', laps: 50 }, { manga_id: 3, key: 'A', laps: 47 },
];

test('sin descansos: se compara a igualdad de mangas corridas', () => {
  const g = buildGapByManga({ mangas: rot, lapTotals: rotLaps });
  // Con descansos C se hunde en M1 (no tiene punto) y B en M3.
  assert.deepEqual(g.points.B.map(p => p.y), [-2, 0, -4]);
  // 1ª corrida: A 50, B 48, C 51 → mejor 51. 2ª: A 97, B 97, C 101.
  assert.deepEqual(g.racedPoints.A.map(p => [p.x, p.y, p.m]), [[1, -1, 1], [2, -4, 3]]);
  assert.deepEqual(g.racedPoints.B.map(p => [p.x, p.y, p.m]), [[1, -3, 1], [2, -4, 2]]);
  assert.deepEqual(g.racedPoints.C.map(p => [p.x, p.y, p.m]), [[1, 0, 2], [2, 0, 3]]);
  assert.equal(g.maxRaced, 2);
});

test('sin descansos: la manga asignada sin vueltas (avería) cuenta como corrida', () => {
  const laps = rotLaps.filter(r => !(r.manga_id === 2 && r.key === 'B'));
  const assigned = [[1, 'A'], [1, 'B'], [2, 'B'], [2, 'C'], [3, 'C'], [3, 'A']].map(([manga_id, key]) => ({ manga_id, key }));
  const g = buildGapByManga({ mangas: rot, lapTotals: laps, assigned });
  assert.deepEqual(g.racedPoints.B.map(p => [p.x, p.y]), [[1, -3], [2, -53]]);
  // Sin `assigned`, esa manga no existiría para B.
  assert.equal(buildGapByManga({ mangas: rot, lapTotals: laps }).racedPoints.B.length, 1);
});
