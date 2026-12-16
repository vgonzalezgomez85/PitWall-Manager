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

// Vueltas que se quitan de una manga al cancelarla (STOP de la caja o de la
// pantalla, Diagnóstico, Race Link) o al repetirla. Antes se borraban sin más:
// un STOP pulsado por error a mitad de manga se llevaba todas sus vueltas. Ahora
// se guardan aquí (filas tal cual, en JSON, para que una columna nueva de `laps`
// no rompa nada) junto con el estado de la manga, y se pueden devolver mientras
// la manga no se haya vuelto a correr.

const db = require('../config/database');

// Menos de esto por correr: no merece la pena seguir, se recupera como terminada.
const MIN_REMAINING_MS = 5000;

const _cols = new Map();
function columnsOf(table) {
  if (!_cols.has(table)) _cols.set(table, new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)));
  return _cols.get(table);
}

function insertRows(table, rows) {
  const have = columnsOf(table);
  for (const r of rows) {
    const keys = Object.keys(r).filter(k => have.has(k));
    db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .run(...keys.map(k => r[k]));
  }
}

function record(type, manga, payload) {
  try {
    require('./RaceEventLog').record(type, { raceId: manga.race_id, mangaId: manga.id, mangaNumber: manga.number, payload });
  } catch (err) { console.error('[LapDiscard] suceso:', err.message); }
}

/**
 * Guarda las vueltas de la manga y las borra de `laps`. Llamar ANTES de
 * devolver la manga a 'pending' y de resetear los turnos: se guarda su estado.
 * `reason`: box_stop | manual_stop | repeat | diagnostics | link.
 */
