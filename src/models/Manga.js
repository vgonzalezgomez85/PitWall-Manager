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
const db = require('../config/database');

class Manga {
  static findByTanda(tandaId) {
    return db.prepare(`
      SELECT m.*,
        COUNT(DISTINCT l.id) AS total_laps
      FROM mangas m
      LEFT JOIN laps l ON l.manga_id = m.id
      WHERE m.tanda_id = ?
      GROUP BY m.id
      ORDER BY m.number ASC
    `).all(tandaId);
  }

  static findById(id) {
    return db.prepare('SELECT * FROM mangas WHERE id = ?').get(id);
  }

  // All lane assignments for one manga, with entity names
  static getLanes(mangaId) {
    return db.prepare(`
      SELECT ml.*,
        t.name  AS team_name,  t.color AS team_color,  t.country AS team_country,
        -- Categoría del equipo: la de ESTA carrera manda; si está vacía (o la
        -- carrera es de antes de la v1.49), la del catálogo por nombre. En
        -- individual no hay equipo: la del piloto se lee de driver_categoria.
        COALESCE(t.categoria, tc.categoria) AS team_categoria,
        d.categoria AS driver_categoria,
        d.name  AS driver_name
      FROM manga_lanes ml
      LEFT JOIN teams   t ON t.id = ml.team_id
      LEFT JOIN teams_catalog tc ON tc.name = t.name
      LEFT JOIN drivers d ON d.id = ml.driver_id
      WHERE ml.manga_id = ?
      ORDER BY ml.lane ASC
    `).all(mangaId);
  }

  static updateStatus(id, status) {
    const now = new Date().toISOString();
    if (status === 'active')   db.prepare('UPDATE mangas SET status=?, started_at=?  WHERE id=?').run(status, now, id);
    else if (status === 'finished') db.prepare('UPDATE mangas SET status=?, finished_at=? WHERE id=?').run(status, now, id);
    // Volver a 'pending' (stop forzado, repetir manga) borra las marcas de tiempo:
    // una manga pendiente que conservaba su `started_at` la veía como ACTIVA la
    // proyección (`status != 'finished' AND started_at IS NOT NULL`) y a la vez la
    // excluía del conjunto de pendientes. La clasificación estimada quedaba mal en
    // toda la ventana entre el STOP y el nuevo GO.
    else if (status === 'pending') {
      db.prepare('UPDATE mangas SET status=?, started_at=NULL, finished_at=NULL WHERE id=?').run(status, id);
      // Una manga que vuelve a 'pending' se vuelve a correr (repetir manga, stop
      // forzado): la coma que el operador fijó a mano en la pasada anterior ya no
      // describe nada y, si sobreviviera, pisaría la de la nueva pasada.
      db.prepare('UPDATE manga_lanes SET coma_manual = NULL WHERE manga_id = ?').run(id);
    }
    else db.prepare('UPDATE mangas SET status=? WHERE id=?').run(status, id);
  }

