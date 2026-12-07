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
// Placas InterfaceKit de Phidget21 (las HID antiguas que usa PC Lap Counter) leídas
// a pelo por USB HID, sin la librería de Phidgets. PURO: solo bytes ↔ estado.
//
// Reimplementado a partir de la especificación de docs/phidget/ (sacada de
// libphidget21 2.1.9, cphidgetinterfacekit.c; LGPL: no se copia código).
// Los reports no llevan byte de ID: buf[0] es el primer byte de datos.

const VID = 0x06C2;

const MODELOS = {
  0x45: { clave: '888',    nombre: 'InterfaceKit 8/8/8',         analogicas: 8, entradas: 8,  salidas: 8 },
  0x7D: { clave: '888lcd', nombre: 'InterfaceKit 8/8/8 LCD',     analogicas: 8, entradas: 8,  salidas: 8 },
  0x44: { clave: '01616',  nombre: 'InterfaceKit 0/16/16',       analogicas: 0, entradas: 16, salidas: 16 },
  0x40: { clave: '004',    nombre: 'InterfaceKit 0/0/4',         analogicas: 0, entradas: 0,  salidas: 4 },
  0x81: { clave: '008',    nombre: 'InterfaceKit 0/0/8',         analogicas: 0, entradas: 0,  salidas: 8 },
  0x36: { clave: '222',    nombre: 'InterfaceKit 2/2/2',         analogicas: 2, entradas: 2,  salidas: 2 },
  0x53: { clave: '088lcd', nombre: 'InterfaceKit 0/8/8 LCD',     analogicas: 0, entradas: 8,  salidas: 8 },
  0x51: { clave: '057lcd', nombre: 'InterfaceKit 0/5/7 LCD',     analogicas: 0, entradas: 5,  salidas: 7 },
};

// Formatos de report de entrada.
const FORMATO = {
  ANALOGICO_ANTIGUO: 'analogico-antiguo',   // 8/8/8 <900, LCD <200: dos paquetes alternos
  ANALOGICO_NUEVO:   'analogico-nuevo',     // 8/8/8 900-999, LCD 200-299, 2/2/2
  DIGITAL_16:        'digital-16',          // 0/16/16
  SOLO_SALIDAS:      'solo-salidas',        // 0/0/4, 0/0/8
  DIGITAL_LCD:       'digital-lcd',         // 0/8/8 LCD, 0/5/7 LCD
};

const SALIDA_LONGITUD = 8;    // no verificado con placa real
const TASA_MS         = 8;    // datos de los sensores cada 8 ms (lo más rápido del formato nuevo)

function modelo(pid) { return MODELOS[pid] || null; }

// bcdDevice → versión de la librería: el byte alto en BCD «a la Phidget» (×100) y
// el bajo en binario.
function versionDe(release) {
  const bcd = Number(release) || 0;
  return bcd < 0x100 ? bcd * 100 : (bcd >> 8) * 100 + (bcd & 0xff);
}

// null = versión que no sabemos leer (la librería tampoco).
function formatoDe(pid, version) {
  switch (pid) {
    case 0x45:
      if (version < 900)  return FORMATO.ANALOGICO_ANTIGUO;
      if (version < 1000) return FORMATO.ANALOGICO_NUEVO;
      return null;
    case 0x7D:
      if (version < 200) return FORMATO.ANALOGICO_ANTIGUO;
      if (version < 300) return FORMATO.ANALOGICO_NUEVO;
      return null;
    case 0x36: return FORMATO.ANALOGICO_NUEVO;
    case 0x44: return FORMATO.DIGITAL_16;
    case 0x40:
    case 0x81: return FORMATO.SOLO_SALIDAS;
    case 0x53:
    case 0x51: return FORMATO.DIGITAL_LCD;
    default:   return null;
  }
}

// ¿La placa devuelve el estado real de sus salidas?
function conEco(pid, version) {
  switch (pid) {
    case 0x45: return version >= 821 && version < 1000;
    case 0x7D: return version >= 120 && version < 300;
    case 0x36: return true;
    case 0x40: return version >= 704 && version < 800;
    case 0x81: return true;
    case 0x44: return version >= 601 && version < 700;
    default:   return false;
  }
}

