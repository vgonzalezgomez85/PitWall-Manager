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
const SerialService = require('./SerialService');
const SocketService = require('./SocketService');

const LaneColors = require('./LaneColors');

// Vueltas que se guardan por carril para el gráfico de ritmo del directo de
// entrenamiento (en orden cronológico). `laps` sigue con las 20 de siempre.
const { pushBest } = require('../utils/bestLaps');
const PACE_MAX = 120;

class CompetitionTrainingServiceClass {
  constructor() {
    this._participants = []; // [{name, color}]
    this._numLanes     = 0;
    this._minLapMs     = 0;
    this._sessionId    = null;
    this._heatNumber   = 0;
    this._active       = false;
    this._standby      = false;
    this._pausedCircuits = new Set();   // circuitos en pausa (multi-DS)
    this._laneMap      = new Map(); // lane → {participantIdx, count, sum, lastMs, laps, chronoLaps}
    this._handler      = null;
    this._startedAt        = null;
    this._durationMs       = null;
    this._pendingDurationMs = null;
    this._autoFinishTimer  = null;

    // Las señales de la caja llegan por GoOwnerService: el GO si es del entreno
    // (o el heat ya está en pista: otro circuito), lo demás solo con el heat en
    // pista y sin manga ni pole corriendo.
    // Trama 1: guarda la duración pero no arranca el cronómetro.
    // Trama 3 (race_started): activa el heat y emite training:go.
    const handlers = {
      race_go: ({ durationMs }) => {
        this._pendingDurationMs = durationMs;
        this._pausedCircuits.clear();
      },
      race_started: () => {
        this._pausedCircuits.clear();
        if (this._pendingDurationMs != null) {
          this._durationMs = this._pendingDurationMs;
          this._pendingDurationMs = null;
        }
        if (this._standby && !this._active) this._activate();
        if (this._active) {
          SocketService.emit('training:go', { durationMs: this._durationMs });
        }
      },
      // Pausa POR CIRCUITO: cada DS pausa solo sus carriles.
      // TicTac: la pausa y la reanudación de los botones llegan por aquí; la pantalla
      // cambia sus botones con training:paused/resumed.
      race_paused: ({ circuit } = {}) => {
        this._setCircuitPaused(circuit || 0, true);
        if (SerialService.remoteGo) SocketService.emit('training:paused');
      },
      race_resumed: ({ circuit } = {}) => {
        this._setCircuitPaused(circuit || 0, false);
        if (SerialService.remoteGo) SocketService.emit('training:resumed');
      },
      // Forced stop: preserve heat, don't rotate
      race_stopped:  () => this._stopHeat(false),
      // Normal end: rotate lanes
      race_finished: () => this._stopHeat(true),
      lane_crossing: (c) => { if (this._handler) this._handler(c); },
    };
    require('./GoOwnerService').attach('competition', {
      ready:  () => this.isReady,
      active: () => this._active,
      handle: (event, payload) => handlers[event](payload),
    });
  }

