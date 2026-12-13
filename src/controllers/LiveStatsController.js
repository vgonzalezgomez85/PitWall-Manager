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
const Race          = require('../models/Race');
const Manga         = require('../models/Manga');
const Tanda         = require('../models/Tanda');
const Lap           = require('../models/Lap');
const TireChange    = require('../models/TireChange');
const PoleSession   = require('../models/PoleSession');
const DriverShift   = require('../models/DriverShift');
const TimingService = require('../services/TimingService');
const StatsWorkerClient = require('../services/StatsWorkerClient');
const raceWideStats = require('../engine/raceWideStats');
const RaceChartData = require('../services/RaceChartData');
const LaneColors    = require('../services/LaneColors');
const db            = require('../config/database');
const { stintConsistency } = require('../lib/consistency');

// ── Caché de la respuesta JSON ─────────────────────────────────────────────
//
// Esta vista cuesta ~200 ms sobre las 160.000 vueltas de una 24 h y devuelve
// 213 KB, y el cliente la repide en CADA cruce. Sin caché, cada espectador con la
// página abierta costaba ~500 ms de CPU por segundo: dos pantallas puestas y el
// proceso —un hilo, better-sqlite3 síncrono— se queda sin aire, retrasando el
// tick y el procesado del serie.
//
// La respuesta depende SOLO de (carrera, manga): el `entity` y el `usePaceClean`
// que manda el cliente no se leen aquí — la comparativa se calcula en el
// navegador a partir de `entities`. Así que una sola copia sirve a todos.
//
// La invalidación NO puede ser por mutación como en el cliente Lap: allí rehacer
// el paquete cuesta 3 ms y se puede permitir hacerlo en cada cruce; aquí cuesta
// 200 ms, así que hacerlo en cada cruce sería exactamente el problema que se
// viene a resolver. Con la manga viva manda el reloj (1 s de retraso no lo ve
// nadie: el cliente ya lleva su propio contador). Con la manga acabada no entra
// ninguna vuelta, así que solo la puede cambiar una corrección — y de eso sí
// avisa el contador de mutaciones, sin caducar nunca por tiempo.
const JSON_TTL_MS   = 1000;
const JSON_MAX_KEYS = 8;

// El coste de este cálculo crece con las vueltas acumuladas de TODA la carrera
// (agregados race-wide: pace/consistencia/progreso manga a manga), no solo con
// la manga activa — verificado en un banco de resistencia: ~35ms en la manga 3
// de una carrera de 24 carriles, ~65ms en la manga 25, y con espectadores
// concurrentes de verdad ese coste creciente + un TTL fijo de 1s puede acumular
// más trabajo del que el hilo único llega a servir según avanza la sesión. Con
// una manga ya avanzada (muchas mangas acumuladas) nadie nota unos segundos
// más de retraso en un gráfico de tendencia — así que se recorta cuánto se
// recalcula, no lo que se calcula.
function jsonTtlFor(mangaNumber) {
  if (mangaNumber > 30) return 10000;
  if (mangaNumber > 15) return 6000;
  if (mangaNumber > 5)  return 3000;
  return JSON_TTL_MS;
}
const _jsonCache = new Map();   // `${raceId}:${mangaId}` → { ts, mut, payload }

// ── Caché del paquete race-wide (pace/consistencia/progreso de TODA la carrera) ─
//
// Es la parte cara de `json` (~250 ms sobre 150.000 vueltas). Con el worker de
// stats disponible se calcula ALLÍ (fuera del event loop) y aquí solo se guarda
// el último resultado; cada petición de `json` dispara un refresco en segundo
// plano si el que hay ya tiene cierta edad. Sin worker, `json` lo calcula en el
// hilo la primera vez y luego reusa la caché hasta el mismo TTL de la respuesta.
const _rwCache    = new Map();   // raceId → { ts, mut, bundle }
const _rwInFlight = new Set();   // raceId con una petición al worker en vuelo
const RW_MIN_REFRESH_MS = 800;   // no pedir otro refresco antes de esto

// Gap por manga y dispersión por carril recorren TODA la carrera y se piden al
// abrir su pestaña y al acabar cada manga, desde cada pantalla abierta.
// El gap solo mira mangas acabadas: cambia si acaba otra o si se corrige una.
// La dispersión incluye la manga en curso: con ella viva, caduca por tiempo.
const _gapCache     = new Map();   // raceId → { sig, payload }
const _scatterCache = new Map();   // raceId → { sig, ts, payload }
const SCATTER_LIVE_TTL_MS = 15000;

// ── Helpers ────────────────────────────────────────────────────────────────

// Sectorización en N bins iguales sobre la duración de la manga. Por defecto 3
// bins (inicio / mitad / final). Si la manga es muy corta los bins pequeños
// pueden quedar vacíos — la UI lo muestra como "—".
const SECTOR_BINS = 3;

// La métrica de consistencia (stintConsistency: banda ±1.5% sobre la mediana
// de la manga) vive en ../lib/consistency y se importa arriba.