function discardManga(mangaId, reason) {
  const Lap = require('../models/Lap');
  const manga = db.prepare('SELECT * FROM mangas WHERE id = ?').get(mangaId);
  const laps  = manga ? db.prepare('SELECT * FROM laps WHERE manga_id = ? ORDER BY id').all(mangaId) : [];
  if (!manga || !laps.length) { Lap.deleteByManga(mangaId); return null; }

  const state = {
    manga:  { status: manga.status, started_at: manga.started_at, finished_at: manga.finished_at, actual_duration_ms: manga.actual_duration_ms },
    lanes:  db.prepare('SELECT lane, coma, last_cross_ms, coma_manual FROM manga_lanes WHERE manga_id = ?').all(mangaId),
    shifts: db.prepare('SELECT * FROM driver_shifts WHERE manga_id = ? ORDER BY id').all(mangaId),
    circuits: require('../models/MangaCircuit').findByManga(mangaId),
  };
  const id = db.transaction(() => {
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO lap_discards (race_id, manga_id, reason, lap_count, laps_json, state_json, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(manga.race_id, mangaId, reason, laps.length, JSON.stringify(laps), JSON.stringify(state), Date.now());
    Lap.deleteByManga(mangaId);
    return lastInsertRowid;
  })();

  record('laps_discarded', manga, { reason, count: laps.length, discardId: id });
  return { id, count: laps.length };
}

/** Último descarte que aún se puede devolver: la manga sigue pendiente y sin vueltas. */
function restorableFor(mangaId) {
  const manga = db.prepare('SELECT status FROM mangas WHERE id = ?').get(mangaId);
  if (!manga || manga.status !== 'pending') return null;
  if (db.prepare('SELECT 1 FROM laps WHERE manga_id = ? LIMIT 1').get(mangaId)) return null;
  const d = db.prepare(`
    SELECT id, manga_id, reason, lap_count, created_at_ms, state_json FROM lap_discards
    WHERE manga_id = ? AND restored_at_ms IS NULL ORDER BY id DESC LIMIT 1
  `).get(mangaId);
  if (!d) return null;
  let rem = 0;
  try { rem = remainingAtStop(JSON.parse(d.state_json)); } catch {}
  delete d.state_json;
  d.remainingMs = rem > MIN_REMAINING_MS ? rem : null;   // null = se recupera como terminada
  return d;
}

class RestoreError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** ¿Se paró a mitad con tiempo por correr? Entonces al recuperarla sigue. */
function remainingAtStop(state) {
  if (!state || !state.manga || state.manga.status !== 'active') return 0;
  const vivos = (state.circuits || []).filter(c => c.status === 'running' || c.status === 'paused');
  return vivos.length ? Math.max(...vivos.map(c => (c.durationMs || 0) - (c.elapsedMs || 0))) : 0;
}

/**
 * Devuelve las vueltas a su manga y los turnos de piloto a como estaban.
 * - Parada a mitad (STOP) con tiempo por correr: la manga vuelve a la pista EN
 *   PAUSA con lo que le quedaba (TimingService.resumeAfterStop).
 * - Si no (repetir una manga terminada, o ya sin tiempo): queda 'finished', con
 *   su hora de fin si la tenía o la del descarte.
 * No se puede con una sesión en pista.
 */
function restore(discardId) {
  const TimingService = require('./TimingService');
  if (TimingService.session || require('./GoOwnerService').blockerFor('race')) throw new RestoreError('session_running');

  const d = db.prepare('SELECT * FROM lap_discards WHERE id = ?').get(discardId);
  if (!d) throw new RestoreError('not_found');
  const ok = restorableFor(d.manga_id);
  if (!ok || ok.id !== d.id) throw new RestoreError('not_restorable');

  const laps  = JSON.parse(d.laps_json);
  const state = JSON.parse(d.state_json);
  const m     = state.manga || {};
  const continued = remainingAtStop(state) > MIN_REMAINING_MS;
  const finishedAt = continued ? null : (m.finished_at || new Date(d.created_at_ms).toISOString());

  db.transaction(() => {
    insertRows('laps', laps);
    db.prepare('UPDATE mangas SET status = ?, started_at = ?, finished_at = ?, actual_duration_ms = ? WHERE id = ?')
      .run(continued ? 'active' : 'finished', m.started_at || null, finishedAt, m.actual_duration_ms ?? null, d.manga_id);
    const upLane = db.prepare('UPDATE manga_lanes SET coma = ?, last_cross_ms = ?, coma_manual = ? WHERE manga_id = ? AND lane = ?');
    for (const l of state.lanes || []) upLane.run(l.coma ?? null, l.last_cross_ms ?? null, l.coma_manual ?? null, d.manga_id, l.lane);
    if (Array.isArray(state.shifts)) {
      db.prepare('DELETE FROM driver_shifts WHERE manga_id = ?').run(d.manga_id);
      insertRows('driver_shifts', state.shifts);
    }
    const manga = db.prepare('SELECT tanda_id FROM mangas WHERE id = ?').get(d.manga_id);
    const left = db.prepare(`SELECT COUNT(*) AS n FROM mangas WHERE tanda_id = ? AND status != 'finished'`).get(manga.tanda_id).n;
    if (!left) db.prepare(`UPDATE tandas SET status = 'finished' WHERE id = ?`).run(manga.tanda_id);
    else if (continued) db.prepare(`UPDATE tandas SET status = 'active' WHERE id = ?`).run(manga.tanda_id);
    db.prepare('UPDATE lap_discards SET restored_at_ms = ? WHERE id = ?').run(Date.now(), d.id);
  })();

  require('../models/Lap').markExternalMutation();
  if (TimingService._pendingSetup && TimingService._pendingSetup.manga.id === d.manga_id) TimingService.clearPendingManga();
  TimingService.invalidateStandingsCaches();

  const manga = db.prepare('SELECT * FROM mangas WHERE id = ?').get(d.manga_id);
  let remainingMs = null;
  if (continued) {
    const Manga  = require('../models/Manga');
    const race   = db.prepare('SELECT * FROM races WHERE id = ?').get(d.race_id);
    const circuits = state.circuits || [];
    const r = TimingService.resumeAfterStop({
      manga, race,
      lanes:   Manga.getLanes(manga.id),
      teams:   require('../models/Team').findByTanda(manga.tanda_id),
      drivers: require('../models/Driver').findByTanda(manga.tanda_id),
      circuits,
    });
    remainingMs = r.remainingMs;
    require('./GoOwnerService').claimRace(race.id, `seguir la manga ${manga.number} tras un STOP`);
  }
  record('laps_restored', manga, { reason: d.reason, count: laps.length, discardId: d.id, continued, remainingMs });
  return { mangaId: d.manga_id, raceId: d.race_id, count: laps.length, continued, remainingMs };
}

module.exports = { discardManga, restorableFor, restore, RestoreError };