  // ── Setup ─────────────────────────────────────────────────────────────────
  // minLapMs = tiempo mínimo de vuelta (Pt). 0 = sin filtro.
  setup(participants, numLanes, laneSequence, minLapMs = 0) {
    if (this._active) this._deactivate();
    // Enriquece cada participante con la bandera del país emparejando su nombre
    // con el catálogo de equipos (los nombres se teclean a mano en competición).
    try {
      const TeamCatalog = require('../models/TeamCatalog');
      const byName = {};
      TeamCatalog.findAll().forEach(t => { if (t.country) byName[(t.name || '').trim().toLowerCase()] = t.country; });
      participants = participants.map(p => ({
        ...p,
        country: p.country || byName[(p.name || '').trim().toLowerCase()] || null,
      }));
    } catch {}
    this._participants = participants;
    this._numLanes     = numLanes;
    this._minLapMs     = Math.max(0, parseInt(minLapMs, 10) || 0);
    this._laneSequence = this._normalizeLaneSequence(laneSequence, numLanes);
    this._sessionId    = `ct-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
    this._heatNumber   = 0;
    this._prepareHeat();
  }

  // Valida la secuencia de rotación: debe ser una permutación de 1..N. Si no lo
  // es (o falta), usa el orden natural [1..N].
  _normalizeLaneSequence(seq, n) {
    const natural = Array.from({ length: n }, (_, i) => i + 1);
    if (!Array.isArray(seq)) return natural;
    const cleaned = [...new Set(seq.map(x => parseInt(x, 10)).filter(x => x >= 1 && x <= n))];
    return cleaned.length === n ? cleaned : natural;
  }

  // ── Prepare next heat (assign lanes) ─────────────────────────────────────
  //
  // Rotation rules (different from race rotation):
  //   - Slots 0..N-1 are physical lanes (1..N). Slots N..P-1 are rest slots
  //     (where P = total participants).
  //   - Each heat, every participant advances 1 position: lane k → lane k+1,
  //     last lane → rest 1, last rest → lane 1.
  //   - For lane L in heat H: participant index = (L − H + P) mod P.
  _prepareHeat() {
    this._heatNumber++;
    this._active    = false;
    this._standby   = true;
    this._startedAt = null;
    this._durationMs = null;
    this._laneMap   = new Map();

    const P = this._participants.length;
    const N = this._numLanes;
    const H = this._heatNumber;
    // Ciclo de rotación: secuencia de carriles (orden CONFIGURABLE) + descansos.
    const seq = (this._laneSequence && this._laneSequence.length === N)
      ? this._laneSequence
      : Array.from({ length: N }, (_, i) => i + 1);

    // Inicializa todas las pistas vacías (en el orden de la secuencia).
    for (const lane of seq) {
      this._laneMap.set(lane, {
        participantIdx: null,
        count: 0, sum: 0, lastMs: null,
        laps: [], chronoLaps: [], top: [],
      });
    }

    // Cada heat, cada participante avanza una posición en el ciclo:
    //   pos = (k + H − 1) mod P. Si pos < N → corre en seq[pos]; si no, descansa.
    // Con seq = [1..N] reproduce la rotación natural anterior.
    const restByPos = [];
    for (let k = 0; k < P; k++) {
      const pos = (((k + H - 1) % P) + P) % P;
      if (pos < N) {
        const ld = this._laneMap.get(seq[pos]);
        if (ld) ld.participantIdx = k;
      } else {
        restByPos.push({ k, restPos: pos - N });
      }
    }
    restByPos.sort((a, b) => a.restPos - b.restPos);
    this._restingIdx = restByPos.map(x => x.k);

    console.log(`[CompetitionTraining] Heat ${this._heatNumber} prepared — standby (${P} pilots / ${N} lanes / ${this._restingIdx.length} rest)`);
    SocketService.emit('training:standby', this.getLanes());
    SocketService.emit('competition:heat', { heat: this._heatNumber, resting: this._restingNames() });
  }

  _restingNames() {
    return (this._restingIdx || []).map((idx, i) => {
      const p = this._participants[idx];
      return p ? { restNum: i + 1, name: p.name, color: p.color, country: p.country ?? null } : null;
    }).filter(Boolean);
  }

  // Public getter for rest slot info (used by views and live updates)
  getResting() { return this._restingNames(); }

  // ── Pausa por circuito ──────────────────────────────────────────────────────
  _setCircuitPaused(ci, paused) {
    if (paused) this._pausedCircuits.add(ci);
    else        this._pausedCircuits.delete(ci);
    SocketService.emit('training:circuit_state', {
      circuit: ci,
      status:  paused ? 'paused' : 'running',
      lanes:   SerialService.lanesOfCircuit(ci),
    });
    console.log(`[CompetitionTraining] Circuito ${ci + 1} ${paused ? 'pausado' : 'reanudado'}`);
  }

  // Activación pública desde standby (GO manual en simulación/BART). durationMs
  // → countdown. Emite training:go para el cronómetro del cliente.
  activate(durationMs = null) {
    if (!this._standby || this._active) return;
    if (durationMs != null) this._durationMs = durationMs;
    this._activate();
    SocketService.emit('training:go', { durationMs: this._durationMs });
  }

  // Pausa/reanuda la grabación (botón PAUSE en BART/sim). circuito 0 = BART.
  pause()  { if (this._active) this._setCircuitPaused(0, true); }
  resume() { if (this._active) this._setCircuitPaused(0, false); }
  get isPaused() { return this._active && this._pausedCircuits.has(0); }

  // STOP que conserva datos y se queda en el mismo heat (forced stop).
  stopToStandby() { if (this._active) this._stopHeat(false); }

  // ── Activate (start recording) ────────────────────────────────────────────
  _activate() {
    require('./GoOwnerService').begin('competition');
    this._standby   = false;
    this._active    = true;
    this._pausedCircuits.clear();
    this._startedAt = Date.now();

    this._handler = ({ lane, lapTimeMs, circuit, missed }) => {
      if (!this._active || lapTimeMs == null) return;
      if (missed) return;   // vuelta repuesta (estimada): su tiempo es una media, no puede ser un récord
      if (this._pausedCircuits.has(circuit || 0)) return;   // circuito pausado → ignora su cruce
      const ld = this._laneMap.get(lane);
      if (!ld) return;

      // Vuelta fantasma: por debajo del Pt no es una vuelta real (adaptador que
      // repite la trama, doble disparo del puente…). Se descarta entera — ni
      // cuenta, ni entra en la media, ni puede ser la "mejor vuelta". Mismo
      // criterio que la carrera (TimingService), que la marca is_ghost = 1.
      if (this._minLapMs > 0 && lapTimeMs < this._minLapMs) {
        console.log(`[CompetitionTraining] Ghost lap: lane ${lane} (${lapTimeMs}ms < Pt ${this._minLapMs}ms)`);
        SocketService.emit('training:ghost', { lane, lapTimeMs, ptMs: this._minLapMs });
        return;
      }

      ld.count++;
      ld.sum   += lapTimeMs;
      ld.lastMs = lapTimeMs;
      ld.laps.push(lapTimeMs);
      ld.laps.sort((a, b) => a - b);
      ld.chronoLaps.push(lapTimeMs);
      if (ld.chronoLaps.length > 20) ld.chronoLaps.shift();
      const top = pushBest(ld.top = ld.top || [], ld.count, lapTimeMs);
      (ld.pace = ld.pace || []).push(lapTimeMs);
      if (ld.pace.length > PACE_MAX) ld.pace.shift();

      const participant = ld.participantIdx !== null ? this._participants[ld.participantIdx] : null;
      SocketService.emit('training:lap', {
        lane,
        participantName: participant?.name ?? null,
        color:    participant?.color ?? LaneColors.forTraining()[lane - 1] ?? '#8b949e',
        lapTimeMs,
        count:  ld.count,
        avgMs:  Math.round(ld.sum / ld.count),
        bestMs: ld.laps[0],
        lastMs: lapTimeMs,
        laps:   [...ld.chronoLaps].reverse(),
        top:    [...top],
        pace:   ld.pace ? [...ld.pace] : [],
      });
    };

    SocketService.emit('training:activated', this.getLanes());
    console.log(`[CompetitionTraining] Heat ${this._heatNumber} started`);
    this._scheduleAutoFinish();
  }

  // Respaldo de fin automático, source-agnóstico — ver TrainingService para el
  // porqué (BART nunca emite race_finished). Mismo patrón que
  // TimingService._scheduleCircuitAutoFinish.
  _scheduleAutoFinish() {
    if (this._autoFinishTimer) { clearTimeout(this._autoFinishTimer); this._autoFinishTimer = null; }
    if (!this._durationMs) return;
    // Sin caja que dé el fin (BART, TicTac, Arduino…), este timer ES el fin: a la
    // hora justa y cortando la corriente, como al pulsar STOP.
    const AUTO_FINISH_GRACE_MS = SerialService.endsByTimer ? 0 : 3000;
    const elapsed   = this._startedAt ? (Date.now() - this._startedAt) : 0;
    const remaining = Math.max(0, this._durationMs - elapsed) + AUTO_FINISH_GRACE_MS;
    this._autoFinishTimer = setTimeout(() => {
      console.log('[CompetitionTraining] Auto-finalizado (tiempo agotado + margen)');
      try { SerialService.sendStop(); } catch {}   // no-op con un DS: la caja ya cortó
      this._stopHeat(true);
    }, remaining);
  }

  _deactivate() {
    this._active = false;
    if (this._autoFinishTimer) { clearTimeout(this._autoFinishTimer); this._autoFinishTimer = null; }
    this._handler = null;
  }

  // Guarda el heat que acaba de terminar. Solo se llama al caer la bandera: un
  // stop forzado descarta el heat (se repite entero), así que no se persiste.
  _saveHeat() {
    const rows = [];
    for (const [lane, ld] of this._laneMap) {
      if (ld.participantIdx === null || ld.count === 0) continue;   // carril vacío o sin cruces
      const p = this._participants[ld.participantIdx];
      if (!p) continue;
      rows.push({
        lane,
        participantName: p.name,
        bestLapMs: ld.laps[0] ?? null,
        avgLapMs:  Math.round(ld.sum / ld.count),
        lapCount:  ld.count,
      });
    }
    if (rows.length === 0) return;
    try {
      const CompetitionTrainingResult = require('../models/CompetitionTrainingResult');
      CompetitionTrainingResult.saveHeat(this._sessionId, this._heatNumber, rows);
      console.log(`[CompetitionTraining] Heat ${this._heatNumber} saved (${rows.length} lanes, session ${this._sessionId})`);
    } catch (err) {
      // Guardar es secundario: si falla, el heat siguiente debe arrancar igual.
      console.error('[CompetitionTraining] No se pudo guardar el heat:', err.message);
    }
  }

  // ── Stop heat ─────────────────────────────────────────────────────────────
  _stopHeat(rotate) {
    this._deactivate();
    if (rotate) {
      // Normal end → save results, then prepare next heat (lanes rotate)
      this._saveHeat();
      this._prepareHeat();
    } else {
      // Forced stop → stay on same heat, reset lap data
      this._standby = true;
      this._startedAt = null;
      this._durationMs = null;
      for (const ld of this._laneMap.values()) {
        ld.count = 0; ld.sum = 0; ld.lastMs = null;
        ld.laps = []; ld.chronoLaps = []; ld.top = []; ld.pace = [];
      }
      SocketService.emit('training:standby', this.getLanes());
      console.log(`[CompetitionTraining] Heat ${this._heatNumber} force-stopped — same heat`);
    }
  }

  // ── Manual stop ───────────────────────────────────────────────────────────
  stop() {
    this._deactivate();
    const endedSessionId = this._sessionId;
    this._active    = false;
    this._standby   = false;
    this._participants = [];
    this._numLanes  = 0;
    this._minLapMs  = 0;
    this._sessionId = null;
    this._heatNumber = 0;
    this._laneMap   = new Map();
    SocketService.emit('training:stopped', { sessionId: endedSessionId });
    console.log('[CompetitionTraining] Session stopped');
  }

  // ── Getters ───────────────────────────────────────────────────────────────
  get isActive()    { return this._active; }
  get isStandby()   { return this._standby && !this._active; }
  get isReady()     { return this._active || this._standby; }
  get sessionId()   { return this._sessionId; }
  get minLapMs()    { return this._minLapMs || 0; }
  get heatNumber()  { return this._heatNumber; }
  get startedAt()   { return this._startedAt; }
  get durationMs()  { return this._durationMs; }

  // Todos los participantes de la sesión con el carril que ocupan en el heat
  // actual (null = descansa). La app móvil sigue al participante por nombre,
  // porque rota de carril en cada heat.
  getRoster() {
    const laneOf = new Map();
    for (const [lane, ld] of this._laneMap) {
      if (ld.participantIdx !== null) laneOf.set(ld.participantIdx, lane);
    }
    return this._participants.map((p, i) => ({
      name:  p.name,
      color: p.color ?? null,
      lane:  laneOf.get(i) ?? null,
    }));
  }

  getLanes() {
    const lanes = [];
    for (const [lane, ld] of this._laneMap) {
      const participant = ld.participantIdx !== null ? this._participants[ld.participantIdx] : null;
      lanes.push({
        lane,
        participantName: participant?.name ?? null,
        country: participant?.country ?? null,
        color:  participant?.color ?? LaneColors.forTraining()[lane - 1] ?? '#8b949e',
        count:  ld.count,
        avgMs:  ld.count > 0 ? Math.round(ld.sum / ld.count) : null,
        bestMs: ld.laps.length > 0 ? ld.laps[0] : null,
        lastMs: ld.lastMs,
        laps:   [...ld.chronoLaps].reverse(),
        top:    ld.top ? [...ld.top] : [],
        pace:   ld.pace ? [...ld.pace] : [],
      });
    }
    return lanes.sort((a, b) => a.lane - b.lane);
  }
}

module.exports = new CompetitionTrainingServiceClass();