function buildEntityStats({ laps, mangaDurationMs, minLapMs = 0 }) {
  // laps = array de filas para UN piloto/equipo en una manga, ordenadas por
  // elapsed_ms ASC. Cada fila { lap_time_ms, elapsed_ms, is_exit, is_pit_stop }.
  const racing = laps.filter(l => !l.is_ghost);  // ghosts no cuentan en nada
  const clean  = racing.filter(l => !l.is_exit); // sin exits ni pit-stops
  // Bases de RITMO para MEDIAS: excluyen el calentamiento (is_warmup) — que
  // incluye el primer cruce parcial (~0.5s) y la vuelta de warm-up — y también
  // las vueltas SUB-MÍNIMO (cruces fantasma imposibles < min_lap_ms). Sin esto
  // la media se hunde por debajo de las vueltas reales (y del "mejor", que ya
  // exige >=min). Mantienen las salidas/pits (pace = con incidentes;
  // paceClean = sin exits).
  const pace      = racing.filter(l => !l.is_warmup && (minLapMs <= 0 || l.lap_time_ms >= minLapMs));
  const paceClean = pace.filter(l => !l.is_exit);
  // Vueltas válidas para "mejor vuelta": ni salida, ni primer cruce (warmup /
  // lap_number <= 1), ni por debajo del tiempo mínimo de carrera (Pt).
  const bestEligible = racing.filter(l =>
    !l.is_exit && !l.is_warmup && l.lap_number > 1 && (minLapMs <= 0 || l.lap_time_ms >= minLapMs));
  const exits  = racing.filter(l => !!l.is_exit);

  const sum   = a => a.reduce((s, l) => s + l.lap_time_ms, 0);
  const min   = a => a.length ? Math.min(...a.map(l => l.lap_time_ms)) : null;
  const avg   = a => a.length ? Math.round(sum(a) / a.length) : null;

  const bestMs       = min(bestEligible);
  const avgAll       = avg(pace);       // media de ritmo (sin warmup, con exits)
  const avgClean     = avg(paceClean);  // media limpia (sin warmup ni exits)
  const deltaAll     = (bestMs != null && avgAll   != null) ? avgAll   - bestMs : null;
  const deltaClean   = (bestMs != null && avgClean != null) ? avgClean - bestMs : null;

  // Tiempo perdido en salidas/pit-stops = Σ (lap_time − avg_clean) por cada
  // exit. Si no hay avg_clean (todas las vueltas son exits) usa 0.
  const reference = avgClean ?? avgAll ?? 0;
  let lostMs = 0;
  for (const l of exits) {
    const over = l.lap_time_ms - reference;
    if (over > 0) lostMs += over;
  }
  const lostLapsEquiv = reference > 0 ? +(lostMs / reference).toFixed(2) : 0;

  // Sectorización: divide la duración en SECTOR_BINS y agrupa por bin de
  // elapsed_ms. Calcula avg en cada bin (con y sin exits) para ver evolución.
  const binMs = mangaDurationMs > 0 ? mangaDurationMs / SECTOR_BINS : 0;
  const sectorsAll   = Array.from({ length: SECTOR_BINS }, () => []);
  const sectorsClean = Array.from({ length: SECTOR_BINS }, () => []);
  if (binMs > 0) {
    for (const l of pace) {  // sin warmup: las medias por tramo cuadran con avgAll/avgClean
      const raw = Math.floor(l.elapsed_ms / binMs);
      const idx = Number.isFinite(raw) ? Math.min(SECTOR_BINS - 1, Math.max(0, raw)) : 0;
      sectorsAll[idx].push(l);
      if (!l.is_exit) sectorsClean[idx].push(l);
    }
  }
  const sectorAvg = (arr) => arr.length ? Math.round(sum(arr) / arr.length) : null;
  const sectors = sectorsAll.map((bin, i) => ({
    label:    `Tramo ${i + 1}`,
    avgAll:   sectorAvg(bin),
    avgClean: sectorAvg(sectorsClean[i]),
    laps:     bin.length,
    exits:    bin.filter(l => l.is_exit).length,
  }));

  // Última vuelta cronometrada (las filas vienen ordenadas por elapsed_ms ASC).
  const lastLapMs = racing.length ? racing[racing.length - 1].lap_time_ms : null;

  // % de consistencia (stintConsistency, ../lib/consistency): % de estas
  // vueltas dentro del ±1.5% de su mediana. Se excluyen las estimadas (repuestas
  // por TicTac, fabricadas a ritmo medio) para que no inflen el valor. Aquí solo
  // hay vueltas de UNA manga: la muestra es un único stint.
  const consEligible = bestEligible.filter(l => !l.is_estimated);
  const cons = stintConsistency([consEligible.map(l => l.lap_time_ms)]);
  const consistency      = cons ? cons.pct   : null;
  const consistencyStdMs = cons ? cons.stdMs : null;
  const consistencyLevelName = cons ? cons.level : null;
  // El campo conserva el nombre histórico `meanMs` (contrato del JSON del
  // endpoint); con la métrica de banda, el "tiempo típico" es la MEDIANA.
  const consistencyMeanMs = cons ? cons.medMs : null;

  return {
    totalLaps:   racing.length,
    cleanLaps:   clean.length,
    exitCount:   exits.filter(l => !l.is_pit_stop).length,
    pitStopCount: exits.filter(l => l.is_pit_stop).length,
    bestMs,
    avgAll, avgClean,
    deltaAll, deltaClean,
    lastLapMs,
    lostMs, lostLapsEquiv,
    consistency,
    consistencyStdMs,
    consistencyLevel: consistencyLevelName,
    consistencyMeanMs,
    sectors,
  };
}

