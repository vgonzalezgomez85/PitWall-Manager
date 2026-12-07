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
// Fuente «Phidget»: una placa InterfaceKit de Phidget21 (las que usa PC Lap Counter)
// leída directamente por USB HID con node-hid. Una conexión = una placa = un circuito.
//
// La placa solo da el estado de sus entradas: los cruces son cambios de estado de
// la entrada de cada carril (o de una analógica que pasa un umbral). Como con el
// Arduino de PC Lap Counter, PitWall lleva la carrera (ControlCarrera) y mueve las
// salidas de la placa: semáforo, GO, STOP y corriente.
//
// Las salidas pueden estar en otra placa («DO2@654321», p. ej. una 0/0/4 de relés para
// la corriente): esa placa es otro circuito de la lista (con 0 carriles si solo tiene
// salidas) y se le piden los cambios por su nº de serie.
const { performance } = require('perf_hooks');
const DebugLogger    = require('./DebugLogger');
const FrameMonitor   = require('./FrameMonitor');
const ControlCarrera = require('./ControlCarrera');
const P = require('../lib/phidgetProtocol');

const MIN_CROSSING_MS = 500;      // rebote de un carril, como la fuente Arduino
const MIN_BOTON_MS    = 300;
const MAX_LAP_MS      = 240000;
const USB_SCAN_MS     = 2000;
const SILENCIO_MS     = 1500;     // placas que emiten sin parar (8/8/8): más que esto callada = perdida
const REENVIO_MS      = 200;
const UMBRAL_DEFECTO  = 500;
const HISTERESIS      = 20;       // en analógicas: para no cruzar dos veces al oscilar en el umbral
const RAW_LOG_MAX     = 2000;

const ACCION = ControlCarrera.ACCION;
const BOTONES = {
  arrancar:        ACCION.ARRANCAR,
  reanudar:        ACCION.REANUDAR,
  pausa:           ACCION.PAUSA,
  arrancarPausa:   ACCION.ARRANCAR_PAUSA,
  corrienteOff:    ACCION.CORRIENTE_OFF,
  corrienteOn:     ACCION.CORRIENTE_ON,
  corrienteOnOff:  ACCION.CORRIENTE_ON_OFF,
  fin:             ACCION.FIN,
  amarilla:        ACCION.AMARILLA,
};
const LUCES = ['1', '2', '3', '4', '5', 'GO', 'STOP', 'AMARILLA'];

let _hidLoader = () => require('node-hid');
const _porSerie = new Map();   // nº de serie → conexión abierta (salidas entre placas)

function _esInterfazDatos(d) {
  if (d.interface === 0) return true;
  // Windows y macOS pueden no dar el nº de interfaz. En la 8/8/8 LCD la 1 es el LCD:
  // en Windows lo dice la ruta (mi_01).
  return (d.interface == null || d.interface === -1) && !/mi_0[1-9]/i.test(String(d.path || ''));
}

class PhidgetConnection extends ControlCarrera {
  static setHidLoader(fn) { _hidLoader = fn || (() => require('node-hid')); }
  static get BOTONES() { return BOTONES; }
  static get LUCES()   { return LUCES; }

  // Placas Phidget21 conectadas, para Ajustes y la prueba de IO.
  static listDevices() {
    let HID;
    try { HID = _hidLoader(); }
    catch (e) { return { available: false, devices: [], error: e.message }; }
    try {
      const devices = HID.devices()
        .filter(d => d.vendorId === P.VID && P.modelo(d.productId) && _esInterfazDatos(d))
        .map(d => {
          const m = P.modelo(d.productId);
          const version = P.versionDe(d.release);
          return {
            path: d.path, serial: d.serialNumber || null, pid: d.productId, version,
            modelo: m.nombre, analogicas: m.analogicas, entradas: m.entradas, salidas: m.salidas,
            soportada: !!P.formatoDe(d.productId, version),
            abierta: !!(d.serialNumber && _porSerie.get(String(d.serialNumber))?._hid),
          };
        });
      return { available: true, devices, error: null };
    } catch (e) {
      return { available: true, devices: [], error: e.message };
    }
  }

