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
const { translator } = require('../middleware/i18n');
const Race           = require('../models/Race');
const Manga          = require('../models/Manga');
const Tanda          = require('../models/Tanda');
const Lap            = require('../models/Lap');
const { compareLastManga } = require('../utils/tieBreak');
const Team           = require('../models/Team');
const Driver         = require('../models/Driver');
const DriverShift    = require('../models/DriverShift');
const SocketService  = require('../services/SocketService');
const SerialService  = require('../services/SerialService');
const TimingService  = require('../services/TimingService');
const GoOwnerService = require('../services/GoOwnerService');
const RaceEventLog   = require('../services/RaceEventLog');
const ExportGuard    = require('../services/ExportGuard');
const { stintConsistency } = require('../lib/consistency');
const { buildRaceHighlights } = require('../lib/raceHighlights');
const { localeFor } = require('../utils/locale');

const LaneColors = require('../services/LaneColors');
const RaceChartData = require('../services/RaceChartData');
const { buildGapByManga } = require('../lib/gapByManga');
const { addClubBand } = require('../utils/excelClubBand');

// Podio y mejor vuelta de cada carrera finalizada para /results. La página es
// pública y se abre también con una carrera en marcha: recalcular todas cuesta
// ~340 ms con las 24 h guardadas, así que se cachea por carrera y solo se rehace
// si alguna escritura toca sus mangas (corrección de una carrera ya cerrada).
const _summaryCache = new Map();   // raceId → { token, value }
function resultsSummary(race, mangaIds) {
  const token = Lap.mutationsInvolving(mangaIds) + '|' + (race.finished_at || '');
  const c = _summaryCache.get(race.id);
  if (c && c.token === token) return c.value;
  const rows = Lap.aggregateByRace(race.id);
  let best = null;
  for (const r of rows) {
    if (r.best_lap_ms != null && (!best || r.best_lap_ms < best.ms)) best = { ms: r.best_lap_ms, name: r.entity_name };
  }
  const value = {
    participants: rows.length,
    podium: rows.slice(0, 3).map(r => ({ name: r.entity_name, laps: r.total_laps, color: r.color || null })),
    bestLap: best,
  };
  _summaryCache.set(race.id, { token, value });
  return value;
}

class SessionController {

  // Devuelve la duración EFECTIVA de una manga en ms:
  //   - Si TimingService está gestionando esta manga ahora mismo, usa su
  //     `session.durationMs` (refleja la trama race_go del DS-300).
  //   - En su defecto, usa `race.manga_duration_minutes` de BD. Este valor
  //     es habitualmente el placeholder 99 que pone el wizard porque la
  //     duración real la marca el DS-300 al pulsar GO, así que la proyección
  //     basada en este fallback será inflada si no se ha corregido.
  //
  // Pendiente: idealmente cada manga debería persistir su duración real en
  // BD cuando arranca, para que las vistas históricas/post-carrera también
  // calculen bien la proyección. De momento solo el live (mientras está
  // activo) usa la duración real.
  static _getEffectiveMangaDurationMs(race, manga) {
    if (TimingService.activeMangaId === manga.id && TimingService.session?.durationMs > 0) {
      return TimingService.session.durationMs;
    }
    // Duración real persistida del DS (GO) — correcta también en mangas
    // terminadas o tras recargar, a diferencia del placeholder de la BD.
    if (manga.actual_duration_ms > 0) return manga.actual_duration_ms;
    return (race.manga_duration_minutes || 0) * 60000;
  }

  // POST /races/:id/mangas/:mangaId/start
  static start(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);

    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    if (manga.race_id !== race.id) return res.status(400).render('error', { t: req.t, code: 400, message: req.t('errors.bad_request') });