class LiveStatsController {

  // GET /race-stats — landing de la vista EN VIVO. Muestra las carreras ACTIVAS
  // (status='active') para que el piloto/equipo elija cuál seguir. Normalmente
  // habrá una sola: en ese caso se entra directo. Si hay varias (p.ej. activas
  // en paralelo) se muestra el selector para no adivinar la equivocada. La
  // vista de carreras FINALIZADAS se implementará aparte.
  static index(req, res) {
    const lang = req.session?.lang || 'es';
    const activeRaces = Race.findAll().filter(r => r.status === 'active');

    // Carreras con la POLE en curso: la carrera en sí aún no está "active"
    // (eso arranca con la primera manga, después de la pole), pero un
    // invitado también quiere poder seguirla en directo.
    const poleRaces = Race.findAll()
      .filter(r => r.has_pole && r.status !== 'active' && r.status !== 'finished')
      .filter(r => {
        const s = PoleSession.findByRace(r.id);
        return s && s.status === 'in_progress';
      });

    if (activeRaces.length === 1 && poleRaces.length === 0) return res.redirect(`/races/${activeRaces[0].id}/live-stats`);
    if (poleRaces.length === 1 && activeRaces.length === 0) return res.redirect(`/races/${poleRaces[0].id}/pole/timing`);

    res.render('live-stats/index', {
      t: req.t, lang, races: activeRaces, poleRaces,
      noLive: activeRaces.length === 0 && poleRaces.length === 0,
    });
  }