  static porSerie(serie) { return _porSerie.get(String(serie)) || null; }
  static abiertas() { return [..._porSerie.values()].filter(c => c._hid); }

  constructor(circuitIndex, laneOffset, onCrossing, onGo, onStop, onPause, onResume, onGoSignal, onFinish, onResumeSignal, onSemaphoreStep, onHeartbeat, onLinkChange) {
    super({ onGo, onStop, onPause, onResume, onGoSignal, onResumeSignal });
    this._circuitIndex = circuitIndex;
    this._laneOffset   = laneOffset;
    this._onCrossing   = onCrossing;
    this._onLinkChange = onLinkChange || (() => {});

    this.isPhidget    = true;
    this._cfg         = PhidgetConnection.normalizarConfig({});
    this._lanes       = 0;
    this._connected   = false;
    this._mangaActive = false;
    this._rawLog      = [];

    this._hid      = null;
    this._info     = null;    // { pid, version, serial, modelo }
    this._estadoIO = null;    // último decodificarEntrada
    this._activo   = new Map();   // 'DI0'/'AI3' → activa según su flanco/umbral (tras el estado inicial)
    this._salidas  = [];      // valor FÍSICO de cada salida de esta placa
    this._lastByLane = new Map();
    this._lastBoton  = new Map();
    this._ultimoReport = 0;

    this._scanTimer     = null;
    this._reenvioTimer  = null;
    this._silencioTimer = null;
    this._usbError      = null;
    this._explicitClose = false;
  }

  get connected()       { return this._connected; }
  get lastHeartbeatTs() { return null; }
  get usbError()        { return this._usbError; }
  get serie()           { return this._cfg.serial; }
  get path() {
    if (!this._connected || !this._info) return null;
    return `hid://06c2:${this._info.pid.toString(16).padStart(4, '0')}${this._info.serial ? '/' + this._info.serial : ''}`;
  }
  get rawLog()          { return [...this._rawLog]; }

  // Config de circuits_serial (ver docs/phidget/). Todo opcional salvo lo que se use.
  static normalizarConfig(cfg = {}) {
    const ent = cfg.entradas || {};
    const sal = cfg.salidas || {};
    const inv = cfg.invertir || {};
    const limpiar = obj => Object.fromEntries(Object.entries(obj || {})
      .map(([k, v]) => [String(k), P.parseIO(v)])
      .filter(([, io]) => io));
    const umbral = {};
    for (const [k, v] of Object.entries(ent.umbral || {})) {
      const n = parseInt(v, 10);
      if (n >= 1 && n <= 1000) umbral[String(k).toUpperCase()] = n;
    }
    const flanco = {};
    for (const [k, v] of Object.entries(ent.flanco || {})) flanco[String(k).toUpperCase()] = v === 'bajada' ? 'bajada' : 'subida';
    return {
      serial: cfg.serial != null && String(cfg.serial).trim() ? String(cfg.serial).trim() : null,
      lanes: Math.max(0, Math.min(16, parseInt(cfg.lanes, 10) || 0)),
      vuelta: limpiar(ent.vuelta),
      botones: Object.fromEntries(Object.entries(limpiar(ent.botones)).filter(([k]) => BOTONES[k])),
      flanco, umbral,
      corriente: limpiar(sal.corriente),
      semaforo: Object.fromEntries(Object.entries(limpiar(sal.semaforo)).filter(([k]) => LUCES.includes(k))),
      invertir: { corriente: !!inv.corriente, luces: !!inv.luces },
    };
  }

