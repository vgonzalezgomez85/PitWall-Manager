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
// Carrera llevada por PitWall para fuentes que solo dan cruces y botones (Arduino de
// PC Lap Counter, placas Phidget). Semáforo de 3 s, pausa, reanudación, stop y los
// botones del aparato, con las mismas señales race_* que un DS. Cada fuente decide
// cómo se encienden sus luces y su corriente (_aplicarLuces / _aplicarCorriente) y
// cómo se olvidan las referencias de vuelta (sendStart).
//
// Las fuentes se exponen como remoteGo: los botones de PitWall llaman a sendGo/
// sendPause/sendResume y la sesión se mueve con las señales que salen de aquí.
// TimingService vuelve a llamar a sendPause/sendResume al aplicarlas: las guardas
// por estado evitan el eco.

const ACCION = require('../lib/pclcProtocol').BOTON;
const LUCES_SEMAFORO = 5;
// Esperas (los tests las acortan).
const TIEMPOS = {
  semaforo: 3000,   // del GO (o la reanudación) al verde, como el semáforo de PitWall
};

class ControlCarrera {
  static get TIEMPOS() { return TIEMPOS; }
  static get ACCION()  { return ACCION; }

  constructor({ onGo, onStop, onPause, onResume, onGoSignal, onResumeSignal }) {
    const noop = () => {};
    this._onGo           = onGo || noop;
    this._onStop         = onStop || noop;
    this._onPause        = onPause || noop;
    this._onResume       = onResume || noop;
    this._onGoSignal     = onGoSignal || noop;
    this._onResumeSignal = onResumeSignal || noop;
    // null (no se sabe: p. ej. PitWall se reinició con manga viva) · 'reposo' ·
    // 'arrancando' · 'corriendo' · 'pausa' · 'reanudando'.
    this._estado    = null;
    this._timers    = [];
    this._corriente = null;
    this._amarilla  = false;   // la pausa en curso es una bandera amarilla
  }

  get amarilla() { return this._amarilla; }

  get estado() { return this._estado; }

  // Ganchos de cada fuente. `cambios` = [[luz, encendida]], luz ∈ 1..5 | 'GO' | 'STOP' | 'AMARILLA'.
  _aplicarLuces(cambios) {}       // eslint-disable-line no-unused-vars
  _aplicarCorriente(on) {}        // eslint-disable-line no-unused-vars
  sendStart() {}

  _ponerCorriente(on) {
    this._corriente = on;
    this._aplicarCorriente(on);
  }

  _lucesSemaforo(on) {
    const c = [];
    for (let n = 1; n <= LUCES_SEMAFORO; n++) c.push([n, on]);
    this._aplicarLuces(c);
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
    this._aplicarLuces([['GO', false]]);
    const paso = TIEMPOS.semaforo / (LUCES_SEMAFORO + 1);
    for (let n = 1; n <= LUCES_SEMAFORO; n++) this._despues(paso * n, () => this._aplicarLuces([[n, true]]));
    this._despues(TIEMPOS.semaforo, () => {
      this._lucesSemaforo(false);
      this._aplicarLuces([['STOP', false], ['GO', true]]);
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
    this._aplicarLuces([['GO', false], ['STOP', true], ...(this._amarilla ? [['AMARILLA', true]] : [])]);
    this._onPause();
  }

  // Bandera amarilla (botón «Pace Car» de PC Lap Counter): es una pausa de PitWall
  // con la luz amarilla encendida. Se quita con el mismo botón o con «reanudar»,
  // con el semáforo de siempre.
  sendAmarilla() { this._banderaAmarilla(); }

  _banderaAmarilla() {
    if (this._estado === 'corriendo') {
      this._amarilla = true;
      this._pausar();
    } else if (this._estado === 'pausa' && this._amarilla) {
      this.sendResume();
    }
  }

  _quitarAmarilla() {
    if (!this._amarilla) return;
    this._amarilla = false;
    this._aplicarLuces([['AMARILLA', false]]);
  }

  sendResume() {
    if (this._estado !== 'pausa' && this._estado !== null) return;
    this._quitarAmarilla();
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
    this._quitarAmarilla();
    this._estado = 'reposo';
    this._ponerCorriente(false);
    this._lucesSemaforo(false);
    this._aplicarLuces([['GO', false], ['STOP', true]]);
  }

  // Botones del aparato: lo mismo que los de la pantalla. Códigos de ACCION
  // (los de [BTnn] de PC Lap Counter).
  _accion(codigo) {
    const e = this._estado;
    const parado = e === null || e === 'reposo';
    switch (codigo) {
      case ACCION.ARRANCAR:       if (parado) this._arranque(null); return;
      case ACCION.REANUDAR:       if (e === 'pausa') this.sendResume(); return;
      case ACCION.PAUSA:          if (e === 'corriendo') this._pausar(); return;
      case ACCION.ARRANCAR_PAUSA:
        if (parado)                 this._arranque(null);
        else if (e === 'corriendo') this._pausar();
        else if (e === 'pausa')     this.sendResume();
        return;
      case ACCION.FIN:
        if (e === 'reposo') return;
        this.sendStop();
        this._onStop();
        return;
      case ACCION.CORRIENTE_OFF:    this._ponerCorriente(false); return;
      case ACCION.CORRIENTE_ON:     this._ponerCorriente(true);  return;
      case ACCION.CORRIENTE_ON_OFF: this._ponerCorriente(!this._corriente); return;
      case ACCION.AMARILLA:         this._banderaAmarilla(); return;
    }
  }
}

module.exports = ControlCarrera;
