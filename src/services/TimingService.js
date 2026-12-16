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
const Lap           = require('../models/Lap');
const Settings      = require('../models/Settings');
const Manga         = require('../models/Manga');
const Tanda         = require('../models/Tanda');
const Team          = require('../models/Team');
const Driver        = require('../models/Driver');
const DriverShift   = require('../models/DriverShift');
const MangaCircuit  = require('../models/MangaCircuit');

// Tras rehidratar, se espera a que cada carril cruce al menos una vez para leer
// el contador byte12 de la caja y reponer las vueltas dadas durante la caída.
// Con ~10 s de vuelta, 25 s cubren de sobra un cruce por carril.
const RECONCILE_OUTAGE_DELAY_MS = 25000;
const SerialService = require('./SerialService');
const SocketService = require('./SocketService');
const DebugLogger   = require('./DebugLogger');
const RaceEventLog  = require('./RaceEventLog');
const LapDiscard    = require('./LapDiscard');
const raceProjection = require('../engine/raceProjection');
const StatsWorkerClient = require('./StatsWorkerClient');

const DEBOUNCE_MS    = 3000;
// Salida de pista (crash): a single lap is flagged as "exit" when it exceeds
// the lane's running average by at least EXIT_MARGIN_MS. The threshold is
// absolute (not a multiplier) because a crash adds a fixed recovery overhead
// regardless of how fast the lane normally laps.
//   lap_time ≥ avg + EXIT_MARGIN_MS  → exit (salida)
//
// Umbral +1.7s: punto medio entre detectar solo crashes graves (+3s perdía
// salidas reales) y contar tráfico/toques leves como piño (TicTac usa ~+1.2s
// para su "vuelta lenta", demasiado sensible). A +1.7s captura las salidas de
// pista de verdad sin marcar cada vuelta lenta de tráfico.
//
// Pit-stop: a much longer outlier (lap_time ≥ avg × PIT_STOP_MULTIPLIER) is
// flagged as pit-stop instead of a plain exit. Same in-memory treatment
// (doesn't pollute the average), different DB flag and UI icon (🔧).
const EXIT_MARGIN_MS     = 1700;
const PIT_STOP_MULTIPLIER = 2;

// Salida que se CUENTA (is_exit): la regla de TicTac, «vuelta lenta» = más de
// 1,5 s por encima de la vuelta rápida de ese carril en la manga (incluida la
// 1ª vuelta). Comparada con su columna «Vuelta lenta (n)» en RESISLEMANS 1
// coincide en 194/210 piloto-pista (las otras son arranques mal leídos).
// Como la rápida baja durante la manga, la marca es provisional: cada vez que
// mejora se revisan las vueltas anteriores, y al cerrar se hace la pasada final.
// EXIT_MARGIN_MS (media limpia + 1,7 s) queda SOLO para la media limpia interna
// (coma y reposición de bandera), que se calcula igual que antes.
const SLOW_LAP_MARGIN_MS = 1500;

class TimingServiceClass {
  constructor() {
    this.session         = null;
    this._tickInt        = null;
    this._autoStopTimer  = null;
    this._lapHandler     = null;
    this._boxDraining    = false;
    // La caja que seguía con su carrera ya se ha parado (o arranca otra).
    for (const ev of ['race_go', 'race_stopped', 'race_finished']) {
      SerialService.on(ev, () => {
        if (this._boxDraining) SocketService.emit('afterstop:box_stopped', {});
        this._boxDraining = false;
      });
    }
    this._pendingSetup   = null; // manga queued for DS hardware GO
    this._tandaBoundary  = false; // true when last manga of a tanda just ended — blocks auto-GO
    // Cachés POR CARRERA (raceId → valor). Una sola ranura compartida se
    // expulsaba sola: basta un móvil del cliente Lap abierto en una carrera vieja
    // para que cada refresco suyo tirara la caché de la carrera EN CURSO, y el
    // motor volviera a pagar los 100 ms en el siguiente cruce. Acotadas a
    // `_CACHE_MAX_RACES`: solo se consultan a la vez la carrera viva y alguna que
    // otra abierta en un móvil.
    this._priorCache     = new Map(); // raceId → agregados de mangas anteriores (ver _priorAggregates)
    this._projCache      = new Map(); // raceId → proyección de carrera con TTL (ver _cachedProjection)
    this._projRefresh    = new Map(); // raceId → { inFlight } — dedup de peticiones al worker de stats
    // carril → ventana en la que se acepta el cruce de la bandera de un circuito ya
    // terminado (ver _openLateWindows / _acceptLateCrossing).
    this._lateWindows        = new Map();
    this._lateCloseTimer     = null; // suelta el oyente de cruces al expirar las ventanas
    this._flagReconcileTimer = null; // red de seguridad por contador del DS (ver _reconcileFinalLaps)
    this._simClock           = null; // reloj de las tramas en una carrera simulada (ver now())

    // Las señales de la caja llegan por GoOwnerService: todas con la manga en
    // marcha, el GO si la carrera es la dueña y los cruces mientras hay ventanas de
    // vuelta de bandera abiertas (`_lapHandler` vive hasta que expiran).
    require('./GoOwnerService').attach('race', {
      // `_boxDraining`: manga seguida tras un STOP que PitWall ya cerró por tiempo
      // con un DS que sigue con su carrera (la general). Sus cruces llegan aquí y
      // se ignoran, en vez de arrancar un entreno libre, hasta que paren la caja.
      ready:  () => this._lapHandler != null || this._boxDraining,
      active: () => this.activeMangaId != null,
      handle: (event, payload) => {
        if (event === 'lane_crossing') { if (this._lapHandler) this._lapHandler(payload); return; }
        require('./MangaBoxHandlers')[event](payload);
      },
    });
  }

  // Cuánto tiempo después del final de su circuito se acepta un cruce como vuelta de
  // bandera. Ajustes → `late_crossing_grace_ms`; 0 lo desactiva (queda la reposición
  // por contador del DS, con tiempo estimado).
  static get LATE_CROSSING_DEFAULT_MS() { return 1500; }
  // Margen para dar por buena la caja programada con lo que quedaba (va a 10 s).
  static get BOX_TIME_TOLERANCE_MS() { return 30000; }
  static lateCrossingGraceMs() {
    const v = parseInt(Settings.get('late_crossing_grace_ms', String(TimingServiceClass.LATE_CROSSING_DEFAULT_MS)), 10);
    return Number.isFinite(v) ? Math.min(10000, Math.max(0, v)) : TimingServiceClass.LATE_CROSSING_DEFAULT_MS;
  }

  // Registra un suceso en el registro de carrera (GO, pausa, vuelta
  // fantasma…). Nunca debe poder romper el motor de cronometraje: cualquier
  // fallo aquí se traga y se loguea, no se propaga.
  _logEvent(type, data) {
    try { RaceEventLog.record(type, data); }
    catch (err) { console.error('[TimingService] _logEvent error:', err.message); }
  }

  // Cada cuánto se recalcula la proyección en el camino caliente. Es una
  // estimación a horas vista; 1 s de frescura sobra y ahorra 100 ms por cruce.
  static get PROJECTION_TTL_MS() { return 1000; }

  // Techo de carreras cacheadas a la vez. No es memoria lo que protege (son
  // ~22 filas por carrera), sino que un proceso largo no acumule carreras muertas.
  static get _CACHE_MAX_RACES() { return 8; }

  /**
   * El contador de vueltas del DS-300 (byte12) es BCD de un byte: cuenta
   * MÓDULO 100. `registered` son las vueltas ya persistidas de ese carril.
   *
   * Devuelve el contador ABSOLUTO del DS: el múltiplo de 100 más cercano a
   * `registered` que sea congruente con `dsCount`. Con ±50 de margen, porque un
   * carril no puede desfasarse medio centenar de vueltas al caer la bandera.
   *
   *   dsCount=30, registered=129  → 130  (el DS lleva una más: la de bandera)
   *   dsCount=0,  registered=199  → 200
   *   dsCount=99, registered=100  →  99  (la BD va por delante: no se repone)
   */
  static absoluteDsCount(dsCount, registered) {
    const CICLO = 100;
    let abs = Math.floor(registered / CICLO) * CICLO + (dsCount % CICLO);
    while (abs < registered - CICLO / 2) abs += CICLO;
    while (abs > registered + CICLO / 2) abs -= CICLO;
    // Un contador absoluto negativo no significa nada. Pasa solo con muy pocas
    // vueltas registradas y un byte12 disparatado (reg=0, ds=99): ahí volvemos al
    // valor crudo y deja que la salvaguarda de "desfase grande" lo cape.
    if (abs < 0) abs += CICLO;
    return abs;
  }

  /**
   * Vueltas de un carril que el contador del DS (byte12) ya tiene contadas, para
   * compararlas con él al reponer: las válidas, más las fantasma que PitWall
   * certificó y pasó a otro carril. El DS cuenta ese cruce en SU carril; sin
   * sumarlo, faltaba "1 vuelta" y se reponía otra falsa — la misma vuelta para
   * los dos (ORIOL, RESISLEMANS 1). `maxNum` = último lap_number válido.
   */
  static dsCountedLaps(mangaId, lane) {
    const db = require('../config/database');
    const row = db.prepare(`
      SELECT COUNT(*) AS n, MAX(lap_number) AS maxNum
        FROM laps
       WHERE manga_id = ? AND lane = ? AND is_ghost = 0 AND lap_number > 0
    `).get(mangaId, lane);
    const { n: reassigned } = db.prepare(`
      SELECT COUNT(*) AS n
        FROM laps g
       WHERE g.manga_id = ? AND g.lane = ? AND g.is_ghost = 1
         AND EXISTS (SELECT 1 FROM laps r WHERE r.manga_id = g.manga_id AND r.source_lap_id = g.id)
    `).get(mangaId, lane);
    return { n: (row?.n || 0) + reassigned, maxNum: row?.maxNum || 0 };
  }

  // Allow controllers (e.g. SessionController.repeat) to clear the boundary
  // when the user explicitly reactivates the last manga of a finished tanda.
  clearTandaBoundary() {
    this._tandaBoundary = false;
  }

  // Queue a manga to be started by DS hardware GO button
  setPendingManga(manga, race, lanes, teams, drivers) {
    this._pendingSetup = { manga, race, lanes, teams, drivers };
  }

  clearPendingManga() {
    this._pendingSetup = null;
  }

  // ── Start manga ───────────────────────────────────────────────────────────

  startManga(manga, race, lanes, teams, drivers, durationMs = null, startCircuitIndex = 0) {
    if (this.session) this.stopManga(false);

    // Una manga arranca: corta cualquier exportación a Excel en curso para
    // dejar el event loop libre para las tramas del DS-300.
    try { require('./ExportGuard').abortAll(); } catch {}

    // El entreno libre que estuviera preparado o en pista deja la caja: desde aquí
    // las señales son de la manga (GoOwnerService ya no se las da al entreno).
    try {
      const TrainingService = require('./TrainingService');
      if (TrainingService.isReady) {
        TrainingService.stop();
        console.log('[TimingService] Training libre detenido — la manga oficial toma el control del GO');
      }
    } catch {}

    const startTime = this.now();
    const sessionDurationMs = durationMs || (race.manga_duration_minutes * 60 * 1000);

    const laneMap = {};
    lanes.forEach(ml => {
      if (ml.is_rest) return;
      laneMap[ml.lane] = {
        lane:         ml.lane,
        name:         ml.team_name || ml.driver_name || `Lane ${ml.lane}`,
        teamId:       ml.team_id   || null,
        driverId:     ml.driver_id || null,
        color:        ml.team_color || '#8b949e',
        country:      ml.team_country || null,
        // Equipo → su categoría (carrera o catálogo); individual → la del piloto.
        categoria:    (ml.team_id != null ? ml.team_categoria : ml.driver_categoria) || null,
        lapCount:      0,
        bestLapMs:     null,
        lastLapMs:     null,
        lastCrossing:  startTime,
        avgLapCount:   0,   // # of laps that contribute to the average (every
                            //   racing lap counts, including exits & pit-stops;
                            //   only the first-crossing rolling start is excluded)
        lapsMsSum:     0,
        lapAvgMs:      0,
        // Media "limpia" — solo vueltas no-exit. Se usa ÚNICAMENTE para decidir
        // si una vuelta nueva es salida. Evita que las salidas previas suban
        // la media y "escondan" a las siguientes. La UI sigue mostrando
        // lapAvgMs (la otra) y la proyección usa esa también.
        cleanAvgCount: 0,
        cleanLapsSum:  0,
        cleanAvgMs:    0,
        // La primera vuelta REAL (la primera que entra en la rama "normal" con
        // un lap_time_ms del DS, sin contar el rolling start / first crossing)
        // se marca como "warmup" y NO cuenta para mejor vuelta. Muchas mangas
        // arrancan con un cruce inicial que infla/desinfla artificialmente
        // ese primer tiempo; ignorarlo evita que aparezca como vuelta rápida
        // espuria. Cuenta para el total de vueltas, pero queda fuera de la
        // media (y por tanto de la proyección).
        firstRealLapDone: false,
        resumeWarmup:  false,  // 1ª vuelta tras un resume: fuera de VR y de la media
        exitCount:     0,
        pitStopCount:  0,
        raceBestLapMs:    null,
        raceBestEntity:   null,
        raceBestCategoria: null,
        pendingPauseAdjustMs: 0,  // ms to subtract from the next reported lap_time
                                  //   so the first crossing post-resume reflects
                                  //   only real driving time (accumulates if
                                  //   several pause cycles happen with no crossing
                                  //   in between).
      };
    });

    // Load race-wide best laps from previous mangas
    const prevBests = Lap.raceBestByLane(race.id);
    prevBests.forEach(row => {
      if (laneMap[row.lane]) {
        laneMap[row.lane].raceBestLapMs  = row.bestLapMs;
        laneMap[row.lane].raceBestEntity = row.entityName;
        laneMap[row.lane].raceBestCategoria = row.entityCategoria || null;
      }
    });

    // ── Estado por circuito ───────────────────────────────────────────────
    // Una manga abarca todos los circuitos, pero cada uno tiene ciclo de vida
    // propio (GO/fin/reloj). El mapa carril→circuito sale de circuits_config
    // (mismos offsets que SerialService). Arrancamos SOLO el circuito cuyo GO
    // disparó esto; los demás quedan 'pending' hasta recibir su propio GO.
    const { circuits, laneToCircuit } = this._buildCircuits(race, sessionDurationMs, startTime, startCircuitIndex);

    this.session = { manga, race, lanes, teams, drivers, laneMap, startTime, durationMs: sessionDurationMs, status: 'running', circuits, laneToCircuit };

    // Persistir la duración REAL que mandó el DS al arrancar (GO). Así la
    // clasificación estimada la usa también en mangas ya terminadas o tras
    // recargar, en vez del placeholder manga_duration_minutes (p.ej. 99 min),
    // que inflaría la proyección ~10×. Solo si el DS dio un valor real.
    if (durationMs && durationMs > 0) {
      try {
        const dbc = require('../config/database');
        dbc.prepare('UPDATE mangas SET actual_duration_ms = ? WHERE id = ?')
           .run(durationMs, manga.id);
        // La duración de manga la marca el DS-300 en el GO. Al arrancar la
        // PRIMERA manga de la carrera (ninguna otra tiene aún duración real),
        // ese tiempo es el de referencia del evento: lo guardamos como
        // manga_duration_minutes de la carrera para que cualquier cálculo que
        // use ese campo (fallback de arranque, proyección sin manga viva, etc.)
        // parta del tiempo REAL del DS y no del valor por defecto.
        const priorRun = dbc.prepare(
          'SELECT COUNT(*) AS c FROM mangas WHERE race_id = ? AND id <> ? AND actual_duration_ms IS NOT NULL'
        ).get(race.id, manga.id).c;
        if (priorRun === 0) {
          const mins = Math.round(durationMs / 60000);
          if (mins > 0) {
            dbc.prepare('UPDATE races SET manga_duration_minutes = ? WHERE id = ?')
               .run(mins, race.id);
          }
        }
      } catch (err) { console.error('[TimingService] persist duration error:', err.message); }
    }

    const activeLanes = Object.keys(laneMap).map(Number);
    if (SerialService.isSimulating && activeLanes.length > 0) {
      SerialService.startSimulation(activeLanes.length);
    }

    this._attachLapHandler();

    // ── Driver shifts (solo carreras de campeonato) ────────────────────
    // Mapa en memoria: lane → { shiftId, drivingMs }. Se incrementa cada
    // tick mientras la manga esté running. Se persiste a BD cada 5s.
    this._isChampionship = (race.type === 'championship');
    this._activeShiftsByLane = {};
    this.invalidateStandingsCaches();   // manga nueva: las mangas 'anteriores' cambian
    if (this._isChampionship) {
      // Activa los pre-armes del circuito que ACABA de recibir su GO: les setea
      // started_at_ms = startTime y pre_armed = 0. Los de las demás cajas se
      // activan con su propio GO (startCircuit). Con 3 cajas el GO es escalonado:
      // sellarles a todos este startTime les pondría una hora de entrada falsa
      // en la cronología del informe (el tiempo sí era correcto: se deriva del
      // reloj de SU circuito, que hasta su GO está en pending y no avanza).
      DriverShift.activatePreArmedShifts(manga.id, startTime, this._circuitLanes(startCircuitIndex));
      // Carga el mapa en memoria de los shifts abiertos: los recién activados,
      // los pre-armados de los circuitos que aún esperan su GO (cuentan 0 hasta
      // entonces) y cualquiera que quedase colgando de una caída.
      DriverShift.findAllOpenByManga(manga.id).forEach(s => {
        this._openShiftEntry(s.lane, s.id, s.driving_ms || 0);
      });
    }
    this._driverShiftTickN = 0; // contador para persistir cada 5 ticks

    this._persistCircuits();   // primer latido a disco: la manga ya es recuperable
    this._startTick();

    // Auto-fin del circuito de arranque al agotar SU tiempo. Cada circuito
    // programa el suyo al recibir su propio GO (startCircuit).
    this._scheduleCircuitAutoFinish(startCircuitIndex);

    Manga.updateStatus(manga.id, 'active');
    if (race.status === 'pending') require('../models/Race').updateStatus(race.id, 'active');
    DebugLogger.startMangaLog(manga, race);
    DebugLogger.log('manga', { event: 'start', mangaNumber: manga.number, durationMs: sessionDurationMs, activeLanes });
    SocketService.emit('manga:started', { mangaId: manga.id, ...this.getStandings() });
    require('./GoOwnerService').claimRace(race.id, `arranca la manga ${manga.number}`);
    console.log(`[TimingService] Manga ${manga.number} started @ ${Date.now()} — ${activeLanes.length} active lanes — ${race.manga_duration_minutes}min`);
    this._logEvent('go', { raceId: race.id, mangaId: manga.id, mangaNumber: manga.number, circuit: startCircuitIndex });

    // Inversión de control: en fuentes que SlotTime pilota (BART) hay que
    // ARRANCAR el hardware. No-op en DS-300 (manda la caja). Best-effort.
    SerialService.sendStart();
  }