  // IO repetidas en una lista de placas (como el aviso de PC Lap Counter al guardar).
  // Devuelve [{ io: 'DI0@123', usos: ['vuelta 1', 'botón pausa'] }].
  static ioRepetidas(cfgs) {
    const usos = new Map();
    const apuntar = (serieDefecto, io, uso) => {
      const clave = `${io.tipo === 'AI' ? 'AI' : io.tipo}${io.n}@${io.serie || serieDefecto || '?'}`;
      if (!usos.has(clave)) usos.set(clave, []);
      usos.get(clave).push(uso);
    };
    cfgs.forEach((raw, i) => {
      const c = PhidgetConnection.normalizarConfig(raw);
      const serie = c.serial || `#${i + 1}`;
      for (const [lane, io] of Object.entries(c.vuelta))    apuntar(serie, io, { tipo: 'vuelta', clave: lane, placa: i });
      for (const [b, io] of Object.entries(c.botones))      apuntar(serie, io, { tipo: 'boton', clave: b, placa: i });
      for (const [k, io] of Object.entries(c.corriente))    apuntar(serie, io, { tipo: 'corriente', clave: k, placa: i });
      for (const [k, io] of Object.entries(c.semaforo))     apuntar(serie, io, { tipo: 'luz', clave: k, placa: i });
    });
    return [...usos].filter(([, u]) => u.length > 1).map(([io, u]) => ({ io, usos: u }));
  }

  // ── Transporte USB (HID) ─────────────────────────────────────────────────
  // Como el TicTac: no lanza si la placa no está; la busca cada USB_SCAN_MS.
  async connect(cfg = {}) {
    this._cfg = PhidgetConnection.normalizarConfig(cfg);
    this._lanes = this._cfg.lanes;
    this._explicitClose = false;
    if (this._cfg.serial) _porSerie.set(this._cfg.serial, this);
    this._startScan();
    this._scanOnce();
  }

  _startScan() {
    if (this._scanTimer) return;
    this._scanTimer = setInterval(() => this._scanOnce(), USB_SCAN_MS);
    this._scanTimer.unref?.();
  }

  _scanOnce() {
    if (this._explicitClose || this._hid) return;
    let HID;
    try { HID = _hidLoader(); }
    catch (e) {
      if (this._usbError !== e.message) console.warn(`[Phidget C${this._circuitIndex + 1}] Lectura USB no disponible (node-hid): ${e.message}`);
      this._usbError = e.message;
      return;
    }

    let info;
    try {
      const otras = new Set([..._porSerie.values()].filter(c => c !== this && c._hid && c._info).map(c => c._info.path));
      const candidatas = HID.devices().filter(d => d.vendorId === P.VID && P.modelo(d.productId) && _esInterfazDatos(d) && !otras.has(d.path));
      info = this._cfg.serial
        ? candidatas.find(d => String(d.serialNumber || '') === this._cfg.serial)
        : candidatas[0];
    } catch (e) {
      console.warn(`[Phidget C${this._circuitIndex + 1}] No se pudo listar los dispositivos HID: ${e.message}`);
      return;
    }
    if (!info) return;

    const version = P.versionDe(info.release);
    if (!P.formatoDe(info.productId, version)) {
      const msg = `${P.modelo(info.productId).nombre} v${version} no soportada`;
      if (this._usbError !== msg) console.warn(`[Phidget C${this._circuitIndex + 1}] ${msg}`);
      this._usbError = msg;
      return;
    }

    let dev;
    try { dev = new HID.HID(info.path); }
    catch (e) {
      // Una placa solo la abre un programa: lo típico es PC Lap Counter abierto.
      const msg = `No se pudo abrir la placa: ${e.message}`;
      if (this._usbError !== msg) {
        console.warn(`[Phidget C${this._circuitIndex + 1}] ${msg}`);
        DebugLogger.log('phidget_usb_open_error', { circuit: this._circuitIndex + 1, error: e.message });
      }
      this._usbError = msg;
      return;
    }
    this._usbError = null;
    this._abrir(dev, info);
  }