  // ── Schedule generation ──────────────────────────────────────────────────
  // entities: [{id, type:'team'|'driver', name}]
  // laneSequence: [1,3,5,6,4,2]
  // Returns array of mangas, each manga = array of {lane, entity, isRest}
  // `passes` (P, por defecto 1): nº de veces que se recorre la SECUENCIA entera.
  // `laneRepeat` (R, por defecto 1): cada paso de carril se corre R mangas
  //   SEGUIDAS (mismo carril); cada una a su tiempo normal y las vueltas se
  //   suman (por nombre) en la clasificación. Con DS-300 la caja cierra cada
  //   manga a su tiempo, así que "repetir carril" son R mangas contiguas, no
  //   una manga más larga.
  // Total de mangas = P × seqLen × R.
  //
  // `entities` puede traer HUECOS (null): la posición k es el carril
  // activeLanes[k] de la 1ª manga, tal como se colocó en el formulario. Sin
  // huecos, los que falten se entienden al final.
  //
  // `emptyLaneMode` decide qué pasa con los carriles libres cuando hay MENOS
  // entidades que carriles activos:
  //   'rotate' → se pasa por todos los carriles: los huecos rotan como una
  //              entidad más y todos corren en todos los carriles.
  //   'skip'   → los carriles libres no se usan nunca: la rotación va solo por
  //              los carriles ocupados (p. ej. 8 carriles sin el 1 ni el 8).
  //   'fixed'  → no se usan los últimos carriles libres; los huecos intermedios
  //              rotan. Sin huecos intermedios = los N primeros carriles
  //              (comportamiento histórico).
  // Los huecos ocupan sitio en la rotación pero persistSchedule NO los guarda
  // (no crean fila en manga_lanes → ni vueltas ni clasificación fantasma).
  static buildSchedule(laneSequence, entities, passes = 1, laneRepeat = 1, emptyLaneMode = 'fixed') {
    const real = entities.filter(e => e != null);
    const N0 = real.length;
    if (N0 === 0 || laneSequence.length === 0) return [];
    const P = Math.max(1, parseInt(passes, 10) || 1);
    const R = Math.max(1, parseInt(laneRepeat, 10) || 1);

    const activeLanes  = laneSequence.filter(l => l > 0);
    const hasExplicit0 = laneSequence.includes(0);

    let ents = real;
    let N = N0;
    let extended;
    if (!hasExplicit0 && N0 < activeLanes.length) {
      const placed = activeLanes.map((_, k) => entities[k] ?? null);
      for (const e of entities.slice(activeLanes.length)) {
        if (e != null) placed[placed.indexOf(null)] = e;
      }
      if (emptyLaneMode === 'rotate') {
        ents = placed;
        extended = activeLanes;
      } else if (emptyLaneMode === 'skip') {
        const used = placed.map((e, k) => (e != null ? k : -1)).filter(k => k >= 0);
        ents = used.map(k => placed[k]);
        extended = used.map(k => activeLanes[k]);
      } else {
        let last = placed.length - 1;
        while (placed[last] == null) last--;
        ents = placed.slice(0, last + 1);
        extended = activeLanes.slice(0, last + 1);
      }
      N = ents.length;
    } else if (hasExplicit0 && N >= activeLanes.length) {
      // Sequence already has rest slots; extend with more 0s only if entities > seq length
      extended = N > laneSequence.length
        ? [...laneSequence, ...Array(N - laneSequence.length).fill(0)]
        : laneSequence;
    } else if (!hasExplicit0 && N > activeLanes.length) {
      // Auto-extend with rest slots when more entities than lanes
      extended = [...activeLanes, ...Array(N - activeLanes.length).fill(0)];
    } else {
      // Fewer entities than active lanes: use only the first N active lanes
      extended = activeLanes.slice(0, N);
    }

    const seqLen = extended.length;

    // P pasadas de la rotación completa; en cada pasada, cada paso de carril
    // se materializa como R mangas contiguas (repetir carril).
    const schedule = [];
    for (let p = 0; p < P; p++) {
      for (let s = 0; s < seqLen; s++) {
        const slots = ents.map((entity, i) => {
          const lane = extended[(i + s) % seqLen];
          // Un hueco vacío (entity null) que cae en un carril real no es un
          // descanso: es un carril que simplemente se queda sin coche esa manga.
          return { lane, entity, isRest: lane === 0, isEmpty: entity == null && lane !== 0 };
        });
        for (let rep = 0; rep < R; rep++) schedule.push(slots.map(x => ({ ...x })));
      }
    }
    return schedule;
  }

  // Coloca `entities` (en orden) en los carriles `usedLanes` (los ocupados en la
  // 1ª manga), para regenerar una tanda sin perder sus carriles libres. Si no
  // cuadran (hay descansos o cambió el nº de participantes) se devuelven tal
  // cual y buildSchedule los pone desde el primer carril.
  static placeInLanes(laneSequence, usedLanes, entities) {
    const activeLanes = laneSequence.filter(l => l > 0);
    if (laneSequence.includes(0)) return entities;
    const used = usedLanes.map(l => activeLanes.indexOf(l)).filter(k => k >= 0).sort((a, b) => a - b);
    if (used.length !== entities.length || used.length >= activeLanes.length) return entities;
    const placed = Array(activeLanes.length).fill(null);
    used.forEach((k, i) => { placed[k] = entities[i]; });
    return placed;
  }

  // Persist a generated schedule into the DB for a tanda
  static persistSchedule(tandaId, raceId, schedule) {
    const insertManga = db.prepare(`
      INSERT INTO mangas (tanda_id, race_id, number) VALUES (?, ?, ?)
    `);
    const insertLane = db.prepare(`
      INSERT INTO manga_lanes (manga_id, lane, team_id, driver_id, is_rest)
      VALUES (?, ?, ?, ?, ?)
    `);

    const mangaIds = [];
    db.transaction(() => {
      schedule.forEach((slots, idx) => {
        const { lastInsertRowid: mangaId } = insertManga.run(tandaId, raceId, idx + 1);
        mangaIds.push(mangaId);
        slots.forEach(({ lane, entity, isRest, isEmpty }) => {
          // Hueco vacío (carril libre que rota): no se persiste ninguna fila, así
          // el carril queda sin coche esa manga y no contamina ninguna agregación.
          if (isEmpty || !entity) return;
          const teamId   = entity.type === 'team'   ? entity.id : null;
          const driverId = entity.type === 'driver' ? entity.id : null;
          insertLane.run(mangaId, lane, teamId, driverId, isRest ? 1 : 0);
        });
      });
    })();

    return mangaIds;
  }

