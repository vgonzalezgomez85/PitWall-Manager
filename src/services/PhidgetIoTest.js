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
// Prueba de entradas y salidas de las placas Phidget (Diagnóstico), para montar la
// pista: ver cada entrada en vivo y encender/apagar cada salida. Si la fuente ya
// tiene la placa abierta se usa esa; si no, se abre aquí mientras la página pregunta
// y se suelta al dejar de preguntar (una placa solo la puede abrir un programa).
const PhidgetConnection = require('./PhidgetConnection');

const INACTIVA_MS = 20000;

const _temporales = new Map();   // serie → { conn, ultima }
let _limpieza = null;

function _cerrarInactivas(ahora = Date.now()) {
  for (const [serie, t] of _temporales) {
    if (ahora - t.ultima > INACTIVA_MS) { t.conn.close().catch(() => {}); _temporales.delete(serie); }
  }
  if (!_temporales.size && _limpieza) { clearInterval(_limpieza); _limpieza = null; }
}

function _temporal(serie) {
  let t = _temporales.get(serie);
  if (!t) {
    const conn = new PhidgetConnection(-1, 0, () => {});
    conn.connect({ serial: serie, lanes: 0 }).catch(() => {});
    t = { conn };
    _temporales.set(serie, t);
    if (!_limpieza) { _limpieza = setInterval(() => _cerrarInactivas(), 5000); _limpieza.unref?.(); }
  }
  t.ultima = Date.now();
  return t.conn;
}

function _conexion(serie) {
  const propia = PhidgetConnection.porSerie(serie);
  if (propia && !_temporales.has(serie)) return propia;
  return _temporal(serie);
}

module.exports = {
  // { available, error, placas: [{ serial, modelo, version, soportada, enUso, conectada, error, entradas, sensores, salidas, salidasEco }] }
  estado() {
    const lista = PhidgetConnection.listDevices();
    const placas = [];
    for (const d of lista.devices) {
      const base = { serial: d.serial, modelo: d.modelo, version: d.version, soportada: d.soportada,
                     analogicas: d.analogicas, nEntradas: d.entradas, nSalidas: d.salidas };
      if (!d.serial || !d.soportada) { placas.push({ ...base, conectada: false }); continue; }
      const conn = _conexion(d.serial);
      const e = conn.estadoIO();
      placas.push({ ...base, enUso: !_temporales.has(d.serial), conectada: e.conectada, error: e.error,
                    entradas: e.entradas, sensores: e.sensores, salidas: e.salidas, salidasEco: e.salidasEco });
    }
    return { available: lista.available, error: lista.error, placas };
  },

  salida(serie, n, on) {
    const conn = PhidgetConnection.porSerie(serie) || _temporales.get(serie)?.conn;
    return !!conn && conn.probarSalida(n, on);
  },

  // Antes de que la fuente abra sus placas (guardar Ajustes): las de la prueba se sueltan.
  async soltarTodas() {
    for (const t of _temporales.values()) await t.conn.close().catch(() => {});
    _temporales.clear();
    _cerrarInactivas();
  },
};