  // ── Rehidratación tras una caída ───────────────────────────────────────────

  /**
   * Reconstruye la sesión de una manga que se quedó a medias porque el proceso
   * murió. NO es un GO: no sella `started_at`, no activa pre-armes, no arranca el
   * hardware y no emite `manga:started`. La manga ya estaba corriendo; lo único
   * que se perdió fue la memoria del proceso.
   *
   * El ancla de cada circuito (`startTime`) es reloj de pared y ya venía
   * desplazada por sus pausas, así que el transcurrido se recalcula solo — con la
   * caída incluida, que es lo correcto: los coches han seguido rodando y la caja
   * ha seguido contando.
   *
   * Lo llama SessionRecovery, y SOLO después de que la caja confirme por latido o
   * por un cruce que la carrera sigue viva.
   */
  rehydrateManga({ manga, race, lanes, teams, drivers, circuits: filas, outageMs = 0 }) {
    if (this.session) this.stopManga(false);

    const durationMs = (race.manga_duration_minutes || 0) * 60000;
    const { circuits, laneToCircuit } = this._buildCircuits(race, durationMs, Date.now(), 0);

    // Estado real de cada circuito, tal como quedó en disco.
    filas.forEach(f => {
      const c = circuits[f.circuitIndex];
      if (!c) return;
      c.status     = f.status;
      c.startTime  = f.startTime;
      c.endTime    = f.endTime;
      c.pauseStart = f.pauseStart;
      c.durationMs = f.durationMs || durationMs;
    });

    // El reloj global de la manga: el arranque más temprano de sus circuitos.
    const arranques = filas.map(f => f.startTime).filter(t => t != null);
    const startTime = arranques.length ? Math.min(...arranques) : Date.now();

    const laneMap = this._buildLaneMap(lanes, startTime);
    this.session = {
      manga, race, lanes, teams, drivers, laneMap, startTime,
      durationMs, status: 'running', circuits, laneToCircuit,
    };

    // Vueltas, medias, mejor vuelta y último cruce se reconstruyen de `laps`.
    const restaurados = this._restoreLaneStatsFromDb(manga.id, circuits, laneToCircuit);

    // Turnos de piloto: el contador sigue donde lo dejó, y el tiempo de la caída
    // se le apunta al piloto que estaba al volante (estaba conduciendo).
    this._isChampionship = (race.type === 'championship');
    this._activeShiftsByLane = {};
    if (this._isChampionship) {
      DriverShift.findAllOpenByManga(manga.id).forEach(s => {
        if (s.pre_armed) return;                       // nunca llegó a rodar
        const e = this._openShiftEntry(s.lane, s.id, s.driving_ms || 0);
        // `elapsed_at_ms` es el transcurrido del circuito cuando se escribió
        // `driving_ms`. Retomando desde ahí, la caída se cuenta como conducida.
        if (s.elapsed_at_ms != null) e.openElapsedMs = s.elapsed_at_ms;
      });
    }

    this._attachLapHandler();

    this._driverShiftTickN = 0;
    this._persistCircuits();
    this._startTick();
    Object.values(circuits).forEach(c => {
      if (c.status === 'running') this._scheduleCircuitAutoFinish(c.index);
    });

    // Vueltas que la caja contó mientras estábamos caídos: se reponen con la
    // media del carril, marcadas como estimadas. Diferido, porque el contador
    // byte12 del DS solo se conoce tras el primer cruce de cada carril.
    if (outageMs > 0) {
      this._outageReconcileTimer = setTimeout(
        () => this._reconcileAfterOutage(manga.id, race.id),
        RECONCILE_OUTAGE_DELAY_MS,
      );
    }

    DebugLogger.startMangaLog(manga, race);
    SocketService.emit('manga:recovered', { mangaId: manga.id, raceId: race.id, outageMs, ...this.getStandings() });
    console.warn(`[TimingService] Manga ${manga.number} RECUPERADA — caída de ${(outageMs / 1000).toFixed(0)}s · ${restaurados.lanes} carriles, ${restaurados.laps} vueltas`);
    this._logEvent('recovered', { raceId: race.id, mangaId: manga.id, mangaNumber: manga.number, payload: { outageMs } });

    return { lanes: restaurados.lanes, laps: restaurados.laps, circuits: filas.length };
  }

  /**
   * Manga cancelada a mitad (STOP) cuyas vueltas se han recuperado: vuelve a la
   * pista EN PAUSA, con el tiempo que le quedaba a cada circuito. El rato entre
   * el STOP y la recuperación cuenta como pausa. Sigue con «Reanudar» (BART,
   * simulación), con un GO nuevo por los minutos que quedan (TicTac, Arduino,
   * Phidget) o con el GO de la caja (DS): ver resumeAfterStopGo.
   */
  resumeAfterStop({ manga, race, lanes, teams, drivers, circuits: filas }) {
    if (this.session) throw new Error('session_running');
    const now = this.now();
    // La duración real de la manga (la que mandó la caja al GO), no la de la carrera.
    const durationMs = Math.max(0, ...filas.map(f => f.durationMs || 0)) || (race.manga_duration_minutes || 0) * 60000;
    const { circuits, laneToCircuit } = this._buildCircuits(race, durationMs, now, 0);
    circuits[0].status = 'pending';
    circuits[0].startTime = null;

    filas.forEach(f => {
      const c = circuits[f.circuitIndex];
      if (!c) return;
      c.durationMs = f.durationMs || durationMs;
      if (f.status === 'finished') {
        c.status = 'finished'; c.startTime = f.startTime; c.endTime = f.endTime;
      } else if (f.status === 'running' || f.status === 'paused') {
        c.status = 'paused'; c.pauseStart = now; c.startTime = now - (f.elapsedMs || 0); c.endTime = null;
      }
    });

    const arranques = Object.values(circuits).map(c => c.startTime).filter(t => t != null);
    const startTime = arranques.length ? Math.min(...arranques) : now;
    const laneMap = this._buildLaneMap(lanes, startTime);
    this.session = {
      manga, race, lanes, teams, drivers, laneMap, startTime,
      durationMs, status: 'running', circuits, laneToCircuit,
      pauseStart: now, restartedAfterStop: true,
    };
    const restaurados = this._restoreLaneStatsFromDb(manga.id, circuits, laneToCircuit);

    this._isChampionship = (race.type === 'championship');
    this._activeShiftsByLane = {};
    if (this._isChampionship) {
      DriverShift.findAllOpenByManga(manga.id).forEach(s => {
        if (s.pre_armed) return;
        const e = this._openShiftEntry(s.lane, s.id, s.driving_ms || 0);
        if (s.elapsed_at_ms != null) e.openElapsedMs = s.elapsed_at_ms;
      });
    }

    this._boxDraining = false;
    this._attachLapHandler();
    this._persistCircuits();
    DebugLogger.startMangaLog(manga, race);
    console.warn(`[TimingService] Manga ${manga.number} recuperada tras un STOP: en pausa, quedan ${Math.round(this.remainingAfterStopMs() / 1000)} s`);
    SocketService.emit('manga:paused');
    SocketService.emitStandings(this.getStandings());
    require('./GoOwnerService').notify();
    return { lanes: restaurados.lanes, laps: restaurados.laps, remainingMs: this.remainingAfterStopMs() };
  }

  /** Lo que le queda a la manga seguida tras un STOP (el circuito con más), o null. */
  remainingAfterStopMs() {
    if (!this.session || !this.session.restartedAfterStop) return null;
    const vals = this._circuitClocks().filter(c => c.status === 'paused' || c.status === 'running').map(c => c.remainingMs);
    return vals.length ? Math.max(...vals) : 0;
  }

  /**
   * GO de la caja con la manga seguida tras un STOP en pausa: es la
   * reanudación, no un arranque (startCircuit reiniciaría su reloj). La
   * duración que mande la caja no cuenta: el fin lo pone PitWall.
   */
  resumeAfterStopGo(ci, boxDurationMs = null) {
    if (!this.session || !this.session.restartedAfterStop) return false;
    const paused = Object.values(this.session.circuits).filter(c => c.status === 'paused');
    if (!paused.length) return false;
    // DS: PitWall no puede cortar la corriente. Si la caja se programó con lo
    // que quedaba (su GO lo dice, a 10 s), manda su tiempo y su fin corta la
    // pista. Si no (p. ej. el tiempo general), PitWall cierra a su hora y avisa
    // de que hay que parar la caja a mano.
    if (!SerialService.softwareGo) {
      const quedan = this.remainingAfterStopMs();
      const match = boxDurationMs != null && Math.abs(boxDurationMs - quedan) <= TimingServiceClass.BOX_TIME_TOLERANCE_MS;
      this.session.boxTimed = match;
      if (match) {
        for (const c of paused) c.durationMs = this._circuitElapsedMs(c.index) + boxDurationMs;
        // El reloj del directo sale de la duración de la manga: también la de la caja.
        this.session.durationMs = this.getElapsedMs() + boxDurationMs;
      }
      SocketService.emit('afterstop:box', { match, boxMs: boxDurationMs, remainingMs: quedan });
      this._logEvent('box_time', { raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number, payload: { match, boxMs: boxDurationMs, remainingMs: quedan } });
    }
    if (SerialService.isAggregator || SerialService.softwareGo) this.resumeManga();
    else if (this.session.circuits[ci] && this.session.circuits[ci].status === 'paused') this.resumeCircuit(ci);
    else return false;
    return true;
  }

  /** El laneMap en su estado inicial (todo a cero). Compartido con startManga. */
  _buildLaneMap(lanes, startTime) {
    const laneMap = {};
    lanes.forEach(ml => {
      if (ml.is_rest) return;
      laneMap[ml.lane] = {
        lane: ml.lane,
        name: ml.team_name || ml.driver_name || `Lane ${ml.lane}`,
        teamId: ml.team_id || null,
        driverId: ml.driver_id || null,
        color: ml.team_color || '#8b949e',
        country: ml.team_country || null,
        categoria: (ml.team_id != null ? ml.team_categoria : ml.driver_categoria) || null,
        lapCount: 0, bestLapMs: null, lastLapMs: null, lastCrossing: startTime,
        avgLapCount: 0, lapsMsSum: 0, lapAvgMs: 0,
        cleanAvgCount: 0, cleanLapsSum: 0, cleanAvgMs: 0,
        firstRealLapDone: false, resumeWarmup: false,
        raceBestLapMs: null, raceBestEntity: null, raceBestCategoria: null,
        pendingPauseAdjustMs: 0,
        refAvgMs: 0, circuitStartTime: null,
      };
    });
    return laneMap;
  }

  /**
   * Repuebla los contadores de cada carril desde `laps`. Todo lo que el motor
   * llevaba en memoria (vueltas, media, media limpia, mejor vuelta, último cruce)
   * está derivado de filas que ya están en disco.
   */
  _restoreLaneStatsFromDb(mangaId, circuits, laneToCircuit) {
    const db = require('../config/database');
    const filas = db.prepare(`
      SELECT lane, COUNT(*) AS n,
             MIN(CASE WHEN is_exit = 0 AND is_warmup = 0 AND lap_number > 1 THEN lap_time_ms END) AS best,
             SUM(CASE WHEN is_warmup = 0 THEN lap_time_ms ELSE 0 END) AS sumMs,
             SUM(CASE WHEN is_warmup = 0 THEN 1 ELSE 0 END) AS cnt,
             SUM(is_exit) AS exits,
             SUM(is_pit_stop) AS pits,
             MAX(elapsed_ms) AS maxElapsed,
             MAX(lap_number) AS maxLap
      FROM laps INDEXED BY idx_laps_manga
      WHERE manga_id = ? AND is_ghost = 0
      GROUP BY lane
    `).all(mangaId);

    // La media limpia ya no sale de is_exit (ahora es la regla de TicTac): se
    // rehace vuelta a vuelta con el criterio de siempre, como en el directo.
    const limpiaPorCarril = new Map();
    const acc = new Map();
    for (const v of db.prepare(`
      SELECT lane, lap_time_ms AS t, is_warmup AS w
        FROM laps INDEXED BY idx_laps_manga
       WHERE manga_id = ? AND is_ghost = 0
       ORDER BY elapsed_ms, id
    `).all(mangaId)) {
      const a = acc.get(v.lane) || { sum: 0, cnt: 0, cSum: 0, cCnt: 0 };
      const ref = a.cCnt ? a.cSum / a.cCnt : (a.cnt ? a.sum / a.cnt : 0);
      if (v.w) continue;                  // el cruce de salida nunca entra en la media
      if (!(ref > 0 && v.t - ref >= EXIT_MARGIN_MS)) { a.cSum += v.t; a.cCnt++; }
      a.sum += v.t; a.cnt++;
      acc.set(v.lane, a);
    }
    for (const [lane, a] of acc) limpiaPorCarril.set(lane, { cnt: a.cCnt, sum: a.cSum });

    let totalLaps = 0;
    for (const f of filas) {
      const ld = this.session.laneMap[f.lane];
      if (!ld) continue;
      const ci = laneToCircuit[f.lane];
      const c  = ci != null ? circuits[ci] : null;

      ld.lapCount      = f.maxLap || f.n;
      ld.bestLapMs     = f.best ?? null;
      ld.avgLapCount   = f.cnt || 0;
      ld.lapsMsSum     = f.sumMs || 0;
      ld.lapAvgMs      = ld.avgLapCount ? ld.lapsMsSum / ld.avgLapCount : 0;
      const limpia = limpiaPorCarril.get(f.lane) || { cnt: 0, sum: 0 };
      ld.cleanAvgCount = limpia.cnt;
      ld.cleanLapsSum  = limpia.sum;
      ld.cleanAvgMs    = ld.cleanAvgCount ? ld.cleanLapsSum / ld.cleanAvgCount : 0;
      ld.exitCount     = f.exits || 0;
      ld.pitStopCount  = f.pits || 0;
      ld.refAvgMs      = ld.cleanAvgMs || ld.lapAvgMs;
      // El nombre correcto que lee la lógica de warmup es firstRealLapDone: si
      // el carril ya cruzó (hay vueltas en disco), el cruce de salida ya se
      // consumió → la siguiente vuelta tras la restauración NO es warmup.
      ld.firstRealLapDone = ld.lapCount > 0;
      ld.circuitStartTime = c ? c.startTime : null;
      // `elapsed_ms` es relativo al arranque de SU circuito, así que el último
      // cruce en reloj de pared se reconstruye sumándolo al ancla del circuito.
      ld.lastCrossing  = (c && c.startTime != null && f.maxElapsed != null)
        ? c.startTime + f.maxElapsed
        : this.session.startTime;
      totalLaps += f.n;
    }

    // Mejor vuelta de la CARRERA por carril (sobrevive a la rotación).
    try {
      Lap.raceBestByLane(this.session.race.id).forEach(row => {
        const ld = this.session.laneMap[row.lane];
        if (!ld) return;
        ld.raceBestLapMs = row.bestLapMs;
        ld.raceBestEntity = row.entityName;
        ld.raceBestCategoria = row.entityCategoria || null;
      });
    } catch { /* sin vueltas previas */ }

    return { lanes: filas.length, laps: totalLaps };
  }