  _abrir(dev, info) {
    const m = P.modelo(info.productId);
    this._hid  = dev;
    this._info = {
      pid: info.productId, version: P.versionDe(info.release),
      serial: info.serialNumber ? String(info.serialNumber) : null,
      modelo: m.nombre, path: info.path,
    };
    if (this._info.serial) _porSerie.set(this._info.serial, this);
    this._estadoIO = null;
    this._activo.clear();
    if (this._salidas.length !== m.salidas) this._salidas = new Array(m.salidas).fill(false);
    this._ultimoReport = performance.now();

    dev.on('data', buf => { if (this._hid === dev) this._onReport(Buffer.from(buf)); });
    dev.on('error', err => { if (this._hid === dev) this._usbLost(err); });

    // La placa arranca con todo apagado: si PitWall no sabe aún nada, la pista con
    // corriente (como sin PitWall). Si ya había un estado (replug), se repone.
    if (this._pendientes) {
      for (const [n, v] of this._pendientes) this._fijarSalida(n, v);
      this._pendientes = null;
    }
    if (this._corriente === null) this._corriente = true;
    this._aplicarCorriente(this._corriente);
    this._escribirSalidas();

    if (P.reenviaSalidas(this._info.pid, this._info.version)) {
      this._reenvioTimer = setInterval(() => this._escribirSalidas(), REENVIO_MS);
      this._reenvioTimer.unref?.();
    }
    if (P.emiteContinuo(this._info.pid)) {
      this._silencioTimer = setInterval(() => {
        if (performance.now() - this._ultimoReport > SILENCIO_MS) this._usbLost(new Error('la placa ha dejado de mandar datos'));
      }, SILENCIO_MS / 3);
      this._silencioTimer.unref?.();
    }

    console.log(`[Phidget C${this._circuitIndex + 1}] ${m.nombre} v${this._info.version} SN ${this._info.serial || '?'} (lane offset: ${this._laneOffset}, ${this._lanes} lanes)`);
    DebugLogger.log('phidget_abierta', { circuit: this._circuitIndex + 1, ...this._info });
    this._setConnected(true);
  }

  _usbLost(err) {
    console.warn(`[Phidget C${this._circuitIndex + 1}] USB perdido: ${err && err.message ? err.message : err}`);
    DebugLogger.log('phidget_perdida', { circuit: this._circuitIndex + 1, error: err && err.message });
    this._releaseUsb();
    this._setConnected(false);
  }

  _releaseUsb() {
    if (this._reenvioTimer)  { clearInterval(this._reenvioTimer);  this._reenvioTimer = null; }
    if (this._silencioTimer) { clearInterval(this._silencioTimer); this._silencioTimer = null; }
    const dev = this._hid;
    this._hid = null;
    if (dev) { try { dev.removeAllListeners?.(); dev.on?.('error', () => {}); dev.close(); } catch {} }
  }

  async close() {
    this._explicitClose = true;
    this._limpiarEspera();
    if (this._scanTimer) { clearInterval(this._scanTimer); this._scanTimer = null; }
    this._releaseUsb();
    for (const [s, c] of _porSerie) if (c === this) _porSerie.delete(s);
    this._setConnected(false);
  }

  _setConnected(connected) {
    if (this._connected === connected) return;
    this._connected = connected;
    console.log(`[Phidget C${this._circuitIndex + 1}] Link → ${connected ? 'connected' : 'DISCONNECTED'}`);
    this._onLinkChange(this._circuitIndex, connected);
  }

  // ── Salidas ───────────────────────────────────────────────────────────────
  _escribirSalidas() {
    if (!this._hid || !this._info) return false;
    const paquete = P.paqueteSalida(this._info.pid, this._info.version, this._salidas);
    if (!paquete) return false;
    try { this._hid.write([0x00, ...paquete]); }
    catch (e) {
      console.warn(`[Phidget C${this._circuitIndex + 1}] No se pudieron mandar las salidas: ${e.message}`);
      DebugLogger.log('phidget_salida_error', { circuit: this._circuitIndex + 1, error: e.message });
      return false;
    }
    return true;
  }