// La librería reenvía las salidas cada 200 ms en estas versiones (por un fallo de
// firmware anterior a la 902).
function reenviaSalidas(pid, version) {
  return (pid === 0x45 && version >= 821 && version < 1000)
      || (pid === 0x7D && version >= 120 && version < 300);
}

// Solo las placas con analógicas mandan reports sin parar (cada 8-16 ms): un silencio
// largo en ellas es una placa perdida. Las digitales solo hablan al cambiar algo.
function emiteContinuo(pid) {
  const m = modelo(pid);
  return !!m && m.analogicas > 0;
}

const bits = (byte, n, invertido = false) => {
  const r = [];
  for (let i = 0; i < n; i++) r.push(invertido ? !(byte & (1 << i)) : !!(byte & (1 << i)));
  return r;
};

const valorSensor = raw => Math.round(raw / 4.095);

// `previo` = lo que devolvió la llamada anterior (las placas que no repiten todo en
// cada report heredan de ahí lo que falta). Devuelve
// { entradas:[bool], sensores:[0..1000|null], salidasEco:[bool]|null, contador, perdido, sobrecorriente }.
function decodificarEntrada(pid, version, buf, previo = null) {
  const m = modelo(pid);
  const formato = formatoDe(pid, version);
  if (!m || !formato) return null;
  const b = Buffer.from(buf);
  const eco = conEco(pid, version);
  const out = {
    entradas:   previo?.entradas ? [...previo.entradas] : new Array(m.entradas).fill(false),
    sensores:   previo?.sensores ? [...previo.sensores] : new Array(m.analogicas).fill(null),
    salidasEco: eco ? (previo?.salidasEco ? [...previo.salidasEco] : new Array(m.salidas).fill(false)) : null,
    contador:   null,
    perdido:    false,
    sobrecorriente: false,
  };

  switch (formato) {
    case FORMATO.ANALOGICO_ANTIGUO: {
      if (b.length < 8) return null;
      out.entradas = bits(b[1], m.entradas, true);
      const base = (b[0] & 0x01) ? 4 : 0;
      out.sensores[base]     = valorSensor(b[2] + ((b[3] & 0x0F) << 8));
      out.sensores[base + 1] = valorSensor(b[4] + ((b[3] & 0xF0) << 4));
      out.sensores[base + 2] = valorSensor(b[5] + ((b[6] & 0x0F) << 8));
      out.sensores[base + 3] = valorSensor(b[7] + ((b[6] & 0xF0) << 4));
      if (eco) for (let i = 0; i < 4; i++) out.salidasEco[base + i] = !!(b[0] & (0x10 << i));
      return out;
    }

    case FORMATO.ANALOGICO_NUEVO: {
      if (b.length < 3) return null;
      out.contador       = (b[0] >> 6) & 0x03;
      out.sobrecorriente = !!(b[0] & 0x20);
      out.perdido        = previo?.contador != null && ((previo.contador + 1) & 0x03) !== out.contador;
      out.entradas   = bits(b[1], m.entradas, true);
      out.salidasEco = bits(b[2], m.salidas);
      // Un byte de desbordes por cada bit de b[0] (0-3) activo; no nos hace falta su valor.
      let p = 3;
      for (let k = 0; k < 4; k++) if (b[0] & (1 << k)) p++;
      // Nº de muestras por canal: nibble alto el par, bajo el impar.
      const cuenta = [];
      let total = 0;
      for (let i = 0; i < m.analogicas; i++) {
        cuenta[i] = (i % 2) ? (b[p++] & 0x0F) : (b[p] >> 4);
        total += cuenta[i];
      }
      // Muestras de 12 bits entrelazadas por índice de muestra, alternando dos
      // empaquetados (byte + nibble alto del siguiente / byte + nibble bajo del anterior).
      let j = 0, giro = false;
      while (total > 0) {
        for (let i = 0; i < m.analogicas; i++) {
          if (cuenta[i] <= j) continue;
          if (p + (giro ? 0 : 1) >= b.length) return out;   // report corto: lo leído vale
          let raw;
          if (!giro) { raw = b[p] + ((b[p + 1] & 0xF0) << 4); p += 2; }
          else       { raw = b[p] + ((b[p - 1] & 0x0F) << 8); p += 1; }
          raw = Math.min(0xFFF, Math.round(raw * 1.001));   // la placa ya no compensa las resistencias
          out.sensores[i] = valorSensor(raw);
          giro = !giro;
          total--;
        }
        j++;
      }
      return out;
    }

    case FORMATO.DIGITAL_16: {
      if (b.length < 2) return null;
      out.entradas = [...bits(b[0], 8), ...bits(b[1], 8)];
      if (eco && b.length >= 4) {
        // La v601 manda las salidas 8-15 con el orden de bits al revés.
        const alto = version === 601 ? bits(b[3], 8).reverse() : bits(b[3], 8);
        out.salidasEco = [...bits(b[2], 8), ...alto];
      }
      return out;
    }

    case FORMATO.SOLO_SALIDAS:
      if (eco && b.length >= 1) out.salidasEco = bits(b[0], m.salidas);
      return out;

    case FORMATO.DIGITAL_LCD:
      if (b.length < 1) return null;
      out.entradas = bits(b[0], m.entradas);
      return out;
  }
  return null;
}