  /**
   * Repone las vueltas que la caja contó mientras PitWall estaba caído.
   *
   * La caja no se entera de que nos hemos caído: sigue cronometrando y su
   * contador byte12 sigue subiendo. Comparándolo con lo que hay en BD sabemos
   * CUÁNTAS vueltas nos perdimos, aunque no sus tiempos. Se reponen con la media
   * del carril y se marcan `is_estimated`: el equipo no pierde vueltas —que es lo
   * que decide la carrera— y el informe deja constancia de la estimación.
   *
   * Se ejecuta un rato después de rehidratar, cuando ya ha cruzado cada carril y
   * su byte12 es conocido.
   */
  _reconcileAfterOutage(mangaId, raceId) {
    this._outageReconcileTimer = null;
    if (!this.session || this.session.manga.id !== mangaId) return;
    if (SerialService.getLinkStatus().simulating || SerialService.isBart) return;

    const counters = SerialService.getDsLapCounters();
    if (!counters || !Object.keys(counters).length) {
      console.warn('[TimingService] Reconciliación de caída: la caja aún no ha reportado contadores.');
      return;
    }

    let repuestas = 0;
    for (const ld of Object.values(this.session.laneMap)) {
      const dsCount = counters[ld.lane];
      if (dsCount == null) continue;
      const row = TimingServiceClass.dsCountedLaps(mangaId, ld.lane);
      const registered = row.n;
      let missing = TimingServiceClass.absoluteDsCount(dsCount, registered) - registered;
      if (missing <= 0) continue;

      // Una caída larga puede haberse comido muchas vueltas. Es legítimo reponer
      // más de las 3 del cruce de bandera, pero no una barbaridad: capamos a lo
      // que da de sí la caída con la media del carril.
      const refAvg = ld.refAvgMs > 0 ? Math.round(ld.refAvgMs) : 0;
      if (!refAvg) continue;
      const tope = Math.max(1, Math.ceil((MangaCircuit.outageMs(mangaId) || 0) / refAvg) + 1);
      if (missing > tope) {
        console.warn(`[TimingService] Reconciliación de caída, carril ${ld.lane}: faltan ${missing} vueltas pero la caída solo da para ${tope}. Capado.`);
        missing = tope;
      }

      const ci = this.session.laneToCircuit[ld.lane];
      const c  = ci != null ? this.session.circuits[ci] : null;
      let lapNum  = row?.maxNum || 0;
      let elapsed = (c && c.startTime != null && ld.lastCrossing != null)
        ? Math.max(0, ld.lastCrossing - c.startTime)
        : 0;

      for (let k = 0; k < missing; k++) {
        lapNum  += 1;
        elapsed += refAvg;
        try {
          Lap.create({
            race_id: raceId, manga_id: mangaId,
            team_id: ld.teamId, driver_id: ld.driverId,
            lane: ld.lane, lap_number: lapNum,
            lap_time_ms: refAvg, elapsed_ms: elapsed,
            is_exit: 0, is_ghost: 0, is_warmup: 0, is_estimated: 1,
          });
          repuestas++;
        } catch (err) { console.error('[TimingService] reponer vuelta de caída:', err.message); }
      }
      ld.lapCount = lapNum - (ld.lapNumOffset || 0);
      console.warn(`[TimingService] Caída: carril ${ld.lane} → +${missing} vuelta(s) estimada(s) @ ${refAvg}ms`);
    }

    if (repuestas > 0) {
      this.invalidateStandingsCaches();
      DebugLogger.log('manga', { event: 'outage_reconcile', mangaId, repuestas });
      SocketService.emit('recovery:laps', { mangaId, repuestas });
      SocketService.emitStandings(this.getStandings());
    }
    console.warn(`[TimingService] Reconciliación de caída terminada: ${repuestas} vuelta(s) repuesta(s).`);
  }

  // ── Estado por circuito (helpers) ───────────────────────────────────────────

  // Construye el mapa carril→circuito y el estado por circuito a partir de
  // circuits_config (p.ej. "[8,8]"). Solo `startCi` arranca; el resto 'pending'.
  _buildCircuits(race, durationMs, startTime, startCi) {
    let cfg = [];
    try { cfg = JSON.parse(race.circuits_config || '[]'); } catch {}
    const counts = (Array.isArray(cfg) && cfg.length) ? cfg : [race.lanes_count || 0];
    const circuits = {};
    const laneToCircuit = {};
    let off = 0;
    counts.forEach((n, ci) => {
      for (let l = off + 1; l <= off + n; l++) laneToCircuit[l] = ci;
      circuits[ci] = {
        index: ci,
        status: ci === startCi ? 'running' : 'pending',
        startTime: ci === startCi ? startTime : null,
        endTime: null,           // lo fija finishCircuit(); congela el reloj del circuito
        durationMs,
        autoStopTimer: null,
        laneCount: n,
      };
      off += n;
    });
    // Salvaguarda: si el circuito de arranque no aparece en la config, créalo.
    if (!circuits[startCi]) {
      circuits[startCi] = { index: startCi, status: 'running', startTime, endTime: null, durationMs, autoStopTimer: null, laneCount: 0 };
    }
    return { circuits, laneToCircuit };
  }