  // Cambia una salida de esta placa sin escribir aún. true si cambió.
  _fijarSalida(n, valor) {
    if (n < 0 || n >= this._salidas.length || this._salidas[n] === valor) return false;
    this._salidas[n] = valor;
    return true;
  }

  // Aplica [[io, valor físico]] repartiendo por placa y escribe una vez cada una.
  _aplicarIO(lista) {
    const tocadas = new Set();
    for (const [io, valor] of lista) {
      const placa = io.serie && io.serie !== this._info?.serial && io.serie !== this._cfg.serial
        ? _porSerie.get(io.serie) : this;
      if (!placa) {
        DebugLogger.log('phidget_placa_ausente', { circuit: this._circuitIndex + 1, io: P.nombreIO(io) });
        continue;
      }
      if (!placa._hid) {
        // Placa aún sin abrir: se guarda y se escribe al abrirla.
        placa._pendientes = placa._pendientes || new Map();
        placa._pendientes.set(io.n, valor);
        continue;
      }
      if (placa._fijarSalida(io.n, valor)) tocadas.add(placa);
    }
    for (const p of tocadas) p._escribirSalidas();
    if (tocadas.size) DebugLogger.log('phidget_salidas', { circuit: this._circuitIndex + 1, cambios: lista.map(([io, v]) => `${P.nombreIO(io)}=${v ? 1 : 0}`).join(' ') });
  }

  _aplicarCorriente(on) {
    const fisico = this._cfg.invertir.corriente ? !on : on;
    // La corriente general mueve también las de cada carril (fase 2: corte por carril).
    this._aplicarIO(Object.values(this._cfg.corriente).map(io => [io, fisico]));
  }

  _aplicarLuces(cambios) {
    const inv = this._cfg.invertir.luces;
    const lista = [];
    for (const [luz, on] of cambios) {
      const io = this._cfg.semaforo[String(luz)];
      if (io) lista.push([io, inv ? !on : on]);
    }
    if (lista.length) this._aplicarIO(lista);
  }

  // Prueba de IO (diagnóstico): una salida a mano, sin inversión.
  probarSalida(n, on) {
    if (!this._hid) return false;
    if (this._fijarSalida(n, !!on)) this._escribirSalidas();
    return true;
  }

  estadoIO() {
    return {
      circuito: this._circuitIndex + 1,
      conectada: this._connected,
      info: this._info ? { ...this._info } : null,
      serieConfig: this._cfg.serial,
      error: this._usbError,
      entradas: this._estadoIO ? [...this._estadoIO.entradas] : [],
      sensores: this._estadoIO ? [...this._estadoIO.sensores] : [],
      salidas: [...this._salidas],
      salidasEco: this._estadoIO?.salidasEco ? [...this._estadoIO.salidasEco] : null,
    };
  }

  // ── Carrera ───────────────────────────────────────────────────────────────
  sendStart() { this._lastByLane.clear(); }
  setExternalRaceState(running) { this._mangaActive = !!running; }

  exportLaneState() { return { last: new Map(this._lastByLane) }; }
  importLaneState(s) {
    if (!s || !s.last) return;
    this._lastByLane = new Map(s.last);
  }

  // ── Entrada ───────────────────────────────────────────────────────────────
  // ¿La entrada está «activa» según su flanco/umbral? `previa` = lo que estaba (histéresis).
  _activa(io, estado, previa) {
    const clave = `${io.tipo}${io.n}`;
    const bajada = this._cfg.flanco[clave] === 'bajada';
    if (io.tipo === 'DI') {
      const v = estado.entradas[io.n];
      if (v == null) return null;
      return bajada ? !v : v;
    }
    if (io.tipo === 'AI') {
      const v = estado.sensores[io.n];
      if (v == null) return null;
      const u = this._cfg.umbral[clave] || UMBRAL_DEFECTO;
      // subida: activa por encima del umbral; bajada: por debajo.
      const alto = previa ? v > u - HISTERESIS : v >= u + HISTERESIS;
      const bajo = previa ? v < u + HISTERESIS : v <= u - HISTERESIS;
      return bajada ? bajo : alto;
    }
    return null;
  }

