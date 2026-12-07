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
// Ajustes → Phidget: lista de placas y qué hace cada entrada y salida. Todo se
// guarda como JSON en el campo oculto `phidget_config` (lo lee SettingsController).
window.PhidgetSettings = (function () {
  const caja     = () => document.getElementById('phidgetPlacas');
  const oculto   = () => document.getElementById('phidgetConfig');
  const detEl    = () => document.getElementById('phidgetDetectadas');
  const repEl    = () => document.getElementById('phidgetRepetidas');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const BOTONES = [
    ['arrancar',       I18N.t('client.phidget.b_arrancar')],
    ['reanudar',       I18N.t('client.phidget.b_reanudar')],
    ['pausa',          I18N.t('client.phidget.b_pausa')],
    ['arrancarPausa',  I18N.t('client.phidget.b_arrancar_pausa')],
    ['corrienteOff',   I18N.t('client.phidget.b_corriente_off')],
    ['corrienteOn',    I18N.t('client.phidget.b_corriente_on')],
    ['corrienteOnOff', I18N.t('client.phidget.b_corriente_on_off')],
    ['fin',            I18N.t('client.phidget.b_fin')],
    ['amarilla',       I18N.t('client.phidget.b_amarilla')],
  ];
  const LUCES = [
    ['5', I18N.t('client.phidget.luz', { n: 5 })], ['4', I18N.t('client.phidget.luz', { n: 4 })],
    ['3', I18N.t('client.phidget.luz', { n: 3 })], ['2', I18N.t('client.phidget.luz', { n: 2 })],
    ['1', I18N.t('client.phidget.luz', { n: 1 })],
    ['GO', I18N.t('client.phidget.luz_go')], ['STOP', I18N.t('client.phidget.luz_stop')],
    ['AMARILLA', I18N.t('client.phidget.luz_amarilla')],
  ];
  const GENERICA = { analogicas: 8, entradas: 16, salidas: 16 };

  let placas = [];
  let detectadas = [];

  try { placas = JSON.parse(oculto()?.value || '[]'); } catch { placas = []; }
  if (!Array.isArray(placas)) placas = [];
  placas.forEach(normalizar);

  function normalizar(p) {
    p.entradas = p.entradas || {};
    for (const k of ['vuelta', 'botones', 'flanco', 'umbral']) p.entradas[k] = p.entradas[k] || {};
    p.salidas = p.salidas || {};
    p.salidas.corriente = p.salidas.corriente || {};
    p.salidas.semaforo  = p.salidas.semaforo || {};
    p.invertir = p.invertir || {};
    p.lanes = parseInt(p.lanes, 10) || 0;
    return p;
  }

  const modeloDe = p => detectadas.find(d => d.serial && String(d.serial) === String(p.serial)) || null;
  const capacidad = p => modeloDe(p) || GENERICA;

  function opcionesEntrada(p, actual) {
    const c = capacidad(p);
    let h = '<option value="">—</option>';
    for (let i = 0; i < c.entradas; i++)   h += opt('DI' + i, actual);
    for (let i = 0; i < c.analogicas; i++) h += opt('AI' + i, actual, 'AI' + i + ' (' + I18N.t('client.phidget.analogica') + ')');
    if (actual && !h.includes('value="' + esc(actual) + '"')) h += opt(actual, actual);
    return h;
  }

  // Salidas propias y las de las demás placas de la lista (DOn@serie).
  function opcionesSalida(p, actual) {
    let h = '<option value="">—</option>';
    for (let i = 0; i < capacidad(p).salidas; i++) h += opt('DO' + i, actual);
    placas.forEach(o => {
      if (o === p || !o.serial) return;
      for (let i = 0; i < capacidad(o).salidas; i++) h += opt('DO' + i + '@' + o.serial, actual);
    });
    if (actual && !h.includes('value="' + esc(actual) + '"')) h += opt(actual, actual);
    return h;
  }

  function opt(v, actual, txt) {
    return '<option value="' + esc(v) + '"' + (String(actual || '').toUpperCase() === v.toUpperCase() ? ' selected' : '') + '>' + esc(txt || v) + '</option>';
  }

  function sel(attrs, opciones) {
    return '<div class="vt-selw"><select ' + attrs + '>' + opciones + '</select></div>';
  }

  function pintar() {
    const el = caja();
    if (!el) return;
    el.innerHTML = placas.map((p, i) => {
      const m = modeloDe(p);
      let opSerie = '<option value="">' + esc(I18N.t('client.phidget.serie_cualquiera')) + '</option>';
      detectadas.forEach(d => { if (d.serial) opSerie += opt(String(d.serial), p.serial, d.modelo + ' · SN ' + d.serial + (d.soportada ? '' : ' (' + I18N.t('client.phidget.no_soportada') + ')')); });
      if (p.serial && !detectadas.some(d => String(d.serial) === String(p.serial))) {
        opSerie += opt(String(p.serial), p.serial, 'SN ' + p.serial + ' (' + I18N.t('client.phidget.no_detectada') + ')');
      }

      let h = '<div class="vt-card" data-placa="' + i + '" style="padding:14px 16px;margin-top:14px">'
        + '<div style="display:flex;gap:10px;align-items:center;justify-content:space-between">'
        + '<strong>' + esc(I18N.t('client.phidget.placa', { n: i + 1 })) + (m ? ' — ' + esc(m.modelo) : '') + '</strong>'
        + '<button type="button" class="vt-btn vt-btn--ghost vt-btn--sm" data-quitar>' + esc(I18N.t('client.phidget.quitar')) + '</button></div>'
        + '<div class="vt-fields vt-fields--3" style="margin-top:10px">'
        + '<div class="vt-field"><label>' + esc(I18N.t('client.phidget.serie')) + '</label>' + sel('data-k="serial"', opSerie) + '</div>'
        + '<div class="vt-field"><label>' + esc(I18N.t('client.phidget.carriles')) + '</label>'
        + '<input class="vt-inp is-mono" type="number" min="0" max="16" data-k="lanes" value="' + p.lanes + '"></div>'
        + '</div>';

      if (p.lanes > 0) {
        h += '<h4 style="margin:14px 0 6px">' + esc(I18N.t('client.phidget.vuelta')) + '</h4><div class="vt-fields vt-fields--3">';
        for (let l = 1; l <= p.lanes; l++) {
          const io = p.entradas.vuelta[l] || '';
          const clave = io.toUpperCase();
          const bajada = p.entradas.flanco[clave] === 'bajada';
          h += '<div class="vt-field"><label>' + esc(I18N.t('client.phidget.carril', { n: l })) + '</label>'
            + sel('data-vuelta="' + l + '"', opcionesEntrada(p, io))
            + sel('data-flanco="' + l + '"' + (io ? '' : ' disabled'),
                  '<option value="subida"' + (bajada ? '' : ' selected') + '>' + esc(I18N.t('client.phidget.subida')) + '</option>'
                + '<option value="bajada"' + (bajada ? ' selected' : '') + '>' + esc(I18N.t('client.phidget.bajada')) + '</option>')
            + (clave.startsWith('AI')
                ? '<input class="vt-inp is-mono" type="number" min="1" max="1000" data-umbral="' + l + '" placeholder="500" title="' + esc(I18N.t('client.phidget.umbral')) + '" value="' + esc(p.entradas.umbral[clave] || '') + '">'
                : '')
            + '</div>';
        }
        h += '</div>';
      }

      const c = capacidad(p);
      if (c.entradas || c.analogicas) {
        h += '<h4 style="margin:14px 0 6px">' + esc(I18N.t('client.phidget.botones')) + '</h4><div class="vt-fields vt-fields--3">';
        for (const [b, txt] of BOTONES) {
          h += '<div class="vt-field"><label>' + esc(txt) + '</label>' + sel('data-boton="' + b + '"', opcionesEntrada(p, p.entradas.botones[b])) + '</div>';
        }
        h += '</div>';
      }

      h += '<h4 style="margin:14px 0 6px">' + esc(I18N.t('client.phidget.salidas')) + '</h4><div class="vt-fields vt-fields--3">'
        + '<div class="vt-field"><label>' + esc(I18N.t('client.phidget.corriente')) + '</label>' + sel('data-corriente="todos"', opcionesSalida(p, p.salidas.corriente.todos)) + '</div>';
      for (const [luz, txt] of LUCES) {
        h += '<div class="vt-field"><label>' + esc(txt) + '</label>' + sel('data-luz="' + luz + '"', opcionesSalida(p, p.salidas.semaforo[luz])) + '</div>';
      }
      h += '</div>'
        + '<label class="vt-chk" style="margin-top:10px"><input type="checkbox" data-invertir="corriente"' + (p.invertir.corriente ? ' checked' : '') + '> ' + esc(I18N.t('client.phidget.invertir_corriente')) + '</label> '
        + '<label class="vt-chk"><input type="checkbox" data-invertir="luces"' + (p.invertir.luces ? ' checked' : '') + '> ' + esc(I18N.t('client.phidget.invertir_luces')) + '</label>'
        + '</div>';
      return h;
    }).join('');
    guardar();
  }

  // IO usada dos veces (en la misma placa, o una salida @serie de otra).
  function repetidas() {
    const usos = new Map();
    const apuntar = (p, i, io) => {
      if (!io) return;
      const [n, serie] = String(io).toUpperCase().split('@');
      const clave = n + '@' + (serie || p.serial || '#' + (i + 1));
      usos.set(clave, (usos.get(clave) || 0) + 1);
    };
    placas.forEach((p, i) => {
      Object.entries(p.entradas.vuelta).forEach(([l, io]) => { if (parseInt(l, 10) <= p.lanes) apuntar(p, i, io); });
      Object.values(p.entradas.botones).forEach(io => apuntar(p, i, io));
      Object.values(p.salidas.corriente).forEach(io => apuntar(p, i, io));
      Object.values(p.salidas.semaforo).forEach(io => apuntar(p, i, io));
    });
    return [...usos].filter(([, n]) => n > 1).map(([k]) => k);
  }

  function guardar() {
    // Fuera las asignaciones vacías y los carriles que ya no existen.
    const limpio = placas.map(p => {
      const quitarVacios = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v));
      const vuelta = Object.fromEntries(Object.entries(p.entradas.vuelta).filter(([l, v]) => v && parseInt(l, 10) <= p.lanes));
      const usadas = new Set(Object.values(vuelta).map(v => String(v).toUpperCase()));
      return {
        serial: p.serial || null, lanes: p.lanes,
        entradas: {
          vuelta, botones: quitarVacios(p.entradas.botones),
          flanco: Object.fromEntries(Object.entries(p.entradas.flanco).filter(([k, v]) => usadas.has(k) && v === 'bajada')),
          umbral: Object.fromEntries(Object.entries(p.entradas.umbral).filter(([k, v]) => usadas.has(k) && v)),
        },
        salidas: { corriente: quitarVacios(p.salidas.corriente), semaforo: quitarVacios(p.salidas.semaforo) },
        invertir: { corriente: !!p.invertir.corriente, luces: !!p.invertir.luces },
      };
    });
    if (oculto()) oculto().value = JSON.stringify(limpio);
    const rep = repetidas();
    const r = repEl();
    if (r) {
      r.style.display = rep.length ? '' : 'none';
      r.textContent = rep.length ? I18N.t('client.phidget.repetidas', { lista: rep.join(', ') }) : '';
    }
  }

  function onCambio(e) {
    const t = e.target;
    const card = t.closest('[data-placa]');
    if (!card) return;
    const p = placas[parseInt(card.dataset.placa, 10)];
    const d = t.dataset;
    if (d.k === 'serial') { p.serial = t.value || null; return pintar(); }
    if (d.k === 'lanes')  { p.lanes = Math.max(0, Math.min(16, parseInt(t.value, 10) || 0)); return pintar(); }
    if (d.vuelta) {
      p.entradas.vuelta[d.vuelta] = t.value;
      return pintar();   // cambia si se ve el umbral y si se puede elegir el flanco
    }
    if (d.flanco) {
      const io = (p.entradas.vuelta[d.flanco] || '').toUpperCase();
      if (io) p.entradas.flanco[io] = t.value;
    }
    if (d.umbral) {
      const io = (p.entradas.vuelta[d.umbral] || '').toUpperCase();
      if (io) p.entradas.umbral[io] = parseInt(t.value, 10) || '';
    }
    if (d.boton)     p.entradas.botones[d.boton] = t.value;
    if (d.corriente) p.salidas.corriente[d.corriente] = t.value;
    if (d.luz)       p.salidas.semaforo[d.luz] = t.value;
    if (d.invertir)  p.invertir[d.invertir] = t.checked;
    guardar();
  }

  async function detectar() {
    const el = detEl();
    try {
      const r = await (await fetch('/api/settings/phidget-devices', { cache: 'no-store' })).json();
      detectadas = r.devices || [];
      if (el) {
        if (!r.available)           el.textContent = '⚠ ' + I18N.t('client.phidget.sin_modulo');
        else if (detectadas.length) el.textContent = '✓ ' + I18N.t('client.phidget.detectadas', { lista: detectadas.map(d => d.modelo + ' SN ' + (d.serial || '?')).join(' · ') });
        else                        el.textContent = '— ' + I18N.t('client.phidget.ninguna_detectada');
      }
    } catch { if (el) el.textContent = '—'; }
    if (!placas.length && detectadas.length) {
      placas.push(normalizar({ serial: detectadas[0].serial, lanes: Math.min(4, detectadas[0].entradas || 4) }));
    }
    pintar();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const el = caja();
    if (!el) return;
    el.addEventListener('change', onCambio);
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-quitar]');
      if (!b) return;
      placas.splice(parseInt(b.closest('[data-placa]').dataset.placa, 10), 1);
      pintar();
    });
    document.getElementById('phidgetAnadir')?.addEventListener('click', () => {
      const libre = detectadas.find(d => d.serial && !placas.some(p => String(p.serial) === String(d.serial)));
      placas.push(normalizar({ serial: libre ? libre.serial : null, lanes: 0 }));
      pintar();
    });
    document.getElementById('phidgetBuscar')?.addEventListener('click', detectar);
    pintar();
  });

  return { detectar };
})();