  // (Re)programa el auto-fin de un circuito según el tiempo que le queda.
  //
  // Este timeout es un respaldo por si una caja no manda NUNCA su trama de fin
  // (0xA4/0xA7) — pero corre por reloj real, y compite en el tiempo contra la
  // trama de fin de verdad. Si el bucle de eventos va cargado (muchos
  // espectadores, un pico de trabajo puntual…) el procesado de esa trama real
  // se puede retrasar — y sin margen, este respaldo se adelanta, cierra el
  // circuito, y la última vuelta legítima que llega justo después se descarta
  // en silencio (circuit_not_running). Dos capas de protección:
  //   1) AUTO_FINISH_GRACE_MS: margen sobre la duración nominal.
  //   2) _onCrossing() reprograma este mismo timer en CADA cruce real de este
  //      circuito (ver ahí) — así el respaldo cuenta el tiempo desde el
  //      ÚLTIMO cruce visto, no desde el inicio de la manga. Mientras sigan
  //      llegando cruces (aunque lleguen tarde por congestión) el respaldo
  //      nunca dispara; solo lo hace tras un silencio real de ese circuito.
  // Una caja de verdad muerta tarda unos segundos más en detectarse
  // (irrelevante en una manga de varios minutos), pero la trama real gana la
  // carrera salvo que el circuito esté genuinamente parado.
  _scheduleCircuitAutoFinish(ci) {
    const c = this.session && this.session.circuits[ci];
    if (!c) return;
    if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }
    // El simulador aleatorio no manda trama de fin: este timer ES el fin de la
    // manga, así que cierra justo al agotar el tiempo, sin margen.
    // Manga seguida tras un STOP: la caja corre su tiempo general, no el que
    // quedaba, así que el fin lo pone PitWall, justo al agotarse.
    const restarted = !!this.session.restartedAfterStop && !this.session.boxTimed;
    const AUTO_FINISH_GRACE_MS = (SerialService.endsByTimer || restarted) ? 0 : 30000;
    const elapsed   = c.startTime ? (this.now() - c.startTime) : 0;
    const remaining = Math.max(0, c.durationMs - elapsed) + AUTO_FINISH_GRACE_MS;
    c.autoStopTimer = setTimeout(() => {
      console.log(`[TimingService] Circuito ${ci + 1} auto-finalizado (tiempo agotado + margen)`);
      if (restarted && !SerialService.softwareGo) {
        this._boxDraining = true;
        SocketService.emit('afterstop:stop_box', {});
      }
      this.finishCircuit(ci);
    }, remaining);
  }

  _clearAllCircuitTimers() {
    if (!this.session || !this.session.circuits) return;
    for (const c of Object.values(this.session.circuits)) {
      if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }
    }
  }

  // Carriles activos (en laneMap) que pertenecen a un circuito.
  _circuitLanes(ci) {
    if (!this.session) return [];
    return Object.values(this.session.laneMap)
      .filter(ld => this.session.laneToCircuit[ld.lane] === ci)
      .map(ld => ld.lane);
  }

  // Tiempo EFECTIVO transcurrido de un circuito desde su GO, ya descontadas sus
  // pausas. La resta sale gratis porque `resumeCircuit` desplaza `startTime` por
  // la duración de cada pausa: `startTime` no es el instante del GO, es el ancla
  // móvil del tiempo efectivo. Devuelve null si el circuito no existe.
  //
  // Es la base del contador de turnos: driving_ms se deriva de aquí en vez de
  // acumular ticks, así que no arrastra la deriva del setInterval (medidos ~1032
  // ppm en este banco → ~89 s por piloto en 24 h, y siempre a la baja).
  _circuitElapsedMs(ci) {
    const c = this.session && this.session.circuits[ci];
    if (!c) return null;
    if (c.status === 'pending')  return 0;   // GO escalonado: su caja aún no ha arrancado
    if (c.status === 'finished') return Math.max(0, (c.endTime   || this.now()) - c.startTime);
    if (c.status === 'paused')   return Math.max(0, (c.pauseStart || this.now()) - c.startTime);
    return Math.max(0, this.now() - c.startTime);   // running
  }

  // Reloj de cada circuito para la UI: tiempo restante propio según su estado.
  _circuitClocks() {
    if (!this.session) return [];
    return Object.values(this.session.circuits)
      .sort((a, b) => a.index - b.index)
      .map(c => {
        let remainingMs;
        if (c.status === 'pending')       remainingMs = c.durationMs;
        else if (c.status === 'finished') remainingMs = 0;
        else                              remainingMs = Math.max(0, c.durationMs - this._circuitElapsedMs(c.index));
        return { index: c.index, status: c.status, remainingMs };
      });
  }

  // Arranca un circuito por su GO (cuando la manga ya existe). Cada circuito
  // cuenta su tiempo desde SU propio GO.
  startCircuit(ci, durationMs = null) {
    if (!this.session) return;
    const c = this.session.circuits[ci];
    if (!c) { console.log(`[TimingService] startCircuit: circuito ${ci + 1} no está en la config`); return; }
    if (c.status === 'running') return;   // su GO ya estaba dado → ignorar
    c.status    = 'running';
    c.startTime = this.now();
    c.endTime   = null;   // por si el circuito se relanza tras un stop forzado
    if (durationMs) c.durationMs = durationMs;

    // Los pilotos de ESTA caja entran ahora, no cuando arrancó la primera: su
    // hora de entrada es su propio GO. El contador ya era correcto (deriva del
    // reloj del circuito, en pending congelado a 0); esto arregla la cronología.
    if (this._isChampionship && this.session.manga) {
      DriverShift.activatePreArmedShifts(this.session.manga.id, c.startTime, this._circuitLanes(ci));
    }

    this._scheduleCircuitAutoFinish(ci);
    this._persistCircuits();
    console.log(`[TimingService] Circuito ${ci + 1} arrancado @ ${c.startTime}`);
    this._logEvent('go', { raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number, circuit: ci });
    SocketService.emitStandings(this.getStandings());
  }

  // Arranca TODOS los circuitos pendientes a la vez. En simulación/BART hay una
  // sola señal de GO (no una caja DS por circuito), así que un único arranque
  // cubre todos los carriles. No-op para los que ya corren.
  startAllCircuits(durationMs = null) {
    if (!this.session) return;
    Object.values(this.session.circuits).forEach(c => {
      if (c.status === 'pending') this.startCircuit(c.index, durationMs);
    });
  }

  // Finaliza TODOS los circuitos que sigan corriendo. Lo usa el agrupador: una
  // sola trama de fin (tiempo agotado) cubre todas las cajas del puerto, igual
  // que un único GO las arranca todas. No-op para los que ya terminaron.
  finishAllCircuits() {
    if (!this.session) return;
    Object.values(this.session.circuits).forEach(c => {
      if (c.status === 'running') this.finishCircuit(c.index);
    });
  }

  // ── Reloj de la manga ───────────────────────────────────────────────────────
  // Todo lo que mide la manga (arranque, cruces, pausas, fin, ventanas de bandera)
  // usa este reloj. Fuera de la simulación es el de pared. En una carrera simulada
  // es el de las TRAMAS: los cruces llegan con la hora de su trama (SerialService
  // la usa también para reponer vueltas perdidas), así que arranque, pausas y fin
  // tienen que ir en esa misma escala o la resta sale con relojes distintos
  // (elapsed_ms negativos, coma y desempate rotos). Entre trama y trama avanza a
  // ×`rate` para que el cronómetro no vaya a saltos, sin pasar de `cap` (la hora
  // de la trama siguiente): el reloj nunca se adelanta a un cruce que aún no ha
  // llegado. `rate` 0 = congelado (pausa del panel, volcado del final de manga).
  // Solo vale mientras se reproduce: si la simulación se dejó sin «Parar» y se
  // volvió al DS, una manga real no puede heredar un reloj de tramas congelado.
  now() {
    const k = this._simClock;
    if (!k || !SerialService._simReplay) return Date.now();
    return Math.min(k.ts + (Date.now() - k.at) * k.rate, k.cap);
  }

  simSetClock(ts, rate = 0, cap = ts) {
    this._simClock = { ts, at: Date.now(), rate, cap: Math.max(ts, cap) };
  }

  // Cambia la velocidad del reloj simulado sin moverlo (pausa del panel = 0).
  simSetRate(rate) {
    const k = this._simClock;
    if (k) this.simSetClock(this.now(), rate, k.cap);
  }

  simClearClock() { this._simClock = null; }

  // Finaliza un circuito (fin normal o tiempo agotado). La manga se cierra de
  // verdad cuando NINGÚN circuito sigue corriendo y al menos uno terminó.
  finishCircuit(ci) {
    if (!this.session) return;
    const c = this.session.circuits[ci];
    if (!c || c.status !== 'running') return;
    c.endTime = this.now();   // ANTES del cambio de estado: _circuitElapsedMs ya lo lee
    c.status  = 'finished';
    this.invalidateStandingsCaches();   // el circuito ya no aporta tiempo restante
    if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }
    console.log(`[TimingService] Circuito ${ci + 1} finalizado`);
    // Fuentes sin reloj propio (BART…): corta la corriente de ESTE circuito ya,
    // sin esperar a que acaben los demás. No-op con un DS.
    SerialService.sendStop(ci);

    // Los turnos de ESTE circuito se cierran en SU instante de fin. Con tres
    // cajas, esperar a stopManga() les colgaría el ended_at_ms de la última en
    // terminar. El tiempo ya no crece (elapsed queda congelado en endTime), pero
    // la cronología del informe sí quedaría falseada.
    if (this._isChampionship) this._closeDriverShiftsForCircuit(ci);
    this._persistCircuits();
    this._openLateWindows(ci);

    const list = Object.values(this.session.circuits);
    const anyRunning  = list.some(x => x.status === 'running');
    const anyFinished = list.some(x => x.status === 'finished');
    if (!anyRunning && anyFinished) {
      console.log('[TimingService] Todos los circuitos finalizados → cierre de manga');
      this.stopManga(true);
    } else {
      SocketService.emitStandings(this.getStandings());
    }
  }

  // ── Stop manga ────────────────────────────────────────────────────────────

  stopManga(updateDb = true) {
    if (!this.session) return;

    // Inversión de control: parar el hardware que SlotTime pilota (BART).
    // No-op en DS-300. Best-effort.
    SerialService.sendStop();

    clearInterval(this._tickInt);
    clearTimeout(this._autoStopTimer);
    clearTimeout(this._outageReconcileTimer);
    this._tickInt = this._autoStopTimer = this._outageReconcileTimer = null;
    this._clearAllCircuitTimers();

    this._releaseLapHandler();
    this._pendingSetup = null;

    // Arrastre del piloto: ANTES de cerrar los turnos, apuntamos qué piloto
    // llevaba cada equipo. Si el equipo corre la manga siguiente, ese piloto se
    // pre-arma en su nuevo carril para que NO baje del coche al cambiar de
    // manga (puede rodar varias seguidas); solo lo sustituye un fichaje nuevo.
    let carrySnapshot = [];
    if (this._isChampionship) {
      try {
        carrySnapshot = DriverShift.findAllOpenByManga(this.session.manga.id)
          .filter(s => !s.pre_armed && s.team_id && s.driver_id);
      } catch (err) { console.error('[TimingService] carry snapshot', err.message); }
    }

    // Cierra los shifts abiertos que queden. Cada uno con el tiempo calculado y
    // el instante de fin de SU circuito: los de un circuito que ya terminó se
    // cerraron en finishCircuit(), aquí caen los de un stop manual o los de
    // circuitos que nunca llegaron a finalizar. closeAllOpenForManga queda de
    // red de seguridad para huérfanos que no estén en el mapa (p.ej. tras una
    // caída). Solo aplica a campeonato.
    if (this._isChampionship) {
      const nowTs = Date.now();
      for (const lane of Object.keys(this._activeShiftsByLane)) {
        const e = this._activeShiftsByLane[lane];
        const c = this.session.circuits[e.ci];
        try { DriverShift.closeShift(e.shiftId, (c && c.endTime) || nowTs, this._drivingMsOf(e)); }
        catch (err) { console.error('[TimingService] closeShift', err.message); }
      }
      DriverShift.closeAllOpenForManga(this.session.manga.id, nowTs);
      this._activeShiftsByLane = {};
    }

    let nextMangaId  = null;
    let nextLanes    = {};   // { currentLane → nextLane }
    let isTandaEnd   = false;
    let nextTandaId  = null;
    let nextTandaNumber = null;
    let reconcileData = null;   // snapshot para la reconciliación del cruce "en la bandera"
    let tandaBackup   = null;   // { raceId, label } → copia de la BD al cerrar la tanda

    // Todo lo que sigue toca la BD. Si algo lanza (disco lleno hacia la hora 20,
    // SQLITE_BUSY, IOERR), la excepción subía al handler global y `this.session`
    // se quedaba sin vaciar: la manga acababa 'finished' en BD pero con sesión
    // viva, el tick parado y el handler de cruces ya desenganchado. Peor: como
    // `activeMangaId` seguía puesto, el siguiente GO del DS entraba por la rama
    // de "arrancar circuito" y arrastraba el zombi a la manga siguiente.
    // El `finally` garantiza que la sesión se cierra pase lo que pase.
    try {

    if (updateDb) {
      // "Coma": fracción de la vuelta en curso al caer la bandera, estimada
      // como (fin del circuito − último cruce) / media limpia del carril y
      // capada a 0.99 (con un solo sensor en meta nunca puede ser vuelta
      // entera). Se persiste en manga_lanes.coma para el desempate a igual
      // número de vueltas en la clasificación.
      const dbConn = require('../config/database');
      const comaStmt = dbConn.prepare('UPDATE manga_lanes SET coma = ?, last_cross_ms = ? WHERE manga_id = ? AND lane = ?');
      const nowTs = this.now();
      for (const ld of Object.values(this.session.laneMap)) {
        const ci = this.session.laneToCircuit[ld.lane];
        const c  = ci != null ? this.session.circuits[ci] : null;
        // Fin REAL de SU circuito. Con varias cajas una puede terminar antes que
        // las otras: usar el fin nominal (arranque + duración) o `nowTs` —que es
        // cuando terminó la ÚLTIMA— le regalaba a esos carriles el tiempo que su
        // caja ya llevaba parada, y su coma se saturaba a 0.99. En un empate a
        // vueltas eso decide posiciones.
        const finNominal = c ? c.startTime + (c.durationMs || this.session.durationMs) : nowTs;
        const endTs = c ? Math.min(nowTs, c.endTime || finNominal) : nowTs;
        const refAvg = ld.cleanAvgMs > 0 ? ld.cleanAvgMs : ld.lapAvgMs;
        let coma = 0;
        if (ld.lapCount > 0 && refAvg > 0 && ld.lastCrossing) {
          coma = Math.min(0.99, Math.max(0, (endTs - ld.lastCrossing) / refAvg));
        }
        // Instante del último cruce: desempata entre equipos de la misma manga final.
        let crossMs = (ld.lapCount > 0 && ld.lastCrossing && c) ? Math.max(0, Math.round(ld.lastCrossing - c.startTime)) : null;
        // Si su cruce de bandera ya llegó (circuito terminado antes que la manga), la
        // vuelta ya está completada: no queda fracción de la siguiente.
        const flag = this._lateWindows.get(ld.lane);
        if (flag && flag.used && flag.mangaId === this.session.manga.id) { coma = 0; crossMs = flag.crossMs; }
        try {
          comaStmt.run(+coma.toFixed(3), crossMs, this.session.manga.id, ld.lane);
        } catch (err) { console.error('[TimingService] persist coma error:', err.message); }
      }

      // ── Snapshot para la reconciliación del cruce "en la bandera" ──────────
      // El frame de FIN de manga (0xA4) se procesa µs ANTES que el frame del
      // último cruce; ese cruce llega con el circuito ya 'finished' y, si no lo
      // recoge la ventana de _openLateWindows, se pierde 1 vuelta que el DS SÍ
      // contó (byte12). Guardamos aquí lo necesario para, pasada la ventana,
      // comparar byte12 con lo persistido y reponer la(s) vuelta(s) que falten.
      // Red de seguridad: si el cruce entró por la ventana con su tiempo real,
      // el contador ya cuadra y no se repone nada. Solo DS-300 REAL.
      const simNow = SerialService.getLinkStatus().simulating;
      // Tras un STOP la caja volvió a contar desde cero: su contador ya no se
      // puede comparar con las vueltas de la manga (repondría vueltas falsas).
      if (!simNow && !SerialService.isBart && !this.session.restartedAfterStop) {
        reconcileData = {
          mangaId:     this.session.manga.id,
          raceId:      this.session.race.id,
          mangaNumber: this.session.manga.number,
          lanes: Object.values(this.session.laneMap).map(ld => {
            const ci = this.session.laneToCircuit[ld.lane];
            const c  = ci != null ? this.session.circuits[ci] : null;
            return {
              lane:             ld.lane,
              teamId:           ld.teamId,
              driverId:         ld.driverId,
              name:             ld.name,
              refAvgMs:         ld.cleanAvgMs > 0 ? ld.cleanAvgMs : ld.lapAvgMs,
              lastCrossing:     ld.lastCrossing,
              circuitStartTime: c ? c.startTime : null,
              endElapsedMs:     c && c.endTime ? c.endTime - c.startTime : null,
            };
          }),
        };
      }

      // Pasada final de salidas con la vuelta rápida definitiva de cada carril.
      for (const ld of Object.values(this.session.laneMap)) this._reflagSlowLaps(ld, this.session.manga.id);

      Manga.updateStatus(this.session.manga.id, 'finished');
      const next = Manga.nextPending(this.session.manga.tanda_id);

      if (!next) {
        // Last manga of this tanda — mark it finished and look for a next tanda
        Tanda.updateStatus(this.session.manga.tanda_id, 'finished');
        isTandaEnd = true;
        this._tandaBoundary = true; // block auto-GO until user explicitly starts next tanda

        const currentTanda = Tanda.findById(this.session.manga.tanda_id);
        tandaBackup = { raceId: this.session.race.id, label: `t${currentTanda ? currentTanda.number : this.session.manga.tanda_id}` };
        const nextTanda    = currentTanda
          ? Tanda.findNextPending(this.session.race.id, currentTanda.number)
          : null;
        if (nextTanda) {
          nextTandaId     = nextTanda.id;
          nextTandaNumber = nextTanda.number;
        }
      } else {
        nextMangaId = next.id;

        // Build cardId → next-target map (cardId = lane number for racing,
        // r1..rN for resting entities sorted alphabetically). Each value is
        // { lane } for a racing slot or { rest:true, pos, total } for rest.
        const nextLaneDefs = Manga.getLanes(next.id);
        // Misma rueda de descansos que live.ejs: sin los que ya acabaron la carrera
        // (tarjeta FINAL). Si no, en la penúltima manga el que va al carril 1 se
        // quedaba con un cardId que no existe en pantalla.
        const keyOfLane = l => l.team_id ? `t${l.team_id}` : `d${l.driver_id}`;
        const racingAfterNext = Manga.entityKeysRacingAfter(next.id);
        const racingAfterCur  = Manga.entityKeysRacingAfter(this.session.manga.id);
        const nextRest = nextLaneDefs.filter(nl => nl.is_rest && racingAfterNext.has(keyOfLane(nl)))
          .sort((a, b) => (a.team_name || a.driver_name || '').localeCompare(b.team_name || b.driver_name || ''));
        const nextRestTotal = nextRest.length;
        const nextRestPos = {};
        nextRest.forEach((nl, i) => {
          const key = nl.team_id ? `t${nl.team_id}` : `d${nl.driver_id}`;
          nextRestPos[key] = i + 1;
        });
        const nextByEntity = {};
        for (const nl of nextLaneDefs) {
          if (!nl.team_id && !nl.driver_id) continue;
          const key = nl.team_id ? `t${nl.team_id}` : `d${nl.driver_id}`;
          nextByEntity[key] = nl.is_rest
            ? { rest: true, pos: nextRestPos[key] || 0, total: nextRestTotal }
            : { lane: nl.lane };
        }

        const curRest = this.session.lanes.filter(l => l.is_rest && racingAfterCur.has(keyOfLane(l)))
          .sort((a, b) => (a.team_name || a.driver_name || '').localeCompare(b.team_name || b.driver_name || ''));
        const curRestPos = {};
        curRest.forEach((cl, i) => {
          const key = cl.team_id ? `t${cl.team_id}` : `d${cl.driver_id}`;
          curRestPos[key] = i + 1;
        });

        for (const cl of this.session.lanes) {
          if (!cl.team_id && !cl.driver_id) continue;
          const key = cl.team_id ? `t${cl.team_id}` : `d${cl.driver_id}`;
          if (nextByEntity[key] == null) continue;
          if (cl.is_rest && !curRestPos[key]) continue;   // ya acabó: tarjeta FINAL
          const cardId = cl.is_rest ? `r${curRestPos[key]}` : String(cl.lane);
          nextLanes[cardId] = nextByEntity[key];
        }

        // ── Arrastre del piloto en curso a la manga siguiente ──────────────
        // Cada equipo que sigue corriendo mantiene a su piloto: se pre-arma en
        // su NUEVO carril (el equipo rota de carril, el piloto va con el
        // equipo). Si el equipo descansa la siguiente, no se arrastra. Un
        // fichaje posterior lo sustituye (driverCheckin cierra el pre-armado
        // del carril y abre otro). No duplicamos si el carril ya tiene turno.
        for (const s of carrySnapshot) {
          const dest = nextByEntity[`t${s.team_id}`];
          if (!dest || dest.rest || dest.lane == null) continue;
          try {
            if (!DriverShift.findOpenByLane(next.id, dest.lane)) {
              DriverShift.openShift({
                mangaId:    next.id,
                raceId:     this.session.race.id,
                lane:       dest.lane,
                teamId:     s.team_id,
                driverId:   s.driver_id,
                driverName: s.driver_name,
                preArmed:   true,
              });
            }
          } catch (err) { console.error('[TimingService] carry driver', err.message); }
        }

        // Pre-register next manga so DS-300 GO can start it immediately
        const tandaId = this.session.manga.tanda_id;
        const race    = this.session.race;
        const teams   = Team.findByTanda(tandaId);
        const drivers = Driver.findByTanda(tandaId);
        this._pendingSetup = { manga: next, race, lanes: nextLaneDefs, teams, drivers };
      }
    }

    DebugLogger.log('manga', { event: 'stop', mangaNumber: this.session.manga.number, isTandaEnd, nextMangaId });
    DebugLogger.endMangaLog();
    SocketService.emit('manga:stopped', { mangaId: this.session.manga.id, nextMangaId, nextLanes, isTandaEnd, nextTandaId, nextTandaNumber });
    console.log(`[TimingService] Manga ${this.session.manga.number} stopped`);
    this._logEvent('stop', { raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number, payload: { isTandaEnd } });

    // Cuando se cierra la ÚLTIMA manga de una tanda, empujamos el dossier
    // de stats acumulado a los clientes móviles para que actualicen su
    // histórico local. El móvil ve resultados parciales tras cada tanda
    // (no sólo al cerrar la carrera entera).
    if (isTandaEnd) {
      try {
        const MobileController = require('../controllers/MobileController');
        const snapshot = MobileController.buildStatsSnapshot(this.session.race.id);
        if (snapshot) SocketService.emit('race:stats-snapshot', snapshot);
      } catch (err) {
        console.error('[TimingService] stats-snapshot emit failed:', err.message);
      }
    }

    } catch (err) {
      // La manga ya está cerrada en lo que importa (hardware parado, timers
      // fuera, handler desenganchado). Que falle la BD no puede dejar el motor
      // en un estado del que no se pueda arrancar la manga siguiente.
      console.error('[TimingService] Error cerrando la manga:', err.message);
      DebugLogger.log('manga', { event: 'stop_error', error: err.message });
    } finally {
      this.invalidateStandingsCaches();
      // OJO: aquí NO se toca `_pendingSetup`. El bloque de arriba lo arma con la
      // manga SIGUIENTE para que el próximo GO del DS la encadene solo; borrarlo
      // rompería la cadena de mangas de toda la carrera.
      this.session = null;
      this._activeShiftsByLane = {};
      // Fin de tanda: el GO vuelve al entreno aunque el directo siga abierto.
      const GoOwner = require('./GoOwnerService');
      if (isTandaEnd) GoOwner.release('fin de la tanda'); else GoOwner.notify();
    }

    // Reconciliación diferida del cruce "en la bandera": esperamos ~1.5 s a que
    // el frame del último cruce actualice byte12 en SerialService y entonces
    // reponemos en BD la(s) vuelta(s) que la caja contó pero que se descartaron
    // por llegar con el circuito ya 'finished'. Se hace tras cerrar/persistir la
    // manga y con la sesión ya vaciada (trabaja 100% sobre BD).
    if (reconcileData) {
      clearTimeout(this._flagReconcileTimer);
      this._flagReconcileTimer = setTimeout(() => {
        this._flagReconcileTimer = null;
        try { this._reconcileFinalLaps(reconcileData); }
        catch (err) { console.error('[TimingService] reconcile error:', err.message); }
      }, Math.max(TimingServiceClass.LATE_CROSSING_DEFAULT_MS, TimingServiceClass.lateCrossingGraceMs()));
    }

    // Copia de la BD al cerrar la tanda, después de la reconciliación de la
    // bandera (que aún escribe vueltas). Si para entonces ya hay otra sesión en
    // pista, no se hace: VACUUM INTO bloquea el hilo un momento.
    if (tandaBackup) {
      const wait = Math.max(TimingServiceClass.LATE_CROSSING_DEFAULT_MS, TimingServiceClass.lateCrossingGraceMs()) + 3000;
      setTimeout(() => {
        if (this.isMangaLive) return;
        require('./AutoBackup').raceSnapshot(require('../config/database'), tandaBackup);
      }, wait).unref?.();
    }
  }

  // ── Cruce de la bandera con su tiempo real (DS-300 real) ────────────────────
  // El último cruce de un carril llega µs DESPUÉS de la trama de fin de su circuito,
  // que ya lo dejó 'finished'. Antes se descartaba y la reconciliación reponía la
  // vuelta con la media del carril, perdiendo el orden real entre dos coches que
  // cruzan seguidos. Ahora, al terminar el circuito se abre una ventana por carril
  // (`late_crossing_grace_ms`) en la que UN cruce cuenta como vuelta de bandera con
  // su tiempo real. La reconciliación por contador sigue de red de seguridad.
  // Igual para todos los dispositivos (DS, BART, TicTac y simulación): 0 en Ajustes lo apaga.
  _lateEnabled() {
    return TimingServiceClass.lateCrossingGraceMs() > 0;
  }

  // Suelta el oyente de cruces al cerrar la manga — salvo que haya ventanas de vuelta
  // de bandera abiertas: el último cruce de cada carril llega µs DESPUÉS del frame de
  // fin (por eso existen las ventanas), así que el oyente vive hasta que expiren. Los
  // cruces que no encajen en ventana se descartan en _onCrossing (sesión ya vaciada).
  _releaseLapHandler() {
    if (!this._lateWindows.size) { this._detachLapHandler(); return; }
    SerialService.setRaceRunning(false);   // manga parada: el silencio del DS es normal
    const until = Math.max(...Array.from(this._lateWindows.values(), w => w.expiresAt));
    clearTimeout(this._lateCloseTimer);
    this._lateCloseTimer = setTimeout(() => {
      this._lateCloseTimer = null;
      this._lateWindows.clear();
      this._detachLapHandler();
    }, Math.max(0, until - this.now()) + 250);
  }

  // Manga nueva o cancelada: las ventanas pendientes son de una manga que ya no está
  // en pista. Sin esto, un cruce tardío se colaría en la manga anterior minutos después.
  _clearLateWindows() {
    clearTimeout(this._lateCloseTimer);
    this._lateCloseTimer = null;
    this._lateWindows.clear();
  }

  _openLateWindows(ci) {
    if (!this.session || !this._lateEnabled()) return;
    const c = this.session.circuits[ci];
    if (!c || !c.endTime) return;
    const grace = TimingServiceClass.lateCrossingGraceMs();
    for (const ld of Object.values(this.session.laneMap)) {
      if (this.session.laneToCircuit[ld.lane] !== ci || !(ld.lapCount > 0) || !ld.lastCrossing) continue;
      this._lateWindows.set(ld.lane, {
        mangaId: this.session.manga.id, raceId: this.session.race.id,
        mangaNumber: this.session.manga.number,
        teamId: ld.teamId, driverId: ld.driverId, name: ld.name,
        startTime: c.startTime, expiresAt: c.endTime + grace,
        lapNum: ld.lapCount + (ld.lapNumOffset || 0) + 1,
        lastElapsedMs: Math.max(0, ld.lastCrossing - c.startTime),
        used: false, crossMs: null,
      });
    }
  }

  // ¿Es este cruce la vuelta de bandera de un circuito ya terminado? Si sí, la guarda
  // y devuelve true (el llamador no hace nada más con él).
  _acceptLateCrossing(lane, timestamp, deviceLapTimeMs) {
    const w = this._lateWindows.get(lane);
    if (!w) return false;
    if (w.used || timestamp > w.expiresAt) {
      if (timestamp > w.expiresAt) this._lateWindows.delete(lane);
      return false;
    }
    const crossMs   = Math.max(0, Math.round(timestamp - w.startTime));
    const lapTimeMs = deviceLapTimeMs != null ? deviceLapTimeMs : Math.max(0, crossMs - w.lastElapsedMs);
    try {
      Lap.create({
        race_id: w.raceId, manga_id: w.mangaId,
        team_id: w.teamId, driver_id: w.driverId,
        lane, lap_number: w.lapNum,
        lap_time_ms: lapTimeMs, elapsed_ms: crossMs,
        is_exit: 0, is_ghost: 0, is_warmup: 0,
        is_estimated: 0, is_flag_lap: 1,
      });
    } catch (err) {
      console.error('[TimingService] late crossing error:', err.message);
      return false;
    }
    w.used = true;
    w.crossMs = crossMs;
    DebugLogger.log('crossing', { lane, timestamp, deviceLapTimeMs, flagLap: true });
    console.log(`[TimingService] Cruce de bandera carril ${lane}: vuelta ${w.lapNum} @ ${crossMs}ms (tiempo real ${lapTimeMs}ms)`);
    // Completó su vuelta al caer la bandera: no queda fracción de la siguiente.
    try {
      require('../config/database')
        .prepare('UPDATE manga_lanes SET coma = 0, last_cross_ms = ? WHERE manga_id = ? AND lane = ?')
        .run(crossMs, w.mangaId, lane);
    } catch (err) { console.error('[TimingService] late crossing coma error:', err.message); }
    this._logEvent('flag_lap', {
      raceId: w.raceId, mangaId: w.mangaId, mangaNumber: w.mangaNumber,
      lane, entityName: w.name, payload: { count: 1, lapTimeMs, real: true },
    });

    const ld = this.session && this.session.manga.id === w.mangaId ? this.session.laneMap[lane] : null;
    if (ld) {
      ld.lapCount++;
      ld.lastLapMs    = lapTimeMs;
      ld.lastCrossing = timestamp;
      this.invalidateStandingsCaches();
      SocketService.emitStandings(this.getStandings());
    } else {
      this.invalidateStandingsCaches();
      this._announceFlagLaps(w.raceId, w.mangaId, 1);
    }
    return true;
  }

  // Avisa a las vistas (resultados, stats, móvil) de que se han añadido vueltas de
  // bandera a una manga ya cerrada.
  _announceFlagLaps(raceId, mangaId, count) {
    try {
      const MobileController = require('../controllers/MobileController');
      const snapshot = MobileController.buildStatsSnapshot(raceId);
      if (snapshot) SocketService.emit('race:stats-snapshot', snapshot);
    } catch (err) { console.error('[TimingService] flag snapshot failed:', err.message); }
    SocketService.emit('manga:reconciled', { raceId, mangaId, insertedLaps: count });
  }

  // ── Reconciliación del cruce "en la bandera" (DS-300 real) ──────────────────
  // Compara el contador de vueltas del DS (byte12) por carril con las vueltas
  // realmente persistidas de la manga y repone las que falten (típicamente 1: el
  // cruce que completó justo al caer la bandera). Cuadra EXACTO con el DS, sin
  // heurística de tiempo.
  _reconcileFinalLaps(data) {
    this.invalidateStandingsCaches();   // repone vueltas de una manga ya cerrada
    // Si ya arrancó otra manga, su GO (0xA1) habrá limpiado byte12 → abortar
    // para no reponer con contadores de la manga nueva.
    if (this.session) {
      console.log('[TimingService] Reconciliación abortada — ya hay otra manga activa');
      return;
    }
    // Solo DS-300 real (la simulación/BART no lo usan).
    if (SerialService.getLinkStatus().simulating || SerialService.isBart) return;

    const counters = SerialService.getDsLapCounters();   // { globalLane: byte12 }
    if (!counters || Object.keys(counters).length === 0) return;

    let inserted = 0;
    for (const ld of data.lanes) {
      const dsCount = counters[ld.lane];
      if (dsCount == null) continue;                 // el DS no reportó este carril
      const row = TimingServiceClass.dsCountedLaps(data.mangaId, ld.lane);
      const registered = row.n;
      // byte12 es BCD de un byte: cuenta vueltas MÓDULO 100. Comparar el crudo
      // con las vueltas persistidas daba negativo en cuanto un carril pasaba de
      // 100 vueltas (130 → byte12=30 → 30-129 = -99 → `continue`), así que la
      // recuperación de la vuelta de bandera quedaba desactivada justo para los
      // coches que más vueltas dan. Reconstruimos el contador absoluto.
      let missing = TimingServiceClass.absoluteDsCount(dsCount, registered) - registered;
      if (missing <= 0) continue;                    // ya cuadra (o BD por delante)
      // Salvaguarda contra un byte12 anómalo: al cierre cada carril puede
      // completar como mucho ~1 vuelta extra (la de la bandera). Un desfase
      // grande sería un problema de sincronía previo, no un cruce en meta:
      // capamos para no inyectar vueltas fantasma en masa.
      if (missing > 3) {
        console.warn(`[TimingService] Reconciliación carril ${ld.lane}: desfase grande DS=${dsCount} BD=${registered} → capado a 3`);
        missing = 3;
      }
      const refAvg = ld.refAvgMs > 0 ? Math.round(ld.refAvgMs) : null;
      if (!refAvg) continue;                         // sin media no estimamos el tiempo
      let lapNum  = row?.maxNum || 0;
      // elapsed del último cruce conocido (relativo al GO del circuito) + media.
      let elapsed = (ld.circuitStartTime != null && ld.lastCrossing != null)
        ? Math.max(0, ld.lastCrossing - ld.circuitStartTime)
        : 0;
      for (let k = 0; k < missing; k++) {
        lapNum  += 1;
        elapsed += refAvg;
        try {
          Lap.create({
            race_id: data.raceId, manga_id: data.mangaId,
            team_id: ld.teamId, driver_id: ld.driverId,
            lane: ld.lane, lap_number: lapNum,
            lap_time_ms: refAvg, elapsed_ms: elapsed,
            is_exit: 0, is_ghost: 0, is_warmup: 0,
            // Su tiempo es la media del carril, no un cruce real. El equipo no
            // pierde la vuelta, pero queda constancia de que es una estimación.
            // `is_flag_lap` la distingue de una reposición por caída: aquí no
            // hubo corte, es el cruce que completó justo al caer la bandera.
            is_estimated: 1, is_flag_lap: 1,
          });
          inserted++;
        } catch (err) { console.error('[TimingService] reconcile insert error:', err.message); }
      }
      // La vuelta de bandera completa la vuelta en curso: sin fracción de la siguiente.
      // Su instante es estimado, pero siempre posterior al fin del circuito.
      try {
        const crossMs = Math.round(Math.max(elapsed, ld.endElapsedMs || 0));
        require('../config/database')
          .prepare('UPDATE manga_lanes SET coma = 0, last_cross_ms = ? WHERE manga_id = ? AND lane = ?')
          .run(crossMs, data.mangaId, ld.lane);
      } catch (err) { console.error('[TimingService] reconcile coma error:', err.message); }
      console.log(`[TimingService] Reconciliación bandera: carril ${ld.lane} DS=${dsCount} BD=${registered} → +${missing} vuelta(s) @ ${refAvg}ms`);
      this._logEvent('flag_lap', {
        raceId: data.raceId, mangaId: data.mangaId, mangaNumber: data.mangaNumber,
        lane: ld.lane, entityName: ld.name,
        payload: { count: missing, lapTimeMs: refAvg },
      });
    }

    if (inserted > 0) {
      DebugLogger.log('manga', { event: 'reconcile', mangaId: data.mangaId, insertedLaps: inserted });
      // Reflejar en resultados/estadísticas ya persistidos: reemitimos el
      // snapshot de stats (mismo canal que el cierre de tanda) — 100% desde BD,
      // sin depender de la sesión (ya vaciada).
      try {
        const MobileController = require('../controllers/MobileController');
        const snapshot = MobileController.buildStatsSnapshot(data.raceId);
        if (snapshot) SocketService.emit('race:stats-snapshot', snapshot);
      } catch (err) { console.error('[TimingService] reconcile snapshot failed:', err.message); }
      // Señal ligera para vistas abiertas (resultados/live-stats) por si quieren
      // refrescar; no colisiona con el handler frágil de 'standings'.
      SocketService.emit('manga:reconciled', {
        raceId: data.raceId, mangaId: data.mangaId, insertedLaps: inserted,
      });
      console.log(`[TimingService] Reconciliación completada: +${inserted} vuelta(s) repuesta(s) en manga ${data.mangaId}`);
    }
  }

  // ── Tick (cronómetro global de la manga) ────────────────────────────────────

  _startTick() {
    if (this._tickInt) return;
    this._circuitTickN = 0;
    this._tickInt = setInterval(() => {
      const elapsedMs   = this.now() - this.session.startTime;
      const remainingMs = Math.max(0, this.session.durationMs - elapsedMs);
      SocketService.emit('tick', { elapsedMs, remainingMs, circuits: this._circuitClocks() });
      // Incremento del contador de cada piloto activo y persistencia periódica.
      if (this._isChampionship) this._tickDriverShifts();

      // Latido a disco del estado de los circuitos, en TODA carrera (no solo las
      // de campeonato): es lo que permite rehidratar la manga tras una caída.
      // Cada 5 s, así que un reinicio pierde 5 s de ancla, no la manga entera.
      if (++this._circuitTickN >= 5) {
        this._circuitTickN = 0;
        this._persistCircuits();
      }

      // Mantiene `_projCache` fresca desde el worker de stats mientras corre la
      // manga, para que `getStandings()` (una vez por cruce) nunca pague el
      // cálculo de la proyección en el event loop. No-op si no hay worker.
      this._kickProjectionRefresh(this.session.race.id);
    }, 1000);
  }

  // ── Pausa / Resume POR CIRCUITO ─────────────────────────────────────────────
  // Cada DS pausa/reanuda SOLO su circuito. El overlay global de pausa y el
  // congelado del cronómetro solo se aplican cuando TODOS los circuitos están
  // pausados. La compensación (pendingPauseAdjustMs) se aplica solo a los
  // carriles del circuito reanudado, con SU propia duración de pausa.

  pauseCircuit(ci) {
    if (!this.session) return;
    const c = this.session.circuits[ci];
    if (!c || c.status !== 'running') return;
    c.status     = 'paused';
    c.pauseStart = this.now();
    if (c.autoStopTimer) { clearTimeout(c.autoStopTimer); c.autoStopTimer = null; }

    // Inversión de control: en BART pausamos el Master (corta pista y deja de
    // contar). No-op en DS-300/simulación. Best-effort.
    SerialService.sendPause(ci);
    if (this._isChampionship) this._persistAllDriverShifts();
    this._persistCircuits();
    console.log(`[TimingService] Circuito ${ci + 1} pausado`);
    DebugLogger.log('manga', { event: 'pause', circuit: ci, mangaNumber: this.session.manga.number });
    this._logEvent('pause', { raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number, circuit: ci });

    // Si ya no queda ningún circuito corriendo, la manga está totalmente en
    // pausa: congelamos el cronómetro global y mostramos el overlay.
    const anyRunning = Object.values(this.session.circuits).some(x => x.status === 'running');
    if (!anyRunning) {
      this.session.pauseStart = this.now();
      clearInterval(this._tickInt); this._tickInt = null;
      SocketService.emit('manga:paused');
    }
    // Feedback por circuito: marca sus carriles como pausados en la vista live.
    SocketService.emit('circuit:state', { circuit: ci, status: 'paused', lanes: this._circuitLanes(ci) });
    SocketService.emitStandings(this.getStandings());
  }

  resumeCircuit(ci) {
    if (!this.session) return;
    const c = this.session.circuits[ci];
    if (!c || c.status !== 'paused') return;
    const pausedMs = this.now() - (c.pauseStart || this.now());
    c.startTime += pausedMs;       // su reloj se desplaza por SU pausa
    c.status     = 'running';
    c.pauseStart = null;

    // Compensación SOLO a los carriles de este circuito: el primer cruce tras
    // el resume resta su propia pausa (el DS sigue contando durante la pausa).
    // En BART NO se aplica: el Master se pausó de verdad (dejó de contar), así
    // que el lap_ms posterior ya es tiempo real de pista, sin la pausa dentro.
    if (!SerialService.isBart) {
      for (const ld of Object.values(this.session.laneMap)) {
        if (this.session.laneToCircuit[ld.lane] === ci) {
          ld.pendingPauseAdjustMs = (ld.pendingPauseAdjustMs || 0) + pausedMs;
        }
      }
    }
    // La 1ª vuelta tras el resume arranca desde parado + semáforo → su tiempo es
    // un artefacto: se marca warmup para NO contar como vuelta rápida (VR) ni en
    // la media (sí cuenta para el total). Aplica a cualquier fuente (DS/BART/sim).
    for (const ld of Object.values(this.session.laneMap)) {
      if (this.session.laneToCircuit[ld.lane] === ci) ld.resumeWarmup = true;
    }
    // Inversión de control: reanudar el Master BART (no hay OP_RESUME → START).
    SerialService.sendResume(ci);
    this._scheduleCircuitAutoFinish(ci);
    this._persistCircuits();
    console.log(`[TimingService] Circuito ${ci + 1} reanudado tras ${pausedMs}ms`);
    DebugLogger.log('manga', { event: 'resume', circuit: ci, pausedMs, mangaNumber: this.session.manga.number });
    this._logEvent('resume', { raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number, circuit: ci, payload: { pausedMs } });

    // Si la manga estaba totalmente pausada (cronómetro congelado), lo
    // reanudamos desplazando el inicio global por el tiempo que estuvo parada.
    if (!this._tickInt) {
      if (this.session.pauseStart) {
        this.session.startTime += this.now() - this.session.pauseStart;
        this.session.pauseStart = null;
      }
      this._startTick();
    }
    SocketService.emit('manga:resumed');
    SocketService.emit('circuit:state', { circuit: ci, status: 'running', lanes: this._circuitLanes(ci) });
    SocketService.emitStandings(this.getStandings());
  }

  // Pausa/reanuda TODA la manga (botón PAUSE/RESUME de la UI en simulación/BART).
  // En DS-300 la pausa la dispara la caja (race_paused) por circuito.
  pauseManga() {
    if (!this.session) return;
    Object.values(this.session.circuits).forEach(c => { if (c.status === 'running') this.pauseCircuit(c.index); });
  }
  resumeManga() {
    if (!this.session) return;
    Object.values(this.session.circuits).forEach(c => { if (c.status === 'paused') this.resumeCircuit(c.index); });
  }
  // ── Cancel manga (manual stop) — resets to pending, deletes laps ──────────

  /**
   * STOP forzado de una manga por su id, tenga o no sesión viva.
   *
   * Si el servidor se reinicia con una manga corriendo, la manga se queda
   * `active` en BD pero la sesión (que vive en memoria) se pierde. El STOP tiene
   * que dejarla igual que un stop forzado normal: vueltas fuera, manga a
   * `pending`, tiempo de ESA manga descartado y los pilotos conservados en su
   * carril, pre-armados. Antes esta rama borraba las vueltas y se olvidaba de los
   * turnos: el piloto se quedaba con el tiempo de una manga anulada y con el
   * turno abierto, sin poder volver a fichar.
   *
   * `force` incluye también las mangas ya terminadas (lo usa el reset de
   * diagnóstico); sin él solo se toca una manga `active`.
   *
   * @returns {'session'|'stale'|'noop'} qué camino se tomó.
   */
  cancelMangaById(mangaId, race = null, { force = false, reason = 'manual_stop' } = {}) {
    if (this.activeMangaId === mangaId) { this.cancelManga({ reason }); return 'session'; }

    const manga = Manga.findById(mangaId);
    if (!manga) return 'noop';
    if (manga.status === 'pending') return 'noop';          // nada que cancelar
    if (manga.status !== 'active' && !force) return 'noop';  // terminada: solo con force

    // Manga huérfana: la sesión murió con el proceso.
    LapDiscard.discardManga(mangaId, reason);
    Manga.updateStatus(mangaId, 'pending');

    const r = race || (manga.race_id ? require('../models/Race').findById(manga.race_id) : null);
    if (r && r.type === 'championship') DriverShift.resetForRestart(mangaId);

    console.log(`[TimingService] Manga ${mangaId} sin sesión (${manga.status}) → cancelada y devuelta a pending`);
    return 'stale';
  }

  cancelManga({ reason = 'box_stop' } = {}) {
    if (!this.session) return;

    // Inversión de control: parar el hardware que SlotTime pilota (BART).
    // No-op en DS-300. Best-effort.
    SerialService.sendStop();

    clearInterval(this._tickInt);
    clearTimeout(this._autoStopTimer);
    clearTimeout(this._outageReconcileTimer);
    this._tickInt = this._autoStopTimer = this._outageReconcileTimer = null;
    this._clearAllCircuitTimers();

    // Cancelar borra las vueltas de la manga: un cruce tardío no puede reponer ninguna.
    this._clearLateWindows();
    this._detachLapHandler();

    const mangaId = this.session.manga.id;
    const raceId  = this.session.race.id;

    // Igual que en stopManga: si la BD falla a mitad, la sesión no puede quedar
    // viva con el motor ya desmontado. Ver el comentario de allí.
    try {

    // Las vueltas se guardan aparte (se pueden devolver) y la manga vuelve a pending.
    // El reloj de cada circuito, al ms: al recuperarlas la manga sigue desde aquí.
    this._persistCircuits();
    LapDiscard.discardManga(mangaId, reason);
    Manga.updateStatus(mangaId, 'pending');
    // STOP FORZADO: se descarta el tiempo acumulado EN ESTA MANGA (el total de
    // las mangas anteriores no se toca, porque los turnos son por manga) pero se
    // CONSERVA qué piloto está en cada carril, de nuevo pre-armado: no hay que
    // re-escanear los QR, volverán a contar con el próximo GO. Solo campeonato.
    if (this._isChampionship) {
      DriverShift.resetForRestart(mangaId);
      this._activeShiftsByLane = {};
    }

    // Re-register as pending setup so DS-300 GO can restart it immediately
    const { manga, race, lanes, teams, drivers } = this.session;
    this._pendingSetup = { manga: { ...manga, status: 'pending' }, race, lanes, teams, drivers };

    DebugLogger.log('manga', { event: 'cancel', mangaNumber: this.session.manga.number, mangaId, raceId });
    DebugLogger.endMangaLog();
    SocketService.emit('manga:cancelled', { mangaId, raceId });
    console.log(`[TimingService] Manga ${this.session.manga.number} cancelled — reset to pending`);
    this._logEvent('cancel', { raceId, mangaId, mangaNumber: this.session.manga.number });

    } catch (err) {
      console.error('[TimingService] Error cancelando la manga:', err.message);
      DebugLogger.log('manga', { event: 'cancel_error', mangaId, error: err.message });
    } finally {
      this.invalidateStandingsCaches();
      this.session = null;
      this._activeShiftsByLane = {};
      require('./GoOwnerService').notify();
    }
  }

  // ── Lap crossing ──────────────────────────────────────────────────────────

  /**
   * Engancha el oyente de cruces (lo llama GoOwnerService), soltando antes el que
   * hubiera.
   */
  _attachLapHandler() {
    const SerialService = require('./SerialService');
    this._clearLateWindows();   // las ventanas de la manga anterior ya no valen
    this._detachLapHandler();
    this._lapHandler = (data) => this._onCrossing(data.lane, data.timestamp, data.lapTimeMs, data.missed);
    // Arma el watchdog de latido de cada caja. Imprescindible al REHIDRATAR: ya no
    // llegará ninguna trama de GO que lo arme por su cuenta, y sin él una caja que
    // se calla no se detecta jamás.
    SerialService.setRaceRunning(true);
  }

  _detachLapHandler() {
    if (!this._lapHandler) return;
    const SerialService = require('./SerialService');
    SerialService.setRaceRunning(false);   // manga parada: el silencio del DS es normal
    this._lapHandler = null;
  }

  /**
   * `missed` = la caja contó esta vuelta pero PitWall no vio su trama (cable
   * fuera, enlace caído). Su tiempo es la media del carril, no un cruce real:
   * se guarda marcada para que el operador pueda revisarla o borrarla.
   */
  _onCrossing(lane, timestamp, deviceLapTimeMs, missed = false) {
    if (!missed && this._lateWindows.size && this._acceptLateCrossing(lane, timestamp, deviceLapTimeMs)) return;
    if (!this.session) {
      DebugLogger.log('crossing_dropped', { lane, deviceLapTimeMs, reason: 'no_session' });
      return;
    }

    // El circuito de este carril debe estar corriendo: su GO dado y aún sin
    // finalizar. Así, un cruce de un circuito que todavía no arrancó —o que ya
    // terminó— no entra en la manga ni descuadra los tiempos.
    const ci = this.session.laneToCircuit[lane];
    const circuit = ci != null ? this.session.circuits[ci] : null;
    if (!circuit || circuit.status !== 'running') {
      DebugLogger.log('crossing_dropped', { lane, deviceLapTimeMs, reason: 'circuit_not_running', circuit: ci });
      return;
    }
    // Todo cruce real visto reinicia el temporizador de auto-fin de ESTE
    // circuito: así el respaldo por tiempo agotado solo dispara tras un
    // silencio genuino (caja de verdad desconectada), sea cual sea el nivel de
    // congestión del servidor en ese momento — un margen fijo obliga a
    // adivinar el peor caso; esto es inmune a cualquier retraso siempre que
    // sigan llegando cruces, aunque lleguen tarde. Ver _scheduleCircuitAutoFinish.
    // En el simulador aleatorio no: sus cruces no paran nunca y la manga no
    // se cerraría jamás.
    if (!SerialService.endsByTimer) this._scheduleCircuitAutoFinish(ci);

    const ld = this.session.laneMap[lane];
    if (!ld) {
      DebugLogger.log('crossing_dropped', { lane, deviceLapTimeMs, reason: 'lane_not_in_manga' });
      return;
    }

    DebugLogger.log('crossing', { lane, timestamp, deviceLapTimeMs, lapCountBefore: ld.lapCount, pendingPauseAdjustMs: ld.pendingPauseAdjustMs || 0 });

    // Use device-reported lap time when available; fall back to timestamp diff
    let lapTimeMs = deviceLapTimeMs ?? (timestamp - ld.lastCrossing);

    // Post-resume compensation: the DS-300 reports the first lap_time after a
    // resume including the pause duration. Subtract it so the lane continues
    // from the elapsed time it had when paused (real driving time only).
    if (ld.pendingPauseAdjustMs > 0 && lapTimeMs != null) {
      const adjusted = lapTimeMs - ld.pendingPauseAdjustMs;
      if (adjusted > 0) {
        console.log(`[TimingService] Lane ${lane} post-resume: ${lapTimeMs}ms - ${ld.pendingPauseAdjustMs}ms pause = ${adjusted}ms`);
        lapTimeMs = adjusted;
      }
      ld.pendingPauseAdjustMs = 0;
    }

    // Debounce only applies to timestamp-based measurements (not device-timed).
    // El cruce de salida (lapCount 0) queda exento: con el coche parado pegado
    // a la línea puede llegar a <3s del GO y es un cruce legítimo que debe
    // contar como vuelta (regla del club: cuenta como vuelta, no como VR).
    // Tampoco el primer cruce tras volver a arrancar la caja en una manga
    // seguida tras un STOP: el coche puede haberse quedado a un palmo de la
    // línea y, sin la parada, su vuelta dura menos de 3 s.
    const rearranqueCaja = deviceLapTimeMs === null && this.session.restartedAfterStop;
    if (!deviceLapTimeMs && ld.lapCount > 0 && !rearranqueCaja && lapTimeMs < DEBOUNCE_MS) return;

    // First crossing from device (no device-reported lap time): count it as
    // lap 1 with elapsed time from race start → first crossing.
    if (deviceLapTimeMs === null) {
      // Con vueltas ya dadas, un cruce sin tiempo es el primero tras volver a
      // arrancar la caja (manga seguida tras un STOP): su vuelta va desde el
      // cruce anterior, sin la parada, no desde el inicio de la manga.
      const tras = ld.lapCount > 0;
      const firstLapMs = tras
        ? Math.max(0, Math.round(lapTimeMs))
        : Math.max(0, Math.round(timestamp - circuit.startTime));
      const firstElapsedMs = tras ? Math.max(0, timestamp - circuit.startTime) : firstLapMs;
      ld.lapCount++;
      ld.lastLapMs    = firstLapMs;
      ld.lastCrossing = timestamp;
      // No best/avg update — first crossing isn't a true racing lap.
      // Este cruce de salida (rejilla→línea, arranque desde parado) YA consume
      // la única vuelta de calentamiento: es el parcial artefacto. La PRIMERA
      // VUELTA COMPLETA (el siguiente cruce) es ritmo real y debe entrar en la
      // media y competir por mejor vuelta, exactamente como la cuenta TicTac.
      // Sin este flag, el flujo normal marcaría también esa 1ª vuelta completa
      // como warmup y la sacaría de la media (media de carril ~14 ms baja y una
      // vuelta menos en el divisor). Verificado al ms contra TicTac (carrera 90).
      ld.firstRealLapDone = true;
      // Este cruce ya es la vuelta de salida tras reanudar: la siguiente es buena.
      ld.resumeWarmup = false;

      const race    = this.session.race;
      const manga   = this.session.manga;
      const teamId  = ld.teamId;
      const driverId = ld.driverId;
      const lapNum  = ld.lapCount + (ld.lapNumOffset || 0);
      setImmediate(() => {
        try {
          Lap.create({
            race_id: race.id, manga_id: manga.id,
            team_id: teamId, driver_id: driverId,
            lane, lap_number: lapNum,
            lap_time_ms: firstLapMs, elapsed_ms: firstElapsedMs,
            is_exit: 0,
            // Cruce de salida: cuenta como vuelta pero nunca como VR/mejor ni
            // en la media — is_warmup=1 lo excluye en todas las queries (sin
            // esto, un cruce a 3s del GO sale como "mejor vuelta" en resultados).
            is_warmup: 1,
          });
        } catch (err) { console.error('[TimingService] DB error:', err.message); }
      });

      SocketService.emit('lane:on_track', { lane, color: ld.color, name: ld.name, categoria: ld.categoria });
      SocketService.emitLap({
        lane, color: ld.color, name: ld.name, categoria: ld.categoria,
        lapNumber: ld.lapCount, lapTimeMs: firstLapMs, bestLapMs: ld.bestLapMs,
        elapsedMs: firstElapsedMs, isExit: false, isFirstCrossing: true,
      });
      SocketService.emitStandings(this.getStandings());
      return;
    }

    // ── Auto-ghost detection ─────────────────────────────────────────────────
    // Per DS-300 manual: a ghost lap is one whose time is below the configured
    // Pt (minimum lap time). `this.session.race` is a snapshot taken when the
    // manga started (and re-propagated as-is on cancel/re-arm), so it goes
    // stale if the Pt is edited mid-race (directly or via el escenario). Se
    // relee de BD en cada vuelta para que el cambio se note al instante, sin
    // reiniciar la manga.
    const liveRace = require('../models/Race').findById(this.session.race.id);
    const minLapMs = (liveRace ? liveRace.min_lap_ms : this.session.race.min_lap_ms) || 0;
    const autoGhost = minLapMs > 0 && lapTimeMs < minLapMs;
    if (autoGhost) {
      DebugLogger.log('ghost_lap', { lane, lapTimeMs, minLapMs });
      console.log(`[TimingService] Ghost lap: lane ${lane} (${lapTimeMs}ms < Pt ${minLapMs}ms)`);
      const elapsedMs = timestamp - circuit.startTime;
      const race    = this.session.race;
      const manga   = this.session.manga;
      const teamId  = ld.teamId;
      const driverId = ld.driverId;

      // Persist the ghost on the originating lane (synchronously so podamos
      // transferirlo luego usando su id, una vez CERTIFICADO).
      let ghostId = null;
      try {
        ghostId = Lap.create({
          race_id: race.id, manga_id: manga.id,
          team_id: teamId, driver_id: driverId,
          lane, lap_number: 0,
          lap_time_ms: lapTimeMs, elapsed_ms: elapsedMs,
          is_exit: 0, is_ghost: 1,
        });
      } catch (err) { console.error('[TimingService] DB error (ghost lap):', err.message); }

      // NADA de reasignar a ciegas. Un fantasma = un cruce que OTRO carril se
      // saltó, pero "estar en deuda" NO prueba cuál carril fue (podría ir lento,
      // haber parado, o no haber vuelto a cruzar). Se RETIENE el fantasma y se
      // CERTIFICA cuando el carril que lo perdió cruce con una vuelta ~2× (la
      // prueba real del cruce saltado): solo entonces se le asigna. Si nadie lo
      // confirma dentro de la ventana, queda como fantasma para revisión manual.
      // La certificación+asignación vive en el flujo de vuelta normal, más abajo
      // (ver _matchGhostForDouble).
      if (!this._recentGhosts) this._recentGhosts = [];
      this._recentGhosts.push({ ts: timestamp, lane, ghostId, elapsedMs, ci });
      if (this._recentGhosts.length > 64) this._recentGhosts.shift();

      SocketService.emit('lap:ghost', {
        lane, color: ld.color, name: ld.name,
        lapTimeMs, ptMs: minLapMs, elapsedMs,
      });
      this._logEvent('ghost_lap', { raceId: race.id, mangaId: manga.id, mangaNumber: manga.number, lane, entityName: ld.name, payload: { lapTimeMs, ptMs: minLapMs, elapsedMs } });
      return;
    }

    // ── Normal (non-ghost) lap: update in-memory state and persist ───────────

    // 2× DERIVADA DE UN FANTASMA → CERTIFICAR y asignar. Un cruce mal atribuido
    // deja a un carril "saltándose" una vuelta → aparece una vuelta ~2×
    // (missed-crossing). Si coincide con un fantasma reciente RETENIDO en OTRO
    // carril, esa 2× es la PRUEBA de que este carril perdió el cruce:
    //   1) el tiempo 2× se neutraliza a la media (no era un pit real), y
    //   2) el fantasma retenido se le ASIGNA a este carril (la vuelta que le
    //      faltaba), consumiéndolo para no reasignarlo dos veces.
    // Los pits / vueltas lentas REALES (sin fantasma cerca) se respetan tal cual.
    {
      const _refAvg = ld.cleanAvgMs > 0 ? ld.cleanAvgMs : ld.lapAvgMs;
      const _ghost = (_refAvg > 0 && lapTimeMs >= _refAvg * 1.5 && lapTimeMs <= _refAvg * 2.8)
        ? this._matchGhostForDouble(lane, timestamp, _refAvg, ci)
        : null;
      if (_ghost) {
        const _origMs = lapTimeMs;
        lapTimeMs = Math.round(_refAvg);
        if (_ghost.ghostId) {
          const _race  = this.session.race;
          const _manga = this.session.manga;
          try {
            Lap.transfer(_ghost.ghostId, lane, _manga.id, _race.id);
          } catch (err) { console.error('[TimingService] DB error (ghost transfer):', err.message); }
          // La vuelta robada se le suma con tiempo = media del carril (no el
          // corto del fantasma): la media no se mueve y la mejor vuelta no se
          // toca. lastCrossing lo fija el procesado normal de esta misma vuelta.
          const _assignMs = (ld.lapAvgMs > 0) ? ld.lapAvgMs : lapTimeMs;
          ld.lapCount++;
          ld.avgLapCount++;
          ld.lapsMsSum += _assignMs;
          ld.lapAvgMs   = ld.lapsMsSum / ld.avgLapCount;
          console.log(`[TimingService] 2× de fantasma (carril ${lane}): ${Math.round(_origMs)}ms → media ${lapTimeMs}ms; fantasma del carril ${_ghost.lane} CERTIFICADO y asignado al carril ${lane}`);
          SocketService.emit('lap:reassigned', {
            fromLane: _ghost.lane, toLane: lane,
            color: ld.color, name: ld.name,
            lapTimeMs: Math.round(_assignMs), elapsedMs: timestamp - circuit.startTime,
          });
          this._logEvent('lap_reassigned', {
            raceId: _race.id, mangaId: _manga.id, mangaNumber: _manga.number, lane, entityName: ld.name,
            payload: { fromLane: _ghost.lane, toLane: lane, lapTimeMs: Math.round(_assignMs), elapsedMs: timestamp - circuit.startTime },
          });
        } else {
          console.log(`[TimingService] 2× de fantasma (carril ${lane}): ${Math.round(_origMs)}ms → media ${lapTimeMs}ms (fantasma sin id, solo neutralizado)`);
        }
      }
    }

    // Retroactive crash detection: when the 2nd valid lap arrives, check
    // whether the 1st lap was actually a crash. If lap1 − lap2 ≥ EXIT_MARGIN_MS
    // then lap1 was the salida; flip its is_exit (and is_pit_stop, if ratio≥2)
    // in DB so it shows up in /corrections. The average is NOT touched: exits
    // and pit-stops contribute to the lane average just like normal laps, so
    // that the projected total laps for the race reflects reality.
    if (ld.lapCount === 1 && ld.avgLapCount === 1 &&
        ld.lastLapMs - lapTimeMs >= EXIT_MARGIN_MS && ld.lastLapId) {
      const prevMs = ld.lastLapMs;
      const wasPit = lapTimeMs > 0 && prevMs >= lapTimeMs * PIT_STOP_MULTIPLIER;
      console.log(`[TimingService] Retro-exit on lane ${lane}: lap1 ${prevMs}ms was a ${wasPit ? 'pit-stop' : 'crash'} (lap2 ${lapTimeMs}ms)`);
      // La marca is_exit de la vuelta 1 la pone _reflagSlowLaps al fijarse la
      // vuelta rápida con esta vuelta 2 (lap1 − lap2 ≥ 1,7 s ⇒ supera rápida + 1,5 s).
      // Lap 1 fue añadida a la "media limpia" en su procesamiento normal
      // (no era exit en ese momento). Ahora que la reclasificamos como exit
      // retroactivamente, la sacamos de las cuentas limpias para que el
      // umbral siguiente vuelva a basarse en pace real.
      ld.cleanAvgCount = Math.max(0, ld.cleanAvgCount - 1);
      ld.cleanLapsSum  = Math.max(0, ld.cleanLapsSum  - prevMs);
      ld.cleanAvgMs    = ld.cleanAvgCount > 0 ? ld.cleanLapsSum / ld.cleanAvgCount : 0;
      // Tell clients to repaint lap1 as a salida.
      SocketService.emit('lap:retro_exit', {
        lane, color: ld.color, name: ld.name,
        lapNumber: 1, lapTimeMs: prevMs, isPitStop: wasPit,
      });
      this._logEvent('retro_exit', {
        raceId: this.session.race.id, mangaId: this.session.manga.id, mangaNumber: this.session.manga.number,
        lane, entityName: ld.name, payload: { lapNumber: 1, lapTimeMs: prevMs, isPitStop: wasPit },
      });
    }

    // Para decidir si una vuelta es salida usamos la MEDIA LIMPIA (que excluye
    // salidas previas). Si aún no hay vueltas limpias (primeras vueltas o
    // piloto que solo ha salido), caemos a la media total como fallback.
    const refAvg = ld.cleanAvgMs > 0 ? ld.cleanAvgMs : ld.lapAvgMs;
    // Fuera de la media limpia (criterio de siempre, ver SLOW_LAP_MARGIN_MS).
    const isOutlier = refAvg > 0 && lapTimeMs - refAvg >= EXIT_MARGIN_MS;
    const isExit    = !missed && ld.bestLapMs != null && lapTimeMs > ld.bestLapMs + SLOW_LAP_MARGIN_MS;
    // A pit-stop is a *very* long outlier: at least 2× la media limpia.
    const isPitStop = isExit && refAvg > 0 && lapTimeMs >= refAvg * PIT_STOP_MULTIPLIER;

    ld.lapCount++;
    ld.lastLapMs    = lapTimeMs;
    ld.lastCrossing = timestamp;
    // Primera vuelta real de la manga: NO compite por mejor vuelta. Se marca
    // como warmup y se persiste con is_warmup=1 para que tampoco salga del DB
    // como best en mangas futuras.
    // warmup = vuelta de salida (1ª de la manga) O 1ª vuelta tras un resume: en
    // ambos casos el tiempo es un artefacto (arranque desde parado) → fuera de VR
    // y de la media. Se persiste is_warmup=1; sigue contando para el total.
    const isWarmup = !ld.firstRealLapDone || ld.resumeWarmup;
    ld.firstRealLapDone = true;
    ld.resumeWarmup = false;
    let bestImproved = false;
    // Una vuelta repuesta (estimada) nunca compite por mejor vuelta: su tiempo es una media.
    if (!isWarmup && !missed) {
      if (!ld.bestLapMs || lapTimeMs < ld.bestLapMs) { ld.bestLapMs = lapTimeMs; bestImproved = true; }
      if (!ld.raceBestLapMs || lapTimeMs < ld.raceBestLapMs) {
        ld.raceBestLapMs  = lapTimeMs;
        ld.raceBestEntity = ld.name;
        ld.raceBestCategoria = ld.categoria;
      }
    }

    // Every racing lap (including exits and pit-stops, EXCLUDING warmup)
    // contributes a la media. La warmup tiene artefactos (countdown del
    // semáforo, cruce inicial) que no representan el ritmo real, así que
    // queda fuera. La proyección "vueltas estimadas al final de la carrera"
    // usa esta media — coherente con la fórmula `totalRaceMs / lapAvgMs`.
    if (!isWarmup) {
      ld.avgLapCount++;
      ld.lapsMsSum += lapTimeMs;
      ld.lapAvgMs   = ld.lapsMsSum / ld.avgLapCount;
    }
    // Media limpia: sin las vueltas muy lentas (criterio de siempre).
    if (!isOutlier) {
      ld.cleanAvgCount++;
      ld.cleanLapsSum += lapTimeMs;
      ld.cleanAvgMs    = ld.cleanLapsSum / ld.cleanAvgCount;
    }

    const elapsedMs = timestamp - circuit.startTime;
    const race    = this.session.race;
    const manga   = this.session.manga;
    const teamId  = ld.teamId;
    const driverId = ld.driverId;
    const lapNum  = ld.lapCount + (ld.lapNumOffset || 0);

    // Synchronous create so we can remember the new row id on `ld.lastLapId`
    // — needed by the retro-exit check on the *next* lap.
    try {
      ld.lastLapId = Lap.create({
        race_id: race.id, manga_id: manga.id,
        team_id: teamId, driver_id: driverId,
        lane, lap_number: lapNum,
        lap_time_ms: lapTimeMs, elapsed_ms: elapsedMs,
        is_exit: isExit ? 1 : 0,
        is_pit_stop: isPitStop ? 1 : 0,
        is_warmup: isWarmup ? 1 : 0,
        // La caja la contó, nosotros no vimos su trama: su tiempo es la media
        // del carril. Marcada para poder revisarla o borrarla en el corrector.
        is_estimated: missed ? 1 : 0,
      });
    } catch (err) { console.error('[TimingService] DB error:', err.message); }

    if (bestImproved) {
      this._reflagSlowLaps(ld, manga.id);
    } else if (isExit) {
      ld.exitCount++;
      if (isPitStop) ld.pitStopCount++;
    }

    SocketService.emitLap({
      lane, color: ld.color, name: ld.name, categoria: ld.categoria,
      lapNumber: lapNum, lapTimeMs, bestLapMs: ld.bestLapMs,
      elapsedMs, isExit, isPitStop,
      pitStopCount: ld.pitStopCount,
      exitCount: ld.exitCount,
    });
    SocketService.emitStandings(this.getStandings());
  }

  /**
   * Marca como salida toda vuelta del carril en esta manga que supere la vuelta
   * rápida + SLOW_LAP_MARGIN_MS y recuenta salidas/paradas desde la BD. Se llama
   * cuando mejora la vuelta rápida (el límite baja y vueltas ya guardadas pasan
   * a ser lentas) y al cerrar la manga. Solo marca: con la rápida bajando, una
   * vuelta lenta nunca deja de serlo. Las estimadas (bandera, caída) no cuentan.
   */
  _reflagSlowLaps(ld, mangaId) {
    if (!ld.bestLapMs) return;
    const db = require('../config/database');
    const refAvg = ld.cleanAvgMs > 0 ? ld.cleanAvgMs : ld.lapAvgMs;
    const pitMinMs = refAvg > 0 ? refAvg * PIT_STOP_MULTIPLIER : Number.MAX_SAFE_INTEGER;
    try {
      db.prepare(`
        UPDATE laps SET is_exit = 1,
               is_pit_stop = CASE WHEN lap_time_ms >= ? THEN 1 ELSE 0 END
         WHERE manga_id = ? AND lane = ? AND is_ghost = 0 AND is_estimated = 0
           AND is_exit = 0 AND lap_time_ms > ?
      `).run(pitMinMs, mangaId, ld.lane, ld.bestLapMs + SLOW_LAP_MARGIN_MS);
      const c = db.prepare(`
        SELECT COALESCE(SUM(is_exit), 0) AS exits, COALESCE(SUM(is_pit_stop), 0) AS pits
          FROM laps WHERE manga_id = ? AND lane = ? AND is_ghost = 0
      `).get(mangaId, ld.lane);
      ld.exitCount    = c.exits;
      ld.pitStopCount = c.pits;
    } catch (err) { console.error('[TimingService] DB error (salidas):', err.message); }
  }

  // Certificación del fantasma: ¿la vuelta larga (candidata a 2×) de `lane`
  // deriva de un fantasma reciente RETENIDO en OTRO carril? Es la prueba real de
  // que este carril se saltó un cruce (el que el fantasma "robó"). Si hay match,
  // DEVUELVE ese fantasma (con su id, para asignárselo) y lo CONSUME de la lista
  // para no reasignarlo dos veces. Si no, null. Poda de paso los viejos (>30s).
  //
  // Sustituye a la vieja adivinación "asigna al carril más en deuda al vuelo":
  // esa no distinguía un cruce perdido de un carril simplemente lento/parado.
  // Aquí solo se asigna cuando el propio cruce 2× del carril lo confirma.
  //
  // Con varios circuitos (agrupador DS-300 o multi-Master BART) los carriles
  // de cada uno son físicamente independientes: un cruce perdido en un
  // circuito no lo puede certificar un fantasma de OTRO circuito, aunque el
  // número de carril "cuadre" por casualidad. `ci` (circuito del carril
  // candidato) filtra el emparejamiento a fantasmas de ese mismo circuito.
  _matchGhostForDouble(lane, timestamp, refAvg, ci) {
    if (!this._recentGhosts || !this._recentGhosts.length) return null;
    // Poda con ventana FIJA generosa (30s) — no depende del carril, para no
    // descartar fantasmas que aún valen para otros carriles más lentos.
    this._recentGhosts = this._recentGhosts.filter(g => (timestamp - g.ts) <= 30000 && (timestamp - g.ts) >= 0);
    // El fantasma más reciente en OTRO carril del MISMO circuito, dentro de la
    // ventana de este carril (~2.5× su media = como mucho el tiempo de la
    // vuelta que se saltó).
    const windowMs = Math.max(3000, refAvg * 2.5);
    for (let i = this._recentGhosts.length - 1; i >= 0; i--) {
      const g = this._recentGhosts[i];
      if (g.lane !== lane && g.ci === ci && (timestamp - g.ts) <= windowMs) {
        this._recentGhosts.splice(i, 1);   // consumir: un fantasma = un cruce
        return g;
      }
    }
    return null;
  }

  // ── Standings ─────────────────────────────────────────────────────────────

  getStandings() {
    if (!this.session) return null;
    const { laneMap, startTime, manga, race } = this.session;

    const rows = Object.values(laneMap)
      .map(l => ({
        lane: l.lane, color: l.color, name: l.name, country: l.country, categoria: l.categoria,
        lapCount: l.lapCount, lastLapMs: l.lastLapMs, bestLapMs: l.bestLapMs,
        exitCount: l.exitCount,
        pitStopCount: l.pitStopCount || 0,
        avgLapMs: l.lapAvgMs > 0 ? Math.round(l.lapAvgMs) : null,
      }))
      .sort((a, b) => b.lapCount - a.lapCount || (a.bestLapMs ?? Infinity) - (b.bestLapMs ?? Infinity));

    const leaderLaps = rows[0]?.lapCount ?? 0;
    rows.forEach((r, i) => { r.position = i + 1; r.gap = leaderLaps - r.lapCount; });

    const raceBestLaps = {};
    Object.values(laneMap).forEach(l => {
      raceBestLaps[l.lane] = { bestLapMs: l.raceBestLapMs, entityName: l.raceBestEntity, categoria: l.raceBestCategoria };
    });

    // Media de carrera por ENTIDAD (equipo/piloto): media simple de los tiempos
    // de vuelta combinando todas las mangas anteriores (de la BD) con la manga
    // actual en memoria. Es la definición que usa TicTac (verificado con las
    // tramas crudas del DS-300: AVG(lap_time_ms) sin warmup coincide al ms con
    // la media por pista de TicTac). Las mangas anteriores se agrupan por
    // entidad, NO por carril, porque los carriles rotan cada manga.
    const db = require('../config/database');
    // Agregados de las mangas ANTERIORES. Cacheados: no cambian mientras corre
    // esta manga, y en una 24 h son 153.000 filas (74 ms en cada cruce).
    const { priorByEntity, priorTimeByEntity } = this._priorAggregates(race.id, manga.id);
    rows.forEach(r => {
      const ld = laneMap[r.lane];
      const ekey = ld?.teamId ? 't' + ld.teamId : (ld?.driverId ? 'd' + ld.driverId : null);
      const prior = ekey ? priorByEntity[ekey] : null;
      const priorCount = prior?.count || 0;
      const priorSum   = prior ? prior.avg * prior.count : 0;
      // avgLapCount (no lapCount): lapsMsSum excluye la warmup, así que el
      // divisor también debe excluirla — la warmup la incluía y rebajaba la media.
      const currCount  = laneMap[r.lane].avgLapCount || 0;
      const currSum    = laneMap[r.lane].lapsMsSum || 0;
      const totalCount = priorCount + currCount;
      r.raceAvgLapMs = totalCount > 0 ? Math.round((priorSum + currSum) / totalCount) : null;
    });

    // Tiempo TOTAL acumulado de carrera por ENTIDAD (equipo/piloto), para el
    // desempate "por coma": a igualdad de vueltas, va delante quien las hizo en
    // menos tiempo. = tiempo en mangas anteriores (por entidad, sobrevive a la
    // rotación de carriles) + suma de la manga actual.
    rows.forEach(r => {
      const ld = laneMap[r.lane];
      const ekey = ld?.teamId ? 't' + ld.teamId : (ld?.driverId ? 'd' + ld.driverId : null);
      const priorTime = ekey ? (priorTimeByEntity[ekey] || 0) : 0;
      r.totalTimeMs = priorTime + (ld?.lapsMsSum || 0);
    });

    // ── Proyección de carrera (ÚNICA, para web y app móvil) ───────────────
    // Clasificación estimada por entidad sobre TODA la carrera: vueltas
    // proyectadas, posición, gap al de delante y "P/Subir". Es EXACTAMENTE la
    // función única buildRaceProjection (misma que Le Mans y live-stats), por
    // lo que todos los consumidores comparten cálculo y orden.
    //
    // Cacheada con TTL corto: cuesta 100 ms sobre las 160.000 vueltas de una 24 h
    // y llega ~1 cruce cada 0,8 s con 24 carriles. Es una ESTIMACIÓN a horas
    // vista; que se refresque cada segundo en vez de en cada cruce no cambia
    // nada de lo que ve el usuario, y libera el bucle para el serie y el tick.
    const projection = this._cachedProjection(race.id);

    // Unifica el tiempo total del directo con el de la tabla/proyección: la misma
    // base BD + la corrección de la vuelta de salida (settledAvg). Sin esto, el
    // directo excluía la warmup de la manga viva y la tabla la incluía → el
    // desempate a igualdad de vueltas podía diferir entre panel y resultados.
    if (Array.isArray(projection)) {
      const ttByEntity = new Map();
      projection.forEach(p => ttByEntity.set(`${p.entityType === 'team' ? 't' : 'd'}${p.entityId}`, p.totalTimeMs));
      rows.forEach(r => {
        const ld = laneMap[r.lane];
        const ekey = ld?.teamId ? 't' + ld.teamId : (ld?.driverId ? 'd' + ld.driverId : null);
        const tt = ekey != null ? ttByEntity.get(ekey) : null;
        if (tt != null) r.totalTimeMs = tt;
      });
    }

    return {
      mangaId:      manga.id,
      raceId:       race.id,
      elapsedMs:    this.now() - startTime,
      remainingMs:  Math.max(0, this.session.durationMs - (this.now() - startTime)),
      standings:    rows,
      projection,
      raceBestLaps,
      circuits:     this._circuitClocks(),
    };
  }

  // ── Cachés del camino caliente ────────────────────────────────────────────
  //
  // `getStandings()` se ejecuta en CADA cruce. Medido sobre las 160.000 vueltas
  // reales de la 24h de Modena, con 153.000 de mangas anteriores:
  //     media y tiempo por entidad ..... 74 ms
  //     proyección de carrera .......... 100 ms
  // Con 24 carriles llega ~1 cruce cada 0,8 s: el proceso pasaba >20 % del tiempo
  // bloqueado en SELECTs síncronos, y el bloqueo retrasa el tick de 1 s y el
  // procesado de tramas serie. Y empeora con cada hora de carrera.

  /**
   * Media y tiempo total por entidad de las mangas ANTERIORES a `mangaId`.
   *
   * No cambian mientras corre la manga: solo se insertan vueltas de la manga en
   * curso. La caché se invalida sola si alguien toca las vueltas de otra manga
   * (una corrección, una reconstrucción de tanda), gracias al contador de
   * mutaciones del modelo Lap — no depende de que nadie se acuerde de invalidar.
   *
   * UN solo escaneo de las mangas anteriores. Antes eran tres consultas que
   * recorrían las MISMAS 153.000 filas de una 24 h para sacar tres cosas que salen
   * todas del mismo GROUP BY. Se paga una vez por manga, pero se paga con la
   * carrera en marcha, así que cada milisegundo es un riesgo de partir una trama
   * del DS. Medido sobre Modena: 96 ms → 39 ms (185 ms → 78 ms sin el ANALYZE de
   * arranque, ver src/config/database.js).
   */
  _priorAggregates(raceId, mangaId) {
    const Lap = require('../models/Lap');
    const mut = Lap.mutationsOutside(mangaId);
    const c = this._priorCache.get(raceId);
    if (c && c.mangaId === mangaId && c.mut === mut) return c;

    // Sumas crudas por entidad de las mangas anteriores: el escaneo caro
    // (153.000 filas de 160.000 en una 24 h) que hacía que buildRaceProjection
    // costara 100 ms en cada cruce.
    const priorAggRaw = Lap._aggRaw(raceId, { excludeManga: mangaId });

    // La media y el tiempo total por entidad SALEN de ese mismo agregado.
    //
    // La media de las mangas anteriores llevaba un filtro `lap_number > 0` que
    // aquí ya no está, y es a propósito: la otra mitad de esta misma media —la de
    // la manga en curso, en `_restoreLaneStatsFromDb`— nunca lo tuvo, ni lo tiene
    // la media canónica de la proyección (`AVG(lap_time_ms)` sin warmup, la de
    // TicTac, verificada al ms contra las tramas del DS-300). Las dos mitades de
    // una misma media filtraban distinto; ahora no. Sobre los datos reales no
    // mueve ni un milisegundo: no hay ninguna vuelta no-fantasma con lap_number 0.
    const priorByEntity = {}, priorTimeByEntity = {};
    priorAggRaw.forEach(p => {
      if (p.entity_id == null) return;
      const ekey = (p.entity_type === 'team' ? 't' : 'd') + p.entity_id;
      priorByEntity[ekey]     = {
        count: p.avg_cnt || 0,
        avg:   p.avg_cnt > 0 ? p.avg_sum / p.avg_cnt : 0,
      };
      priorTimeByEntity[ekey] = p.total_time_ms || 0;
    });

    const entrada = { raceId, mangaId, mut, priorByEntity, priorTimeByEntity, priorAggRaw };
    this._cachePut(this._priorCache, raceId, entrada);
    return entrada;
  }

  /** Guarda acotando el tamaño: al pasarse, cae la entrada más antigua (Map conserva el orden de inserción). */
  _cachePut(cache, raceId, valor) {
    cache.delete(raceId);        // reinsertar = renovar su puesto en el orden
    cache.set(raceId, valor);
    while (cache.size > TimingServiceClass._CACHE_MAX_RACES) {
      cache.delete(cache.keys().next().value);
    }
  }

  /**
   * Proyección de carrera con TTL corto. Es una ESTIMACIÓN a horas vista: que se
   * refresque cada `PROJECTION_TTL_MS` en vez de en cada cruce no cambia nada de
   * lo que ve el usuario. Las transiciones de manga la invalidan de inmediato,
   * para que nadie vea una proyección de la manga anterior.
   */
  _cachedProjection(raceId) {
    const c = this._projCache.get(raceId);
    const now = Date.now();
    if (c && (now - c.ts) < TimingServiceClass.PROJECTION_TTL_MS) return c.value;
    // Con el worker de stats disponible, el cálculo caro (~100 ms) NO se hace en
    // el event loop: se pide al worker (no bloquea) y se sirve la última buena
    // mientras llega. La proyección es una estimación a horas vista — que sea de
    // hace un segundo no cambia nada de lo que ve el usuario (ver PROJECTION_TTL_MS).
    // El bucle del tick refresca esto cada segundo mientras hay manga viva, así
    // que en régimen normal aquí siempre hay una entrada fresca.
    if (StatsWorkerClient.available) {
      this._kickProjectionRefresh(raceId);
      if (c) return c.value;
    }
    // Worker no disponible, o primerísima llamada en frío: cálculo síncrono.
    const value = this.buildRaceProjection(raceId);
    this._cachePut(this._projCache, raceId, { raceId, ts: now, value });
    return value;
  }

  /**
   * Pide al worker de stats la proyección de `raceId` y la deja en `_projCache`
   * cuando llega. No bloquea (el worker corre en otro hilo). Deduplica: una sola
   * petición en vuelo por carrera. Si el worker no está disponible no hace nada
   * — de eso se encarga el camino síncrono de `_cachedProjection`.
   */
  _kickProjectionRefresh(raceId) {
    if (!StatsWorkerClient.available) return;
    const st = this._projRefresh.get(raceId);
    if (st && st.inFlight) return;
    this._projRefresh.set(raceId, { inFlight: true });
    StatsWorkerClient.requestProjection(raceId, {
      // deps SOLO para el fallback en hilo del cliente; el worker calcula con su
      // propia conexión readonly y las ignora.
      activeMangaOf: (rid) => this.activeMangaOf(rid),
      raceAggregate: (rid) => this.raceAggregate(rid),
    })
      .then(value => {
        if (Array.isArray(value)) {
          this._cachePut(this._projCache, raceId, { raceId, ts: Date.now(), value });
        }
      })
      .catch(() => {})
      .finally(() => {
        const s = this._projRefresh.get(raceId);
        if (s) s.inFlight = false;
      });
  }

  /**
   * Tras una corrección de vueltas (LapCorrectionController). La corrección solo
   * escribe en `laps`; sin esto el motor seguía con sus contadores en memoria y
   * el directo no cambiaba hasta el siguiente cruce — que además numeraba su
   * vuelta con el contador viejo.
   *
   * Si la manga corregida es la que corre, los contadores de cada carril se
   * rehacen desde la BD. Lo que describe el último cruce FÍSICO (cuándo fue, si
   * ya se consumió la vuelta de salida) no lo cambia una corrección y se
   * conserva: de él sale el tiempo del cruce siguiente.
   */
  applyLapCorrection(raceId, mangaId) {
    const s = this.session;
    if (s && s.manga.id === mangaId) {
      const keep = {};
      for (const ld of Object.values(s.laneMap)) {
        keep[ld.lane] = { lastCrossing: ld.lastCrossing, firstRealLapDone: ld.firstRealLapDone,
                          circuitStartTime: ld.circuitStartTime };
        Object.assign(ld, {
          lapCount: 0, bestLapMs: null, lastLapMs: null,
          avgLapCount: 0, lapsMsSum: 0, lapAvgMs: 0,
          cleanAvgCount: 0, cleanLapsSum: 0, cleanAvgMs: 0,
          exitCount: 0, pitStopCount: 0, refAvgMs: 0,
          raceBestLapMs: null, raceBestEntity: null, raceBestCategoria: null,
        });
      }
      this._restoreLaneStatsFromDb(mangaId, s.circuits, s.laneToCircuit);
      // Contar ≠ numerar: anular una vuelta del medio deja un hueco en la
      // numeración. El directo cuenta las válidas (como los resultados) y el
      // cruce siguiente se numera tras la más alta (como addManual/transfer).
      const db = require('../config/database');
      for (const f of db.prepare(`
        SELECT lane, COUNT(*) AS n, MAX(lap_number) AS maxLap FROM laps
         WHERE manga_id = ? AND is_ghost = 0 GROUP BY lane
      `).all(mangaId)) {
        const ld = s.laneMap[f.lane];
        if (!ld) continue;
        ld.lapCount = f.n;
        ld.lapNumOffset = Math.max(0, (f.maxLap || 0) - f.n);
      }
      for (const ld of Object.values(s.laneMap)) if (!ld.lapCount) ld.lapNumOffset = 0;
      for (const row of db.prepare(`
        SELECT lane, lap_time_ms FROM laps
         WHERE manga_id = ? AND is_ghost = 0
         ORDER BY elapsed_ms, id
      `).all(mangaId)) { if (s.laneMap[row.lane]) s.laneMap[row.lane].lastLapMs = row.lap_time_ms; }
      for (const ld of Object.values(s.laneMap)) Object.assign(ld, keep[ld.lane]);
    } else if (s && s.race.id === raceId) {
      // Corrección de una manga ya corrida: cambia la mejor vuelta de carrera.
      for (const ld of Object.values(s.laneMap)) {
        Object.assign(ld, { raceBestLapMs: null, raceBestEntity: null, raceBestCategoria: null });
      }
      try {
        Lap.raceBestByLane(raceId).forEach(row => {
          const ld = s.laneMap[row.lane];
          if (!ld) return;
          ld.raceBestLapMs = row.bestLapMs;
          ld.raceBestEntity = row.entityName;
          ld.raceBestCategoria = row.entityCategoria || null;
        });
      } catch { /* sin vueltas */ }
    }
    this.invalidateStandingsCaches();
    // `running`: la carrera tiene manga viva y el 'standings' de aquí ya lleva lo
    // corregido; si no, las vistas abiertas recargan desde la BD.
    const running = !!(s && s.race.id === raceId);
    if (running) SocketService.emitStandings(this.getStandings());
    SocketService.emit('laps:corrected', { raceId, mangaId, running });
  }

  /** Tira las cachés del camino caliente. Las transiciones de manga la llaman. */
  invalidateStandingsCaches() {
    this._priorCache.clear();
    this._projCache.clear();
    this._projRefresh.clear();
    StatsWorkerClient.invalidate();   // el worker tira sus cachés internas de Lap
    this._warmStatsCaches();          // y las vuelve a llenar antes del próximo cruce
  }

  /**
   * Pre-calienta las cachés del camino caliente. Se llama en cada
   * `invalidateStandingsCaches` (arranque de manga, fin de circuito, corrección…),
   * momentos SIN cruces pendientes, para que el primer cruce que llegue no pague
   * el cálculo en frío en el event loop:
   *   · `_priorAggregates` — síncrono, pero aquí hay holgura (semáforo / fin de manga)
   *   · proyección + agregados race-wide de live-stats — al worker, sin bloquear
   * En una máquina lenta el frío de estos tres puede sumar >1 s; así nunca cae en carrera.
   */
  _warmStatsCaches() {
    const s = this.session;
    if (!s || !s.race || !s.manga) return;
    // Warm SÍNCRONO (no necesita worker): las cachés que se pagan en el 1er cruce
    // — `_priorAggregates` (getStandings) y `raceAggregate` (que arrastra
    // `startSettledByEntity`, ~85 ms en frío; lo pide `_raceBundle` de Lap web y
    // el snapshot de móvil).
    try { this._priorAggregates(s.race.id, s.manga.id); } catch {}
    // Registra esta manga antes de calcular: así el 1er cruce (que sí muta) no
    // dispara el guard de `mutatedMangaCount` y no re-invalida `startSettledByEntity`.
    try { Lap.noteMangaSeen(s.manga.id); } catch {}
    try { this.raceAggregate(s.race.id); } catch {}
    // Warm al worker (no-op si no está disponible; en producción arranca en el
    // boot, mucho antes de cualquier GO). Si justo estuviera reiniciándose, un
    // único reintento cuando vuelva — el warm síncrono de arriba ya cubre lo peor.
    if (!StatsWorkerClient.available && StatsWorkerClient.starting) {
      StatsWorkerClient.whenReady(3000).then(ok => {
        if (ok && this.session === s) this._warmStatsCaches();
      }).catch(() => {});
    }
    this._kickProjectionRefresh(s.race.id);
    try {
      require('../controllers/LiveStatsController')._prewarmRaceWide(s.race.id, s.race.min_lap_ms || 0);
    } catch {}
  }

  /**
   * La manga EN CURSO de una carrera (started_at fijado y aún no 'finished'), o
   * null. Desde BD, no desde `this.session`: vale para una carrera que no es la
   * que este proceso está corriendo, y sobrevive a un reinicio.
   */
  activeMangaOf(raceId) {
    return raceProjection.activeMangaOf(require('../config/database'), raceId);
  }

  /**
   * Agregado por entidad de TODA la carrera, por la vía barata siempre que se
   * pueda. ÚNICO sitio que decide entre la vía troceada y el escaneo completo:
   * con una manga en curso, las mangas ya cerradas se reutilizan de la caché y
   * solo se agrega la manga viva (95 ms → ~2 ms sobre las 160.000 vueltas de una
   * 24 h). Da EXACTAMENTE el mismo resultado — comprobado entidad a entidad sobre
   * las 22 mangas de Modena.
   */
  raceAggregate(raceId) {
    const activa = this.activeMangaOf(raceId);
    const priorRaw = activa ? this._priorAggregates(raceId, activa.id).priorAggRaw : null;
    return raceProjection.raceAggregate(require('../config/database'), Lap, raceId, {
      activeManga: activa, priorRaw,
    });
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PROYECCIÓN ÚNICA DE CARRERA — la ÚNICA fuente de verdad de la proyección
  //  para TODAS las vistas (Le Mans, panel/directo, live-stats, Lap, resultados).
  //
  //  El cálculo vive en `src/engine/raceProjection.js` (módulo PURO, sin estado,
  //  para poder ejecutarlo también en un worker_thread con su propia conexión
  //  `readonly`). Aquí solo se delega, inyectando las cachés del hilo principal:
  //  `activeMangaOf`/`raceAggregate` de esta instancia reutilizan `_priorCache`,
  //  así el camino caliente no paga el escaneo de mangas anteriores en cada cruce.
  //
  //  Fórmula (FIJA):
  //    proyección = vueltas_totales + coma_fraccionaria + (tiempo_restante ÷ media)
  //      · media              = AVG(lap_time_ms) sin warmup/ghost (= TicTac).
  //      · vueltas_totales     = COUNT vueltas válidas (is_ghost=0, lap_number>0).
  //      · tiempo_restante_ms  = mangas_pendientes × duración_manga
  //                              + (si en pista ahora → restante de la manga actual).
  //  Orden: proyección DESC; desempates vueltas DESC, coma última manga DESC,
  //  tiempo total ASC, mejor vuelta ASC. Entidad sin proyección → al final.
  // ════════════════════════════════════════════════════════════════════════
  buildRaceProjection(raceId) {
    return raceProjection.buildRaceProjection(raceId, {
      db:  require('../config/database'),
      Lap,
      activeMangaOf: (rid) => this.activeMangaOf(rid),
      raceAggregate: (rid) => this.raceAggregate(rid),
    });
  }

  // Compat: la proyección que consume getStandations().projection (app móvil,
  // live-stats). Ahora es un fino adaptador sobre la función única para que
  // TODOS los consumidores compartan exactamente el mismo cálculo y orden.
  _buildProjection(race /* , laneMap, startTime */) {
    return this.buildRaceProjection(race.id).map(r => ({
      position:       r.position,
      entityId:       r.entityId,
      entityType:     r.entityType,
      name:           r.name,
      total:          r.totalLaps,
      projectedTotal: r.projectedTotal,
      gapV:           r.gapV,
      avgToCatch:     r.avgToCatch,
      avgLapMs:       r.avgLapMs,
    }));
  }

  // Derivados del estado por circuito: la manga "corre" si algún circuito corre;
  // está "en pausa" si ninguno corre pero alguno está pausado.
  get isRunning()     { return !!this.session && Object.values(this.session.circuits).some(c => c.status === 'running'); }
  get isPaused()      { return !!this.session && !this.isRunning && Object.values(this.session.circuits).some(c => c.status === 'paused'); }
  // True mientras una manga está VIVA: algún circuito corriendo o en pausa (la
  // pausa cuenta porque el DS sigue conectado y puede reanudar en cualquier
  // momento). Lo usa ExportGuard para bloquear las exportaciones a Excel.
  get isMangaLive()   { return this.isRunning || this.isPaused; }
  get activeMangaId() { return this.session?.manga?.id ?? null; }
  get activeRaceId()  { return this.session?.race?.id ?? null; }

  // Ms restantes hasta el final de la manga. Devuelve null si no hay sesión.
  // Durante pausa, el tiempo no avanza, pero remaining es relativo a la
  // duración original menos lo elapsed antes de la pausa.
  getRemainingMs() {
    if (!this.session) return null;
    // Si la manga está totalmente pausada, el tiempo no avanza desde pauseStart.
    const ref = (this.isPaused && this.session.pauseStart) ? this.session.pauseStart : this.now();
    return Math.max(0, this.session.durationMs - (ref - this.session.startTime));
  }

  // Ms transcurridos de la manga viva (el mismo reloj que emite el tick). Null
  // si no hay sesión. Durante pausa el tiempo no avanza. Lo usa el control de
  // neumáticos para sellar en qué minuto:segundo de carrera se hizo un cambio.
  getElapsedMs() {
    if (!this.session) return null;
    const ref = (this.isPaused && this.session.pauseStart) ? this.session.pauseStart : this.now();
    return Math.max(0, ref - this.session.startTime);
  }

  // ── Driver shifts (solo carreras de campeonato) ─────────────────────

  // El tiempo de un piloto NO se acumula sumando ticks: se DERIVA del reloj
  // efectivo de su circuito. Cada entrada guarda dónde empezó a contar
  // (`openElapsedMs`, en elapsed del circuito, no en wall-clock) y lo que ya
  // traía de antes (`baseMs`, > 0 solo al recuperar un turno abierto en BD):
  //
  //     drivingMs = baseMs + (circuitElapsed(ci) − openElapsedMs)
  //
  // Las pausas se descuentan solas (startTime del circuito ya las absorbe), el
  // GO escalonado sale gratis (un circuito pending tiene elapsed 0) y un
  // circuito finalizado deja de crecer (elapsed congelado en endTime). Al ser
  // elapsed relativo sale igual con el reloj de la simulación (ver now()).
  _laneCircuit(lane) {
    return this.session && this.session.laneToCircuit ? this.session.laneToCircuit[lane] : null;
  }

  // Registra un turno abierto en el mapa en memoria, anclado al elapsed actual
  // de su circuito. `baseMs` es el tiempo que el turno ya tenía acumulado.
  _openShiftEntry(lane, shiftId, baseMs = 0) {
    const ci = this._laneCircuit(lane);
    this._activeShiftsByLane[lane] = {
      shiftId,
      baseMs,
      ci,
      openElapsedMs: this._circuitElapsedMs(ci) ?? 0,
      drivingMs: baseMs,   // caché derivada: la recalcula _drivingMsOf en cada tick
    };
    return this._activeShiftsByLane[lane];
  }

  // Tiempo del turno abierto en este instante. Fail-CLOSED: un carril sin
  // circuito conocido no suma (antes sumaba, aunque el circuito estuviera
  // pausado o finalizado), coherente con el descarte de cruces de _onCrossing.
  _drivingMsOf(entry) {
    if (!entry) return 0;
    const elapsed = this._circuitElapsedMs(entry.ci);
    if (elapsed == null) return entry.baseMs;
    return Math.max(entry.baseMs, entry.baseMs + (elapsed - entry.openElapsedMs));
  }

  // Refresca la caché `drivingMs` de cada turno abierto y devuelve el snapshot.
  _refreshDriverShifts() {
    for (const lane in this._activeShiftsByLane) {
      const e = this._activeShiftsByLane[lane];
      e.drivingMs = this._drivingMsOf(e);
    }
    return this._activeShiftsByLane;
  }

  // Recalcula y emite el snapshot por socket para que la vista de control
  // refresque cronómetros sin estimar en cliente. Persiste cada 5 ticks.
  _tickDriverShifts() {
    this._refreshDriverShifts();
    this._driverShiftTickN++;
    if (this._driverShiftTickN >= 5) {
      this._persistAllDriverShifts();
      this._driverShiftTickN = 0;
    }
    SocketService.emit('shifts:tick', {
      mangaId: this.session?.manga?.id,
      raceId:  this.session?.race?.id,
      active:  this._activeShiftsByLane,   // { lane: { shiftId, drivingMs, … } }
    });
  }

  /**
   * Vuelca a BD el estado de todos los circuitos. Es el latido a disco que
   * permite rehidratar la manga si el proceso muere: sin él, el ancla de tiempo
   * de cada caja (ya desplazada por sus pausas) se va con el proceso.
   *
   * Se llama en cada transición y con el tick. Best-effort: un fallo de BD aquí
   * no puede tumbar el cronometraje.
   */
  _persistCircuits() {
    if (!this.session) return;
    try {
      MangaCircuit.saveAll(this.session.manga.id,
        Object.values(this.session.circuits).map(c => ({
          index: c.index, status: c.status, startTime: c.startTime,
          endTime: c.endTime, pauseStart: c.pauseStart, durationMs: c.durationMs,
          elapsedMs: this._circuitElapsedMs(c.index) ?? 0,
        })));
    } catch (err) {
      console.error('[TimingService] persist circuits error:', err.message);
    }
  }

  // UPDATE de driving_ms en BD para cada shift abierto, en una sola transacción.
  // Se llama en el tick, pero también en pausa/reanudación/fin de circuito/swap:
  // así una caída pierde segundos, no la manga entera.
  _persistAllDriverShifts() {
    const lanes = Object.keys(this._activeShiftsByLane);
    if (!lanes.length) return;
    const db = require('../config/database');
    try {
      db.transaction(() => {
        for (const lane of lanes) {
          const e = this._activeShiftsByLane[lane];
          e.drivingMs = this._drivingMsOf(e);
          // El transcurrido del circuito es el ancla para rehidratar este turno.
          DriverShift.updateDrivingMs(e.shiftId, e.drivingMs, this._circuitElapsedMs(e.ci));
        }
      })();
    } catch (e) {
      console.error('[TimingService] persist driver shift error', e.message);
    }
  }

  // Cierra los turnos abiertos de los carriles de un circuito, con el valor
  // calculado y el instante de fin de ESE circuito.
  _closeDriverShiftsForCircuit(ci) {
    const c = this.session && this.session.circuits[ci];
    const endedAt = (c && c.endTime) || Date.now();
    for (const lane of Object.keys(this._activeShiftsByLane)) {
      const e = this._activeShiftsByLane[lane];
      if (e.ci !== ci) continue;
      try { DriverShift.closeShift(e.shiftId, endedAt, this._drivingMsOf(e)); }
      catch (err) { console.error('[TimingService] closeShift', err.message); }
      delete this._activeShiftsByLane[lane];
    }
  }

  // Cambia el piloto de un carril en runtime: cierra el turno abierto con su
  // tiempo calculado (fracción de segundo incluida) y abre el del relevo. Si el
  // circuito está en pausa, el turno nuevo se crea pero no avanza hasta el
  // resume. Lo llama SessionController.driverCheckin con la manga ya corriendo
  // (el pre-arme va por otro camino).
  swapDriverOnLane({ lane, raceId, mangaId, teamId, driverId, driverName }) {
    if (!this.session || this.session.manga.id !== mangaId) return null;
    if (!this._isChampionship) return null;

    const now  = Date.now();
    const prev = this._activeShiftsByLane[lane];
    if (prev) {
      try { DriverShift.closeShift(prev.shiftId, now, this._drivingMsOf(prev)); }
      catch (e) { console.error('[TimingService] closeShift', e.message); }
    }

    const newId = DriverShift.openShift({
      mangaId, raceId, lane, teamId, driverId, driverName,
      startedAtMs: now, preArmed: false,
    });
    this._openShiftEntry(lane, newId, 0);
    return newId;
  }

  // Snapshot de shifts activos (lane → { shiftId, drivingMs, … }), con el
  // driving_ms recalculado al instante, no el de BD.
  getActiveShifts() {
    return { ...this._refreshDriverShifts() };
  }
}

module.exports = new TimingServiceClass();