  _onReport(buf, ts = performance.timeOrigin + performance.now()) {
    this._ultimoReport = performance.now();
    if (!this._info) return;
    const estado = P.decodificarEntrada(this._info.pid, this._info.version, buf, this._estadoIO);
    if (!estado) return;
    if (estado.perdido) DebugLogger.log('phidget_paquete_perdido', { circuit: this._circuitIndex + 1 });
    const cambioEntradas = !this._estadoIO
      || estado.entradas.some((v, i) => v !== this._estadoIO.entradas[i]);
    this._estadoIO = estado;

    const flancos = [];
    const vigilar = (io) => {
      if (io.serie && io.serie !== this._info.serial) return;   // entrada de otra placa: la lee aquella
      const clave = `${io.tipo}${io.n}`;
      const antes = this._activo.get(clave);
      const ahora = this._activa(io, estado, antes);
      if (ahora == null) return;
      this._activo.set(clave, ahora);
      if (antes === false && ahora === true) flancos.push(clave);   // undefined = estado inicial: no cuenta
    };
    for (const io of Object.values(this._cfg.vuelta))  vigilar(io);
    for (const io of Object.values(this._cfg.botones)) vigilar(io);

    if (cambioEntradas || flancos.length) {
      for (const b of buf) {
        this._rawLog.push({ byte: b, ts });
        if (this._rawLog.length > RAW_LOG_MAX) this._rawLog.shift();
      }
      const activas = estado.entradas.map((v, i) => v ? `DI${i}` : null).filter(Boolean);
      const lanes = flancos.map(c => this._carrilDe(c)).filter(Boolean).map(l => l + this._laneOffset);
      try {
        FrameMonitor.push('phidget', this._circuitIndex + 1, buf, ts, {
          laneOffset: this._laneOffset, lanes, label: activas.length ? activas.join(' ') : '—',
        });
      } catch {}
    }

    for (const clave of flancos) {
      const lane = this._carrilDe(clave);
      if (lane) this._cruce(lane, ts);
      const boton = this._botonDe(clave);
      if (boton) this._boton(boton, ts);
    }
  }

  _carrilDe(clave) {
    for (const [lane, io] of Object.entries(this._cfg.vuelta)) {
      if (`${io.tipo}${io.n}` === clave && !(io.serie && io.serie !== this._info?.serial)) {
        const n = parseInt(lane, 10);
        return n >= 1 && n <= this._lanes ? n : null;
      }
    }
    return null;
  }

  _botonDe(clave) {
    for (const [nombre, io] of Object.entries(this._cfg.botones)) {
      if (`${io.tipo}${io.n}` === clave && !(io.serie && io.serie !== this._info?.serial)) return nombre;
    }
    return null;
  }

  _boton(nombre, ts) {
    const prev = this._lastBoton.get(nombre);
    if (prev != null && ts - prev < MIN_BOTON_MS) return;
    this._lastBoton.set(nombre, ts);
    console.log(`[Phidget C${this._circuitIndex + 1}] Botón ${nombre} — estado ${this._estado}`);
    DebugLogger.log('phidget_boton', { circuit: this._circuitIndex + 1, boton: nombre, estado: this._estado });
    this._accion(BOTONES[nombre]);
  }

  _cruce(lane, ts) {
    const prev = this._lastByLane.get(lane);
    let lapTimeMs = null;
    if (prev != null) {
      lapTimeMs = ts - prev;
      if (lapTimeMs < MIN_CROSSING_MS) return;   // rebote: no mueve la referencia
      if (lapTimeMs > MAX_LAP_MS && !this._mangaActive) lapTimeMs = null;
    }
    this._lastByLane.set(lane, ts);
    this._onCrossing({ lane: lane + this._laneOffset, timestamp: ts, lapTimeMs });
  }
}

module.exports = PhidgetConnection;