  // Swap lane assignments for a pending manga
  // assignments: [{ mlId, teamId, driverId }]
  static updateLaneAssignments(assignments) {
    const stmt = db.prepare('UPDATE manga_lanes SET team_id=?, driver_id=? WHERE id=?');
    db.transaction(() => {
      assignments.forEach(({ mlId, teamId, driverId }) => {
        stmt.run(teamId ?? null, driverId ?? null, mlId);
      });
    })();
  }

  /**
   * Fija (o borra, con `null`) la coma manual de un carril de la manga. La coma
   * automática (`coma`) no se toca: el valor manual vive aparte y solo manda
   * cuando el ajuste de corrección manual está activo (ver Lap._lastMangaByEntity).
   */
  static setLaneComa(mangaId, lane, coma) {
    const changes = db.prepare('UPDATE manga_lanes SET coma_manual = ? WHERE manga_id = ? AND lane = ?')
      .run(coma, mangaId, lane).changes;
    // La coma no vive en `laps`: ninguna escritura de vueltas mueve los contadores
    // con los que se validan las cachés (resultados, directo, móvil, Lap). El bump
    // va AQUÍ, dentro del dueño de la tabla, para que ningún llamador lo olvide.
    if (changes > 0) require('./Lap').markExternalMutation();
    return changes;
  }

  // Next pending manga in a tanda
  static nextPending(tandaId) {
    return db.prepare(`
      SELECT * FROM mangas WHERE tanda_id = ? AND status = 'pending'
      ORDER BY number ASC LIMIT 1
    `).get(tandaId);
  }

  // Claves ('t<id>' / 'd<id>') de quien aún CORRE alguna manga después de
  // `mangaId` (por posición, no por estado). Quien descansa y no está aquí ha
  // acabado: su tarjeta es FINAL (f1..), no un descanso (r1..). Directo y
  // avisos de «próximo carril» tienen que numerar igual o no casan.
  static entityKeysRacingAfter(mangaId) {
    const m = db.prepare(`
      SELECT m.race_id, m.number, t.number AS tanda_number
      FROM mangas m JOIN tandas t ON t.id = m.tanda_id WHERE m.id = ?
    `).get(mangaId);
    if (!m) return new Set();
    const rows = db.prepare(`
      SELECT DISTINCT CASE WHEN ml.team_id IS NOT NULL THEN 't'||ml.team_id ELSE 'd'||ml.driver_id END AS ekey
      FROM manga_lanes ml
      JOIN mangas mm ON mm.id = ml.manga_id
      JOIN tandas t ON t.id = mm.tanda_id
      WHERE mm.race_id = ? AND ml.is_rest = 0
        AND (ml.team_id IS NOT NULL OR ml.driver_id IS NOT NULL)
        AND ( t.number > ? OR (t.number = ? AND mm.number > ?) )
    `).all(m.race_id, m.tanda_number, m.tanda_number, m.number);
    return new Set(rows.map(r => r.ekey));
  }

  // Total scheduled (non-rest) mangas per entity across an entire race
  static scheduledCountByRace(raceId) {
    return db.prepare(`
      SELECT
        COALESCE(ml.team_id, ml.driver_id)                  AS entity_id,
        CASE WHEN ml.team_id IS NOT NULL THEN 'team' ELSE 'driver' END AS entity_type,
        COUNT(*)                                             AS total_mangas
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      WHERE m.race_id = ? AND ml.is_rest = 0
      GROUP BY entity_id, entity_type
    `).all(raceId);
  }

  // Active manga (if any)
  static findActive(raceId) {
    return db.prepare(`
      SELECT m.* FROM mangas m
      WHERE m.race_id = ? AND m.status = 'active'
      LIMIT 1
    `).get(raceId);
  }

  static findFirstPending(raceId) {
    return db.prepare(`
      SELECT m.* FROM mangas m
      WHERE m.race_id = ? AND m.status = 'pending'
      ORDER BY m.id ASC LIMIT 1
    `).get(raceId);
  }
}

module.exports = Manga;
