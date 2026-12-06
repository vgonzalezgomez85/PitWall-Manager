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
// Fuente «Arduino (protocolo PC Lap Counter)»: cualquier aparato que hable el
// protocolo Arduino de PC Lap Counter por un puerto COM (Arduinos de club,
// convertidores USB de sensores, puentes DS sin caja…). Ver lib/pclcProtocol.js.
//
// El aparato solo avisa de los pasos por meta: no tiene reloj de carrera ni
// semáforo propios. Así que PitWall lleva la carrera entera, como en simulación:
// sendGo hace el semáforo de 3 s y arranca, sendPause/sendResume/sendStop pausan,
// reanudan y cortan. Se expone con la misma forma que el TicTac (remoteGo) para que
// las sesiones se muevan con las señales race_* de la conexión, y de paso se le
// mandan al aparato las luces del semáforo y la corriente de la pista ([SL..],
// [PW..]); si el sketch no las usa, las ignora. Sus botones [BTnn] mueven la
// carrera igual que los de la pantalla.
//
// El tiempo de vuelta: si el aparato lo mide ([SFnn$ms] o [SFnn?hora]) se usa el
// suyo; si no, la resta de las horas de llegada al PC (precisión del USB-serie:
// pocos ms).
const { performance } = require('perf_hooks');
const DebugLogger  = require('./DebugLogger');
const FrameMonitor = require('./FrameMonitor');
const P = require('../lib/pclcProtocol');

const MIN_CROSSING_MS  = 500;      // rebote: dos cruces del mismo carril en < 0,5 s
const MAX_LAP_MS       = 240000;   // > 240 s fuera de manga = otra sesión: el cruce es un «primero»
const RECONNECT_MAX_MS = 10000;
const RAW_LOG_MAX      = 2000;
const BUF_MAX          = 1024;
const LUCES_SEMAFORO   = 5;
// Esperas (los tests las acortan).
const TIEMPOS = {
  semaforo: 3000,   // del GO (o la reanudación) al verde, como el semáforo de PitWall
};

class PclcConnection {
  static get TIEMPOS() { return TIEMPOS; }

  // Mismas posiciones que CircuitConnection/BartConnection/TicTacConnection.
  constructor(circuitIndex, laneOffset, onCrossing, onGo, onStop, onPause, onResume, onGoSignal, onFinish, onResumeSignal, onSemaphoreStep, onHeartbeat, onLinkChange) {
    const noop = () => {};
    this._circuitIndex = circuitIndex;
    this._laneOffset   = laneOffset;
    this._onCrossing   = onCrossing;
    this._onGo            = onGo || noop;
    this._onStop          = onStop || noop;
    this._onPause         = onPause || noop;
    this._onResume        = onResume || noop;
    this._onGoSignal      = onGoSignal || noop;
    this._onResumeSignal  = onResumeSignal || noop;
    this._onLinkChange    = onLinkChange || noop;

    // null (no se sabe: p. ej. PitWall se reinició con manga viva) · 'reposo' ·
    // 'arrancando' · 'corriendo' · 'pausa' · 'reanudando'.
    this._estado    = null;
    this._timers    = [];
    this._corriente = null;

    this.isPclc       = true;
    this._lanes       = 8;
    this._port        = null;
    this._connected   = false;
    this._rawLog      = [];
    this._buf         = '';
    this._mangaActive = false;

    // Por carril: hora de llegada al PC (ts) y hora del aparato (clock) del último cruce.
    this._lastByLane = new Map();

    this._lastConfig     = null;
    this._reconnectTimer = null;
    this._reconnectMs    = 1500;
    this._explicitClose  = false;
  }

  get connected()       { return this._connected; }
  get lastHeartbeatTs() { return null; }
  get path()            { return this._connected ? (this._port?.path ?? null) : null; }
  get rawLog()          { return [...this._rawLog]; }
  get estado()          { return this._estado; }

  // ── Transporte serie ──────────────────────────────────────────────────────
  async connect(portPath, baudRate, opts = {}) {
    this._lastConfig    = { portPath, baudRate, opts };
    this._explicitClose = false;
    this._lanes = Math.max(1, Math.min(32, parseInt(opts.lanes, 10) || 8));
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }

    const { SerialPort } = require('serialport');
    if (this._port) await new Promise(r => this._port.close(r));
    this._buf = '';

    const p = new SerialPort({ path: portPath, baudRate: baudRate || P.BAUD_POR_DEFECTO, autoOpen: false, hupcl: false, lock: false });
    const err = await new Promise(r => p.open(e => r(e)));
    if (err) {
      console.warn(`[PCLC C${this._circuitIndex + 1}] ${portPath} @ ${baudRate}: ${err.message}`);
      this._scheduleReconnect();
      throw err;
    }
    this._port = p;
    p.on('data', chunk => { if (this._port === p) this._onData(chunk); });
    p.on('error', e => console.error(`[PCLC C${this._circuitIndex + 1}] Port error:`, e.message));
    p.on('close', () => {
      if (this._port !== p) return;
      console.warn(`[PCLC C${this._circuitIndex + 1}] Port closed`);
      this._setConnected(false);
      this._scheduleReconnect();
    });

