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
// Protocolo «Arduino» de PC Lap Counter (v1.06, PCLC 5.43), PURO.
//
// Texto por un puerto COM, 9600 8N1 por defecto. Cada mensaje va entre corchetes:
// «[SF02]». nn = carril/coche (2 cifras), ln = luz.
//
// Entra (aparato → PC):
//   [SFnn]                     cruce de meta; el tiempo lo pone el PC
//   [SFnn$65287]               cruce con el tiempo de vuelta medido por el aparato (ms)
//   [SFnn?13:20:15.123]        cruce con la hora del aparato (la vuelta es la resta)
//   [PInn] / [POnn]            entra / sale del pit
//   [BT01]..[BT09]             botones: arrancar, reanudar, pausa, arrancar/pausa/reanudar,
//                              corriente off, on, fin de carrera, corriente on/off, bandera amarilla
//   [SGnn]                     stop & go a un carril
//   [RFtag] / [TRid…]          RFID / transpondedor (mismos sufijos $ y ? que SF)
// Sale (PC → aparato):
//   [SLln1]/[SLln0]            luces: 01-05 semáforo, 06 GO, 07 STOP, 08 amarilla
//   [PWnn1]/[PWnn0]            corriente por carril; 00 = todos
//   [RCst…]                    reloj de carrera (no lo mandamos)
//
// Ver https://www.pclapcounter.be/files/PcLapCounter_arduino_protocol.pdf

const BAUD_POR_DEFECTO = 9600;
const MENSAJE_MAX = 64;   // ninguno real pasa de ~30 caracteres: más es basura sin «]»

const BOTON = Object.freeze({
  ARRANCAR:          1,
  REANUDAR:          2,
  PAUSA:             3,
  ARRANCAR_PAUSA:    4,
  CORRIENTE_OFF:     5,
  CORRIENTE_ON:      6,
  FIN:               7,
  CORRIENTE_ON_OFF:  8,
  AMARILLA:          9,
});
const NOMBRE_BOTON = Object.freeze({
  1: 'arrancar', 2: 'reanudar', 3: 'pausa', 4: 'arrancar/pausa/reanudar',
  5: 'corriente off', 6: 'corriente on', 7: 'fin', 8: 'corriente on/off', 9: 'bandera amarilla',
});

const LUZ = Object.freeze({ GO: 6, STOP: 7, AMARILLA: 8 });

/**
 * Separa los mensajes completos de un texto que llega troceado.
 * Lo de fuera de los corchetes (saltos de línea de un Serial.println, ruido) se
 * descarta; un «[» sin cerrar se guarda para la siguiente lectura. Un «[» nuevo
 * antes del «]» abandona el anterior (mensaje roto).
 * @returns {{ mensajes: string[], resto: string }}  mensajes sin los corchetes
 */
function extraerMensajes(texto) {
  const mensajes = [];
  let i = 0;
  for (;;) {
    const ini = texto.indexOf('[', i);
    if (ini < 0) return { mensajes, resto: '' };
    const fin  = texto.indexOf(']', ini + 1);
    const otro = texto.indexOf('[', ini + 1);
    if (fin < 0) {
      const pendiente = texto.slice(otro >= 0 ? texto.lastIndexOf('[') : ini);
      return { mensajes, resto: pendiente.length > MENSAJE_MAX ? '' : pendiente };
    }
    if (otro >= 0 && otro < fin) { i = otro; continue; }
    const cuerpo = texto.slice(ini + 1, fin).trim();
    if (cuerpo && cuerpo.length <= MENSAJE_MAX) mensajes.push(cuerpo);
    i = fin + 1;
  }
}

// «HH:MM:SS.mmm» → ms del día. Admite 1-3 cifras de fracción.
function horaAms(h) {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(h);
  if (!m) return null;
  const frac = (m[4] || '0').padEnd(3, '0');
  return ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + +frac;
}

// Vuelta entre dos horas del aparato; pasa la medianoche.
function deltaHora(antes, ahora) {
  const d = ahora - antes;
  return d >= 0 ? d : d + 86400000;
}

// Sufijo de un cruce: «$ms» (vuelta) o «?HH:MM:SS.mmm» (hora del aparato).
function sufijoTiempo(s) {
  if (!s) return { lapTimeMs: null, clockMs: null };
  if (s[0] === '$') {
    const ms = /^\$(\d{1,9})$/.exec(s);
    return ms ? { lapTimeMs: +ms[1], clockMs: null } : null;
  }
  if (s[0] === '?') {
    const c = horaAms(s.slice(1));
    return c != null ? { lapTimeMs: null, clockMs: c } : null;
  }
  return null;
}

/**
 * Interpreta un mensaje (sin corchetes). null = no se entiende.
 *   { tipo:'cruce', lane, lapTimeMs|null, clockMs|null }
 *   { tipo:'pit', lane, entra }
 *   { tipo:'boton', codigo, nombre }
 *   { tipo:'stopgo', lane }
 *   { tipo:'rfid', tag }
 *   { tipo:'transponder', id, lapTimeMs|null, clockMs|null }
 */
function decodificar(msg) {
  const s = String(msg || '').trim();
  const cod = s.slice(0, 2).toUpperCase();
  const resto = s.slice(2);

  if (cod === 'SF') {
    const m = /^(\d{1,3})([$?].*)?$/.exec(resto);
    if (!m) return null;
    const t = sufijoTiempo(m[2]);
    if (!t) return null;
    return { tipo: 'cruce', lane: +m[1], ...t };
  }
  if (cod === 'PI' || cod === 'PO') {
    const m = /^(\d{1,3})$/.exec(resto);
    return m ? { tipo: 'pit', lane: +m[1], entra: cod === 'PI' } : null;
  }
  if (cod === 'BT') {
    const m = /^(\d{1,2})$/.exec(resto);
    if (!m || !NOMBRE_BOTON[+m[1]]) return null;
    return { tipo: 'boton', codigo: +m[1], nombre: NOMBRE_BOTON[+m[1]] };
  }
  if (cod === 'SG') {
    const m = /^(\d{1,3})$/.exec(resto);
    return m ? { tipo: 'stopgo', lane: +m[1] } : null;
  }
  if (cod === 'RF') return resto ? { tipo: 'rfid', tag: resto } : null;
  if (cod === 'TR') {
    const m = /^([^$?]+)([$?].*)?$/.exec(resto);
    if (!m) return null;
    const t = sufijoTiempo(m[2]);
    return t ? { tipo: 'transponder', id: m[1], ...t } : null;
  }
  return null;
}

const dos = n => String(Math.max(0, Math.min(99, n | 0))).padStart(2, '0');

// [SLln1] / [SLln0]
function luz(n, encendida) { return `[SL${dos(n)}${encendida ? 1 : 0}]`; }
// [PWnn1] / [PWnn0]; carril 0 = todos
function corriente(carril, encendida) { return `[PW${dos(carril)}${encendida ? 1 : 0}]`; }

module.exports = {
  BAUD_POR_DEFECTO, BOTON, LUZ,
  extraerMensajes, decodificar, horaAms, deltaHora, luz, corriente,
};