  // Todo lo que necesita "Comparativa por carril" (la cuadrícula por defecto Y
  // la comparación con filtros): entidades, matriz por carril, vueltas totales
  // y tramos por manga. Recorre TODA la carrera (no solo la manga activa) —
  // es caro en una 24h, así que NO va en el JSON de refresco por vuelta; el
  // cliente solo lo vuelve a pedir cuando termina una manga (ver lanes()).
  static _buildLaneGridData(race) {
    // Lista de entidades disponibles (de TODA la carrera, para que el piloto
    // se encuentre aunque ahora esté descansando en esta manga). La categoría
    // sale del catálogo de equipos del club (`teams_catalog`), que no está
    // enlazado por id — se empareja por NOMBRE, igual que en /races/:id/lemans.
    const entityRows = db.prepare(`
      SELECT DISTINCT
        COALESCE(t.id, d.id)   AS entity_id,
        COALESCE(t.name, d.name) AS entity_name,
        CASE WHEN t.id IS NOT NULL THEN 'team' ELSE 'driver' END AS entity_type,
        CASE WHEN t.id IS NOT NULL
             THEN COALESCE(t.categoria, tc.categoria)
             ELSE d.categoria END AS categoria
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      JOIN tandas tn ON tn.id = m.tanda_id
      LEFT JOIN teams   t ON t.id = ml.team_id
      LEFT JOIN drivers d ON d.id = ml.driver_id
      LEFT JOIN teams_catalog tc ON tc.name = t.name
      WHERE tn.race_id = ? AND ml.is_rest = 0
      ORDER BY entity_name COLLATE NOCASE ASC
    `).all(race.id);

    // ── Matriz por carril ────────────────────────────────────────────────
    // Stats de cada entidad EN cada carril a lo largo de TODA la carrera, para
    // la comparativa por carril. clave (`tipo_id`) → carril → { stats }.
    // best = excluye salidas/warmup/1ª vuelta (igual que raceBestByLane).
    // avgAll = media sucia (con salidas, sin warmup); avgClean = sin salidas.
    // exits/pits: mismo criterio que raceWide en el JSON (is_pit_stop aparte
    // de is_exit, no es un subconjunto).
    const laneStatRows = db.prepare(`
      SELECT
        CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END AS key,
        l.lane,
        COUNT(*) AS laps,
        MIN(CASE WHEN l.is_exit=0 AND l.is_warmup=0 AND l.lap_number>1 THEN l.lap_time_ms END) AS bestMs,
        AVG(CASE WHEN l.is_warmup=0 THEN l.lap_time_ms END)                    AS avgAllMs,
        AVG(CASE WHEN l.is_warmup=0 AND l.is_exit=0 THEN l.lap_time_ms END)    AS avgCleanMs,
        SUM(CASE WHEN l.is_exit=1 AND l.is_pit_stop=0 THEN 1 ELSE 0 END)       AS exits,
        SUM(CASE WHEN l.is_pit_stop=1 THEN 1 ELSE 0 END)                      AS pits
      FROM laps l
      WHERE l.race_id = ? AND l.is_ghost = 0 AND (l.team_id IS NOT NULL OR l.driver_id IS NOT NULL)
      GROUP BY key, l.lane
    `).all(race.id);
    const laneMatrix = {};
    const laneSet = new Set();
    laneStatRows.forEach(r => {
      if (r.lane == null || r.lane <= 0) return;
      laneSet.add(r.lane);
      (laneMatrix[r.key] = laneMatrix[r.key] || {})[r.lane] = {
        laps: r.laps, bestMs: r.bestMs, avgAllMs: r.avgAllMs, avgCleanMs: r.avgCleanMs,
        exits: r.exits || 0, pits: r.pits || 0,
      };
    });
    const lanesList = [...laneSet].sort((a, b) => a - b);

    // Vueltas totales de cada entidad en TODA la carrera (todos los carriles).
    const totalLapsRows = db.prepare(`
      SELECT CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END AS key,
             COUNT(*) AS total_laps
      FROM laps l
      WHERE l.race_id = ? AND l.is_ghost = 0 AND l.lap_number > 0
        AND (l.team_id IS NOT NULL OR l.driver_id IS NOT NULL)
      GROUP BY key
    `).all(race.id);
    const totalLapsByKey = {};
    totalLapsRows.forEach(r => { totalLapsByKey[r.key] = r.total_laps; });

    // ── Tramos (runs) por entidad×carril ────────────────────────────────
    // Un bloque por MANGA, siempre — aunque el carril se repita en mangas
    // consecutivas (`lane_repeat`), cada manga se pinta separada con sus
    // propios datos (M1 no se mezcla con M2). No hay fusión: es la fila
    // per-manga tal cual sale de la query.
    const perMangaRows = db.prepare(`
      SELECT
        CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END AS key,
        l.lane, m.number AS manga_number,
        COUNT(*) AS laps,
        MIN(CASE WHEN l.is_exit=0 AND l.is_warmup=0 AND l.lap_number>1 THEN l.lap_time_ms END) AS bestMs,
        SUM(CASE WHEN l.is_warmup=0 THEN l.lap_time_ms ELSE 0 END)                  AS sumAll,
        SUM(CASE WHEN l.is_warmup=0 THEN 1 ELSE 0 END)                             AS cntAll,
        SUM(CASE WHEN l.is_warmup=0 AND l.is_exit=0 THEN l.lap_time_ms ELSE 0 END) AS sumClean,
        SUM(CASE WHEN l.is_warmup=0 AND l.is_exit=0 THEN 1 ELSE 0 END)             AS cntClean,
        SUM(CASE WHEN l.is_exit=1 AND l.is_pit_stop=0 THEN 1 ELSE 0 END)           AS exits,
        SUM(CASE WHEN l.is_pit_stop=1 THEN 1 ELSE 0 END)                          AS pits
      FROM laps l
      JOIN mangas m ON m.id = l.manga_id
      WHERE l.race_id = ? AND l.is_ghost = 0 AND (l.team_id IS NOT NULL OR l.driver_id IS NOT NULL)
      GROUP BY key, l.lane, m.number
      ORDER BY m.number ASC
    `).all(race.id);
    const laneDriverRows = db.prepare(`
      SELECT DISTINCT 'team_'||l.team_id AS key, l.lane, m.number AS manga_number, d.name AS driver_name
      FROM laps l
      JOIN drivers d ON d.id = l.driver_id
      JOIN mangas m ON m.id = l.manga_id
      WHERE l.race_id = ? AND l.is_ghost = 0 AND l.team_id IS NOT NULL
    `).all(race.id);
    const driversByKeyLaneManga = {}; // key → lane → manga_number → [driver_name, …]
    laneDriverRows.forEach(r => {
      if (r.lane == null || r.lane <= 0) return;
      const byLane  = (driversByKeyLaneManga[r.key] = driversByKeyLaneManga[r.key] || {});
      const byManga = (byLane[r.lane] = byLane[r.lane] || {});
      (byManga[r.manga_number] = byManga[r.manga_number] || []).push(r.driver_name);
    });

    const laneRuns = {}; // key → lane → [ { mangas:[n], drivers:[…], laps, bestMs, avgAllMs, avgCleanMs, exits, pits }, … ]
    perMangaRows.forEach(r => {
      if (r.lane == null || r.lane <= 0) return;
      const byLane = (laneRuns[r.key] = laneRuns[r.key] || {});
      const runs   = (byLane[r.lane] = byLane[r.lane] || []);
      runs.push({
        mangas: [r.manga_number],
        drivers: [...(((driversByKeyLaneManga[r.key] || {})[r.lane] || {})[r.manga_number] || [])],
        laps: r.laps, bestMs: r.bestMs,
        avgAllMs:   r.cntAll   > 0 ? r.sumAll   / r.cntAll   : null,
        avgCleanMs: r.cntClean > 0 ? r.sumClean / r.cntClean : null,
        exits: r.exits || 0, pits: r.pits || 0,
      });
    });

    return { entityRows, laneMatrix, lanesList, totalLapsByKey, laneRuns };
  }

