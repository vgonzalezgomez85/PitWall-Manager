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
// semáforo propios. PitWall lleva la carrera (ControlCarrera) y le manda las luces
// del semáforo y la corriente de la pista ([SL..], [PW..]); si el sketch no las
// usa, las ignora. Sus botones [BTnn] mueven la carrera igual que los de la pantalla.
//
// El tiempo de vuelta: si el aparato lo mide ([SFnn$ms] o [SFnn?hora]) se usa el
// suyo; si no, la resta de las horas de llegada al PC (precisión del USB-serie:
// pocos ms).
const { performance } = require('perf_hooks');
const DebugLogger    = require('./DebugLogger');
const FrameMonitor   = require('./FrameMonitor');
const ControlCarrera = require('./ControlCarrera');
const P = require('../lib/pclcProtocol');

const MIN_CROSSING_MS  = 500;      // rebote: dos cruces del mismo carril en < 0,5 s
const MAX_LAP_MS       = 240000;   // > 240 s fuera de manga = otra sesión: el cruce es un «primero»
const RECONNECT_MAX_MS = 10000;
const RAW_LOG_MAX      = 2000;
const BUF_MAX          = 1024;
const NUM_LUZ = { GO: P.LUZ.GO, STOP: P.LUZ.STOP, AMARILLA: P.LUZ.AMARILLA };

class PclcConnection extends ControlCarrera {
  // Mismas posiciones que CircuitConnection/BartConnection/TicTacConnection.
  constructor(circuitIndex, laneOffset, onCrossing, onGo, onStop, onPause, onResume, onGoSignal, onFinish, onResumeSignal, onSemaphoreStep, onHeartbeat, onLinkChange) {
    super({ onGo, onStop, onPause, onResume, onGoSignal, onResumeSignal });
    this._circuitIndex = circuitIndex;
    this._laneOffset   = laneOffset;
    this._onCrossing   = onCrossing;
    this._onLinkChange = onLinkChange || (() => {});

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

  _aplicarCorriente(on) { this._escribir(P.corriente(0, on)); }
  _aplicarLuces(cambios) { this._escribir(...cambios.map(([luz, on]) => P.luz(NUM_LUZ[luz] || luz, on))); }

  // Cada carril empieza de cero: el primer cruce tras el GO sale sin tiempo y
  // TimingService lo cuenta como la vuelta de salida desde el GO.
  sendStart() { this._lastByLane.clear(); }

  setExternalRaceState(running) { this._mangaActive = !!running; }

  exportLaneState() { return { last: new Map([...this._lastByLane].map(([k, v]) => [k, { ...v }])) }; }
  importLaneState(s) {
    if (!s || !s.last) return;
    this._lastByLane = new Map([...s.last].map(([k, v]) => [k, { ...v }]));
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
      this._accion(d.codigo);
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