    if (manga.status !== 'pending') return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);

    if (TimingService.isRunning) {
      return res.status(409).render('error', {
        t: req.t, code: 409,
        message: `Another manga is already running (ID ${TimingService.activeMangaId})`
      });
    }

    const wantsJson = req.xhr || (req.get('accept') || '').includes('application/json');

    // Una sola sesión en pista: con la pole o un entreno de competición corriendo
    // la manga espera. Si la pole solo espera el GO, el operador ha pedido la
    // manga y la pole se aparta.
    const busy = GoOwnerService.blockerFor('race');
    if (busy) {
      const message = GoOwnerService.blockerMessage(req.t, busy);
      if (wantsJson) return res.status(409).json({ ok: false, error: `${busy}_running`, message });
      return res.status(409).render('error', { t: req.t, code: 409, message });
    }
    const Pole = require('../services/PoleTimingService');
    if (Pole.isStandby) Pole.release();
    // Un warm-up solo armado (o ya terminado) se descarta: la manga de verdad pide el GO.
    const Warmup = require('../services/WarmupService');
    if (!Warmup.isRunning && !Warmup.isPaused) Warmup.discard();   // armado o terminado: se descarta sin rastro

    const lanes   = Manga.getLanes(manga.id);
    const tanda   = Tanda.findById(manga.tanda_id);
    const teams   = Team.findByTanda(manga.tanda_id);
    const drivers = Driver.findByTanda(manga.tanda_id);

    // En simulación/BART SlotTime inicia la carrera, así que el usuario puede
    // fijar la duración al dar GO (en DS-300 la manda la caja). Si llega, se usa
    // para esta manga y se recuerda en la carrera para el próximo GO.
    const durMin = parseInt(req.body.duration_minutes, 10);
    let durationMs = null;
    if (Number.isFinite(durMin) && durMin > 0) {
      durationMs = durMin * 60000;
      race.manga_duration_minutes = durMin;
      try { require('../config/database').prepare('UPDATE races SET manga_duration_minutes=? WHERE id=?').run(durMin, race.id); } catch {}
    }

    // TicTac: el GO es una orden a la caja (con el tiempo de la manga). Ella hace su
    // semáforo y abre la corriente, y su verde arranca la manga por el mismo camino
    // que el GO de un DS (app.js, race_started → _pendingSetup).
    if (SerialService.remoteGo) {
      TimingService.clearTandaBoundary();
      TimingService.setPendingManga(manga, race, lanes, teams, drivers);
      GoOwnerService.claimRace(race.id, `GO de la manga ${manga.number}`);
      GoOwnerService.armRemoteGo('race', race.id);
      Tanda.updateStatus(tanda.id, 'active');
      SerialService.sendGo(durationMs || (race.manga_duration_minutes || 0) * 60000);
      if (wantsJson) return res.json({ ok: true, semaphore: true });
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
    }

    const softwareGo = SerialService.softwareGo;

    const doStart = () => {
      // Una sesión arrancada durante el semáforo se queda la caja.
      const late = GoOwnerService.blockerFor('race');
      if (late) { console.log(`[Session] GO de la manga ${manga.id} descartado: ${late} en pista`); return; }
      TimingService.startManga(manga, race, lanes, teams, drivers, durationMs);
      // BART/sim: un único GO arranca TODOS los circuitos (no hay caja DS por
      // circuito). En DS-300 cada caja manda su GO.
      if (softwareGo) TimingService.startAllCircuits(durationMs);
      Tanda.updateStatus(tanda.id, 'active');
    };

    // BART/sim: el GO lo da SlotTime, así que lanzamos el semáforo F1 (3s) y
    // arrancamos al ponerse verde — mismo flujo que la trama GO del DS-300.
    // El botón es AJAX para que la animación no se pierda en una recarga.
    const SEMAPHORE_MS = 3000;
    if (softwareGo && req.body.semaphore !== '0') {
      SocketService.emit('race:semaphore');
      setTimeout(doStart, SEMAPHORE_MS);
      if (wantsJson) {
        return res.json({ ok: true, semaphore: true });
      }
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
    }

    doStart();
    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // POST /races/:id/mangas/:mangaId/pause  — pausa manual (simulación/BART)
  static async pause(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    // TicTac: la pausa la hace la caja (corta la corriente) y su trama de pausa
    // pausa la manga.
    if (TimingService.activeMangaId === manga.id) {
      if (SerialService.remoteGo) {
        SerialService.sendPause();
        await SessionController._waitFor(() => TimingService.isPaused);
      } else {
        TimingService.pauseManga();
      }
    }
    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // POST /races/:id/mangas/:mangaId/yellow — bandera amarilla (Arduino, Phidget):
  // pausa de PitWall con la luz amarilla; se quita con «reanudar».
  static async yellow(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    if (TimingService.activeMangaId === manga.id && SerialService.amarillaDisponible && !TimingService.isPaused) {
      SerialService.sendAmarilla();
      await SessionController._waitFor(() => TimingService.isPaused);
    }
    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // Lo que pide la caja llega con su trama un momento después: se espera antes de
  // recargar la página para que salga ya en el estado nuevo. Nunca más de lo que
  // tarda TicTacConnection en seguir por su cuenta si el aparato no contesta.
  static _waitFor(cond, maxMs = 2500) {
    return new Promise(resolve => {
      const t0 = Date.now();
      const check = () => (cond() || Date.now() - t0 >= maxMs) ? resolve() : setTimeout(check, 50);
      check();
    });
  }

  // POST /races/:id/mangas/:mangaId/resume  — reanuda manual (simulación/BART)
  static resume(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    if (TimingService.activeMangaId !== manga.id) return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);

    // TicTac: como el GO, la caja hace su semáforo y su verde reanuda la manga.
    if (SerialService.remoteGo) {
      // Recuperada tras un STOP: la caja ya cerró su carrera y no reanuda. Un GO
      // por lo que queda; su verde la reanuda (MangaBoxHandlers → resumeAfterStopGo).
      const quedan = TimingService.remainingAfterStopMs();
      // Minutos hacia arriba: la caja no puede acabar antes que PitWall (que
      // cierra justo al agotarse lo que quedaba y la para).
      if (quedan != null) SerialService.sendGo(Math.ceil(quedan / 60000) * 60000);
      else SerialService.sendResume();
      if (req.xhr || (req.get('accept') || '').includes('application/json')) return res.json({ ok: true, semaphore: true });
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
    }

    // Igual que el GO: en BART/sim mostramos el semáforo de reanudación (3s) y
    // reanudamos al ponerse verde — mismo flujo que la trama de resume del DS-300.
    const softwareGo = SerialService.softwareGo;
    const SEMAPHORE_MS = 3000;
    if (softwareGo && req.body.semaphore !== '0') {
      SocketService.emit('race:semaphore');
      setTimeout(() => TimingService.resumeManga(), SEMAPHORE_MS);
      if (req.xhr || (req.get('accept') || '').includes('application/json')) {
        return res.json({ ok: true, semaphore: true });
      }
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
    }

    TimingService.resumeManga();
    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // POST /races/:id/mangas/:mangaId/stop
  // Manual stop: cancels the manga, wipes laps, resets to pending for restart.
  static stop(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    // Con sesión viva o con la manga colgada tras un reinicio del servidor, el
    // resultado debe ser el MISMO stop forzado: vueltas fuera, manga a pending,
    // tiempo de esta manga descartado y pilotos conservados, ya pre-armados.
    TimingService.cancelMangaById(manga.id, race);

    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // POST /races/:id/mangas/:mangaId/repeat
  // Resets a finished manga to pending so it can be run again.
  static repeat(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    if (manga.status !== 'finished') return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);

    // Can't repeat while another manga is running
    if (TimingService.isRunning) {
      req.session.flash = {
        type: 'error',
        text: req.t('session.no_se_puede_repetir_hay_otra_manga_en_marcha'),
      };
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
    }

    // Las vueltas se guardan aparte (se pueden devolver) y la manga vuelve a pending.
    require('../services/LapDiscard').discardManga(manga.id, 'repeat');
    Manga.updateStatus(manga.id, 'pending');

    // If tanda was finished, reactivate it
    const tanda = Tanda.findById(manga.tanda_id);
    if (tanda?.status === 'finished') Tanda.updateStatus(tanda.id, 'active');

    // Clear the tanda boundary so the hardware GO is accepted again.
    TimingService.clearTandaBoundary();
    GoOwnerService.claimRace(race.id, `repetir la manga ${manga.number}`);

    res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
  }

  // POST /races/:id/mangas/:mangaId/restore-laps/:discardId
  // Devuelve las vueltas que quitó un STOP / repetir mientras la manga no se haya vuelto a correr.
  static restoreLaps(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });
    const LapDiscard = require('../services/LapDiscard');
    const d = LapDiscard.restorableFor(manga.id);
    try {
      if (!d || String(d.id) !== String(req.params.discardId)) throw new LapDiscard.RestoreError('not_restorable');
      const r = LapDiscard.restore(d.id);
      if (r.continued) return res.redirect(`/races/${race.id}/mangas/${manga.id}/live`);
      req.session.flash = { type: 'success', text: req.t('lapdiscard.restauradas', { n: r.count, m: manga.number }) };
      return res.redirect(`/races/${race.id}/mangas/${manga.id}/corrections`);
    } catch (err) {
      const key = err.code === 'session_running' ? 'lapdiscard.error_sesion' : 'lapdiscard.error_no_restaurable';
      req.session.flash = { type: 'error', text: req.t(key) };
      return res.redirect(`/races/${race.id}`);
    }
  }

  // GET /races/:id/mangas/:mangaId/live
  static live(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    const tanda    = Tanda.findById(manga.tanda_id);
    const lanes    = Manga.getLanes(manga.id);
    const laps     = Lap.findByManga(manga.id);
    const isActive = TimingService.activeMangaId === manga.id;
    const standings = isActive ? TimingService.getStandings() : null;
    // Proyección de carrera COMPLETA (todas las tandas/mangas), siempre —
    // no solo cuando esta manga es la activa. Es la MISMA función que usa el
    // pop-up "Clasificación General" (panel/standings), así las tarjetas de
    // una manga ya finalizada (visor histórico) muestran el mismo orden P.x
    // y Gap V que el pop-up, en vez de recalcular una proyección aproximada
    // solo con los datos de esta manga. Si la manga está activa, reutiliza la
    // ya calculada dentro de getStandings() (misma función) para no duplicar.
    const projection = isActive ? standings.projection : TimingService.buildRaceProjection(race.id);

    // Previous-manga lap totals per lane (for "race total" display)
    const prevLapsByLane = {};
    lanes.forEach(l => {
      prevLapsByLane[l.lane] = Lap.raceCountByEntity(race.id, manga.id, l.team_id, l.driver_id);
    });

    const { isLocal, reqIp } = require('../middleware/accessControl');
    const localReq = isLocal(reqIp(req));

    // Pre-register this manga so DS hardware GO button can start it
    if (manga.status === 'pending' && !TimingService.isRunning) {
      const teams   = Team.findByTanda(manga.tanda_id);
      const drivers = Driver.findByTanda(manga.tanda_id);
      // If the in-memory tanda boundary was set by a previous race/tanda
      // that has no finished mangas in this race's current tanda, clear it
      // so the hardware GO is accepted again.
      const db = require('../config/database');
      const hasFinishedInTanda = db.prepare(
        `SELECT 1 FROM mangas WHERE tanda_id = ? AND status = 'finished' LIMIT 1`
      ).get(manga.tanda_id);
      if (!hasFinishedInTanda) TimingService.clearTandaBoundary();
      TimingService.setPendingManga(manga, race, lanes, teams, drivers);
      // Abrir en el ordenador de la pista el directo de la manga que toca correr
      // es pedir el GO para la carrera. Desde la TV o un móvil solo se mira.
      if (localReq) GoOwnerService.claimRace(race.id, `directo de la manga ${manga.number}`);
    }

    const totalMangas = Manga.findByTanda(manga.tanda_id).length;
    const totalTandas = Tanda.findByRace(race.id).length;
    // Duración total de la CARRERA (todas las mangas de todas las tandas) —
    // usado por la clasificación estimada con la fórmula:
    //   projectedTotal = totalRaceMs / lapAvgMs
    const totalRaceMangas = require('../config/database').prepare(
      'SELECT COUNT(*) c FROM mangas m JOIN tandas t ON t.id = m.tanda_id WHERE t.race_id = ?'
    ).get(race.id).c;
    // Duración EFECTIVA por manga: si el TimingService está gestionando
    // esta manga ahora mismo, usar su durationMs (refleja el valor que el
    // DS-300 envió en el race_go). En su defecto, fallback al valor de BD
    // (manga_duration_minutes, normalmente el placeholder por defecto 99
    // que no es realista — ver memoria "Log duración manga engañoso").
    const effectiveMangaDurationMs = SessionController._getEffectiveMangaDurationMs(race, manga);
    const totalRaceMs = totalRaceMangas * effectiveMangaDurationMs;

    // Team-race extras: members per lane + current active drivers
    let teamMembersByLane = {};
    let activeDriversByLane = {};
    if (race.format === 'team') {
      const db = require('../config/database');
      lanes.filter(l => !l.is_rest && l.team_id).forEach(l => {
        teamMembersByLane[l.lane] = db.prepare(
          'SELECT id, name FROM drivers WHERE team_id = ? ORDER BY name ASC'
        ).all(l.team_id);
      });
      const shifts = DriverShift.currentByManga(manga.id);
      shifts.forEach(s => { activeDriversByLane[s.lane] = s.driver_name; });
    }

    // Race-wide best lap per lane (for non-active or page reload)
    const raceBestLapsArr = Lap.raceBestByLane(race.id);
    const raceBestLaps = {};
    raceBestLapsArr.forEach(r => { raceBestLaps[r.lane] = { bestLapMs: r.bestLapMs, entityName: r.entityName, categoria: r.entityCategoria || null }; });

    // Con la coma manual, al cerrar la última manga de la tanda el directo ofrece
    // el botón «Sectores» (settori finales de la tanda).
    const sectorsReady = !!tanda && Lap.manualComaEnabled()
      && Manga.findByTanda(tanda.id).every(m => m.status === 'finished');

    // Next tanda button: show whenever this tanda is finished (regardless of manga state)
    let nextTanda = null;
    if (tanda?.status === 'finished') {
      nextTanda = Tanda.findNextPending(race.id, tanda.number) || null;
    }

    // Next-manga lane assignments per current lane (for "→ Pista X" hint on cards
    // once the current manga finishes). Looks first inside the same tanda, then
    // falls back to the first manga of the next pending tanda.
    const nextLaneByLane = {};
    let nextMangaInfo = null;
    let nextPendingMangaId = null;
    {
      const sameTandaMangas = Manga.findByTanda(manga.tanda_id) || [];
      let next = sameTandaMangas.find(m => m.number > manga.number && m.status !== 'finished');
      if (!next && tanda) {
        const nt = Tanda.findNextPending(race.id, tanda.number);
        if (nt) {
          const ntMangas = Manga.findByTanda(nt.id) || [];
          next = ntMangas.find(m => m.status !== 'finished') || null;
          if (next) nextMangaInfo = { tandaNumber: nt.number, mangaNumber: next.number, sameTanda: false };
        }
      } else if (next) {
        nextMangaInfo = { tandaNumber: tanda.number, mangaNumber: next.number, sameTanda: true };
      }
      if (next && next.status === 'pending') nextPendingMangaId = next.id;
      if (next) {
        const nextLanes = Manga.getLanes(next.id) || [];
        // Number resting entities in next manga (1..N) so we can show
        // "→ Descanso n/N" on each card.
        // Los que ya acabaron la carrera no entran en la rueda de descansos (live.ejs).
        const keyOfLane = l => l.team_id ? `t${l.team_id}` : `d${l.driver_id}`;
        const racingAfterNext = Manga.entityKeysRacingAfter(next.id);
        const racingAfterCur  = Manga.entityKeysRacingAfter(manga.id);
        const nextRest = nextLanes.filter(nl => nl.is_rest && racingAfterNext.has(keyOfLane(nl)))
          .sort((a, b) => (a.team_name || a.driver_name || '').localeCompare(b.team_name || b.driver_name || ''));
        const nextRestTotal = nextRest.length;
        const nextRestPosByKey = {};
        nextRest.forEach((nl, i) => {
          const key = nl.team_id ? `t${nl.team_id}` : `d${nl.driver_id}`;
          nextRestPosByKey[key] = i + 1;
        });
        // Same alphabetical numbering for CURRENT rest entities (so cardId matches client)
        const curRest = lanes.filter(l => l.is_rest && racingAfterCur.has(keyOfLane(l)))
          .sort((a, b) => (a.team_name || a.driver_name || '').localeCompare(b.team_name || b.driver_name || ''));
        const curRestPosByKey = {};
        curRest.forEach((cl, i) => {
          const key = cl.team_id ? `t${cl.team_id}` : `d${cl.driver_id}`;
          curRestPosByKey[key] = i + 1;
        });

        lanes.forEach(l => {
          if (!l.team_id && !l.driver_id) return;
          const match = nextLanes.find(nl =>
            (l.team_id   && nl.team_id   === l.team_id) ||
            (l.driver_id && nl.driver_id === l.driver_id)
          );
          if (!match) return;
          const myKey  = l.team_id ? `t${l.team_id}` : `d${l.driver_id}`;
          if (l.is_rest && !curRestPosByKey[myKey]) return;   // ya acabó: tarjeta FINAL
          const cardId = l.is_rest ? `r${curRestPosByKey[myKey]}` : String(l.lane);
          const value  = match.is_rest
            ? { rest: true, pos: nextRestPosByKey[myKey] || 0, total: nextRestTotal }
            : { lane: match.lane };
          nextLaneByLane[cardId] = value;
        });
      }
    }

    // All-race participant totals + remaining pending mangas (for full-race projection).
    // Includes ALL entities assigned to any manga of the race (even tandas not started yet).
    const allParticipants = Lap.aggregateByRace(race.id);
    const db = require('../config/database');
    const isTeamRace = race.format === 'team';
    const idCol = isTeamRace ? 'ml.team_id' : 'ml.driver_id';
    const nameJoin = isTeamRace
      ? 'JOIN teams e ON e.id = ml.team_id'
      : 'JOIN drivers e ON e.id = ml.driver_id';
    const colorCol = isTeamRace ? 'e.color' : 'NULL';

    const allAssigned = db.prepare(`
      SELECT ${idCol} AS entity_id, e.name AS entity_name, ${colorCol} AS color,
             SUM(CASE WHEN m.status = 'pending' THEN 1 ELSE 0 END) AS pending_mangas,
             COUNT(*) AS planned_mangas
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      ${nameJoin}
      WHERE m.race_id = ? AND ml.is_rest = 0 AND ${idCol} IS NOT NULL
      GROUP BY entity_id
    `).all(race.id);

    const apMap = new Map(allParticipants.map(p => [p.entity_id, p]));
    allAssigned.forEach(a => {
      let p = apMap.get(a.entity_id);
      if (!p) {
        p = {
          entity_id: a.entity_id, entity_name: a.entity_name,
          entity_type: isTeamRace ? 'team' : 'driver',
          color: a.color,
          total_laps: 0, best_lap_ms: null, avg_lap_ms: null,
          total_time_ms: 0, mangas_raced: 0, exit_count: 0,
        };
        allParticipants.push(p);
        apMap.set(a.entity_id, p);
      }
      p.remaining_mangas = a.pending_mangas || 0;
      p.planned_mangas   = a.planned_mangas || 0;
    });

    // FINAL por POSICIÓN (no por estado): una entidad ha acabado cuando no le
    // queda ninguna manga por CORRER después de la manga actual. Funciona tanto
    // en vivo (mangas futuras 'pending') como revisando una carrera ya cerrada
    // (todas 'finished'): lo que importa es la posición, no el estado.
    const racesAfter = Manga.entityKeysRacingAfter(manga.id);
    allParticipants.forEach(p => {
      if (p.entity_id == null || typeof p.entity_id === 'string') { p.finished_race = false; return; }
      const k = `${p.entity_type === 'team' ? 't' : 'd'}${p.entity_id}`;
      p.finished_race = !racesAfter.has(k);
    });

    // Carrera ACABADA: esta es la última manga de la carrera (no hay ninguna
    // después, por posición) y ya ha finalizado. Cuando es así, la columna PRÓX
    // muestra FINAL para todos (nadie tiene próxima manga). Por posición, así no
    // se dispara al revisar mangas intermedias de una carrera ya cerrada.
    const hasMangaAfter = db.prepare(`
      SELECT 1 FROM mangas m JOIN tandas t ON t.id = m.tanda_id
      WHERE m.race_id = ? AND ( t.number > ? OR (t.number = ? AND m.number > ?) ) LIMIT 1
    `).get(race.id, tanda.number, tanda.number, manga.number);
    const raceOver = !hasMangaAfter && (manga.status === 'finished' || manga.status === 'cancelled');

    const hasBestLaps  = true;
    const hasQrCheckin = true;

    const isSimulating = SerialService.isSimulating;
    const isBart       = SerialService.isBart;
    const isTicTac     = SerialService.isTicTac;
    const softwareGo   = SerialService.softwareGo;
    const fuenteGo     = SerialService.isPclc ? 'Arduino' : SerialService.isPhidget ? 'Phidget' : null;
    const amarillaActiva = SerialService.amarillaActiva;
    const isPaused     = TimingService.isPaused && isActive;
    const liveOrder = require('../models/Settings').get('live_order', 'projected') === 'laps' ? 'laps' : 'projected';

    // Franja «el GO no es de este directo»: solo en el ordenador de la pista y
    // si a la carrera le queda algo por correr.
    const goStrip = localReq && ['pending', 'active'].includes(race.status) && !!Manga.findFirstPending(race.id);
    const goOwner = goStrip ? GoOwnerService.publicState() : null;

    const lapDiscard = localReq ? require('../services/LapDiscard').restorableFor(manga.id) : null;
    // Manga seguida tras un STOP: cómo se sigue según quién manda la caja.
    const afterStop = (localReq && isActive && TimingService.session.restartedAfterStop)
      ? { remainingMs: TimingService.remainingAfterStopMs(),
          fuente: !SerialService.softwareGo ? 'ds' : (SerialService.remoteGo ? 'remote' : 'software') }
      : null;

    res.render('races/live', { t: req.t, lapDiscard, afterStop, liveOrder, goStrip, goOwner, race, manga, tanda, lanes, laps, isActive, standings, projection, prevLapsByLane, totalMangas, totalTandas, totalRaceMs, effectiveMangaDurationMs, teamMembersByLane, activeDriversByLane, raceBestLaps, hasBestLaps, hasQrCheckin, nextTanda, sectorsReady, allParticipants, nextLaneByLane, nextMangaInfo, nextPendingMangaId, raceOver, isSimulating, isBart, isTicTac, fuenteGo, amarillaActiva, softwareGo, isPaused,
      warmupEnabled: require('../services/SprintExtras').warmupEnabled(race) });
  }

  // GET /races/:id/mangas/:mangaId/panel/:type  (standalone popup)
  static panel(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    const tanda    = Tanda.findById(manga.tanda_id);
    const lanes    = Manga.getLanes(manga.id);
    const laps     = Lap.findByManga(manga.id);
    const isActive = TimingService.activeMangaId === manga.id;
    const standings = isActive ? TimingService.getStandings() : null;
    const isPaused  = TimingService.isPaused && isActive;

    // All-race participants (includes pending tandas) — see live() for details
    const allParticipants = Lap.aggregateByRace(race.id);
    const db = require('../config/database');
    const isTeamRace = race.format === 'team';
    const idCol = isTeamRace ? 'ml.team_id' : 'ml.driver_id';
    const nameJoin = isTeamRace
      ? 'JOIN teams e ON e.id = ml.team_id'
      : 'JOIN drivers e ON e.id = ml.driver_id';
    const colorCol = isTeamRace ? 'e.color' : 'NULL';
    const allAssigned = db.prepare(`
      SELECT ${idCol} AS entity_id, e.name AS entity_name, ${colorCol} AS color,
             SUM(CASE WHEN m.status = 'pending' THEN 1 ELSE 0 END) AS pending_mangas,
             COUNT(*) AS planned_mangas
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      ${nameJoin}
      WHERE m.race_id = ? AND ml.is_rest = 0 AND ${idCol} IS NOT NULL
      GROUP BY entity_id
    `).all(race.id);
    const apMap = new Map(allParticipants.map(p => [p.entity_id, p]));
    allAssigned.forEach(a => {
      let p = apMap.get(a.entity_id);
      if (!p) {
        p = {
          entity_id: a.entity_id, entity_name: a.entity_name,
          entity_type: isTeamRace ? 'team' : 'driver', color: a.color,
          total_laps: 0, best_lap_ms: null, avg_lap_ms: null,
          total_time_ms: 0, mangas_raced: 0, exit_count: 0,
        };
        allParticipants.push(p);
        apMap.set(a.entity_id, p);
      }
      p.remaining_mangas = a.pending_mangas || 0;
      p.planned_mangas   = a.planned_mangas || 0;
    });

    // ── Carriles SIN entidad asignada (datos de test / pruebas) ───────────
    // El query anterior excluye filas con team_id/driver_id = NULL, lo que
    // colapsa cualquier dato de prueba en una sola "fila null". Para que el
    // popup muestre algo útil, añadimos un participante sintético por LANE
    // basándonos en manga_lanes con entidad nula. Las stats salen de laps.
    const lanesWithoutEntity = db.prepare(`
      SELECT ml.lane,
             COUNT(DISTINCT m.id) AS planned_mangas,
             SUM(CASE WHEN m.status = 'pending' THEN 1 ELSE 0 END) AS pending_mangas
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      WHERE m.race_id = ?
        AND ml.is_rest = 0
        AND ml.team_id IS NULL AND ml.driver_id IS NULL
      GROUP BY ml.lane
    `).all(race.id);

    const lapStatsByLane = db.prepare(`
      SELECT lane,
             COUNT(*)                                             AS total_laps,
             MIN(CASE WHEN is_exit = 0 AND is_warmup = 0
                      THEN lap_time_ms END)                       AS best_lap_ms,
             AVG(CASE WHEN is_warmup = 0 THEN lap_time_ms END)    AS avg_lap_ms,
             COUNT(DISTINCT manga_id)                             AS mangas_raced
      FROM laps
      WHERE race_id = ? AND is_ghost = 0
        AND team_id IS NULL AND driver_id IS NULL
      GROUP BY lane
    `).all(race.id);
    const lapByLane = new Map(lapStatsByLane.map(r => [r.lane, r]));

    lanesWithoutEntity.forEach(l => {
      const stats = lapByLane.get(l.lane) || {};
      allParticipants.push({
        entity_id:        `lane_${l.lane}`,
        entity_name:      `Pista ${l.lane}`,
        entity_type:      isTeamRace ? 'team' : 'driver',
        color:            null,
        total_laps:       stats.total_laps  || 0,
        best_lap_ms:      stats.best_lap_ms ?? null,
        avg_lap_ms:       stats.avg_lap_ms  ?? null,
        total_time_ms:    0,
        mangas_raced:     stats.mangas_raced || 0,
        exit_count:       0,
        planned_mangas:   l.planned_mangas  || 0,
        remaining_mangas: l.pending_mangas  || 0,
      });
    });

    // Quita la fila "null" sintética que sale de aggregateByRace cuando hay
    // laps sin team_id ni driver_id: ya están representadas por las "Pista N"
    for (let i = allParticipants.length - 1; i >= 0; i--) {
      if (allParticipants[i].entity_id == null) allParticipants.splice(i, 1);
    }

    // Previous race-wide laps per lane (excludes this manga) — same data the
    // live view uses to project totals; the panel needs it to match exactly.
    const prevLapsByLane = {};
    lanes.filter(l => !l.is_rest && (l.team_id || l.driver_id)).forEach(l => {
      prevLapsByLane[l.lane] = Lap.raceCountByEntity(race.id, manga.id, l.team_id, l.driver_id);
    });

    // Mejor vuelta por carril (race-wide) — necesario para el panel fastest
    const raceBestLapsArr = Lap.raceBestByLane(race.id);
    const raceBestLaps = {};
    raceBestLapsArr.forEach(r => { raceBestLaps[r.lane] = { bestLapMs: r.bestLapMs, entityName: r.entityName, categoria: r.entityCategoria || null }; });

    // Minimapa: para el panel `track` necesitamos el trazado del circuito
    // (imagen base64 + polilínea) y, por carril, la última vuelta para
    // calcular la posición inicial al abrir la ventana.
    let circuit = null, trackOutline = [], lastLapByLane = {}, circuitsLayout = [];
    if (req.params.type === 'track') {
      const Circuit = require('../models/Circuit');
      circuit = race.circuit_id ? Circuit.findById(race.circuit_id) : null;
      if (circuit) trackOutline = Circuit.getTrackOutline(circuit);

      // Reparto de carriles por circuito (circuits_config = [6] o [6,6,6,6]) +
      // orientación guardada por circuito (girado 90° / espejo) para el minimapa
      // en rejilla. La orientación se persiste en settings por circuito.
      const Settings = require('../models/Settings');
      let cfg;
      try { cfg = JSON.parse((circuit && circuit.circuits_config) || race.circuits_config || '[]'); }
      catch { cfg = []; }
      if (!Array.isArray(cfg) || cfg.length === 0) cfg = [race.lanes_count || 1];
      let savedOrient = [];
      try { savedOrient = JSON.parse(Settings.get(`minimap_orient:c${circuit ? circuit.id : 0}`, '[]')) || []; }
      catch { savedOrient = []; }
      let laneStart = 1;
      circuitsLayout = cfg.map((cnt, i) => {
        const o = savedOrient[i] || {};
        const item = { index: i, laneStart, laneCount: cnt,
                       rot: [0,90,180,270].includes(+o.rot) ? +o.rot : 0,
                       flip: !!o.flip };
        laneStart += cnt;
        return item;
      });

      const db = require('../config/database');
      // Última vuelta no-fantasma por carril en esta manga
      const rows = db.prepare(`
        SELECT l.lane, l.lap_time_ms, l.timestamp
        FROM laps l
        INNER JOIN (
          SELECT lane, MAX(id) AS maxId FROM laps
          WHERE manga_id = ? AND is_ghost = 0
          GROUP BY lane
        ) m ON m.lane = l.lane AND m.maxId = l.id
        WHERE l.manga_id = ?
      `).all(manga.id, manga.id);
      rows.forEach(r => {
        lastLapByLane[r.lane] = {
          lapTimeMs:    r.lap_time_ms,
          timestampMs:  r.timestamp ? Date.parse(r.timestamp + 'Z') || Date.parse(r.timestamp) : null,
        };
      });
    }

    let view;
    if (req.params.type === 'fastest')      view = 'races/live-panel-fastest';
    else if (req.params.type === 'track')   view = 'races/live-panel-track';
    else                                    view = 'races/live-panel';

    const effectiveMangaDurationMs = SessionController._getEffectiveMangaDurationMs(race, manga);
    // Totales para la cabecera: "Tanda X/total · Manga Y/total".
    const totalTandas        = Tanda.findByRace(race.id).length;
    const totalMangasInTanda = Manga.findByTanda(manga.tanda_id).length;

    // Proyección ÚNICA (media-based, desde BD) para el arranque del panel —
    // misma función que Le Mans y live-stats. En vivo, el socket 'standings'
    // trae getStandings().projection (que ES esta misma función).
    const projection = TimingService.buildRaceProjection(race.id);

    res.render(view, {
      t: req.t, race, manga, tanda, lanes, laps, isActive, standings, isPaused,
      allParticipants, prevLapsByLane, raceBestLaps,
      circuit, trackOutline, lastLapByLane, circuitsLayout,
      effectiveMangaDurationMs, totalTandas, totalMangasInTanda, projection,
    });
  }

  // POST /races/:id/circuit-orientation
  // Guarda la orientación (rot 0/90/180/270 + espejo) por circuito del minimapa.
  // Body: { orientations: [{ rot, flip }, ...] }. Se persiste por circuito.
  static saveCircuitOrientation(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).json({ error: 'not_found' });
    const arr = Array.isArray(req.body?.orientations) ? req.body.orientations : [];
    const clean = arr.map(o => ({
      rot:  [0,90,180,270].includes(+o?.rot) ? +o.rot : 0,
      flip: !!o?.flip,
    }));
    require('../models/Settings').set(`minimap_orient:c${race.circuit_id || 0}`, JSON.stringify(clean));
    res.json({ ok: true });
  }

  // GET /races/:id/mangas/:mangaId/tv  (fullscreen TV projection)
  static tv(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    const tanda    = Tanda.findById(manga.tanda_id);
    const lanes    = Manga.getLanes(manga.id);
    const isActive = TimingService.activeMangaId === manga.id;
    const standings = isActive ? TimingService.getStandings() : null;

    const prevLapsByLane = {};
    lanes.filter(l => !l.is_rest).forEach(l => {
      prevLapsByLane[l.lane] = Lap.raceCountByEntity(race.id, manga.id, l.team_id, l.driver_id);
    });

    res.render('races/tv', { t: req.t, race, manga, tanda, lanes, isActive, standings, prevLapsByLane });
  }

  // GET /races/:id/lemans  (Le Mans-style live classification board)
  static lemans(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    const db   = require('../config/database');
    const lang = req.session?.lang || 'es';

    // Aggregate laps per unique team name across entire race, enriched with catalog metadata
    const teamRows = db.prepare(`
      SELECT
        t.id,
        t.name,
        t.color AS color,
        COUNT(CASE WHEN l.is_ghost=0 AND l.lap_number>0 THEN 1 END) AS total_laps,
        MIN(CASE WHEN l.is_ghost=0 AND l.is_exit=0 AND l.is_warmup=0 AND l.lap_number>1
                  AND l.lap_time_ms >= (SELECT COALESCE(min_lap_ms, 0) FROM races WHERE id = t.race_id)
                 THEN l.lap_time_ms END) AS best_lap_ms,
        -- Media SIMPLE de tiempos de vuelta, sin fantasmas ni warmup (= TicTac).
        AVG(CASE WHEN l.is_ghost=0 AND l.is_warmup=0 THEN l.lap_time_ms END) AS avg_lap_ms,
        -- Categoría/coche: los de ESTA carrera mandan; si vacíos, los del
        -- catálogo por nombre (carreras anteriores a la v1.49).
        MAX(COALESCE(t.categoria, tc.categoria)) AS categoria,
        MAX(COALESCE(t.coche,     tc.coche))     AS coche,
        MAX(tc.car_photo)  AS car_photo,
        MAX(tc.country)    AS country
      FROM teams t
      LEFT JOIN laps l ON l.team_id = t.id
      LEFT JOIN teams_catalog tc ON tc.name = t.name
      WHERE t.race_id = ?
      GROUP BY t.id
      ORDER BY total_laps DESC, best_lap_ms ASC
    `).all(race.id);

    // Laps from completed mangas only (for delta tracking in client)
    const prevLapRows = db.prepare(`
      SELECT l.team_id AS id, COUNT(*) AS prev_laps
      FROM laps l
      JOIN mangas m ON m.id = l.manga_id
      WHERE l.race_id = ? AND l.is_ghost=0 AND l.lap_number>0
        AND m.status = 'finished'
      GROUP BY l.team_id
    `).all(race.id);
    const prevLapMap = {};
    prevLapRows.forEach(r => { prevLapMap[r.id] = r.prev_laps; });

    // Most recent active driver per team (across all driver_shifts for this race)
    const shiftRows = db.prepare(`
      SELECT ds.team_id, ds.driver_name
      FROM driver_shifts ds
      JOIN teams t ON t.id = ds.team_id
      WHERE t.race_id = ?
      ORDER BY ds.id DESC
    `).all(race.id);
    const driverMap = {};
    shiftRows.forEach(d => { if (!driverMap[d.team_id]) driverMap[d.team_id] = d.driver_name; });

    // Manga activa: la verdad en memoria de TimingService (la BD puede ir
    // desfasada). Mapeo carril → team_id para las actualizaciones en vivo.
    let activeMangaId = TimingService.activeMangaId || null;
    let laneToTeam    = {};
    if (activeMangaId) {
      db.prepare(`
        SELECT ml.lane, ml.team_id
        FROM manga_lanes ml
        WHERE ml.manga_id = ? AND ml.is_rest = 0 AND ml.team_id IS NOT NULL
      `).all(activeMangaId).forEach(r => { laneToTeam[r.lane] = r.team_id; });
    }

    // ── Proyección ÚNICA (media-based, desde BD) ─────────────────────────────
    // La MISMA que consume el panel/directo y live-stats. Indexada por entidad.
    const projList = TimingService.buildRaceProjection(race.id);
    const projById = new Map(projList.map(p => [p.entityId, p]));

    // Duración efectiva de manga (real del DS, no el placeholder), solo para el
    // countdown de cabecera de la vista.
    const durManga = db.prepare(
      "SELECT * FROM mangas WHERE race_id=? AND (status='active' OR actual_duration_ms>0) ORDER BY CASE WHEN status='active' THEN 0 ELSE 1 END, id DESC LIMIT 1"
    ).get(race.id) || { id: -1, actual_duration_ms: 0 };
    const effectiveMangaDurationMs = SessionController._getEffectiveMangaDurationMs(race, durManga);

    // Tiempo restante de la manga activa (solo para el reloj de cabecera).
    const liveStand = (TimingService.activeMangaId === activeMangaId) ? TimingService.getStandings() : null;
    const currentRemainingMs = (liveStand && liveStand.remainingMs > 0) ? liveStand.remainingMs : 0;
    const onTrackTeams = Object.values(laneToTeam);   // ahora son team_id
    const teamToLane = {};
    Object.entries(laneToTeam).forEach(([lane, id]) => { teamToLane[id] = parseInt(lane, 10); });

    // Cabecera: manga X/total + estado de carrera.
    const totalMangas = db.prepare('SELECT COUNT(*) AS n FROM mangas WHERE race_id = ?').get(race.id).n;
    let mangaNumber = null;
    if (activeMangaId) {
      const am = db.prepare('SELECT number FROM mangas WHERE id = ?').get(activeMangaId);
      mangaNumber = am?.number ?? null;
    }
    const raceStatus = TimingService.isRunning ? 'running'
                     : TimingService.isPaused ? 'paused'
                     : 'finished';

    // Metadatos de catálogo por equipo (foto, coche, categoría…) indexados.
    const metaById = new Map(teamRows.map(t => [t.id, t]));
    const maxLaps  = Math.max(0, ...teamRows.map(t => t.total_laps));

    // El ORDEN y los números de proyección vienen de la función ÚNICA. Cada fila
    // solo enriquece con metadatos de catálogo/carril; la vista NO recalcula.
    const standings = projList.map((p, i) => {
      const t = metaById.get(p.entityId) || {};
      return {
        position:        i + 1,
        id:              p.entityId,
        name:            p.name,
        color:           t.color ?? null,
        totalLaps:       p.totalLaps,
        prevLaps:        prevLapMap[p.entityId] ?? 0,
        bestLapMs:       p.bestLapMs,
        avgLapMs:        p.avgLapMs,
        // Proyección ÚNICA (media-based) ya calculada en el servidor.
        projectedRaw:    p.projectedRaw,
        projected:       p.projectedTotal != null ? Math.round(p.projectedTotal) : null,
        gapV:            p.gapV,
        gapSec:          p.gapSec,
        avgToCatch:      p.avgToCatch,
        // Posición fraccionaria al terminar (coma de la última manga): la usa el
        // cliente para que la distancia/gap no colapse a vueltas enteras.
        lastMangaComa:   p.lastMangaComa ?? 0,
        provisional:     p.provisional || false,
        futureRemMs:     p.futureRemMs,   // tiempo de mangas futuras (sin la activa)
        onTrack:         p.onTrack || onTrackTeams.includes(p.entityId),
        currentLane:     teamToLane[p.entityId] ?? null,
        gap:             maxLaps - p.totalLaps,
        currentDriver:   driverMap[p.entityId] ?? null,
        categoria:       t.categoria  ?? null,
        coche:           t.coche      ?? null,
        car_photo:       t.car_photo  ?? null,
        country:         t.country    ?? null,
      };
    });

    const isActive = TimingService.activeMangaId != null;

    res.render('races/lemans', {
      t: req.t, race, lang, standings,
      activeMangaId, laneToTeam, isActive,
      effectiveMangaDurationMs, currentRemainingMs,
      mangaNumber, totalMangas, raceStatus,
    });
  }

  // GET /races/:id/results
  static results(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).render('error', { t: req.t, code: 404, message: req.t('errors.not_found') });

    const laneSequence = Race.getLaneSequence(race);
    const aggregate    = Lap.aggregateByRace(race.id);

    // Add per-lane breakdown for each entity
    const results = aggregate.map(row => ({
      ...row,
      perLane: Lap.perLaneByEntity(race.id, row.entity_id, row.entity_type)
    }));

    // ── Consistencia (misma métrica que live-stats: banda ±1.5% por manga) ────
    //   A) POR CELDA (entidad × carril): vueltas de esa entidad en ese carril
    //      agrupadas por manga (la parrilla agrupa por carril; en "repetir
    //      carril" una celda puede abarcar >1 manga del mismo carril).
    //   B) DE CARRERA (por entidad): todas sus mangas juntas.
    // Se agrega por ENTIDAD (team_id / driver_id), lo que en resistencia
    // equivale al NOMBRE (en equipos duplicados por tanda comparten team_id).
    // Muestra: vueltas limpias de ritmo — sin salidas/pits, sin estimadas —
    // desde la vuelta 2 y ≥ min_lap_ms (igual que live-stats).
    {
      const dbc = require('../config/database');
      const minLap = race.min_lap_ms || 0;
      const eligibleRows = dbc.prepare(`
        SELECT
          CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END AS key,
          l.lane AS lane,
          l.manga_id AS manga_id,
          l.lap_time_ms AS t
        FROM laps l
        JOIN mangas m ON m.id = l.manga_id
        JOIN tandas tt ON tt.id = m.tanda_id
        WHERE tt.race_id = ?
          AND l.is_ghost = 0 AND l.is_warmup = 0 AND l.is_estimated = 0
          AND l.is_exit = 0
          AND l.lap_number > 1 AND l.lap_time_ms >= ${minLap}
      `).all(race.id);

      // Acumuladores por celda (key|lane) y por entidad, agrupando por manga.
      const NO_STINTS = new Map();
      const cellStints = new Map();  // `${key}|${lane}` -> Map(manga_id -> [t])
      const raceStints = new Map();  // key -> Map(manga_id -> [t])
      for (const r of eligibleRows) {
        let rs = raceStints.get(r.key);
        if (!rs) { rs = new Map(); raceStints.set(r.key, rs); }
        let rst = rs.get(r.manga_id);
        if (!rst) { rst = []; rs.set(r.manga_id, rst); }
        rst.push(r.t);
        const ck = `${r.key}|${r.lane}`;
        let cs = cellStints.get(ck);
        if (!cs) { cs = new Map(); cellStints.set(ck, cs); }
        let cst = cs.get(r.manga_id);
        if (!cst) { cst = []; cs.set(r.manga_id, cst); }
        cst.push(r.t);
      }
      // Expuesto al bloque per-ocurrencia (más abajo) para no re-consultar.
      results._cellStints = cellStints;

      results.forEach(r => {
        const key = r.entity_type === 'team' ? `team_${r.entity_id}` : `driver_${r.entity_id}`;
        // A) por celda/carril
        (r.perLane || []).forEach(pl => {
          const c = stintConsistency((cellStints.get(`${key}|${pl.lane}`) || NO_STINTS).values());
          pl.consistency      = c ? c.pct   : null;
          pl.consistencyLevel = c ? c.level : null;
          pl.consistencyStdMs = c ? c.stdMs : null;
        });
        // B) de carrera
        const cs = stintConsistency((raceStints.get(key) || NO_STINTS).values());
        r.raceConsistency      = cs ? cs.pct   : null;
        r.raceConsistencyLevel = cs ? cs.level : null;
        r.raceConsistencyStdMs = cs ? cs.stdMs : null;
      });
    }

    // ── Parrilla por OCURRENCIA (solo pasadas / repetir-carril) ────────────────
    // Cuando race.passes>1 || race.lane_repeat>1, una entidad corre el MISMO
    // carril en varias mangas y hay que separarlas para comparar ("PISTA 1,
    // PISTA 1"). Definición de ocurrencia: para (entidad, carril), la k-ésima
    // manga (ordenada por number) en que corrió ese carril = ocurrencia k.
    // Construimos: occColumns (columnas ordenadas siguiendo el lane_sequence,
    // con las ocurrencias de cada carril ADYACENTES) y, por fila, un índice de
    // celdas por (lane, occ). Cuando passes==1 && lane_repeat==1 NO se toca nada.
    const perOccurrence = (race.passes > 1) || (race.lane_repeat > 1);
    let occColumns = null;
    if (perOccurrence) {
      const cellStints = results._cellStints || new Map();
      // Nº de ocurrencias por carril, derivado de los datos (max entre entidades).
      const occCountByLane = new Map();
      results.forEach(r => {
        const key = r.entity_type === 'team' ? `team_${r.entity_id}` : `driver_${r.entity_id}`;
        const rows = Lap.perLaneMangaByEntity(race.id, r.entity_id, r.entity_type);
        // Agrupar por carril, ya vienen ORDER BY lane, manga.number → occ = índice+1.
        const byLane = new Map();
        rows.forEach(row => {
          if (!byLane.has(row.lane)) byLane.set(row.lane, []);
          byLane.get(row.lane).push(row);
        });
        r.occByKey = {};              // `${lane}-${occ}` -> celda
        r.occCellCount = 0;
        byLane.forEach((laneRows, lane) => {
          const K = laneRows.length;
          const prev = occCountByLane.get(lane) || 0;
          if (K > prev) occCountByLane.set(lane, K);
          laneRows.forEach((row, i) => {
            const occ = i + 1;
            const laneStints = cellStints.get(`${key}|${lane}`);
            const c = stintConsistency([laneStints && laneStints.get(row.manga_id)]);
            const cell = {
              lane,
              occ,
              occCount: K,
              mangaNumber: row.manga_number,
              manga_id: row.manga_id,
              best_ms: row.best_ms,
              avg_ms: row.avg_ms != null ? Math.round(row.avg_ms) : null,
              worst_ms: row.worst_ms,
              laps: row.laps,
              exit_count: row.exit_count,
              pit_stop_count: row.pit_stop_count,
              pit_stop_laps: row.pit_stop_laps,
              consistency:      c ? c.pct   : null,
              consistencyLevel: c ? c.level : null,
              consistencyStdMs: c ? c.stdMs : null,
            };
            r.occByKey[`${lane}-${occ}`] = cell;
            r.occCellCount++;
          });
        });
      });

      // Orden de carriles siguiendo el lane_sequence (sin 0 = descanso, sin
      // duplicados). Fallback: orden numérico de los carriles con datos.
      const seqLanes = [];
      const seen = new Set();
      (laneSequence || []).forEach(l => {
        if (l && l !== 0 && !seen.has(l) && occCountByLane.has(l)) { seen.add(l); seqLanes.push(l); }
      });
      // Carriles con datos que no aparecen en la secuencia → al final, numérico.
      [...occCountByLane.keys()].sort((a, b) => a - b).forEach(l => {
        if (!seen.has(l)) { seen.add(l); seqLanes.push(l); }
      });

      // Columnas: por cada carril, sus K ocurrencias ADYACENTES.
      const ordinal = ['1ª','2ª','3ª','4ª','5ª','6ª','7ª','8ª'];
      occColumns = [];
      seqLanes.forEach(lane => {
        const K = occCountByLane.get(lane) || 1;
        for (let occ = 1; occ <= K; occ++) {
          occColumns.push({
            lane,
            occ,
            occCount: K,
            key: `${lane}-${occ}`,
            label: K > 1 ? `PISTA ${lane} · ${ordinal[occ - 1] || occ + 'ª'}` : `PISTA ${lane}`,
          });
        }
      });
    }
    delete results._cellMangaClean;

    // Starting lane per entity: first non-rest assignment in tanda+manga order.
    // Teams/drivers that start resting will pick up the lane of the manga where
    // they first actually race (works correctly even with multi-circuit rest).
    const db = require('../config/database');
    const startRows = db.prepare(`
      SELECT ml.lane, ml.team_id, ml.driver_id
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      JOIN tandas t ON t.id = m.tanda_id
      WHERE t.race_id = ? AND ml.is_rest = 0
      ORDER BY t.number ASC, m.number ASC, ml.lane ASC
    `).all(race.id);
    const startLaneByEntity = {};
    startRows.forEach(r => {
      const key = r.team_id ? `team_${r.team_id}` : `driver_${r.driver_id}`;
      if (startLaneByEntity[key] == null) startLaneByEntity[key] = r.lane;
    });

    // ── Piloto(s) que rodaron cada carril ────────────────────────────────────
    // La parrilla compara EQUIPOS, así que sin esto no hay forma de saber quién
    // iba al volante en cada carril. El fichaje QR sí lo sabe: cada turno es
    // (manga, carril) → piloto, y si hubo relevo a mitad de manga hay más de uno
    // en la misma celda. Se cuelga de cada celda de la parrilla (y de cada carril
    // agregado, para carreras sin «repetir carril») y la vista pinta el nombre
    // bajo el número de vueltas. En carreras sin fichajes no se cuelga nada y la
    // tabla queda exactamente igual que antes.
    if (race.format === 'team') {
      const shiftRows = db.prepare(`
        SELECT manga_id, lane, team_id, driver_name
        FROM driver_shifts
        WHERE race_id = ? AND team_id IS NOT NULL AND started_at_ms IS NOT NULL
        ORDER BY started_at_ms ASC, id ASC
      `).all(race.id);

      const pushName = (map, key, name) => {
        let list = map.get(key);
        if (!list) { list = []; map.set(key, list); }
        if (!list.includes(name)) list.push(name);
      };
      const byCell = new Map();   // `${team}|${lane}|${manga}` → [pilotos]
      const byLane = new Map();   // `${team}|${lane}`         → [pilotos]
      for (const s of shiftRows) {
        if (!s.driver_name) continue;
        pushName(byCell, `${s.team_id}|${s.lane}|${s.manga_id}`, s.driver_name);
        pushName(byLane, `${s.team_id}|${s.lane}`, s.driver_name);
      }

      // Respaldo para carreras sin fichajes pero con las vueltas ya asignadas a
      // un piloto (reconstrucciones/importaciones): se deduce de `laps`.
      if (byCell.size === 0) {
        const lapDriverRows = db.prepare(`
          SELECT DISTINCT l.manga_id, l.lane, l.team_id, d.name AS driver_name
          FROM laps l
          JOIN drivers d ON d.id = l.driver_id
          WHERE l.race_id = ? AND l.team_id IS NOT NULL AND l.driver_id IS NOT NULL
        `).all(race.id);
        for (const s of lapDriverRows) {
          pushName(byCell, `${s.team_id}|${s.lane}|${s.manga_id}`, s.driver_name);
          pushName(byLane, `${s.team_id}|${s.lane}`, s.driver_name);
        }
      }

      // Puesto de cada piloto en cada carril (toda la carrera): más vueltas
      // válidas (mismos filtros que Lap.perLaneByEntity) → mejor vuelta → nombre.
      // Una sola consulta; la vuelta sin driver_id se atribuye al único piloto
      // fichado en esa (equipo, carril, manga) y se descarta si hay relevo.
      const rankByLane = new Map();   // lane → [{team, key, name, laps, best}]
      const driverRankIdx = new Map(); // `${team}|${lane}|${nombre en minúsculas}` → entrada
      if (race.type === 'championship') {
        const minLap = race.min_lap_ms || 0;
        const lapRows = db.prepare(`
          SELECT l.lane, l.team_id, l.manga_id, l.driver_id, d.name AS driver_name,
                 COUNT(*) AS laps,
                 MIN(CASE WHEN l.is_exit = 0 AND l.is_warmup = 0 AND l.lap_number > 1
                           AND l.lap_time_ms >= ?
                          THEN l.lap_time_ms END) AS best_ms
          FROM laps l
          LEFT JOIN drivers d ON d.id = l.driver_id
          WHERE l.race_id = ? AND l.team_id IS NOT NULL AND l.is_ghost = 0 AND l.manga_id IS NOT NULL
          GROUP BY l.lane, l.team_id, l.manga_id, l.driver_id
        `).all(minLap, race.id);
        const acc = new Map();
        const add = (lane, team, name, laps, best) => {
          const k = `${lane}|${team}|${name.toLowerCase()}`;
          let e = acc.get(k);
          if (!e) { e = { lane, team, name, laps: 0, best: null }; acc.set(k, e); }
          e.laps += laps;
          if (best != null && (e.best == null || best < e.best)) e.best = best;
        };
        for (const r of lapRows) {
          let name = r.driver_name;
          if (!name) {
            const c = byCell.get(`${r.team_id}|${r.lane}|${r.manga_id}`);
            if (c && c.length === 1) name = c[0];
          }
          if (name) add(r.lane, r.team_id, name, r.laps, r.best_ms);
        }
        for (const e of acc.values()) {
          let list = rankByLane.get(e.lane);
          if (!list) { list = []; rankByLane.set(e.lane, list); }
          list.push(e);
          driverRankIdx.set(`${e.team}|${e.lane}|${e.name.toLowerCase()}`, e);
        }
        for (const list of rankByLane.values()) {
          list.sort((a, b) => (b.laps - a.laps) ||
            ((a.best ?? Infinity) - (b.best ?? Infinity)) ||
            a.name.localeCompare(b.name));
          list.forEach((e, i) => { e.rank = i + 1; e.total = list.length; });
        }
      }

      if (byCell.size || byLane.size) {
        results.forEach(r => {
          if (r.entity_type !== 'team') return;
          Object.values(r.occByKey || {}).forEach(cell => {
            const names = byCell.get(`${r.entity_id}|${cell.lane}|${cell.manga_id}`);
            if (names && names.length) cell.drivers = names;
          });
          (r.perLane || []).forEach(pl => {
            const names = byLane.get(`${r.entity_id}|${pl.lane}`);
            if (names && names.length) {
              pl.drivers = names;
              pl.driverRanks = names.map(n => {
                const e = driverRankIdx.get(`${r.entity_id}|${pl.lane}|${n.toLowerCase()}`);
                return e ? { name: n, rank: e.rank, total: e.total, laps: e.laps } : { name: n };
              });
            }
          });
        });
      }
    }

    // Race overall fastest lap (across all entities & lanes) — for highlight
    let raceBestLapMs = null, raceBestEntity = null, raceBestLane = null;
    for (const r of results) {
      for (const pl of r.perLane) {
        if (pl.best_ms != null && (raceBestLapMs == null || pl.best_ms < raceBestLapMs)) {
          raceBestLapMs = pl.best_ms;
          raceBestEntity = r.entity_name;
          raceBestLane = pl.lane;
        }
      }
    }

    const tandasRaw = Tanda.findByRace(race.id);
    const tandas = tandasRaw.map(t => ({
      ...t,
      mangas: Manga.findByTanda(t.id)
    }));

    // ── Progression chart data ─────────────────────────────────────────────
    // For each entity collect every racing lap with enough context to filter
    // by lane / manga / driver later in the UI. Exits & pit-stops are kept
    // (flagged) so the user can choose whether to include them.
    const progressionRows = db.prepare(`
      SELECT l.id, l.lane, l.lap_number, l.lap_time_ms, l.elapsed_ms,
             l.team_id, l.driver_id, l.is_exit, l.is_pit_stop,
             l.manga_id, m.number AS manga_number, t.number AS tanda_number, l.timestamp,
             d.name AS lap_driver_name
      FROM laps l
      JOIN mangas m ON m.id = l.manga_id
      JOIN tandas t ON t.id = m.tanda_id
      LEFT JOIN drivers d ON d.id = l.driver_id
      WHERE l.race_id = ? AND l.is_ghost = 0 AND l.lap_number > 0
      ORDER BY t.number ASC, m.number ASC, l.lane ASC, l.lap_number ASC
    `).all(race.id);

    // En qué manga(s) corrió cada entidad cada pista: se pinta bajo las vueltas
    // de la parrilla. Con varias tandas una pista puede repetirse (una por tanda).
    {
      const mangasByCell = new Map();   // `${key}|${lane}` -> [{ mangaId, tanda, manga }]
      for (const row of progressionRows) {
        const ck = `${row.team_id ? 'team_' + row.team_id : 'driver_' + row.driver_id}|${row.lane}`;
        let list = mangasByCell.get(ck);
        if (!list) { list = []; mangasByCell.set(ck, list); }
        if (!list.some(x => x.mangaId === row.manga_id)) {
          list.push({ mangaId: row.manga_id, tanda: row.tanda_number, manga: row.manga_number });
        }
      }
      results.forEach(r => {
        const key = r.entity_type === 'team' ? `team_${r.entity_id}` : `driver_${r.entity_id}`;
        (r.perLane || []).forEach(pl => { pl.mangas = mangasByCell.get(`${key}|${pl.lane}`) || []; });
        Object.values(r.occByKey || {}).forEach(cell => {
          const m = (mangasByCell.get(`${key}|${cell.lane}`) || []).find(x => x.mangaId === cell.manga_id);
          cell.mangas = m ? [m] : [];
        });
      });
    }

    // Quién conducía cada vuelta (carreras por equipos): el mismo reparto que la
    // pestaña de pilotos (lib/driverStats), por (manga, equipo) y con hora UTC.
    let resolveDriver = (row) => row.lap_driver_name || null;
    if (race.format === 'team') {
      const { makeDriverResolver, sqliteUtcMs } = require('../lib/driverStats');
      const resolver = makeDriverResolver(db.prepare(`
        SELECT manga_id, team_id, driver_name, started_at_ms
        FROM driver_shifts WHERE race_id = ? AND team_id IS NOT NULL
      `).all(race.id));
      resolveDriver = (row) => resolver({
        manga_id: row.manga_id, team_id: row.team_id,
        driver_name: row.lap_driver_name, ts_ms: sqliteUtcMs(row.timestamp),
      });
    }

    const progressionByEntity = {};
    results.forEach(r => {
      progressionByEntity[`${r.entity_type}_${r.entity_id}`] = {
        name: r.entity_name, color: r.color, laps: [],
      };
    });
    progressionRows.forEach(row => {
      const key = row.team_id ? `team_${row.team_id}` : `driver_${row.driver_id}`;
      const e = progressionByEntity[key];
      if (!e) return;
      e.laps.push({
        lane:      row.lane,
        ms:        row.lap_time_ms,
        manga:     row.manga_number,
        driver:    resolveDriver(row) || '—',
        isExit:    !!row.is_exit,
        isPitStop: !!row.is_pit_stop,
      });
    });

    // ── Posiciones por TIEMPO de carrera (tandas fusionadas) ──────────────
    // Eje X = tiempo total de carrera (min), una sola línea continua (las tandas
    // se concatenan). En cada cierre de manga la posición = ranking por vueltas
    // PROYECTADAS al final (vueltas hechas + mangas que le quedan × duración ÷
    // media de vuelta hasta ese momento). Así un coche de la tanda 2 se compara
    // por dónde va a ACABAR, no por las pocas vueltas que lleva → pelea real.
    const mangaSeq = db.prepare(`
      SELECT m.id, m.number AS manga_number, t.number AS tanda_number, m.actual_duration_ms, m.started_at
      FROM mangas m
      JOIN tandas t ON t.id = m.tanda_id
      WHERE t.race_id = ?
      ORDER BY t.number ASC, m.number ASC
    `).all(race.id);

    const lapTotalsByManga = db.prepare(`
      SELECT l.manga_id, l.team_id, l.driver_id,
             COUNT(*) AS laps,
             SUM(CASE WHEN l.is_warmup = 0 THEN l.lap_time_ms END) AS clean_time,
             SUM(CASE WHEN l.is_warmup = 0 THEN 1 ELSE 0 END)      AS clean_laps,
             SUM(l.is_pit_stop)                                    AS pits
      FROM laps l
      WHERE l.race_id = ? AND l.is_ghost = 0
      GROUP BY l.manga_id, l.team_id, l.driver_id
    `).all(race.id);

    const entityKeys = results.map(r => `${r.entity_type}_${r.entity_id}`);
    const entityKeyOf = (r) => r.team_id ? `team_${r.team_id}` : `driver_${r.driver_id}`;

    const lapsIdx = new Map();
    lapTotalsByManga.forEach(r => {
      if (!lapsIdx.has(r.manga_id)) lapsIdx.set(r.manga_id, []);
      lapsIdx.get(r.manga_id).push(r);
    });

    // Mangas asignadas (a correr) por entidad → para saber cuántas le quedan.
    const assignedRows = db.prepare(`
      SELECT ml.manga_id, CASE WHEN ml.team_id IS NOT NULL THEN 'team_'||ml.team_id ELSE 'driver_'||ml.driver_id END AS k
      FROM manga_lanes ml JOIN mangas m ON m.id = ml.manga_id
      WHERE m.race_id = ? AND ml.is_rest = 0 AND (ml.team_id IS NOT NULL OR ml.driver_id IS NOT NULL)
    `).all(race.id);
    const assignedCount = {};
    assignedRows.forEach(r => { assignedCount[r.k] = (assignedCount[r.k] || 0) + 1; });

    const durDefault = (race.manga_duration_minutes || 0) * 60000;
    const cumE = {};
    entityKeys.forEach(k => { cumE[k] = { laps: 0, cleanTime: 0, cleanCount: 0, raced: 0 }; });

    const N = entityKeys.length;
    const positionPoints = {};
    entityKeys.forEach(k => { positionPoints[k] = []; });
    let cumTimeMs = 0;

    mangaSeq.forEach(m => {
      const mLaps = lapsIdx.get(m.id);
      if (!mLaps || mLaps.length === 0) return;   // manga sin disputar
      const durMs = m.actual_duration_ms || durDefault;
      const tStartMin = +(cumTimeMs / 60000).toFixed(2);   // inicio de esta manga
      cumTimeMs += durMs;
      mLaps.forEach(r => {
        const k = entityKeyOf(r);
        if (!cumE[k]) return;
        cumE[k].laps       += r.laps;
        cumE[k].cleanTime  += r.clean_time || 0;
        cumE[k].cleanCount += r.clean_laps || 0;
        cumE[k].raced      += 1;
      });
      // Proyección causal de vueltas al final (datos sólo hasta este cierre).
      const proj = {};
      entityKeys.forEach(k => {
        const c = cumE[k];
        if (c.laps === 0) { proj[k] = 0; return; }   // aún no ha corrido → al fondo
        const media     = c.cleanCount > 0 ? c.cleanTime / c.cleanCount : null;
        const remaining = Math.max(0, (assignedCount[k] || 0) - c.raced);
        proj[k] = media ? c.laps + (remaining * durDefault) / media : c.laps;
      });
      const sorted = [...entityKeys].sort((a, b) => proj[b] - proj[a] || cumE[b].laps - cumE[a].laps);
      const tMin = +(cumTimeMs / 60000).toFixed(2);
      // Cada entidad SALE desde la última posición (P=N) al entrar (inicio de su
      // 1ª manga) y desde ahí la línea sube/baja según su proyección mejora o no.
      // Solo se pinta a quien ya ha corrido (sin líneas planas de quien no salió).
      sorted.forEach((k, idx) => {
        if (proj[k] <= 0) return;
        if (positionPoints[k].length === 0) positionPoints[k].push({ x: tStartMin, y: N });
        positionPoints[k].push({ x: tMin, y: idx + 1 });
      });
    });

    const gap = buildGapByManga({
      mangas: mangaSeq,
      lapTotals: lapTotalsByManga.map(r => ({ manga_id: r.manga_id, key: entityKeyOf(r), laps: r.laps, pits: r.pits })),
      entityKeys,
      assigned: assignedRows.map(r => ({ manga_id: r.manga_id, key: r.k })),
    });
    const mangaTimes = gap.mangaTimes;

    const positionData = {};
    const gapData = {};
    results.forEach(r => {
      const k = `${r.entity_type}_${r.entity_id}`;
      positionData[k] = { name: r.entity_name, color: r.color, points: positionPoints[k] };
      gapData[k]      = { name: r.entity_name, color: r.color, points: gap.points[k] || [], racedPoints: gap.racedPoints[k] || [] };
    });

    // ── Advanced stats por entidad (race-wide) ────────────────────────────
    // Repite el cálculo de LiveStatsController.buildEntityStats pero a nivel
    // de carrera completa (no de una manga), y añade evolución por manga.
    const advancedLaps = db.prepare(`
      SELECT l.team_id, l.driver_id, l.manga_id, l.lane,
             l.lap_time_ms, l.elapsed_ms, l.is_exit, l.is_pit_stop, l.is_ghost, l.is_warmup,
             m.number AS manga_number
      FROM laps l
      JOIN mangas m ON m.id = l.manga_id
      JOIN tandas t ON t.id = m.tanda_id
      WHERE t.race_id = ? AND l.is_ghost = 0
      ORDER BY t.number ASC, m.number ASC, l.elapsed_ms ASC
    `).all(race.id);

    const advByEntity = new Map();
    results.forEach(r => {
      advByEntity.set(`${r.entity_type}_${r.entity_id}`, {
        key:    `${r.entity_type}_${r.entity_id}`,
        name:   r.entity_name,
        color:  r.color,
        lanes:  new Map(),   // lane (pista) -> [laps]  (en slot el carril manda)
        all:    [],
      });
    });
    advancedLaps.forEach(l => {
      const key = l.team_id ? `team_${l.team_id}` : `driver_${l.driver_id}`;
      const e = advByEntity.get(key);
      if (!e) return;
      e.all.push(l);
      if (!e.lanes.has(l.lane)) e.lanes.set(l.lane, []);
      e.lanes.get(l.lane).push(l);
    });

    function stats(laps) {
      // `laps` incluye las warmup (para el TOTAL, como el DS y la matriz); las
      // métricas de ritmo (mejor/media/salidas/tiempo perdido) van sobre `racing`
      // = sin warmup, que no son representativas.
      const racing = laps.filter(l => !l.is_warmup);
      const clean  = racing.filter(l => !l.is_exit);
      const exits  = racing.filter(l => !!l.is_exit);
      const sum  = a => a.reduce((s,l) => s + l.lap_time_ms, 0);
      const min  = a => a.length ? Math.min(...a.map(l => l.lap_time_ms)) : null;
      const avg  = a => a.length ? Math.round(sum(a) / a.length) : null;
      const bestMs   = min(clean);
      const avgAll   = avg(racing);
      const avgClean = avg(clean);
      const ref      = avgClean ?? avgAll ?? 0;
      let lostMs = 0;
      for (const l of exits) { const o = l.lap_time_ms - ref; if (o > 0) lostMs += o; }
      return {
        totalLaps:    laps.length,
        cleanLaps:    clean.length,
        exitCount:    exits.filter(l => !l.is_pit_stop).length,
        pitStopCount: exits.filter(l => l.is_pit_stop).length,
        bestMs, avgAll, avgClean,
        deltaAll:   (bestMs && avgAll  ) ? avgAll   - bestMs : null,
        deltaClean: (bestMs && avgClean) ? avgClean - bestMs : null,
        lostMs,
        lostLapsEquiv: ref > 0 ? +(lostMs / ref).toFixed(2) : 0,
      };
    }

    const advancedStats = [...advByEntity.values()].map(e => {
      const s = stats(e.all);
      // Evolución POR CARRIL (pista): cada equipo corre cada carril una vez, y
      // en slot el carril es lo determinante. Ordenado por nº de carril.
      const perLane = [...e.lanes.entries()]
        .sort((a,b) => a[0] - b[0])
        .map(([lane, laps]) => ({ lane, ...stats(laps) }));
      return { key: e.key, entityName: e.name, color: e.color, ...s, perLane };
    });

    // ── Clasificación de la pole (si la carrera la tuvo) ──────────────────────
    // Se muestra como pestaña extra en resultados: orden por vuelta única, gap
    // al poleman y el mejor marcado. Reutiliza PoleSession.getEntriesSorted.
    let pole = null;
    if (race.has_pole) {
      const PoleSession = require('../models/PoleSession');
      const ps = PoleSession.findByRace(race.id);
      if (ps) {
        const entries = PoleSession.getEntriesSorted(ps.id);
        const timed   = entries.filter(e => e.lap_time_ms != null);
        if (timed.length) {
          const bestMs = timed[0].lap_time_ms;
          let pos = 0;
          pole = {
            lane:       ps.lane,
            status:     ps.status,
            bestMs,
            poleHolder: timed[0].entity_name,
            rows: entries.map(e => ({
              pos:       e.lap_time_ms != null ? ++pos : null,
              name:      e.entity_name,
              lapTimeMs: e.lap_time_ms,
              gapMs:     e.lap_time_ms != null ? e.lap_time_ms - bestMs : null,
            })),
          };
        }
      }
    }

    const advByKey = new Map(advancedStats.map(a => [a.key, a]));
    const highlights = buildRaceHighlights({
      entities: results.map(r => {
        const key = `${r.entity_type}_${r.entity_id}`;
        const a = advByKey.get(key);
        return {
          key, name: r.entity_name,
          consistency: r.raceConsistency, consistencyStdMs: r.raceConsistencyStdMs,
          exitCount: a ? a.exitCount : null,
          perLane: a ? a.perLane.map(p => ({ lane: p.lane, avgClean: p.avgClean, cleanLaps: p.cleanLaps })) : [],
        };
      }),
      laps: progressionRows.map(row => ({
        key: row.team_id ? `team_${row.team_id}` : `driver_${row.driver_id}`,
        mangaId: row.manga_id, tanda: row.tanda_number, manga: row.manga_number, lane: row.lane,
        isExit: !!row.is_exit, isPitStop: !!row.is_pit_stop,
      })),
      pole: pole ? pole.rows : null,
      multiTanda: tandas.length > 1,
    });

    return SessionController._sendResults(req, res, {
      t: req.t, race, results, laneSequence, tandas, LANE_COLORS: LaneColors.forRace(race),
      highlights,
      raceBestLapMs, raceBestEntity, raceBestLane, startLaneByEntity,
      progressionByEntity, positionData, gapData, mangaTimes,
      laneScatter: RaceChartData.laneScatter(race.id),
      advancedStats,
      perOccurrence, occColumns,
      pole,
      driverStats: SessionController._driverStatsForRace(race, results),
      publicView: !!req._publicResults,
    });
  }

  // Pilotos dentro de cada equipo (resistencias): cuánto condujo cada uno y qué
  // hizo, en el orden de la clasificación. null si la carrera no es por equipos o
  // no hay con qué saber quién conducía (ni fichajes ni vueltas con piloto).
  static _driverStatsForRace(race, results) {
    if (race.format !== 'team') return null;
    const db = require('../config/database');
    const hasShifts = db.prepare(
      'SELECT 1 FROM driver_shifts WHERE race_id = ? AND driving_ms > 0 LIMIT 1'
    ).get(race.id);
    const hasLapDrivers = !hasShifts && db.prepare(
      'SELECT 1 FROM laps WHERE race_id = ? AND team_id IS NOT NULL AND driver_id IS NOT NULL LIMIT 1'
    ).get(race.id);
    if (!hasShifts && !hasLapDrivers) return null;

    const { buildDriverStats, sqliteUtcMs } = require('../lib/driverStats');
    const laps = db.prepare(`
      SELECT l.manga_id, l.lane, l.team_id, l.lap_number, l.lap_time_ms, l.timestamp,
             l.is_exit, l.is_pit_stop, l.is_warmup, l.is_estimated, d.name AS driver_name
      FROM laps l
      LEFT JOIN drivers d ON d.id = l.driver_id
      WHERE l.race_id = ? AND l.is_ghost = 0 AND l.manga_id IS NOT NULL AND l.team_id IS NOT NULL
    `).all(race.id);
    for (const l of laps) l.ts_ms = sqliteUtcMs(l.timestamp);
    const shifts = db.prepare(`
      SELECT manga_id, lane, team_id, driver_name, started_at_ms, driving_ms
      FROM driver_shifts WHERE race_id = ? AND team_id IS NOT NULL
    `).all(race.id);

    const stats = buildDriverStats({ laps, shifts, minLapMs: race.min_lap_ms || 0 });
    const teams = results
      .filter(r => r.entity_type === 'team')
      .map((r, i) => {
        const t = stats.teams.get(r.entity_id) || { drivers: [], unassigned: null };
        return { position: i + 1, teamId: r.entity_id, name: r.entity_name, color: r.color,
                 totalLaps: r.total_laps, drivers: t.drivers, unassigned: t.unassigned };
      });
    return { teams, mangasWithShifts: stats.mangasWithShifts, mangasRaced: stats.mangasRaced, fromShifts: !!hasShifts };
  }

  // Renderiza la vista de resultados. En modo export devuelve un HTML
  // AUTOCONTENIDO como descarga (para GitHub Pages / compartir sin PitWall);
  // si no, render normal.
  static _sendResults(req, res, data) {
    const Settori = require('../utils/settori');
    data = { ...data, Settori, comaSectors: Settori.perLap() };
    if (!req._exportMode) return res.render('races/results', data);
    res.render('races/results', { ...data, hideNavbar: true, inlineClubLogo: true }, (err, html) => {
      if (err) { console.error('[export] render error:', err.message); return res.status(500).send(req.t('errors.export_error')); }
      const out = SessionController._inlineForExport(html);
      // index.html → se sube tal cual a un repo y GitHub Pages ya lo sirve.
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="index.html"');
      res.send(out);
    });
  }

  // Convierte el HTML en autónomo: inline del CSS local y quita los assets/JS
  // y la botonera que dependen del servidor. Chart.js y las fuentes (CDN) y los
  // datos embebidos (JSON) se mantienen → funciona offline / en GitHub Pages.
  static _inlineForExport(html) {
    const fs   = require('fs');
    const path = require('path');
    let css = '', chartJs = '';
    try { css     = fs.readFileSync(path.join(__dirname, '../../public/css/style.css'), 'utf8'); } catch {}
    try { chartJs = fs.readFileSync(path.join(__dirname, '../../public/js/chart.umd.min.js'), 'utf8'); } catch {}
    let out = html;
    out = out.replace(/<link[^>]*href="\/css\/style\.css"[^>]*>/i, '<style>\n' + css + '\n</style>');
    out = out.replace(/<script[^>]*src="\/js\/app\.js"[^>]*><\/script>/i, '');
    out = out.replace(/<link[^>]*rel="(?:icon|apple-touch-icon)"[^>]*>\s*/gi, '');
    // /css/fonts.css sirve los .woff2 autoalojados de PitWall (ruta absoluta del
    // servidor): en el export no existen, se queda en la tipografía del sistema.
    out = out.replace(/<link[^>]*href="\/css\/fonts\.css"[^>]*>\s*/i, '');
    // Chart.js está autoalojado (public/js/chart.umd.min.js, no CDN) desde que
    // se quitó la dependencia de internet en circuito: inline de ese script tal
    // cual, no del patrón CDN antiguo (jsdelivr) que ya no se usa en la vista.
    if (chartJs) {
      out = out.replace(/<script[^>]*src="\/js\/chart\.umd\.min\.js"[^>]*><\/script>/i,
        '<script>\n' + chartJs + '\n</script>');
    }
    for (const name of ['gap-by-manga.js', 'lane-scatter.js', 'help-tips.js']) {
      let js = '';
      try { js = fs.readFileSync(path.join(__dirname, '../../public/js', name), 'utf8'); } catch {}
      if (js) out = out.replace('<script src="/js/' + name + '"></script>', () => '<script>\n' + js + '\n</script>');
    }
    out = out.replace(/<link[^>]*fonts\.(?:googleapis|gstatic)\.com[^>]*>\s*/gi, '');
    out = out.replace(/<link[^>]*rel="preconnect"[^>]*>\s*/gi, '');
    // Oculta navegación/botonera/footer (dependen del servidor); deja el análisis.
    out = out.replace(/<\/head>/i,
      '<style>.vt-head__actions,.vt-back-link,.footer,.navbar{display:none!important}</style></head>');
    return out;
  }

  // ── Resultados públicos ────────────────────────────────────────────────────
  // GET /results — landing pública: lista de carreras finalizadas.
  static resultsIndex(req, res) {
    const lang  = req.session?.lang || 'es';
    const races = Race.findAll()
      .filter(r => r.status === 'finished')
      .sort((a, b) => (b.finished_at || b.created_at || '').localeCompare(a.finished_at || a.created_at || ''));
    const db = require('../config/database');
    const mangasByRace = new Map();
    for (const m of db.prepare('SELECT id, race_id FROM mangas').all()) {
      if (!mangasByRace.has(m.race_id)) mangasByRace.set(m.race_id, []);
      mangasByRace.get(m.race_id).push(m.id);
    }
    const circuitName = new Map(require('../models/Circuit').findAll().map(c => [c.id, c.name]));
    const cards = races.map(r => ({
      ...r,
      circuitName: circuitName.get(r.circuit_id) || null,
      mangaCount: (mangasByRace.get(r.id) || []).length,
      ...resultsSummary(r, mangasByRace.get(r.id) || []),
    }));
    res.render('races/results-index', { t: req.t, lang, races: cards });
  }

  // GET /results/:id — resultados públicos de una carrera (misma vista que
  // /races/:id/results pero sin la sección de corrección de vueltas).
  static publicResults(req, res) {
    req._publicResults = true;
    return SessionController.results(req, res);
  }

  // GET /races/:id/results/export.html — descarga un index.html AUTOCONTENIDO
  // de los resultados (gráficos + datos embebidos) listo para subir a GitHub
  // Pages o compartir sin acceso a PitWall.
  static exportResults(req, res) {
    req._exportMode    = true;
    req._publicResults = true;
    return SessionController.results(req, res);
  }

  // GET /races/:id/results/xlsx
  static async excel(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).send(req.t('errors.not_found'));

    // No se exporta con una manga viva (bloquearía el cronometraje).
    if (ExportGuard.isMangaLive()) return ExportGuard.deny(req, res);

    const _exp = ExportGuard.begin();
    try {
      return await SessionController._excelBuild(req, res, race, _exp);
    } catch (err) {
      if (err instanceof ExportGuard.ExportAbortedError) {
        console.log('[SessionController.excel] exportación abortada — arrancó una manga');
        return ExportGuard.deny(req, res);
      }
      throw err;
    } finally {
      ExportGuard.finish(_exp);
    }
  }

  static async _excelBuild(req, res, race, _exp) {
    const aggregate = Lap.aggregateByRace(race.id);

    // Categoría/copa y coche por participante: columnas opcionales que activa la
    // carrera (interruptores del asistente / editar carrera). Apagadas, el Excel
    // sale exactamente como siempre (xN = 0 y ni cabeceras ni celdas).
    const extraHead = [];
    if (race.has_categoria) extraHead.push(req.t('client.common.categoria'));
    if (race.has_coche)     extraHead.push(req.t('common.coche'));
    const xN = extraHead.length;
    const extraVals  = (r) => {
      const v = [];
      if (race.has_categoria) v.push(r.categoria || '');
      if (race.has_coche)     v.push(r.coche || '');
      return v;
    };
    const blankExtra = () => Array(xN).fill('');

    // Tiempos, porcentajes y recuentos van como NÚMEROS con formato de celda:
    // se pueden ordenar y sumar, y el separador decimal lo pone el Excel de
    // quien lo abre. Lo que acompaña al número («(3)», «(P6)», «★») va en el
    // formato (`numFmt`), no en el valor.
    const sec = (ms) => ms == null ? null : Math.round(ms) / 1000;
    const pct = (p) => p == null ? null : Math.round(p * 10) / 1000;
    const F_SEC   = '0.000';
    const F_PCT   = '0.0%';
    const lit = (s) => '"' + String(s).replace(/"/g, '') + '"';
    const numLocale = localeFor(req.query.lang || req.lang || 'es');
    const secText = (ms) => (ms / 1000).toLocaleString(numLocale, { minimumFractionDigits: 3, maximumFractionDigits: 3 });

    // ── Style palette ────────────────────────────────────────────────────────
    const COL = {
      header:    'FF161B22',   // dark slate
      headerFg:  'FFFFFFFF',
      gold:      'FFFBBF24',
      silver:    'FFD1D5DB',
      bronze:    'FFD97706',
      best:      'FF7EE787',   // green for fastest cells
      worstBg:   'FFFFF1F0',
      raceBest:  'FFFEF3C7',   // highlight for global fastest
      band:      'FFF6F8FA',
      rowTotal:  'FFEEF1F4',   // light gray — entity total row
      rowBest:   'FFE7F8EC',   // light green — fastest row
      rowAvg:    'FFFFFBE6',   // light yellow — average row
      rowExits:  'FFFDECEC',   // light red — exits row
      muted:     'FF6E7681',
      exit:      'FFF85149',
      border:    'FFD0D7DE',
      accent:    'FF1F6FEB',   // azul de marca para la banda de subtítulo
      footerBg:  'FFF6F8FA',
    };
    const thinBorder = {
      top:    { style: 'thin', color: { argb: COL.border } },
      left:   { style: 'thin', color: { argb: COL.border } },
      bottom: { style: 'thin', color: { argb: COL.border } },
      right:  { style: 'thin', color: { argb: COL.border } },
    };
    const fillSolid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
    const headerStyle = {
      font: { bold: true, color: { argb: COL.headerFg }, size: 11 },
      fill: fillSolid(COL.header),
      alignment: { horizontal: 'center', vertical: 'middle' },
      border: thinBorder,
    };
    const podiumFill = (pos) => pos === 1 ? fillSolid(COL.gold) : pos === 2 ? fillSolid(COL.silver) : pos === 3 ? fillSolid(COL.bronze) : null;
    const applyBorder = (ws, range) => {
      ws.getCell(range).border = thinBorder;
    };

    // Terminada la fase de consultas y consistencia (bloqueante, una sola vez):
    // cede el event loop y aborta si entretanto ha arrancado una manga.
    await ExportGuard.tick(_exp);

    require('../utils/exceljsFixes');
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator       = 'PitWall';
    wb.company       = 'PitWall';
    wb.title         = race.name;
    wb.lastModifiedBy = 'PitWall';
    wb.created       = new Date();

    // Logo de la app para incrustarlo en la cabecera de cada hoja (opcional: si
    // no se puede leer, se sigue sin logo).
    const _fs   = require('fs');
    const _path = require('path');
    let logoId = null;
    try {
      const logoBuf = _fs.readFileSync(_path.join(__dirname, '../../build/icon.png'));
      logoId = wb.addImage({ buffer: logoBuf, extension: 'png' });
    } catch (e) { /* sin logo */ }

    // Date shown in header: prefer finished_at, fall back to started_at, then created_at
    const raceDateRaw = race.finished_at || race.started_at || race.created_at;
    const raceDate = raceDateRaw ? new Date(raceDateRaw) : null;
    const raceDateStr = raceDate
      ? raceDate.toLocaleString(localeFor(req.query.lang || req.lang || 'es'), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    const titleLabel = req.t('common.carrera');
    const dateLabel  = req.t('session.fecha');

    // Adds 2 header rows (title + date) to a sheet across `cols` columns
    // Subtítulo: tipo · formato · fecha (lo que haya).
    const _fmtType = race.type ? String(race.type).charAt(0).toUpperCase() + String(race.type).slice(1) : null;
    const _fmtFormat = race.format === 'team' ? (req.t('common.equipos'))
                     : race.format === 'individual' ? (req.t('races.format.individual')) : null;
    const subParts = [_fmtType, _fmtFormat, raceDateStr].filter(Boolean);
    const subLine  = subParts.join('   ·   ');

    function addRaceHeader(ws, cols) {
      addClubBand(wb, ws, cols);
      // ── Banda de título (oscura) con el logo de PitWall a la derecha ──────
      const r1 = ws.addRow([race.name]);
      r1.height = 40;
      ws.mergeCells(r1.number, 1, r1.number, cols);
      const c1 = r1.getCell(1);
      c1.font = { name: 'Calibri', bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
      c1.fill = fillSolid(COL.header);
      c1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      if (logoId != null) {
        // Logo anclado a la ESQUINA de la última columna de la banda del título.
        // Anclaje ENTERO (sin fracciones): con anchos de columna personalizados,
        // un anclaje fraccional ExcelJS lo recalcula mal y acaba tapando contenido.
        ws.addImage(logoId, {
          tl: { col: Math.max(0, cols - 1), row: r1.number - 1 },
          ext: { width: 30, height: 30 },
          editAs: 'oneCell',
        });
      }

      // ── Banda de subtítulo (acento azul) ─────────────────────────────────
      const r2 = ws.addRow([subLine || race.name]);
      r2.height = 20;
      ws.mergeCells(r2.number, 1, r2.number, cols);
      const c2 = r2.getCell(1);
      c2.font = { name: 'Calibri', size: 10, color: { argb: 'FFFFFFFF' } };
      c2.fill = fillSolid(COL.accent);
      c2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

      ws.addRow([]);
    }

    // ── Sheet 1 — Clasificación ─────────────────────────────────────────────
    // Desempate oficial (igual que /results): vueltas → coma última manga →
    // tiempo total → mejor vuelta. Antes ordenaba solo por mejor vuelta, así que
    // el Excel salía en distinto orden que la pantalla en los empates a vueltas.
    const byTotal = [...aggregate].sort((a,b) => b.total_laps - a.total_laps
      || compareLastManga(a, b)
      || (a.total_time_ms||Infinity) - (b.total_time_ms||Infinity)
      || (a.best_lap_ms||Infinity) - (b.best_lap_ms||Infinity));
    // Filas de título que se repiten arriba en cada página impresa, por hoja,
    // y hojas de tabla plana que llevan autofiltro (desde su cabecera).
    const printTitles = new Map();
    const autoFilterFrom = new Map();

    const s1 = wb.addWorksheet(req.t('common.clasificacion'));
    // Puesto dentro de la categoría (sin distinguir mayúsculas: en las
    // inscripciones conviven «GT3 RESISBARNA» y «GT3 Resisbarna»).
    const catKey = (r) => String(r.categoria || '').trim().toUpperCase();
    const posInCat = new Map();
    if (race.has_categoria) {
      const seen = new Map();
      byTotal.forEach(r => {
        const k = catKey(r);
        if (!k) return;
        seen.set(k, (seen.get(k) || 0) + 1);
        posInCat.set(r, seen.get(k));
      });
    }
    const catHead = race.has_categoria ? [req.t('results.excel_pos_cat')] : [];
    const cN = catHead.length;
    const s1Cols = 9 + xN + cN;
    s1.columns = [{ width: 5 }, { width: 30 }, ...extraHead.map(() => ({ width: 18 })), ...catHead.map(() => ({ width: 9 })),
                   { width: 10 }, { width: 10 }, { width: 10 }, { width: 12 }, { width: 12 }, { width: 9 }, { width: 9 }];
    addRaceHeader(s1, s1Cols);
    const s1Header = s1.addRow(['#', req.t('tv.piloto_equipo'), ...extraHead, ...catHead, req.t('session.total_vueltas'),
      req.t('results.excel_dif_lider'), req.t('results.excel_dif_anterior'),
      req.t('common.mejor_vuelta'), req.t('session.vuelta_media'), req.t('_drivers-panel.const'), req.t('_admin.mangas')]);
    s1Header.height = 30;
    s1Header.eachCell(c => { Object.assign(c, headerStyle); c.alignment = { ...headerStyle.alignment, wrapText: true }; });
    s1.views = [{ state: 'frozen', ySplit: s1Header.number, xSplit: 2 }];
    printTitles.set(s1, [s1Header.number, s1Header.number]);
    autoFilterFrom.set(s1, s1Header.number);
    // La consistencia de carrera se calcula más abajo (con la hoja Resultados):
    // sus celdas se rellenan entonces.
    const s1ConsCells = [];
    const raceBest = byTotal.reduce((m, r) => r.best_lap_ms != null && (m == null || r.best_lap_ms < m) ? r.best_lap_ms : m, null);
    const cLaps = 3 + xN + cN;
    // Diferencia en vueltas (negativa); «=» si van empatados a vueltas.
    const F_GAP = '0;-0;"="';
    byTotal.forEach((r, i) => {
      const leader = byTotal[0], prev = byTotal[i - 1];
      const row = s1.addRow([i+1, r.entity_name, ...extraVals(r), ...(cN ? [posInCat.get(r) || null] : []), r.total_laps,
        i > 0 ? r.total_laps - leader.total_laps : null,
        i > 0 ? r.total_laps - prev.total_laps : null,
        sec(r.best_lap_ms), sec(r.avg_lap_ms), null, r.mangas_raced]);
      s1ConsCells.push([row.getCell(cLaps + 5), r]);
      const fill = podiumFill(i+1);
      row.eachCell({ includeEmpty: true }, c => {
        c.border = thinBorder;
        if (fill) c.fill = fill;
        if (fill && i < 3) c.font = { bold: true };
      });
      for (let k = cLaps; k <= s1Cols; k++) row.getCell(k).alignment = { horizontal: 'center' };
      row.getCell(cLaps).font = { bold: true };
      row.getCell(cLaps + 1).numFmt = F_GAP;
      row.getCell(cLaps + 2).numFmt = F_GAP;
      row.getCell(cLaps + 3).numFmt = F_SEC;
      row.getCell(cLaps + 4).numFmt = F_SEC;
      row.getCell(cLaps + 5).numFmt = F_PCT;
      if (cN) {
        const pc = row.getCell(3 + xN);
        pc.alignment = { horizontal: 'center' };
        if (posInCat.get(r) === 1) pc.font = { bold: true, color: { argb: 'FF0969DA' } };
      }
      if (i % 2 === 1 && !fill) row.eachCell({ includeEmpty: true }, c => c.fill = fillSolid(COL.band));
      if (raceBest != null && r.best_lap_ms === raceBest) {
        const bc = row.getCell(cLaps + 3);
        bc.font = { bold: true, color: { argb: 'FF1A7F37' } };
        bc.numFmt = F_SEC + lit(' ★');
      }
    });

    // ── Hoja «Por carril» (como la pestaña de Resultados) ───────────────────
    // Participante · vueltas · sector · vueltas y mejor tiempo en cada carril, en
    // el orden de la clasificación. El mejor tiempo de cada carril, resaltado.
    {
      const Settori = require('../utils/settori');
      const per = Settori.perLap();
      const perLaneOf = new Map(byTotal.map(r => [r, Lap.perLaneByEntity(race.id, r.entity_id, r.entity_type)]));
      const laneSet = new Set();
      for (let l = 1; l <= (race.lanes_count || 0); l++) laneSet.add(l);
      perLaneOf.forEach(pls => pls.forEach(pl => { if (pl.lane > 0) laneSet.add(pl.lane); }));
      const lanes = [...laneSet].sort((a, b) => a - b);
      const ab = req.t('results.por_carril_abrev');
      const sL = wb.addWorksheet(req.t('results.por_carril_hoja'));
      sL.columns = [{ width: 5 }, { width: 30 }, ...extraHead.map(() => ({ width: 18 })),
                    { width: 9 }, { width: 9 }, ...lanes.map(() => ({ width: 9 })), ...lanes.map(() => ({ width: 11 }))];
      addRaceHeader(sL, 4 + xN + lanes.length * 2);
      const sLHeader = sL.addRow(['#', req.t('tv.piloto_equipo'), ...extraHead,
        req.t('results.por_carril_vueltas'), req.t('results.por_carril_sector'),
        ...lanes.map(l => `${req.t('results.por_carril_vueltas')} ${ab}${l}`),
        ...lanes.map(l => `${req.t('results.por_carril_mejor')} ${ab}${l}`)]);
      sLHeader.height = 30;
      sLHeader.eachCell(c => { Object.assign(c, headerStyle); c.alignment = { ...(c.alignment || {}), wrapText: true, horizontal: 'center', vertical: 'middle' }; });
      sL.views = [{ state: 'frozen', ySplit: sLHeader.number, xSplit: 2 }];
      printTitles.set(sL, [sLHeader.number, sLHeader.number]);
      autoFilterFrom.set(sL, sLHeader.number);
      const fastest = {};
      perLaneOf.forEach(pls => pls.forEach(pl => {
        if (pl.best_ms != null && (fastest[pl.lane] == null || pl.best_ms < fastest[pl.lane])) fastest[pl.lane] = pl.best_ms;
      }));
      byTotal.forEach((r, i) => {
        const byLane = {};
        (perLaneOf.get(r) || []).forEach(pl => { byLane[pl.lane] = pl; });
        const hasSect = r.last_manga_coma > 0 || r.last_manga_coma_manual;
        const row = sL.addRow([i + 1, r.entity_name, ...extraVals(r), r.total_laps,
          hasSect ? Settori.fromComa(r.last_manga_coma, per) : '',
          ...lanes.map(l => byLane[l] ? byLane[l].laps : ''),
          ...lanes.map(l => byLane[l] ? sec(byLane[l].best_ms) : null)]);
        lanes.forEach((l, k) => { row.getCell(5 + xN + lanes.length + k).numFmt = F_SEC; });
        const fill = podiumFill(i + 1);
        row.eachCell({ includeEmpty: true }, c => {
          c.border = thinBorder;
          c.alignment = { horizontal: 'center' };
          if (fill) c.fill = fill;
          if (fill && i < 3) c.font = { bold: true };
        });
        row.getCell(2).alignment = { horizontal: 'left' };
        for (let k = 0; k < xN; k++) row.getCell(3 + k).alignment = { horizontal: 'left' };
        row.getCell(3 + xN).font = { bold: true };
        if (r.last_manga_coma_manual) row.getCell(4 + xN).font = { bold: true, color: { argb: 'FF1F6FEB' } };
        lanes.forEach((l, k) => {
          const b = byLane[l] ? byLane[l].best_ms : null;
          if (b != null && b === fastest[l]) row.getCell(5 + xN + lanes.length + k).font = { bold: true, color: { argb: 'FF1A7F37' } };
        });
        if (i % 2 === 1 && !fill) row.eachCell({ includeEmpty: true }, c => c.fill = fillSolid(COL.band));
      });
    }

    // ── Sheet 2 — Mejor vuelta ──────────────────────────────────────────────
    const byBest = [...aggregate].filter(r => r.best_lap_ms).sort((a,b) => a.best_lap_ms - b.best_lap_ms);
    const s2 = wb.addWorksheet(req.t('common.mejor_vuelta'));
    s2.columns = [{ width: 5 }, { width: 30 }, ...extraHead.map(() => ({ width: 18 })), { width: 14 }, { width: 14 }];
    addRaceHeader(s2, 4 + xN);
    const s2Header = s2.addRow(['#', req.t('tv.piloto_equipo'), ...extraHead, req.t('common.mejor_vuelta'), req.t('session.total_vueltas')]);
    s2Header.height = 22;
    s2Header.eachCell(c => Object.assign(c, headerStyle));
    s2.views = [{ state: 'frozen', ySplit: s2Header.number }];
    printTitles.set(s2, [s2Header.number, s2Header.number]);
    autoFilterFrom.set(s2, s2Header.number);
    byBest.forEach((r, i) => {
      const row = s2.addRow([i+1, r.entity_name, ...extraVals(r), sec(r.best_lap_ms), r.total_laps]);
      row.getCell(3 + xN).numFmt = F_SEC;
      const fill = podiumFill(i+1);
      row.eachCell({ includeEmpty: true }, c => {
        c.border = thinBorder;
        if (fill) c.fill = fill;
        if (fill) c.font = { bold: true };
      });
      row.getCell(3 + xN).font = { bold: true, color: { argb: 'FF1A7F37' } };
      if (i % 2 === 1 && !fill) row.eachCell({ includeEmpty: true }, c => c.fill = fillSolid(COL.band));
    });

    // ── Sheet 3 — Por carril ────────────────────────────────────────────────
    // Desglosado por (carril, manga) — no por carril solo — para que una
    // entidad que repite carril (race.passes>1 || race.lane_repeat>1) aparezca
    // en filas separadas por manga, igual que en pantalla, en vez de sumarse
    // en una única fila por carril.
    const s3 = wb.addWorksheet(req.t('session.por_carril'));
    s3.columns = [{ width: 30 }, { width: 8 }, { width: 10 }, { width: 10 }, { width: 12 }, { width: 12 }, { width: 10 }];
    addRaceHeader(s3, 7);
    const s3Header = s3.addRow([req.t('tv.piloto_equipo'), req.t('client.common.carril'), req.t('common.manga'), req.t('client.common.vueltas'), req.t('client.common.mejor'), req.t('client.common.media'), req.t('client.common.salidas')]);
    s3Header.height = 22;
    s3Header.eachCell(c => Object.assign(c, headerStyle));
    s3.views = [{ state: 'frozen', ySplit: s3Header.number }];
    printTitles.set(s3, [s3Header.number, s3Header.number]);
    autoFilterFrom.set(s3, s3Header.number);
    aggregate.forEach(r => {
      const perLaneManga = Lap.perLaneMangaByEntity(race.id, r.entity_id, r.entity_type);
      perLaneManga.forEach(pl => {
        const row = s3.addRow([r.entity_name, pl.lane, pl.manga_number, pl.laps, sec(pl.best_ms), sec(pl.avg_ms), pl.exit_count || 0]);
        row.eachCell(c => c.border = thinBorder);
        row.getCell(5).numFmt = F_SEC;
        row.getCell(6).numFmt = F_SEC;
        row.getCell(5).font = { color: { argb: 'FF1A7F37' }, bold: true };
        if (pl.exit_count > 0) row.getCell(7).font = { color: { argb: COL.exit }, bold: true };
      });
    });

    // ── Hoja «Pilotos» (resistencias por equipos con fichaje) ───────────────
    const driverStats = SessionController._driverStatsForRace(race, aggregate);
    if (driverStats) {
      const sP = wb.addWorksheet(req.t('results.pilotos'));
      sP.columns = [{ width: 5 }, { width: 26 }, { width: 26 }, { width: 11 }, { width: 8 }, { width: 9 },
                    { width: 8 }, { width: 11 }, { width: 11 }, { width: 9 }, { width: 9 }, { width: 7 }];
      addRaceHeader(sP, 12);
      if (driverStats.fromShifts && driverStats.mangasWithShifts < driverStats.mangasRaced) {
        const note = sP.addRow([req.t('_drivers-panel.fichaje_cubre', { n: driverStats.mangasWithShifts, m: driverStats.mangasRaced })
          + '. ' + req.t('_drivers-panel.nota_sin_fichar')]);
        note.getCell(1).font = { italic: true, color: { argb: 'FF6E7681' } };
      }
      const pHead = sP.addRow(['#', req.t('common.equipo'), req.t('_drivers-panel.piloto'), req.t('_drivers-panel.al_volante'),
        req.t('_drivers-panel.mangas'), req.t('client.common.vueltas'), req.t('_drivers-panel.vph'), req.t('_drivers-panel.mejor'),
        req.t('_drivers-panel.media'), req.t('_drivers-panel.const'), req.t('_drivers-panel.salidas'), req.t('_drivers-panel.pits')]);
      pHead.height = 22;
      pHead.eachCell(c => Object.assign(c, headerStyle));
      sP.views = [{ state: 'frozen', ySplit: pHead.number }];
      printTitles.set(sP, [pHead.number, pHead.number]);
      autoFilterFrom.set(sP, pHead.number);
      // Duración de Excel (fracción de día), redondeada al minuto.
      const fmtDrive = (ms) => ms ? Math.round(ms / 60000) / 1440 : null;
      driverStats.teams.forEach(tm => {
        const rows = tm.unassigned ? [...tm.drivers, { ...tm.unassigned, name: req.t('_drivers-panel.sin_fichar') }] : tm.drivers;
        rows.forEach(d => {
          const row = sP.addRow([tm.position, tm.name, d.name, fmtDrive(d.drivingMs), d.mangas || '', d.laps,
            d.lapsPerHour != null ? Math.round(d.lapsPerHour * 10) / 10 : null, sec(d.bestMs),
            sec(d.avgMs), pct(d.consistency), d.exits || 0, d.pits || 0]);
          row.eachCell(c => c.border = thinBorder);
          row.getCell(4).numFmt = '[h]:mm';
          row.getCell(7).numFmt = '0.0';
          row.getCell(8).numFmt = F_SEC;
          row.getCell(9).numFmt = F_SEC;
          row.getCell(10).numFmt = F_PCT;
          if (!tm.drivers.includes(d)) row.eachCell(c => c.font = { italic: true, color: { argb: 'FF6E7681' } });
        });
      });
    }

    // ── Sheet 4 — Comparativa (PDF style with colors) ───────────────────────
    const laneSeq = (Race.getLaneSequence(race) || []).filter(l => l > 0);
    const entityData = aggregate.map(r => ({
      ...r,
      perLane: Lap.perLaneByEntity(race.id, r.entity_id, r.entity_type)
    }));
    let raceBestLapMs = null, raceBestEntity = null, raceBestLane = null;
    for (const r of entityData) {
      for (const pl of r.perLane) {
        if (pl.best_ms != null && (raceBestLapMs == null || pl.best_ms < raceBestLapMs)) {
          raceBestLapMs = pl.best_ms; raceBestEntity = r.entity_name; raceBestLane = pl.lane;
        }
      }
    }
    const byTotalM = [...entityData].sort((a,b) => b.total_laps - a.total_laps
      || compareLastManga(a, b)
      || (a.total_time_ms||Infinity) - (b.total_time_ms||Infinity)
      || (a.best_lap_ms||Infinity) - (b.best_lap_ms||Infinity));

    // ── Modo OCURRENCIA (pasadas / repetir-carril) ─────────────────────────
    // Igual que en /results (results.ejs "Modo OCURRENCIA"): si el mismo
    // carril se corre en varias mangas (race.passes>1 || race.lane_repeat>1),
    // cada manga es su propia columna ("Pista N · 1ª", "Pista N · 2ª") en vez
    // de sumarse en una sola celda "Pista N". Sin repetición no cambia nada.
    const perOccurrence = (race.passes > 1) || (race.lane_repeat > 1);
    let occColumns = null;
    if (perOccurrence) {
      const occCountByLane = new Map();
      entityData.forEach(r => {
        const rows = Lap.perLaneMangaByEntity(race.id, r.entity_id, r.entity_type);
        const byLane = new Map();
        rows.forEach(row => {
          if (!byLane.has(row.lane)) byLane.set(row.lane, []);
          byLane.get(row.lane).push(row);
        });
        r.occByKey = {};              // `${lane}-${occ}` -> fila (lane, manga_id, manga_number, laps, best_ms...)
        byLane.forEach((laneRows, lane) => {
          const K = laneRows.length;
          if (K > (occCountByLane.get(lane) || 0)) occCountByLane.set(lane, K);
          laneRows.forEach((row, i) => { r.occByKey[`${lane}-${i + 1}`] = row; });
        });
      });
      const seqLanes = [];
      const seen = new Set();
      laneSeq.forEach(l => { if (!seen.has(l) && occCountByLane.has(l)) { seen.add(l); seqLanes.push(l); } });
      [...occCountByLane.keys()].sort((a,b) => a - b).forEach(l => { if (!seen.has(l)) { seen.add(l); seqLanes.push(l); } });
      const ordinal = ['1ª','2ª','3ª','4ª','5ª','6ª','7ª','8ª'];
      occColumns = [];
      seqLanes.forEach(lane => {
        const K = occCountByLane.get(lane) || 1;
        for (let occ = 1; occ <= K; occ++) {
          occColumns.push({
            lane, occ, occCount: K, key: `${lane}-${occ}`,
            label: K > 1 ? `${req.t('results.pista')} ${lane} · ${ordinal[occ - 1] || (occ + 'ª')}` : `${req.t('results.pista')} ${lane}`,
          });
        }
      });
    }
    // Columnas unificadas: en modo ocurrencia son (carril, manga); si no, una
    // por carril (occ siempre 1 — mismo resultado que antes de este cambio).
    const columns = perOccurrence ? occColumns : laneSeq.map(l => ({
      lane: l, occ: 1, occCount: 1, key: l, label: `${req.t('results.pista')} ${l}`,
    }));
    function cellFor(r, col) {
      return perOccurrence ? (r.occByKey && r.occByKey[col.key]) || null
                            : (r.perLane.find(pl => pl.lane === col.lane) || null);
    }

    // ── Consistencia (misma métrica que en la web: banda ±1.5% por manga) ─────
    // perLaneByEntity/perLaneMangaByEntity no traen consistencia: se calcula
    // aquí sobre las vueltas limpias de la carrera (sin salidas/pits, sin
    // estimadas): por celda (entidad×carril), por celda de ocurrencia
    // (entidad×carril×manga, solo en modo ocurrencia) y de carrera (por entidad).
    {
      const dbc = require('../config/database');
      const minLap = race.min_lap_ms || 0;
      const eligibleRows = dbc.prepare(`
        SELECT
          CASE WHEN l.team_id IS NOT NULL THEN 'team_'||l.team_id ELSE 'driver_'||l.driver_id END AS key,
          l.lane AS lane,
          l.manga_id AS manga_id,
          l.lap_time_ms AS t
        FROM laps l
        JOIN mangas m ON m.id = l.manga_id
        JOIN tandas tt ON tt.id = m.tanda_id
        WHERE tt.race_id = ?
          AND l.is_ghost = 0 AND l.is_warmup = 0 AND l.is_estimated = 0
          AND l.is_exit = 0
          AND l.lap_number > 1 AND l.lap_time_ms >= ${minLap}
      `).all(race.id);

      const cellStints = new Map();  // `${key}|${lane}` -> Map(manga_id -> [t])
      const raceStints = new Map();  // key -> Map(manga_id -> [t])
      for (const row of eligibleRows) {
        let rs = raceStints.get(row.key);
        if (!rs) { rs = new Map(); raceStints.set(row.key, rs); }
        let rst = rs.get(row.manga_id);
        if (!rst) { rst = []; rs.set(row.manga_id, rst); }
        rst.push(row.t);
        const ck = `${row.key}|${row.lane}`;
        let cs = cellStints.get(ck);
        if (!cs) { cs = new Map(); cellStints.set(ck, cs); }
        let cst = cs.get(row.manga_id);
        if (!cst) { cst = []; cs.set(row.manga_id, cst); }
        cst.push(row.t);
      }

      entityData.forEach(r => {
        const key = r.entity_type === 'team' ? `team_${r.entity_id}` : `driver_${r.entity_id}`;
        (r.perLane || []).forEach(pl => {
          const stints = cellStints.get(`${key}|${pl.lane}`);
          const c = stintConsistency(stints ? stints.values() : []);
          pl.consistency = c ? c.pct : null;
        });
        if (perOccurrence && r.occByKey) {
          Object.values(r.occByKey).forEach(cell => {
            const stints = cellStints.get(`${key}|${cell.lane}`);
            const c = stintConsistency([stints && stints.get(cell.manga_id)]);
            cell.consistency = c ? c.pct : null;
          });
        }
        const stints = raceStints.get(key);
        const cs = stintConsistency(stints ? stints.values() : []);
        r.raceConsistency = cs ? cs.pct : null;
      });
      const consByKey = new Map(entityData.map(r => [`${r.entity_type}_${r.entity_id}`, r.raceConsistency]));
      s1ConsCells.forEach(([cell, r]) => { cell.value = pct(consByKey.get(`${r.entity_type}_${r.entity_id}`)); });
    }

    // Starting lane per entity — first non-rest assignment in tanda+manga order
    const db = require('../config/database');
    const startRows = db.prepare(`
      SELECT ml.lane, ml.team_id, ml.driver_id
      FROM manga_lanes ml
      JOIN mangas m ON m.id = ml.manga_id
      JOIN tandas t ON t.id = m.tanda_id
      WHERE t.race_id = ? AND ml.is_rest = 0
      ORDER BY t.number ASC, m.number ASC, ml.lane ASC
    `).all(race.id);
    const startLaneByEntity = {};
    startRows.forEach(r => {
      const key = r.team_id ? `team_${r.team_id}` : `driver_${r.driver_id}`;
      if (startLaneByEntity[key] == null) startLaneByEntity[key] = r.lane;
    });

    const s4 = wb.addWorksheet(req.t('results.tab_resultados'), {
      properties: { outlineProperties: { summaryBelow: false, summaryRight: false } }
    });
    // Que "Resultados" sea la PRIMERA pestaña (y la que se abre) aunque se cree
    // la 4ª. El resto conserva su orden (orderNo por defecto es el de creación).
    s4.orderNo = 0;
    wb.views = [{ activeTab: 0, firstSheet: 0 }];
    const numLaneCols = columns.length;
    // Columnas: # · nombre · (categoría · coche) · 1ª pista · vueltas · pistas.
    const cStart = 3 + xN;
    const cTotal = 4 + xN;
    const cLane  = (idx) => 5 + xN + idx;
    const lastCol = 4 + xN + numLaneCols;
    s4.columns = [
      { width: 5 },   // #
      { width: 28 },  // name / label
      ...extraHead.map(() => ({ width: 18 })),   // categoría / coche (opcionales)
      { width: 8 },   // 1ª pista
      { width: 12 },  // total / per-row value
      ...columns.map(() => ({ width: 12 })),
    ];
    addRaceHeader(s4, lastCol);

    // Banner row: TODO el texto en una sola celda combinada (A..última) para que
    // la etiqueta no se recorte en la columna A (que es estrecha).
    if (raceBestLapMs != null) {
      const bannerText = `⚡ ${req.t('results.vuelta_rapida_de_la_carrera')}:  `
        + `${secText(raceBestLapMs)} s — ${raceBestEntity} (${req.t('results.pista')} ${raceBestLane})`;
      s4.addRow([bannerText]);
      const r = s4.lastRow;
      r.height = 26;
      s4.mergeCells(r.number, 1, r.number, lastCol);
      const c = r.getCell(1);
      c.fill = fillSolid(COL.gold);
      c.font = { bold: true, size: 12, color: { argb: 'FF1A1A1A' } };
      c.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      s4.addRow([]);
    }

    // Header
    const headerRow = s4.addRow(['#', req.t('common.equipo_piloto'), ...extraHead, req.t('results.excel_primera_pista'),
      req.t('client.common.vueltas'), ...columns.map(col => col.label)]);
    headerRow.height = 30;
    headerRow.eachCell(c => { Object.assign(c, headerStyle); c.alignment = { ...headerStyle.alignment, wrapText: true }; });
    s4.views = [{ state: 'frozen', ySplit: headerRow.number, xSplit: 2 }];
    printTitles.set(s4, [headerRow.number, headerRow.number]);

    const startLaneFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDBEAFE' } }; // light blue
    const startLaneBorder = {
      top:    { style: 'thin',   color: { argb: COL.border } },
      left:   { style: 'medium', color: { argb: 'FF58A6FF' } },
      bottom: { style: 'thin',   color: { argb: COL.border } },
      right:  { style: 'thin',   color: { argb: COL.border } },
    };

    // ── Rank por VUELTAS dentro de cada columna (misma lógica que results.ejs
    // rankByLaps): más vueltas = mejor; empate se rompe por menor media.
    const keyOf = r => `${r.entity_type}_${r.entity_id}`;
    function rankByLaps(entries) {
      const m = {};
      const better = (o, e) => o.laps > e.laps
        || (o.laps === e.laps && o.avg != null && (e.avg == null || o.avg < e.avg));
      entries.forEach(e => { m[e.key] = 1 + entries.filter(o => better(o, e)).length; });
      return m;
    }
    const colLapRank = {};
    columns.forEach(col => {
      const entries = byTotalM
        .map(r => { const c = cellFor(r, col);
                    return c && c.laps != null ? { key: keyOf(r), laps: c.laps, avg: c.avg_ms } : null; })
        .filter(Boolean);
      colLapRank[col.key] = rankByLaps(entries);
    });

    byTotalM.forEach((r, i) => {
      const totalExits = r.perLane.reduce((s,pl)=>s+(pl.exit_count||0),0);
      const totalPits  = r.perLane.reduce((s,pl)=>s+(pl.pit_stop_count||0),0);
      const startLane  = startLaneByEntity[`${r.entity_type}_${r.entity_id}`];
      const startColIdx = startLane != null ? columns.findIndex(col => col.lane === startLane && col.occ === 1) : -1;
      const pos = i+1;
      const podium = podiumFill(pos);
      const cells = columns.map(col => cellFor(r, col));
      const blank = () => [...blankExtra(), null];
      // Fila de detalle: estilo común, etiqueta en gris y la pista de salida marcada.
      const detailRow = (row, { fill, font }) => {
        row.outlineLevel = 1;
        row.eachCell({ includeEmpty: true }, c => {
          c.border = thinBorder;
          c.alignment = { horizontal: 'center' };
          if (font) c.font = font;
          c.fill = fillSolid(fill);
        });
        row.getCell(2).alignment = { horizontal: 'left' };
        if (startColIdx >= 0) row.getCell(cLane(startColIdx)).border = startLaneBorder;
      };

      // Fila del participante: vueltas por pista, con su puesto en esa pista en el formato.
      const rowA = s4.addRow([pos, r.entity_name, ...extraVals(r), startLane != null ? startLane : null, r.total_laps,
        ...cells.map(c => c && c.laps != null ? c.laps : null)]);
      rowA.height = 20;
      rowA.eachCell({ includeEmpty: true }, c => {
        c.border = thinBorder;
        c.font = { bold: true, size: 11 };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.fill = fillSolid(COL.rowTotal);
      });
      rowA.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
      for (let k = 0; k < xN; k++) rowA.getCell(3 + k).alignment = { horizontal: 'left', vertical: 'middle' };
      rowA.getCell(cStart).numFmt = lit('P') + '0';
      rowA.getCell(cStart).font = { bold: true, size: 10, color: { argb: 'FF0969DA' } };
      columns.forEach((col, idx) => {
        const rank = colLapRank[col.key] ? colLapRank[col.key][keyOf(r)] : null;
        if (rank && cells[idx] && cells[idx].laps != null) rowA.getCell(cLane(idx)).numFmt = '0' + lit(` (${rank})`);
      });
      if (podium) {
        rowA.getCell(1).fill = podium;
        rowA.getCell(2).fill = podium;
        rowA.getCell(cTotal).fill = podium;
      }
      rowA.getCell(cTotal).font = { bold: true, size: 12, color: { argb: pos === 1 ? 'FF8A6D00' : pos === 2 ? 'FF374151' : pos === 3 ? 'FFFFFFFF' : 'FF0969DA' } };

      if (startColIdx >= 0) {
        const cell = rowA.getCell(cLane(startColIdx));
        cell.fill   = startLaneFill;
        cell.border = startLaneBorder;
      }

      // Vuelta rápida: la de la carrera lleva ★; el total dice en qué pista fue.
      const bestLapPl = r.best_lap_ms != null ? r.perLane.find(pl => pl.best_ms === r.best_lap_ms) : null;
      const rowB = s4.addRow([null, `⚡ ${req.t('session.vuelta_rapida')}`, ...blank(), sec(r.best_lap_ms),
        ...cells.map(c => c ? sec(c.best_ms) : null)]);
      detailRow(rowB, { fill: COL.rowBest, font: { color: { argb: 'FF1A7F37' }, bold: true } });
      rowB.getCell(2).font = { color: { argb: COL.muted }, italic: true };
      rowB.getCell(cTotal).numFmt = bestLapPl ? F_SEC + lit(` (P${bestLapPl.lane})`) : F_SEC;
      cells.forEach((c, idx) => {
        const cell = rowB.getCell(cLane(idx));
        cell.numFmt = F_SEC;
        if (c && c.best_ms != null && c.best_ms === raceBestLapMs) {
          cell.fill = fillSolid(COL.raceBest);
          cell.font = { bold: true, color: { argb: 'FF8A6D00' }, size: 12 };
          cell.numFmt = F_SEC + lit(' ★');
        }
      });

      // Media: la general en el total y, en negrita, la pista con mejor media.
      let bestAvgIdx = -1;
      cells.forEach((c, idx) => {
        if (c && c.avg_ms != null && (bestAvgIdx < 0 || c.avg_ms < cells[bestAvgIdx].avg_ms)) bestAvgIdx = idx;
      });
      const rowC = s4.addRow([null, req.t('client.common.media'), ...blank(), sec(r.avg_lap_ms),
        ...cells.map(c => c ? sec(c.avg_ms) : null)]);
      detailRow(rowC, { fill: COL.rowAvg });
      rowC.getCell(2).font = { color: { argb: COL.muted }, italic: true };
      rowC.getCell(cTotal).font = { bold: true };
      rowC.getCell(cTotal).numFmt = F_SEC;
      cells.forEach((c, idx) => { rowC.getCell(cLane(idx)).numFmt = F_SEC; });
      if (bestAvgIdx >= 0) rowC.getCell(cLane(bestAvgIdx)).font = { bold: true, color: { argb: 'FF8A6D00' } };

      // Consistencia (SIN salidas/pits, ritmo puro)
      const rowCons = s4.addRow([null, req.t('results.const_sin'), ...blank(), pct(r.raceConsistency),
        ...cells.map(c => c ? pct(c.consistency) : null)]);
      detailRow(rowCons, { fill: 'FFEFF6FF', font: { size: 10 } });
      rowCons.getCell(2).font = { color: { argb: COL.muted }, italic: true, size: 10 };
      rowCons.getCell(cTotal).numFmt = F_PCT;
      cells.forEach((c, idx) => { rowCons.getCell(cLane(idx)).numFmt = F_PCT; });

      // Salidas: el total cuenta las salidas; cada pista, su vuelta más lenta y,
      // si las hubo, cuántas entre paréntesis (como en la pantalla).
      const rowD = s4.addRow([null, req.t('client.common.salidas'), ...blank(), totalExits,
        ...cells.map(c => c ? sec(c.worst_ms) : null)]);
      detailRow(rowD, { fill: COL.rowExits, font: { size: 10, color: { argb: COL.muted } } });
      rowD.getCell(2).font = { color: { argb: totalExits > 0 ? COL.exit : COL.muted }, italic: true, bold: totalExits > 0 };
      rowD.getCell(cTotal).font = { size: 10, bold: totalExits > 0, color: { argb: totalExits > 0 ? COL.exit : COL.muted } };
      cells.forEach((c, idx) => {
        const cell = rowD.getCell(cLane(idx));
        cell.numFmt = c && c.exit_count > 0 ? lit(`(${c.exit_count}) `) + F_SEC : F_SEC;
        if (c && c.exit_count > 0) cell.font = { size: 10, color: { argb: COL.exit }, bold: true };
      });

      // Pit-stops: el total cuenta; cada pista lista sus vueltas (texto).
      const pitVals = cells.map(c => {
        if (!c || !c.pit_stop_count) return null;
        const laps = c.pit_stop_laps
          ? c.pit_stop_laps.split(',').filter(Boolean).map(n => 'V' + n).join(', ')
          : '';
        return `(${c.pit_stop_count}) ${laps}`;
      });
      const rowE = s4.addRow([null, `🔧 ${req.t('results.pit_stops_2')}`, ...blank(), totalPits, ...pitVals]);
      detailRow(rowE, { fill: 'FFFFF4E5', font: { size: 10, color: { argb: COL.muted } } });
      rowE.getCell(2).font = { color: { argb: totalPits > 0 ? 'FFFF9800' : COL.muted }, italic: true, bold: totalPits > 0 };
      rowE.getCell(cTotal).font = { size: 10, bold: totalPits > 0, color: { argb: totalPits > 0 ? 'FFFF9800' : COL.muted } };
      cells.forEach((c, idx) => {
        if (c && c.pit_stop_count > 0) rowE.getCell(cLane(idx)).font = { size: 10, color: { argb: 'FFFF9800' }, bold: true };
      });

      // Spacer
      s4.addRow([]);
    });

    // ── One sheet per entity with lap-by-lap progression ───────────────────
    const progressionRows = db.prepare(`
      SELECT l.lane, l.manga_id, l.lap_time_ms, l.team_id, l.driver_id, l.is_exit, l.is_pit_stop
      FROM laps l
      JOIN mangas m ON m.id = l.manga_id
      JOIN tandas t ON t.id = m.tanda_id
      WHERE l.race_id = ? AND l.is_ghost = 0 AND l.lap_number > 0
        AND l.is_warmup = 0
        AND l.lap_time_ms >= (SELECT COALESCE(min_lap_ms, 0) FROM races WHERE id = l.race_id)
      ORDER BY t.number ASC, m.number ASC, l.lane ASC, l.lap_number ASC
    `).all(race.id);
    // Con pasadas / repetir carril, cada pasada va en su columna (las mismas
    // «Pista N · 1ª, 2ª…» que la hoja Resultados): juntarlas en «Pista N» ponía
    // seguidas las vueltas de mangas distintas sin decir de cuál era cada una.
    // `lanes` va por clave de columna (col.key).
    const progByEntity = {};
    entityData.forEach(e => {
      const colOfManga = {};
      if (perOccurrence) {
        Object.entries(e.occByKey || {}).forEach(([k, row]) => { colOfManga[`${row.lane}|${row.manga_id}`] = k; });
      }
      progByEntity[`${e.entity_type}_${e.entity_id}`] = { name: e.entity_name, lanes: {}, colOfManga };
    });
    progressionRows.forEach(row => {
      const key = row.team_id ? `team_${row.team_id}` : `driver_${row.driver_id}`;
      const e = progByEntity[key];
      if (!e) return;
      const ck = perOccurrence ? e.colOfManga[`${row.lane}|${row.manga_id}`] : row.lane;
      if (ck == null) return;
      if (!e.lanes[ck]) e.lanes[ck] = [];
      e.lanes[ck].push({ ms: row.lap_time_ms, isExit: !!row.is_exit, isPitStop: !!row.is_pit_stop });
    });


    function sanitizeSheetName(name) {
      // Excel: max 31 chars, no \ / ? * [ ] :
      // El apóstrofo recto, por el tipográfico: ExcelJS no lo escapa al citar la
      // hoja en las filas de título de impresión y el fichero saldría roto.
      let n = String(name).replace(/[\\\/\?\*\[\]:]/g, '_').replace(/'/g, '’').slice(0, 28);
      return n.length ? n : 'Equipo';
    }
    const usedNames = new Set();
    for (let idx = 0; idx < byTotalM.length; idx++) {
      // Una hoja por equipo con la carrera vuelta a vuelta: es el grueso del
      // coste. Cede el event loop entre hojas y aborta si arranca una manga.
      await ExportGuard.tick(_exp);

      const entity = byTotalM[idx];
      const key = `${entity.entity_type}_${entity.entity_id}`;
      const prog = progByEntity[key];
      if (!prog) continue;
      const lanes = [...columns].sort((a, b) => a.lane - b.lane || a.occ - b.occ)
        .map(col => col.key).filter(k => prog.lanes[k] && prog.lanes[k].length);
      if (lanes.length === 0) continue;
      const colByKey = new Map(columns.map(col => [col.key, col]));
      const laneLabels = lanes.map(k => colByKey.get(k).label);

      let base = sanitizeSheetName((idx+1).toString().padStart(2,'0') + '_' + entity.entity_name);
      let nm = base, i = 2;
      while (usedNames.has(nm)) { nm = base.slice(0, 26) + '_' + (i++); }
      usedNames.add(nm);

      const sE = wb.addWorksheet(nm);
      const nCols = 1 + lanes.length;
      sE.columns = [{ width: 14 }, ...lanes.map(() => ({ width: 13 }))];
      addRaceHeader(sE, nCols);

      const tRow = sE.addRow([`${idx+1}. ${entity.entity_name}`]);
      tRow.height = 22;
      sE.mergeCells(tRow.number, 1, tRow.number, nCols);
      const tc = tRow.getCell(1);
      tc.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
      tc.fill = fillSolid(COL.header);
      tc.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };

      const legend = sE.addRow([req.t('results.excel_leyenda_vueltas')]);
      sE.mergeCells(legend.number, 1, legend.number, nCols);
      legend.height = nCols < 5 ? 30 : 16;
      legend.getCell(1).font = { italic: true, size: 9, color: { argb: COL.muted } };
      legend.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1, wrapText: true };

      const absHeader = sE.addRow([req.t('client.common.vuelta'), ...laneLabels]);
      absHeader.height = 20;
      absHeader.eachCell({ includeEmpty: true }, c => Object.assign(c, headerStyle));
      if (perOccurrence) {
        const mangaRow = sE.addRow(['', ...lanes.map(k => {
          const occ = entity.occByKey && entity.occByKey[k];
          return occ ? `${req.t('common.manga')} ${occ.manga_number}` : '';
        })]);
        mangaRow.eachCell({ includeEmpty: true }, c => {
          c.border = thinBorder;
          c.alignment = { horizontal: 'center' };
          c.font = { italic: true, size: 9, color: { argb: COL.muted } };
          c.fill = fillSolid(COL.band);
        });
      }

      // Resumen por columna. La referencia de los colores es la media LIMPIA
      // (sin salidas ni pits): con ellas dentro, una salida de 15 s pintaría
      // de verde todas las vueltas normales.
      const stats = lanes.map(l => {
        const arr = prog.lanes[l];
        const clean = arr.filter(v => !v.isExit && !v.isPitStop).map(v => v.ms);
        return {
          laps: arr.length,
          best: clean.length ? Math.min(...clean) : null,
          avg:  clean.length ? clean.reduce((s, v) => s + v, 0) / clean.length : null,
          exits: arr.filter(v => v.isExit).length,
          pits:  arr.filter(v => v.isPitStop).length,
        };
      });
      const summary = [
        { label: req.t('client.common.vueltas'),       vals: stats.map(s => s.laps), fmt: '0', font: { bold: true } },
        { label: req.t('client.common.mejor'),         vals: stats.map(s => sec(s.best)), fmt: F_SEC, font: { bold: true, color: { argb: 'FF1A7F37' } } },
        { label: req.t('client.results.media_limpia'), vals: stats.map(s => sec(s.avg)), fmt: F_SEC, font: { bold: true, color: { argb: 'FF8A6D00' } } },
        { label: req.t('client.common.salidas'),       vals: stats.map(s => s.exits), fmt: '0', font: { color: { argb: COL.exit } } },
        { label: req.t('results.pit_stops_2'),         vals: stats.map(s => s.pits), fmt: '0', font: { color: { argb: 'FFE07B00' } } },
      ];
      summary.forEach((sm, k) => {
        const row = sE.addRow([sm.label, ...sm.vals]);
        row.eachCell({ includeEmpty: true }, (c, colNum) => {
          c.border = thinBorder;
          c.fill = fillSolid(COL.rowAvg);
          if (colNum === 1) {
            c.font = { italic: true, size: 10, color: { argb: COL.muted } };
          } else {
            c.alignment = { horizontal: 'center' };
            c.numFmt = sm.fmt;
            c.font = (sm.fmt === '0' && k > 2 && c.value === 0) ? { color: { argb: COL.muted } } : sm.font;
          }
        });
        if (k === summary.length - 1) {
          row.eachCell({ includeEmpty: true }, c => { c.border = { ...thinBorder, bottom: { style: 'medium', color: { argb: COL.header } } }; });
        }
      });
      sE.views = [{ state: 'frozen', ySplit: sE.lastRow.number, xSplit: 1 }];
      printTitles.set(sE, [absHeader.number, absHeader.number + (perOccurrence ? 1 : 0)]);

      // Cada vuelta, coloreada por lo que se separa de la media limpia de su columna.
      const shade = (ms, st) => {
        if (st.avg == null) return null;
        const d = (ms - st.avg) / st.avg;
        if (d <= -0.015) return { fill: 'FFB7E4C7', font: 'FF14532D' };
        if (d <= -0.005) return { fill: 'FFE7F8EC', font: null };
        if (d >=  0.015) return { fill: 'FFF8CFCF', font: 'FF8B1A1A' };
        if (d >=  0.005) return { fill: 'FFFDECEC', font: null };
        return null;
      };
      const maxLapCount = Math.max(...lanes.map(l => prog.lanes[l].length));
      for (let li = 0; li < maxLapCount; li++) {
        if ((li & 255) === 0) await ExportGuard.tick(_exp);
        const row = sE.addRow([li + 1, ...lanes.map(l => {
          const lap = prog.lanes[l][li];
          return lap != null ? sec(lap.ms) : null;
        })]);
        row.eachCell({ includeEmpty: true }, (c, colNum) => {
          c.border = thinBorder;
          c.alignment = { horizontal: 'center' };
          if (colNum === 1) {
            c.font = { color: { argb: COL.muted }, size: 10 };
            c.fill = fillSolid(COL.band);
          }
        });
        lanes.forEach((l, ci) => {
          const lap = prog.lanes[l][li];
          if (!lap) return;
          const c = row.getCell(2 + ci);
          c.numFmt = F_SEC;
          if (lap.isPitStop) {
            c.font = { bold: true, color: { argb: 'FF7A3E00' } };
            c.fill = fillSolid('FFFFD8A8');
          } else if (lap.isExit) {
            c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            c.fill = fillSolid(COL.exit);
          } else if (lap.ms === stats[ci].best) {
            c.font = { bold: true, color: { argb: 'FF8A6D00' } };
            c.fill = fillSolid(COL.gold);
            c.numFmt = F_SEC + lit(' ★');
          } else {
            const sh = shade(lap.ms, stats[ci]);
            if (sh) {
              c.fill = fillSolid(sh.fill);
              if (sh.font) c.font = { color: { argb: sh.font } };
            }
          }
        });
      }

    }



    // ── Pie de página de copyright en TODAS las hojas ────────────────────────
    // Fila visible al final + footer de impresión (se ve al imprimir/PDF).
    const _year = (wb.created instanceof Date ? wb.created : new Date()).getFullYear();
    const copyrightText = `© ${_year} PitWall · Software libre (GNU AGPLv3) · pitwall.es`;
    // En el encabezado/pie de impresión el tamaño de letra (`&8`) va seguido de
    // un espacio: «&8» + «12h…» Excel lo lee como tamaño 812 y da el libro por
    // dañado. Y cada sección admite 255 caracteres como mucho.
    const raceNameHF = String(race.name).slice(0, 100).replace(/&/g, '&&');
    wb.eachSheet((ws) => {
      const cols = Math.max(1, ws.columnCount || 1);
      if (autoFilterFrom.has(ws) && ws.lastRow && ws.lastRow.number > autoFilterFrom.get(ws)) {
        ws.autoFilter = { from: { row: autoFilterFrom.get(ws), column: 1 }, to: { row: ws.lastRow.number, column: cols } };
      }
      // Impresión: A4, ajustada al ancho de la página (las hojas anchas en
      // horizontal) y con la cabecera de la tabla repetida en cada página.
      const totalWidth = (ws.columns || []).reduce((s, c) => s + (c.width || 9), 0);
      ws.pageSetup = {
        ...ws.pageSetup,
        paperSize: 9,
        orientation: totalWidth > 95 ? 'landscape' : 'portrait',
        fitToPage: true, fitToWidth: 1, fitToHeight: 0,
        horizontalCentered: true,
        margins: { left: 0.4, right: 0.4, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 },
      };
      const titles = printTitles.get(ws);
      if (titles && !ws.name.includes("'")) ws.pageSetup.printTitlesRow = `${titles[0]}:${titles[1]}`;
      ws.addRow([]);
      const fr = ws.addRow([copyrightText]);
      fr.height = 16;
      ws.mergeCells(fr.number, 1, fr.number, cols);
      const fc = fr.getCell(1);
      fc.font = { name: 'Calibri', italic: true, size: 9, color: { argb: COL.muted } };
      fc.fill = fillSolid(COL.footerBg);
      fc.alignment = { horizontal: 'center', vertical: 'middle' };
      // Footer de impresión (aparece al imprimir o exportar a PDF).
      ws.headerFooter = ws.headerFooter || {};
      ws.headerFooter.oddHeader  = `&L&"Calibri"&8 ${raceNameHF}&R&"Calibri"&8 &A`;
      ws.headerFooter.oddFooter  = `&C&"Calibri"&8 ${copyrightText}&R&"Calibri"&8 &P / &N`;
      ws.headerFooter.evenHeader = ws.headerFooter.oddHeader;
      ws.headerFooter.evenFooter = ws.headerFooter.oddFooter;
    });

    // Última comprobación antes de comprimir el ZIP (lo único que ya no se
    // puede cortar a la mitad).
    ExportGuard.throwIfAborted(_exp);
    const buf = await wb.xlsx.writeBuffer();
    const filename = `${race.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_resultados.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buf));
  }

  // ── Puntos de clasificación ─────────────────────────────────────────────
  // Tabla fija (pos 1..64). Posiciones por encima de 64 → 0 puntos.
  static _pointsFor(position) {
    const T = SessionController._POINTS_TABLE;
    if (position < 1 || position > T.length) return 0;
    return T[position - 1];
  }

  // GET /races/:id/results/points.xlsx
  static async pointsExcel(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).send(req.t('errors.not_found'));

    if (ExportGuard.isMangaLive()) return ExportGuard.deny(req, res);

    const rows = SessionController._buildPointsRanking(race.id);

    const fmtMs = (ms) => {
      if (ms == null) return '';
      const s = Math.floor(ms / 1000);
      const h = Math.floor((ms % 1000) / 10);
      const m = Math.floor(s / 60);
      return (m > 0 ? m + ':' : '') + String(s % 60).padStart(m > 0 ? 2 : 1, '0') + '.' + String(h).padStart(2,'0');
    };

    require('../utils/exceljsFixes');
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'PitWall';
    wb.created = new Date();
    const ws = wb.addWorksheet(req.t('session.puntos'));
    ws.columns = [{ width: 5 }, { width: 30 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 10 }, { width: 12 }];
    if (addClubBand(wb, ws, 7, { pitwallLogo: true })) ws.addRow([]).height = 6;

    const hdr = ws.addRow(['#', req.t('tv.piloto_equipo'),
                           req.t('session.total_vueltas'),
                           req.t('common.mejor_vuelta'),
                           req.t('session.vuelta_media'),
                           req.t('_admin.mangas'),
                           req.t('session.puntos')]);
    hdr.height = 22;
    hdr.eachCell(c => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF161B22' } };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
    });
    ws.views = [{ state: 'frozen', ySplit: hdr.number }];

    const podium = (p) => p === 1 ? 'FFFBBF24' : p === 2 ? 'FFD1D5DB' : p === 3 ? 'FFD97706' : null;
    rows.forEach((r, i) => {
      const row = ws.addRow([r.position, r.entity_name, r.total_laps, fmtMs(r.best_lap_ms),
                             fmtMs(Math.round(r.avg_lap_ms || 0)), r.mangas_raced, r.points]);
      const fill = podium(r.position);
      row.eachCell(c => {
        if (fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
      });
      row.getCell(7).font = { bold: true };
    });

    const buf = await wb.xlsx.writeBuffer();
    const filename = `${race.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_puntos.xlsx`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(Buffer.from(buf));
  }

  // GET /races/:id/results/points.csv
  static pointsCsv(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).send(req.t('errors.not_found'));

    const rows = SessionController._buildPointsRanking(race.id);

    const T = translator(req.query.lang || req.lang);
    const head = ['csv_posicion', 'csv_entidad', 'csv_total_vueltas', 'csv_mejor_vuelta', 'csv_vuelta_media', 'csv_mangas', 'csv_puntos']
      .map(k => T('export.' + k));

    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [head.join(';')];
    for (const r of rows) {
      lines.push([
        r.position, r.entity_name, r.total_laps,
        r.best_lap_ms ?? '', r.avg_lap_ms != null ? Math.round(r.avg_lap_ms) : '',
        r.mangas_raced, r.points,
      ].map(esc).join(';'));
    }

    const filename = `${race.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_puntos.csv`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // BOM para que Excel detecte UTF-8 al abrir el CSV directamente
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  }

  // GET /races/:id/results/control.csv
  // Clasificación general en formato TicTacSlot, compatible con el importador
  // de resultados de PitWall Control (Posición, Nombre, Vueltas, Coma, Pole).
  // Control solo aplica posición + nombre; vueltas/coma/pole son informativas
  // en su vista previa. El nombre debe coincidir con el equipo en Control
  // (la copa puede ir como sufijo: "APR SPORT GT").
  static controlCsv(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).send(req.t('errors.not_found'));

    // Orden oficial: vueltas DESC, coma DESC, tiempo total ASC (igual que /results)
    const rows = Lap.aggregateByRace(race.id)
      .filter(r => r.entity_id != null);

    // Poleman: mejor tiempo de la sesión de pole, casado por nombre de entidad
    let poleName = null;
    const PoleSession = require('../models/PoleSession');
    const pole = PoleSession.findByRace(race.id);
    if (pole) {
      const best = PoleSession.getEntriesSorted(pole.id)[0];
      if (best && best.lap_time_ms != null) poleName = best.entity_name;
    }

    // El parser de Control usa coma como separador y acepta punto decimal en
    // la columna Coma (fracción de vuelta, ×1000 = milésimas).
    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ['Posición,Nombre,Vueltas,Coma,Pole'];
    rows.forEach((r, i) => {
      lines.push([
        i + 1,
        r.entity_name,
        r.total_laps,
        r.coma_total != null ? Number(r.coma_total).toFixed(3) : '',
        poleName != null && r.entity_name === poleName ? 1 : '',
      ].map(esc).join(','));
    });

    const filename = `${race.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_control.csv`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  }

  // GET /races/:id/results/areacorse.csv
  // Clasificación general en el formato estándar que importa la plataforma
  // italiana Area Corse (area-corse.it): dos primeras líneas obligatorias —
  // `sep=;` y la cabecera de columnas—, y los campos separados por `;`:
  //   pilota_id  id interno de PitWall (allí emparejan por `nome`)
  //   giri       vueltas totales
  //   settori    sectores de la vuelta en curso al caer SU bandera, en la
  //              escala de la pista (100 sectores por defecto, su regla
  //              estándar): la coma de la última manga × 100. Su clasificación
  //              normaliza con giri + settori/settori_pista, así que el orden
  //              relativo se conserva en cualquier escala (`?settori=NN`).
  //   miglior_tempo  mejor vuelta en HH:MM:SS.mmm
  //   posizione  posición oficial (nuestro desempate; "el cronometraje es ley")
  //   nome       nombre del piloto/equipo, al final y extra, para el emparejado
  static areaCorseCsv(req, res) {
    const race = Race.findById(req.params.id);
    if (!race) return res.status(404).send(req.t('errors.not_found'));

    // `?settori=NN` manda; si no, la escala de Preferencias (100 por defecto).
    const sectores = Math.min(1000, Math.max(1, parseInt(req.query.settori, 10) || require('../utils/settori').perLap()));
    const rows = Lap.aggregateByRace(race.id)
      .filter(r => r.entity_id != null)
      // Orden oficial de la clasificación (igual que /results y los puntos).
      .sort((a, b) => b.total_laps - a.total_laps
        || compareLastManga(a, b)
        || (a.total_time_ms || Infinity) - (b.total_time_ms || Infinity)
        || (a.best_lap_ms || Infinity) - (b.best_lap_ms || Infinity));

    // Mejor vuelta con horas (00:00:08.590), como en sus ejemplos.
    const fmtBest = (ms) => {
      if (ms == null) return '';
      const h = Math.floor(ms / 3600000);
      const m = Math.floor((ms % 3600000) / 60000);
      const s = Math.floor((ms % 60000) / 1000);
      const mil = Math.round(ms % 1000);
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(mil).padStart(3, '0')}`;
    };

    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = ['sep=;', 'pilota_id;giri;settori;miglior_tempo;posizione;nome'];
    rows.forEach((r, i) => {
      // Coma de su ÚLTIMA manga (la que decide la clasificación), en sectores.
      const coma = Math.min(0.999, Math.max(0, Number(r.last_manga_coma) || 0));
      const settori = Math.round(coma * sectores) % sectores;
      lines.push([
        r.entity_id,
        r.total_laps,
        settori,
        fmtBest(r.best_lap_ms),
        i + 1,
        r.entity_name,
      ].map(esc).join(';'));
    });

    const filename = `${race.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_areacorse.csv`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send('﻿' + lines.join('\r\n') + '\r\n');
  }

  static _buildPointsRanking(raceId) {
    const aggregate = Lap.aggregateByRace(raceId);
    // Desempate oficial (igual que /results), CLAVE para los puntos: vueltas →
    // coma última manga → tiempo total → mejor vuelta.
    const sorted = [...aggregate].sort((a, b) =>
      b.total_laps - a.total_laps
      || compareLastManga(a, b)
      || (a.total_time_ms || Infinity) - (b.total_time_ms || Infinity)
      || (a.best_lap_ms || Infinity) - (b.best_lap_ms || Infinity));
    return sorted.map((r, i) => ({
      ...r,
      position: i + 1,
      points:   SessionController._pointsFor(i + 1),
    }));
  }

  // GET /races/:id/mangas/:mangaId/driver-times.json
  // Tiempo total conducido en la carrera por el piloto actual de cada carril,
  // para la barra de las tarjetas del directo. Lo pide live.js cada pocos
  // segundos solo en carreras con control de pilotos.
  static driverTimes(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).json({ error: 'not_found' });
    const lanes = {};
    DriverShift.drivingTotalsByLane(manga.id).forEach(r => {
      lanes[r.lane] = { driverName: r.driver_name, totalMs: r.total_ms };
    });
    res.json({ maxMs: race.driver_max_total_ms || 0, lanes });
  }

  // POST /races/:id/mangas/:mangaId/checkin
  // Body: { qr_code } or { driver_id, lane, force? } (manual override)
  //
  // Reglas (solo carreras de tipo 'championship'):
  //   1. Si manga.status === 'pending' (standby) → PRE-ARME: crea el shift
  //      con pre_armed=1, started_at_ms=null. Se activará al GO.
  //   2. Si manga.status === 'active' Y TimingService la gestiona Y running:
  //      → SWAP en runtime. Verifica lockout (últimos N ms bloqueados).
  //   3. Si manga.status === 'active' Y TimingService.isPaused:
  //      → SWAP permitido (sin lockout). El contador no avanza hasta resume.
  //   4. Si manga.status === 'finished'/'cancelled' → rechazo.
  static driverCheckin(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).json({ error: 'not_found' });
    if (race.type !== 'championship') return res.status(400).json({ error: 'not_championship_race' });
    if (race.format !== 'team') return res.status(400).json({ error: 'not_team_race' });

    const db = require('../config/database');

    // ── Validar estado de la manga para aceptar el scan ────────────────
    const mangaStatus = manga.status;
    let mode = null;        // 'pre_arm' | 'swap_running' | 'swap_paused'
    let remainingMs = null;

    if (mangaStatus === 'pending') {
      mode = 'pre_arm';
    } else if (mangaStatus === 'active') {
      const tsRunsThisManga = TimingService.activeMangaId === manga.id;
      if (!tsRunsThisManga) {
        return res.status(409).json({ error: 'manga_active_but_not_timing' });
      }
      if (TimingService.isRunning) {
        remainingMs = TimingService.getRemainingMs();
        const lockoutMs = race.driver_change_lockout_ms || 120000;
        const forceOverride = req.body.qr_code ? false : !!req.body.force;
        if (remainingMs != null && remainingMs <= lockoutMs && !forceOverride) {
          return res.status(409).json({
            error: 'change_locked_final_minutes',
            remainingMs,
            lockoutMs,
          });
        }
        mode = 'swap_running';
      } else if (TimingService.isPaused) {
        mode = 'swap_paused';
      } else {
        return res.status(409).json({ error: 'manga_active_but_not_running' });
      }
    } else {
      return res.status(409).json({ error: 'manga_status_invalid', status: mangaStatus });
    }

    // ── Resolver piloto + carril ────────────────────────────────────────
    let assignment = null;
    let profileName = null;

    if (req.body.qr_code) {
      const qr = (req.body.qr_code || '').trim();
      const profile = db.prepare('SELECT * FROM driver_profiles WHERE qr_code = ?').get(qr);
      if (!profile) return res.status(404).json({ error: 'unknown_qr', qr });
      profileName = profile.name;

      const assignments = DriverShift.findAssignmentsByProfile(profile.id, manga.id);
      if (assignments.length === 0) {
        // Si su equipo descansa esta manga, el motivo es ese (no "no está").
        if (DriverShift.isProfileTeamResting(profile.id, manga.id)) {
          return res.status(409).json({ error: 'team_resting', name: profile.name });
        }
        return res.status(404).json({ error: 'driver_not_in_manga', name: profile.name });
      }
      if (assignments.length > 1) {
        // Caso raro: piloto en varios equipos del catálogo que coinciden
        // con equipos diferentes en esta manga → ambigüedad. El staff
        // debe usar override manual (driver_id + lane).
        return res.status(409).json({
          error: 'ambiguous_team',
          name: profile.name,
          candidates: assignments.map(a => ({ lane: a.lane, teamId: a.team_id })),
        });
      }
      assignment = assignments[0];
    } else {
      // Override manual
      const lane     = parseInt(req.body.lane, 10);
      const driverId = parseInt(req.body.driver_id, 10);
      if (!lane || !driverId) return res.status(400).json({ error: 'missing_params' });

      const driver = db.prepare('SELECT * FROM drivers WHERE id = ?').get(driverId);
      if (!driver) return res.status(404).json({ error: 'driver_not_found' });
      assignment = {
        lane,
        team_id: driver.team_id,
        driver_id: driver.id,
        driver_name: driver.name,
      };
      profileName = driver.name;
    }

    // ── Aplicar el cambio según el modo ────────────────────────────────
    let shiftId = null;

    if (mode === 'pre_arm') {
      // Cierra cualquier shift pre-armado previo para este carril
      // (el equipo cambió de idea antes del GO).
      const prev = DriverShift.findOpenByLane(manga.id, assignment.lane);
      if (prev) {
        DriverShift.closeShift(prev.id, Date.now(), prev.driving_ms || 0);
      }
      shiftId = DriverShift.openShift({
        mangaId:    manga.id,
        raceId:     race.id,
        lane:       assignment.lane,
        teamId:     assignment.team_id,
        driverId:   assignment.driver_id,
        driverName: assignment.driver_name,
        preArmed:   true,
      });
    } else if (mode === 'swap_running' || mode === 'swap_paused') {
      // Cambio en caliente. Con la manga pausada es el MISMO camino: el reloj
      // del circuito está congelado, así que el turno saliente se cierra con su
      // valor exacto y el entrante queda anclado al elapsed de la pausa — no
      // avanza hasta el resume. Es TimingService quien mantiene su mapa.
      shiftId = TimingService.swapDriverOnLane({
        lane:       assignment.lane,
        raceId:     race.id,
        mangaId:    manga.id,
        teamId:     assignment.team_id,
        driverId:   assignment.driver_id,
        driverName: assignment.driver_name,
      });
      if (!shiftId) {
        // La manga en curso ya no es la que el cliente creía (o no es de
        // campeonato): no hay turno que abrir. Mejor fallar que fingir.
        return res.status(409).json({ ok: false, error: 'La manga activa ha cambiado; recarga la pantalla.' });
      }
    }

    SocketService.emit('driver_checkin', {
      mangaId:    manga.id,
      lane:       assignment.lane,
      driverName: assignment.driver_name,
      driverId:   assignment.driver_id,
      teamId:     assignment.team_id,
      mode,
    });
    RaceEventLog.record('driver_checkin', {
      raceId: race.id, mangaId: manga.id, mangaNumber: manga.number,
      lane: assignment.lane, entityName: assignment.driver_name, payload: { mode },
    });

    return res.json({
      ok: true,
      mode,
      lane: assignment.lane,
      driverName: assignment.driver_name,
      shiftId,
    });
  }

  // ── Corrección manual de tiempo ─────────────────────────────────────────────
  // Cuando un equipo olvidó fichar por QR, el staff añade a mano el tiempo que
  // condujo un piloto (p.ej. la duración completa de la manga). Crea un turno
  // manual cerrado. Funciona en cualquier estado de manga (incluida finalizada),
  // por eso NO comparte las guardas de driverCheckin.
  static correctShiftTime(req, res) {
    const race  = Race.findById(req.params.id);
    const manga = Manga.findById(req.params.mangaId);
    if (!race || !manga) return res.status(404).json({ error: 'not_found' });
    if (race.type !== 'championship') return res.status(400).json({ error: 'not_championship_race' });
    if (race.format !== 'team')       return res.status(400).json({ error: 'not_team_race' });

    const driverId = parseInt(req.body.driver_id, 10);
    const ms       = Math.round(Number(req.body.ms));
    if (!driverId || !Number.isFinite(ms) || ms <= 0) {
      return res.status(400).json({ error: 'invalid_params' });
    }
    // Tope de cordura: 24 h.
    if (ms > 24 * 3600 * 1000) return res.status(400).json({ error: 'time_too_large' });

    const db = require('../config/database');
    const drv = db.prepare('SELECT id, name, team_id FROM drivers WHERE id = ? AND race_id = ?').get(driverId, race.id);
    if (!drv) return res.status(404).json({ error: 'driver_not_found' });

    // Carril del equipo en esta manga (0 si descansa / sin carril).
    const laneRow = db.prepare('SELECT lane FROM manga_lanes WHERE manga_id = ? AND team_id = ?').get(manga.id, drv.team_id);
    const lane = laneRow ? laneRow.lane : 0;

    const shiftId = DriverShift.addManualTime({
      mangaId: manga.id, raceId: race.id, lane,
      teamId: drv.team_id, driverId: drv.id, driverName: drv.name,
      drivingMs: ms,
    });

    SocketService.emit('driver_checkin', { mangaId: manga.id, lane, driverName: drv.name, driverId: drv.id, teamId: drv.team_id, mode: 'manual_correction' });
    RaceEventLog.record('driver_checkin', {
      raceId: race.id, mangaId: manga.id, mangaNumber: manga.number,
      lane, entityName: drv.name, payload: { mode: 'manual_correction' },
    });
    return res.json({ ok: true, driverName: drv.name, ms, lane, shiftId });
  }

  // ── Activate next tanda: register its first manga for DS-300 GO ──────────────
  static activateNextTanda(req, res) {
    const raceId  = parseInt(req.params.id, 10);
    const tandaId = parseInt(req.params.tandaId, 10);

    const race  = Race.findById(raceId);
    const tanda = Tanda.findById(tandaId);
    if (!race || !tanda) return res.status(404).json({ error: 'Not found' });

    const nextTanda = Tanda.findNextPending(raceId, tanda.number);
    if (!nextTanda) return res.status(404).json({ error: 'No next tanda' });

    const manga = Manga.nextPending(nextTanda.id);
    if (!manga) return res.status(404).json({ error: 'No pending manga in next tanda' });

    const lanes   = Manga.getLanes(manga.id);
    const teams   = Team.findByTanda(nextTanda.id);
    const drivers = Driver.findByTanda(nextTanda.id);

    TimingService.setPendingManga(manga, race, lanes, teams, drivers);
    TimingService._tandaBoundary = false;
    GoOwnerService.claimRace(race.id, `tanda ${nextTanda.number}`);

    return res.json({ ok: true, mangaId: manga.id, tandaId: nextTanda.id, tandaNumber: nextTanda.number });
  }
}

// Tabla de puntos por posición final (1..64). Posiciones 53-64 = 1 pt; >64 = 0.
SessionController._POINTS_TABLE = [
  70,64,59,55,52,50,48,46,44,43,42,41,40,39,38,37,36,35,34,33,
  32,31,30,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,
  12,11,10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1,
   1, 1, 1, 1,
];

module.exports = SessionController;