  // GET /races/:id/live-stats?mangaId=N&entity=team_5
  static show(req, res) {
    const lang = req.session?.lang || 'es';
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.race_not_found') });

    const tandas = Tanda.findByRace(race.id);
    const allMangas = tandas.flatMap(t => Manga.findByTanda(t.id).map(m => ({
      id: m.id, number: m.number, status: m.status,
      tandaId: t.id, tandaNumber: t.number,
    })));

    // Manga seleccionada: query param > activa > última con vueltas > primera
    let selectedMangaId = parseInt(req.query.mangaId, 10);
    if (!selectedMangaId) {
      const active = allMangas.find(m => m.status === 'active');
      selectedMangaId = active?.id || allMangas.find(m => m.status === 'finished')?.id
                        || allMangas[0]?.id || null;
    }

    const laneGrid = LiveStatsController._buildLaneGridData(race);

    res.render('live-stats/show', {
      t: req.t, lang, race, tandas, allMangas,
      selectedMangaId,
      isActive: TimingService.activeMangaId === selectedMangaId,
      laneColors: LaneColors.forRace(race),
      ...laneGrid,
    });
  }

  // GET /races/:id/live-stats/lanes.json
  // Mismos datos que `show` usa para "Comparativa por carril", pero servidos
  // aparte para que el cliente los pueda refrescar SIN recargar la página —
  // solo al terminar una manga (ver comentario en _buildLaneGridData: es una
  // consulta cara sobre TODA la carrera, no apta para cada vuelta).
  static lanes(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).json({ error: 'race_not_found' });
    res.json(LiveStatsController._buildLaneGridData(race));
  }

  // GET /races/:id/live-stats/gap.json
  static gap(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).json({ error: 'race_not_found' });
    const finished = db.prepare(`SELECT id FROM mangas WHERE race_id = ? AND status = 'finished' ORDER BY id`)
      .all(race.id).map(r => r.id);
    const sig = finished.join(',') + '|' + Lap.mutationsInvolving(finished);
    const c = _gapCache.get(race.id);
    if (c && c.sig === sig) return res.json(c.payload);
    const payload = RaceChartData.gapByManga(race.id, { onlyFinished: true });
    _gapCache.set(race.id, { sig, payload });
    res.json(payload);
  }

  // GET /races/:id/live-stats/lane-scatter.json
  static laneScatter(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).json({ error: 'race_not_found' });
    const active = TimingService.activeMangaId;
    const live = !!active && Manga.findById(active)?.race_id === race.id;
    const sig = live ? 'live:' + active : 'mut:' + Lap.mutationCount;
    const c = _scatterCache.get(race.id);
    if (c && c.sig === sig && (!live || Date.now() - c.ts < SCATTER_LIVE_TTL_MS)) return res.json(c.payload);
    const payload = RaceChartData.laneScatter(race.id);
    _scatterCache.set(race.id, { sig, ts: Date.now(), payload });
    res.json(payload);
  }

  // GET /races/:id/live-stats.json?mangaId=N&entity=team_5
  // Devuelve los datos calculados — usado tanto en la render inicial como
  // en los refrescos del socket.
  static json(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).json({ error: 'race_not_found' });

    const mangaId = parseInt(req.query.mangaId, 10);
    if (!mangaId) return res.status(400).json({ error: 'mangaId_required' });

    const manga = Manga.findById(mangaId);
    if (!manga || manga.race_id !== race.id) return res.status(404).json({ error: 'manga_not_found' });

    // Duración de la sesión: in-memory si está activa, valor de race si no.
    const isActive = TimingService.activeMangaId === manga.id;

    const cacheKey = `${race.id}:${manga.id}`;
    const cached   = _jsonCache.get(cacheKey);
    // cached.isActive tiene que coincidir con el isActive de AHORA: si no,
    // la caché es de antes/después de un GO (p.ej. finished→pending→active
    // al re-lanzar una manga) y el TTL de 1 s la daría por buena aunque el
    // payload todavía diga "finished" — justo el salto que importa enseñar.
    if (cached && cached.isActive === isActive && (isActive
          ? (Date.now() - cached.ts) < jsonTtlFor(manga.number)
          : cached.mut === Lap.mutationCount && cached.tireMut === TireChange.mutationCount)) {
      return res.json(cached.payload);
    }

    const session  = isActive ? TimingService.session : null;
    const mangaDurationMs = session?.durationMs
                          ?? (race.manga_duration_minutes * 60 * 1000);

    // ── Cambios de neumático (solo resistencia con control activado) ───────
    // Se cruza por NOMBRE de equipo, igual que el indicador 🛞 del directo
    // (refreshTireIndicators en live.js): "Manga actual" usa el conteo de
    // ESTA manga, "Proyectada" el TOTAL de carrera (ver raceWideOf más abajo).
    const hasTireControl = race.type === 'championship' && (race.tire_pairs_per_team || 0) > 0;
    const tireByNameManga = {};   // `${name}::${mangaNumber}` -> count
    const tireByNameTotal = {};   // name -> count total
    if (hasTireControl) {
      db.prepare(`
        SELECT t.name AS team_name, tc.manga_number, COUNT(*) AS n
        FROM tire_changes tc
        JOIN teams t ON t.id = tc.team_id
        WHERE tc.race_id = ?
        GROUP BY t.name, tc.manga_number
      `).all(race.id).forEach(r => {
        tireByNameTotal[r.team_name] = (tireByNameTotal[r.team_name] || 0) + r.n;
        if (r.manga_number != null) tireByNameManga[`${r.team_name}::${r.manga_number}`] = r.n;
      });
    }

    // Cargar todas las vueltas de la manga con flags.
    const laps = db.prepare(`
      SELECT l.team_id, l.driver_id, l.lane, l.lap_number,
             l.lap_time_ms, l.elapsed_ms, l.is_exit, l.is_pit_stop, l.is_ghost, l.is_warmup,
             COALESCE(t.name, d.name) AS entity_name,
             CASE WHEN t.id IS NOT NULL THEN 'team' ELSE 'driver' END AS entity_type
      FROM laps l
      LEFT JOIN teams   t ON t.id = l.team_id
      LEFT JOIN drivers d ON d.id = l.driver_id
      WHERE l.manga_id = ? AND l.is_ghost = 0
      ORDER BY l.elapsed_ms ASC
    `).all(manga.id);

    // Agrupar por entidad
    const byEntity = new Map();
    for (const l of laps) {
      const key = `${l.entity_type}_${l[l.entity_type + '_id']}`;
      if (!byEntity.has(key)) {
        byEntity.set(key, {
          key,
          entityType: l.entity_type,
          entityName: l.entity_name,
          lane: l.lane,
          laps: [],
        });
      }
      byEntity.get(key).laps.push(l);
    }

    // Calcular stats por entidad
    const entities = [...byEntity.values()].map(e => ({
      key:        e.key,
      entityName: e.entityName,
      lane:       e.lane,
      ...buildEntityStats({ laps: e.laps, mangaDurationMs, minLapMs: race.min_lap_ms || 0 }),
      // Serie vuelta a vuelta (de la manga) para la gráfica de la comparativa.
      // n = nº de vuelta, t = tiempo (ms), x = salida/pit (1) para marcarla.
      lapSeries:  e.laps.map(l => ({ n: l.lap_number, t: l.lap_time_ms, x: l.is_exit ? 1 : 0 })),
    }));

    // Quien DESCANSA esta manga no tiene vueltas → no sale en `laps`, así que
    // sin esto desaparecía sin más de "Manga actual" en vez de indicar que le
    // toca descanso. Se añade con stats a 0 y isResting=true.
    const restRows = db.prepare(`
      SELECT ml.team_id, ml.driver_id, COALESCE(t.name, d.name) AS entity_name,
             CASE WHEN ml.team_id IS NOT NULL THEN 'team' ELSE 'driver' END AS entity_type
      FROM manga_lanes ml
      LEFT JOIN teams   t ON t.id = ml.team_id
      LEFT JOIN drivers d ON d.id = ml.driver_id
      WHERE ml.manga_id = ? AND ml.is_rest = 1 AND (ml.team_id IS NOT NULL OR ml.driver_id IS NOT NULL)
    `).all(manga.id);
    restRows.forEach(r => {
      const key = `${r.entity_type}_${r.entity_type === 'team' ? r.team_id : r.driver_id}`;
      if (byEntity.has(key)) return;   // ya tiene vueltas (no debería pasar si descansa)
      entities.push({
        key, entityName: r.entity_name, lane: null,
        ...buildEntityStats({ laps: [], mangaDurationMs, minLapMs: race.min_lap_ms || 0 }),
        lapSeries: [],
        isResting: true,
      });
    });

    // Cambios de neumático de ESTA manga (0 si la carrera no lleva control).
    entities.forEach(e => {
      e.tireChangesManga = hasTireControl ? (tireByNameManga[`${e.entityName}::${manga.number}`] || 0) : 0;
    });

    // Piloto que lleva AHORA el carril (solo carreras por equipos, donde el
    // conductor puede rotar dentro de la misma manga sin cambiar de carril).
    // Mismo origen que el directo (SessionController.live): el último turno
    // (driver_shift) registrado para cada carril en esta manga.
    if (race.format === 'team') {
      const driverByLane = {};
      DriverShift.currentByManga(manga.id).forEach(s => { driverByLane[s.lane] = s.driver_name; });
      entities.forEach(e => { e.driverName = e.lane != null ? (driverByLane[e.lane] || null) : null; });
    }

    // Clasificación por total laps (desc), luego best (asc). Quien descansa
    // (0 vueltas, sin mejor) cae naturalmente al final por este mismo orden.
    entities.sort((a, b) => b.totalLaps - a.totalLaps
                         || (a.bestMs ?? Infinity) - (b.bestMs ?? Infinity));
    entities.forEach((e, i) => { e.position = i + 1; });

    // Tiempo transcurrido y restante
    const elapsedMs = session ? TimingService.now() - session.startTime : null;
    const remainingMs = isActive && elapsedMs != null
      ? Math.max(0, mangaDurationMs - elapsedMs) : null;

    // ── Datos race-wide (pace / consistencia / progreso de TODA la carrera) ──
    // Es la parte CARA de esta vista: tres escaneos de todas las vueltas de la
    // carrera (~250 ms sobre 150.000) más la consistencia robusta en JS. Ahora
    // lo calcula el worker de stats (`src/engine/raceWideStats.js`) y el hilo
    // principal solo sirve el último resultado y pide un refresco en segundo
    // plano. Si el worker no está, se calcula aquí mismo (comportamiento previo).
    const rw = LiveStatsController._raceWideBundle(race, manga.number, isActive);
    const raceByKey          = rw.raceByKey;
    const raceConsByKey      = rw.raceConsByKey;
    const raceExitTimesByKey = rw.raceExitTimesByKey;

    // Mangas restantes en la carrera (pending) y duración media (para proyectar futuro).
    const remainingMangas = db.prepare(`
      SELECT COUNT(*) AS n FROM mangas m
      JOIN tandas t ON t.id = m.tanda_id
      WHERE t.race_id = ? AND m.status = 'pending'
    `).get(race.id).n;
    // Stats race-wide de UNA key (team_X / driver_Y) — se usa tanto para
    // enriquecer `entities` (solo quienes corren ESTA manga) como para
    // `raceWideByKey`, que cubre a TODOS los participantes de la carrera
    // (incluidos los que descansan en la manga que se está viendo), para la
    // tabla de Clasificación Proyectada.
    function raceWideOf(key, nameHint) {
      const rw = raceByKey.get(key) || {};
      const name = rw.entity_name || nameHint || null;
      const racePaceAllMs   = rw.pace_all_ms   ? Math.round(rw.pace_all_ms)   : null;
      const racePaceCleanMs = rw.pace_clean_ms ? Math.round(rw.pace_clean_ms) : null;
      // Perdido TOTAL de carrera: mismo criterio que el de manga (Σ sobre las
      // salidas/pits del exceso frente a la media limpia), pero con la media
      // race-wide como referencia y sobre TODAS las salidas de la carrera.
      const ref = racePaceCleanMs ?? racePaceAllMs ?? 0;
      const exitTimes = raceExitTimesByKey.get(key) || [];
      let raceLostMs = 0;
      for (const t of exitTimes) { const over = t - ref; if (over > 0) raceLostMs += over; }
      return {
        raceTotalLaps: rw.total_laps || 0,
        racePaceAllMs, racePaceCleanMs,
        raceBestMs: rw.best_ms != null ? rw.best_ms : null,
        raceExits: rw.exits || 0,
        racePits:  rw.pits  || 0,
        raceLostMs,
        raceLostLapsEquiv: ref > 0 ? +(raceLostMs / ref).toFixed(2) : 0,
        mangasRaced: rw.mangas_raced || 0,
        raceTireChanges: hasTireControl && name ? (tireByNameTotal[name] || 0) : 0,
      };
    }
    const raceWideByKey = {};
    for (const key of raceByKey.keys()) raceWideByKey[key] = raceWideOf(key);

    // Enriquecer cada entity con su total race-wide
    entities.forEach(e => {
      Object.assign(e, raceWideOf(e.key, e.entityName));
      const rc = raceConsByKey.get(e.key) || null;
      e.raceConsistency      = rc ? rc.pct    : null;
      e.raceConsistencyStdMs = rc ? rc.stdMs  : null;
      e.raceConsistencyLevel = rc ? rc.level  : null;
      // Nombre histórico del campo; con la banda, el "tiempo típico" es la mediana.
      e.raceConsistencyMeanMs = rc ? rc.medMs : null;
    });

    // Progreso de carrera (vueltas acumuladas + media limpia manga a manga, para
    // la gráfica "Gap de vueltas" de la pestaña Proyectada) — viene en el mismo
    // paquete race-wide del worker.
    const raceProgress = rw.raceProgress;

    // Clasificación PROYECTADA de TODA la carrera: la MISMA proyección ÚNICA que
    // el directo, Le Mans y el panel (TimingService.buildRaceProjection, desde
    // BD). Funciona haya o no sesión viva, así el espectador ve siempre la
    // clasificación estimada al final, no solo la manga.
    // Cacheada (TTL corto, del motor): esta vista se repide en CADA cruce, y sin
    // caché la proyección costaba 68 ms sobre las 160.000 vueltas de una 24 h en
    // cada una de esas peticiones. Es la misma caché que usan el directo y Lap.
    let projection = null;
    try {
      projection = TimingService._cachedProjection(race.id);
    } catch (e) { /* sin proyección si falla la consulta */ }

    // Quién descansa AHORA MISMO (en la manga realmente activa, no la que se
    // esté mirando en el desplegable) — la Clasificación Proyectada es de toda
    // la carrera y no depende de la manga seleccionada, así que el descanso
    // que marca también tiene que ser el de la manga en curso de verdad.
    let restingKeysActive = [];
    if (TimingService.activeMangaId != null) {
      restingKeysActive = db.prepare(`
        SELECT CASE WHEN ml.team_id IS NOT NULL THEN 'team_' || ml.team_id ELSE 'driver_' || ml.driver_id END AS key
        FROM manga_lanes ml
        WHERE ml.manga_id = ? AND ml.is_rest = 1 AND (ml.team_id IS NOT NULL OR ml.driver_id IS NOT NULL)
      `).all(TimingService.activeMangaId).map(r => r.key);
    }

    // La comparativa en vivo (tú vs 1-2 rivales) se calcula en CLIENTE a partir
    // de `entities` (cada una trae lane, position, totalLaps, best/avg, última).
    const payload = {
      raceId: race.id,
      mangaId: manga.id,
      mangaNumber: manga.number,
      mangaStatus: manga.status,
      mangaDurationMs,
      elapsedMs,
      remainingMs,
      remainingMangas,
      isActive,
      entities,
      projection,
      raceProgress,
      raceWideByKey,
      restingKeysActive,
    };

    _jsonCache.set(cacheKey, { ts: Date.now(), mut: Lap.mutationCount, tireMut: TireChange.mutationCount, isActive, payload });
    while (_jsonCache.size > JSON_MAX_KEYS) _jsonCache.delete(_jsonCache.keys().next().value);

    res.json(payload);
  }

  /** Tira la caché de la respuesta. Para los tests; en producción caduca sola. */
  static _resetCache() { _jsonCache.clear(); _rwCache.clear(); _rwInFlight.clear(); }

  /**
   * Paquete race-wide (raceByKey / consistencia / raceProgress). Devuelve la
   * última copia buena y, si procede, pide al worker una nueva en segundo plano.
   * Solo calcula en el hilo si no hay worker o es la primera vez (caché vacía).
   */
  static _raceWideBundle(race, mangaNumber, isActive) {
    const now = Date.now();
    const c   = _rwCache.get(race.id);
    const fresh = c && (isActive
      ? (now - c.ts) < jsonTtlFor(mangaNumber)
      : c.mut === Lap.mutationCount);

    if (fresh) return c.bundle;

    if (StatsWorkerClient.available) {
      LiveStatsController._kickRaceWideRefresh(race);
      if (c) return c.bundle;   // rancio mientras llega la nueva (estimación, no cambia lo que se ve)
    }

    // Sin worker, o primera vez: se calcula aquí (comportamiento previo a v1.34).
    const bundle = raceWideStats.build(race.id, { db, minLapMs: race.min_lap_ms || 0 });
    _rwCache.set(race.id, { ts: now, mut: Lap.mutationCount, bundle });
    while (_rwCache.size > JSON_MAX_KEYS) _rwCache.delete(_rwCache.keys().next().value);
    return bundle;
  }

  /**
   * Pre-calienta `_rwCache` desde el worker (lo llama TimingService al arrancar
   * una manga y en cada `invalidateStandingsCaches`, para que el primer cruce no
   * pague el escaneo race-wide en frío en el event loop).
   */
  static _prewarmRaceWide(raceId, minLapMs) {
    LiveStatsController._kickRaceWideRefresh({ id: raceId, min_lap_ms: minLapMs || 0 });
  }

  /** Pide al worker el paquete race-wide y lo guarda al llegar. Deduplica y no bloquea. */
  static _kickRaceWideRefresh(race) {
    if (!StatsWorkerClient.available || _rwInFlight.has(race.id)) return;
    const c = _rwCache.get(race.id);
    if (c && (Date.now() - c.ts) < RW_MIN_REFRESH_MS) return;
    _rwInFlight.add(race.id);
    StatsWorkerClient.requestRaceWide(race.id, { db, minLapMs: race.min_lap_ms || 0 })
      .then(bundle => {
        if (bundle && bundle.raceByKey) {
          _rwCache.set(race.id, { ts: Date.now(), mut: Lap.mutationCount, bundle });
          while (_rwCache.size > JSON_MAX_KEYS) _rwCache.delete(_rwCache.keys().next().value);
        }
      })
      .catch(() => {})
      .finally(() => _rwInFlight.delete(race.id));
  }
}

module.exports = LiveStatsController;
