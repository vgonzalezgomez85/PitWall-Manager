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
'use strict';

// Datos de las gráficas de toda la carrera que comparten Resultados y las
// estadísticas en vivo: gap al líder por manga y dispersión por carril.
const db = require('../config/database');
const { buildGapByManga } = require('../lib/gapByManga');
const { buildLaneScatter } = require('../lib/laneScatter');

const KEY_SQL = "CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END";

function mangaSeq(raceId) {
  return db.prepare(`
    SELECT m.id, m.number AS manga_number, t.number AS tanda_number, m.status, m.started_at
    FROM mangas m JOIN tandas t ON t.id = m.tanda_id
    WHERE t.race_id = ?
    ORDER BY t.number ASC, m.number ASC
  `).all(raceId);
}

function entityMeta(raceId) {
  const meta = {};
  db.prepare('SELECT id, name, color FROM teams WHERE race_id = ?').all(raceId)
    .forEach(t => { meta['team_' + t.id] = { name: t.name, color: t.color || null }; });
  db.prepare('SELECT id, name FROM drivers WHERE race_id = ?').all(raceId)
    .forEach(d => { meta['driver_' + d.id] = { name: d.name, color: null }; });
  return meta;
}

// { data: key → {name, color, points}, mangaTimes } — el formato de la vista.
function gapByManga(raceId, { onlyFinished = false } = {}) {
  const lapTotals = db.prepare(`
    SELECT l.manga_id, ${KEY_SQL} AS key, COUNT(*) AS laps, SUM(l.is_pit_stop) AS pits
    FROM laps l
    WHERE l.race_id = ? AND l.is_ghost = 0 AND (l.team_id IS NOT NULL OR l.driver_id IS NOT NULL)
    GROUP BY l.manga_id, key
  `).all(raceId);
  const assigned = db.prepare(`
    SELECT ml.manga_id, CASE WHEN ml.team_id IS NOT NULL THEN 'team_'||ml.team_id ELSE 'driver_'||ml.driver_id END AS key
    FROM manga_lanes ml JOIN mangas m ON m.id = ml.manga_id
    WHERE m.race_id = ? AND ml.is_rest = 0 AND (ml.team_id IS NOT NULL OR ml.driver_id IS NOT NULL)
  `).all(raceId);
  const g = buildGapByManga({ mangas: mangaSeq(raceId), lapTotals, onlyFinished, assigned });
  const meta = entityMeta(raceId);
  const data = {};
  Object.keys(g.points)
    .filter(k => g.points[k].length)
    .sort((a, b) => {
      const pa = g.points[a], pb = g.points[b];
      return pb[pb.length - 1].y - pa[pa.length - 1].y
          || String(meta[a]?.name || a).localeCompare(String(meta[b]?.name || b));
    })
    .forEach(k => { data[k] = { name: meta[k]?.name || k, color: meta[k]?.color || null, points: g.points[k], racedPoints: g.racedPoints[k] || [] }; });
  return { data, mangaTimes: g.mangaTimes, maxManga: g.maxManga };
}

function laneScatter(raceId) {
  const seq = mangaSeq(raceId);
  const multiTanda = new Set(seq.map(m => m.tanda_number)).size > 1;
  const mangaIdx = new Map(seq.map((m, i) => [m.id, i]));
  const mangaLabels = seq.map(m => (multiTanda ? 'T' + m.tanda_number + '·' : '') + 'M' + m.manga_number);
  const rows = db.prepare(`
    SELECT l.lane, l.lap_time_ms AS ms, ${KEY_SQL} AS key, l.manga_id, l.lap_number AS lap,
           l.is_exit AS exit, l.is_pit_stop AS pit
    FROM laps l
    WHERE l.race_id = ? AND l.is_ghost = 0 AND l.is_warmup = 0 AND COALESCE(l.is_estimated, 0) = 0
      AND l.lane > 0 AND (l.team_id IS NOT NULL OR l.driver_id IS NOT NULL)
    ORDER BY l.manga_id, l.elapsed_ms, l.id
  `).all(raceId);
  const laps = [];
  for (const r of rows) {
    if (!mangaIdx.has(r.manga_id)) continue;
    laps.push({ lane: r.lane, ms: r.ms, key: r.key, mangaIdx: mangaIdx.get(r.manga_id), lap: r.lap, exit: !!r.exit, pit: !!r.pit });
  }
  // ORDER BY manga_id no es el orden de carrera si las mangas se crearon desordenadas.
  laps.sort((a, b) => a.mangaIdx - b.mangaIdx);
  const meta = entityMeta(raceId);
  const names = {};
  Object.keys(meta).forEach(k => { names[k] = meta[k].name; });
  return { ...buildLaneScatter({ laps, names }), mangaLabels };
}

module.exports = { gapByManga, laneScatter };