    console.log(`[PCLC C${this._circuitIndex + 1}] Connected to ${portPath} @ ${baudRate} (lane offset: ${this._laneOffset}, ${this._lanes} lanes)`);
    this._setConnected(true);
    this._reconnectMs = 1500;
  }

  _scheduleReconnect() {
    if (this._explicitClose || !this._lastConfig || this._reconnectTimer) return;
    if (this._port && this._port.isOpen) return;
    const delay = this._reconnectMs;
    this._reconnectTimer = setTimeout(async () => {
      this._reconnectTimer = null;
      if (this._explicitClose || !this._lastConfig) return;
      if (this._port && this._port.isOpen) return;
      const { portPath, baudRate, opts } = this._lastConfig;
      try {
        await this.connect(portPath, baudRate, opts);
        console.log(`[PCLC C${this._circuitIndex + 1}] Reconectado ✓`);
      } catch {
        this._reconnectMs = Math.min(RECONNECT_MAX_MS, Math.round(this._reconnectMs * 2));
        this._scheduleReconnect();
      }
    }, delay);
    this._reconnectTimer.unref?.();
  }

  async close() {
    this._explicitClose = true;
    this._limpiarEspera();
    if (this._reconnectTimer) { clearTimeout(this._reconnectTimer); this._reconnectTimer = null; }
    const p = this._port;
    this._port = null;
    if (p) await new Promise(r => p.close(() => r()));
    this._setConnected(false);
  }

  _setConnected(connected) {
    if (this._connected === connected) return;
    this._connected = connected;
    console.log(`[PCLC C${this._circuitIndex + 1}] Link → ${connected ? 'connected' : 'DISCONNECTED'}`);
    this._onLinkChange(this._circuitIndex, connected);
  }

  // ── Órdenes al aparato (luces y corriente) ───────────────────────────────
  _escribir(...mensajes) {
    if (!this._port || !this._port.isOpen) return false;
    const txt = mensajes.join('');
    try { this._port.write(txt); }
    catch (e) {
      console.warn(`[PCLC C${this._circuitIndex + 1}] No se pudo mandar ${txt}: ${e.message}`);
      return false;
    }
    DebugLogger.log('pclc_orden', { circuit: this._circuitIndex + 1, orden: txt });
    return true;
  }

  _ponerCorriente(on) {
    this._corriente = on;
    this._escribir(P.corriente(0, on));
  }

  _lucesSemaforo(on) {
    const m = [];
    for (let n = 1; n <= LUCES_SEMAFORO; n++) m.push(P.luz(n, on));
    this._escribir(...m);
  }

  _despues(ms, fn) {
    const t = setTimeout(() => { this._timers = this._timers.filter(x => x !== t); fn(); }, ms);
    this._timers.push(t);
  }
  _limpiarEspera() {
    for (const t of this._timers) clearTimeout(t);
    this._timers = [];
  }

  // Semáforo físico: las 5 luces se encienden una a una y al verde se apagan,
  // se enciende la de GO y vuelve la corriente.
  _semaforo(alVerde) {
    this._limpiarEspera();
    this._lucesSemaforo(false);
    this._escribir(P.luz(P.LUZ.GO, false));
    const paso = TIEMPOS.semaforo / (LUCES_SEMAFORO + 1);
    for (let n = 1; n <= LUCES_SEMAFORO; n++) this._despues(paso * n, () => this._escribir(P.luz(n, true)));
    this._despues(TIEMPOS.semaforo, () => {
      this._lucesSemaforo(false);
      this._escribir(P.luz(P.LUZ.STOP, false), P.luz(P.LUZ.GO, true));
      this._ponerCorriente(true);
      alVerde();
    });
  }

  // GO de PitWall. `durationMs` vacío = sesión sin tiempo (entreno libre) o, desde
  // un botón del aparato, la duración de la carrera.
  sendGo(durationMs) {
    if (this._estado === 'arrancando') return;
    this._arranque(durationMs || 0);
  }

  _arranque(durationMs) {
    this._estado = 'arrancando';
    this._ponerCorriente(false);
    this._onGoSignal(durationMs);
    this._semaforo(() => {
      this.sendStart();
      this._estado = 'corriendo';
      this._onGo();
    });
  }

  sendPause() {
    if (this._estado !== 'corriendo' && this._estado !== null) return;
    this._pausar();
  }

  _pausar() {
    this._limpiarEspera();
    this._estado = 'pausa';
    this._ponerCorriente(false);
    this._escribir(P.luz(P.LUZ.GO, false), P.luz(P.LUZ.STOP, true));
    this._onPause();
  }

  sendResume() {
    if (this._estado !== 'pausa' && this._estado !== null) return;
    this._estado = 'reanudando';
    this._onResumeSignal();
    this._semaforo(() => {
      this._estado = 'corriendo';
      this._onResume();
    });
  }

  // PitWall ya ha cerrado lo suyo (fin, stop, fin de pole o de entreno): solo
  // falta cortar la corriente y encender la luz de STOP.
  sendStop() {
    this._limpiarEspera();
    if (this._estado === 'reposo') return;
    this._estado = 'reposo';
    this._ponerCorriente(false);
    this._lucesSemaforo(false);
    this._escribir(P.luz(P.LUZ.GO, false), P.luz(P.LUZ.STOP, true));
  }

  // Cada carril empieza de cero: el primer cruce tras el GO sale sin tiempo y
  // TimingService lo cuenta como la vuelta de salida desde el GO.
  sendStart() { this._lastByLane.clear(); }

  setExternalRaceState(running) { this._mangaActive = !!running; }

  exportLaneState() { return { last: new Map([...this._lastByLane].map(([k, v]) => [k, { ...v }])) }; }
  importLaneState(s) {
    if (!s || !s.last) return;
    this._lastByLane = new Map([...s.last].map(([k, v]) => [k, { ...v }]));
  }

  // ── Botones del aparato ───────────────────────────────────────────────────
  _onBoton(codigo) {
    const B = P.BOTON;
    const e = this._estado;
    const parado = e === null || e === 'reposo';
    switch (codigo) {
      case B.ARRANCAR:       if (parado) this._arranque(null); return;
      case B.REANUDAR:       if (e === 'pausa') this.sendResume(); return;
      case B.PAUSA:          if (e === 'corriendo') this._pausar(); return;
      case B.ARRANCAR_PAUSA:
        if (parado)                 this._arranque(null);
        else if (e === 'corriendo') this._pausar();
        else if (e === 'pausa')     this.sendResume();
        return;
      case B.FIN:
        if (e === 'reposo') return;
        this.sendStop();
        this._onStop();
        return;
      case B.CORRIENTE_OFF:    this._ponerCorriente(false); return;
      case B.CORRIENTE_ON:     this._ponerCorriente(true);  return;
      case B.CORRIENTE_ON_OFF: this._ponerCorriente(!this._corriente); return;
    }
  }

  // ── Entrada ───────────────────────────────────────────────────────────────
  _onData(chunk) {
    const now = performance.timeOrigin + performance.now();
    for (const b of chunk) {
      this._rawLog.push({ byte: b, ts: now });
      if (this._rawLog.length > RAW_LOG_MAX) this._rawLog.shift();
    }
    const { mensajes, resto } = P.extraerMensajes(this._buf + Buffer.from(chunk).toString('latin1'));
    this._buf = resto.length > BUF_MAX ? '' : resto;
    for (const m of mensajes) {
      try { FrameMonitor.push('pclc', this._circuitIndex + 1, Buffer.from(`[${m}]`, 'latin1'), now, { laneOffset: this._laneOffset }); } catch {}
      try { this._processMessage(m, now); }
      catch (err) {
        console.error(`[PCLC C${this._circuitIndex + 1}] Mensaje descartado por error:`, err.message);
        DebugLogger.log('pclc_error', { circuit: this._circuitIndex + 1, msg: m, error: err.message });
      }
    }
  }

  _processMessage(msg, ts) {
    const d = P.decodificar(msg);
    if (!d) {
      DebugLogger.log('pclc_desconocido', { circuit: this._circuitIndex + 1, msg });
      return;
    }
    if (d.tipo === 'boton') {
      console.log(`[PCLC C${this._circuitIndex + 1}] Botón ${d.nombre} (BT${d.codigo}) — estado ${this._estado}`);
      DebugLogger.log('pclc_boton', { circuit: this._circuitIndex + 1, codigo: d.codigo, estado: this._estado });
      this._onBoton(d.codigo);
      return;
    }
    if (d.tipo !== 'cruce') {
      // Pit, stop & go, RFID y transpondedor: PitWall no los usa (los pits los deduce
      // del tiempo de vuelta). Quedan en el registro.
      DebugLogger.log('pclc_ignorado', { circuit: this._circuitIndex + 1, msg });
      return;
    }
    this._cruce(d, ts);
  }

  _cruce(d, ts) {
    if (d.lane < 1 || d.lane > this._lanes) {
      DebugLogger.log('pclc_carril_invalido', { circuit: this._circuitIndex + 1, lane: d.lane });
      return;
    }
    const globalLane = d.lane + this._laneOffset;
    const prev = this._lastByLane.get(d.lane);

    let lapTimeMs = null;
    if (prev) {
      if (d.lapTimeMs != null)                        lapTimeMs = d.lapTimeMs;
      else if (d.clockMs != null && prev.clock != null) lapTimeMs = P.deltaHora(prev.clock, d.clockMs);
      else if (d.clockMs == null)                     lapTimeMs = ts - prev.ts;
      if (lapTimeMs != null && lapTimeMs > MAX_LAP_MS && !this._mangaActive) lapTimeMs = null;
    }

    if (lapTimeMs !== null && lapTimeMs < MIN_CROSSING_MS) return;   // rebote: no mueve la referencia

    this._lastByLane.set(d.lane, { ts, clock: d.clockMs });
    this._onCrossing({ lane: globalLane, timestamp: ts, lapTimeMs });
  }
}

module.exports = PclcConnection;