// Estado completo de las salidas (la placa no admite cambios sueltos). Sin el 0x00
// de report ID: lo añade quien escribe.
function paqueteSalida(pid, version, salidas, { ratiometrico = true, longitud = SALIDA_LONGITUD } = {}) {
  const m = modelo(pid);
  const formato = formatoDe(pid, version);
  if (!m || !formato) return null;
  const buf = Buffer.alloc(Math.max(longitud, 8));
  const byte = (desde, n) => {
    let v = 0;
    for (let i = 0; i < n; i++) if (salidas[desde + i]) v |= (1 << i);
    return v;
  };
  switch (formato) {
    case FORMATO.ANALOGICO_ANTIGUO:
      buf[0] = byte(0, 8);
      buf[3] = ratiometrico ? 1 : 0;
      break;
    case FORMATO.ANALOGICO_NUEVO: {
      buf[0] = byte(0, m.salidas);
      const tasa = TASA_MS - 1;   // 8 ms cabe en 3 bits restando 1
      let k = 0;
      for (; k < m.analogicas; k++) buf[(k >> 1) + 1] |= (k % 2) ? (tasa << 4) : tasa;
      buf[(k >> 1) + 1] = ratiometrico ? 1 : 0;
      break;
    }
    case FORMATO.DIGITAL_16:
      buf[0] = byte(0, 8);
      buf[1] = byte(8, 8);
      break;
    case FORMATO.SOLO_SALIDAS:
      buf[0] = byte(0, m.salidas);
      break;
    case FORMATO.DIGITAL_LCD:
      buf[0] = byte(0, m.salidas);
      buf[7] = 0x10;   // «esto son salidas» (el mismo report sirve al LCD)
      break;
  }
  return longitud < buf.length ? buf.subarray(0, longitud) : buf;
}

// «DI3», «AI0», «DO2», «DO2@654321» (salida de otra placa, por su nº de serie).
function parseIO(txt) {
  const m = /^\s*(DI|AI|DO)(\d{1,2})(?:@(\d+))?\s*$/i.exec(String(txt || ''));
  if (!m) return null;
  return { tipo: m[1].toUpperCase(), n: parseInt(m[2], 10), serie: m[3] ? String(m[3]) : null };
}

function nombreIO(io) {
  return io ? `${io.tipo}${io.n}${io.serie ? '@' + io.serie : ''}` : '';
}

module.exports = {
  VID, MODELOS, FORMATO, SALIDA_LONGITUD,
  modelo, versionDe, formatoDe, conEco, reenviaSalidas, emiteContinuo,
  decodificarEntrada, paqueteSalida, parseIO, nombreIO,
};
