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
//
// Formateador humano (es/en) de sucesos de carrera. Compartido por el panel
// en vivo (live.js) y la página de histórico (events.ejs) para no duplicar
// la redacción de cada tipo dos veces. La BD solo guarda hechos estructurados
// (type + payload) — el texto se construye siempre aquí, en cliente.
(function (global) {
  function fmtS(ms) { return (Number(ms) / 1000).toFixed(3).replace('.', ','); }
  function fmtSecShort(ms) { return Math.round(Number(ms) / 1000); }

  const ICON = {
    go: '🚦', pause: '⏸', resume: '▶', stop: '🏁', cancel: '✕',
    recovered: '🔌', ghost_lap: '👻', lap_reassigned: '🔁', retro_exit: '↩️',
    driver_checkin: '🪪', lap_assigned: '✅', flag_lap: '🏁',
    correction: '✏️', laps_discarded: '🗑️', laps_restored: '↩️', box_time: '⏱️',
  };
  const COLOR = {
    go: '#3fb950', pause: '#e6a817', resume: '#3fb950', stop: '#8b949e',
    cancel: '#e63946', recovered: '#a855f7', ghost_lap: '#8b949e',
    lap_reassigned: '#3fb950', retro_exit: '#e6a817', driver_checkin: '#a855f7',
    lap_assigned: '#58a6ff', flag_lap: '#58a6ff',
    correction: '#e6a817', laps_discarded: '#e63946', laps_restored: '#3fb950', box_time: '#58a6ff',
  };

  const MOTIVO = {
    box_stop:    () => I18N.t('client.js.motivo_box_stop'),
    manual_stop: () => I18N.t('client.js.motivo_manual_stop'),
    repeat:      () => I18N.t('client.js.motivo_repeat'),
    diagnostics: () => I18N.t('client.js.motivo_diagnostics'),
    link:        () => I18N.t('client.js.motivo_link'),
  };
  function motivo(r) { return (MOTIVO[r] && MOTIVO[r]()) || r || ''; }

  const MODE_TEXT = {
    pre_arm:            () => I18N.t('client.js.modo_pre_arm'),
    swap_running:       () => I18N.t('client.js.modo_swap_running'),
    swap_paused:        () => I18N.t('client.js.modo_swap_paused'),
    manual_correction:  () => I18N.t('client.js.modo_manual_correction'),
  };

  function who(d, es) {
    if (!d.lane) return '';
    return `${I18N.t('client.js.lane')} ${d.lane}` + (d.entityName ? ` (${d.entityName})` : '');
  }
  function circuitSuffix(d, es, mc) {
    return (mc && d.circuit != null) ? ` — ${I18N.t('client.js.circuit')} ${d.circuit + 1}` : '';
  }

  const TEXT = {
    go:     (d, es, mc) => 'GO' + circuitSuffix(d, es, mc),
    pause:  (d, es, mc) => (I18N.t('client.js.paused')) + circuitSuffix(d, es, mc),
    resume: (d, es, mc) => {
      const base = (I18N.t('client.js.resumed')) + circuitSuffix(d, es, mc);
      const pausedMs = (d.payload || {}).pausedMs;
      if (!pausedMs) return base;
      return base + (I18N.t('client.js.after_v_s_paused', { v: fmtSecShort(pausedMs) }));
    },
    stop:   (d, es) => (I18N.t('client.js.heat_finished')) + (d.mangaNumber ? ' ' + d.mangaNumber : ''),
    cancel: (d, es) => (I18N.t('client.js.heat_cancelled')) + (d.mangaNumber ? ' ' + d.mangaNumber : ''),
    recovered: (d, es) => {
      const outageMs = (d.payload || {}).outageMs || 0;
      return (I18N.t('client.js.heat_recovered_after_a')) + fmtSecShort(outageMs) + 's';
    },
    ghost_lap: (d, es) => {
      const p = d.payload || {};
      const w = who(d, es);
      return `${w}${w ? ' — ' : ''}${I18N.t('client.js.lap_ignored')}: ${fmtS(p.lapTimeMs)}s < ${I18N.t('client.js.min')} ${fmtS(p.ptMs)}s`;
    },
    lap_reassigned: (d, es) => {
      const p = d.payload || {};
      const base = I18N.t('client.js.ghost_lap_from_lane_v_reassigned_to_lane_v2', { v: p.fromLane, v2: p.toLane });
      return base + (d.entityName ? ` (${d.entityName})` : '') + ` — ${fmtS(p.lapTimeMs)}s`;
    },
    retro_exit: (d, es) => {
      const p = d.payload || {};
      const kind = p.isPitStop ? 'pit-stop' : (I18N.t('client.js.off_track'));
      return `${who(d, es)} — ${I18N.t('client.js.1st_lap_reclassified_as')} ${kind} (${fmtS(p.lapTimeMs)}s)`;
    },
    driver_checkin: (d, es) => {
      const p = d.payload || {};
      const modeTxt = (MODE_TEXT[p.mode] && MODE_TEXT[p.mode]()) || p.mode || '';
      return `${I18N.t('client.js.lane')} ${d.lane} — ${d.entityName || ''} (${modeTxt})`;
    },
    lap_assigned: (d, es) => {
      return `${who(d, es)} — ${I18N.t('client.js.lap')} ${d.lapNumber || ''}: ${fmtS(d.lapTimeMs)}s`;
    },
    flag_lap: (d, es) => {
      const p = d.payload || {};
      const n = p.count || 1;
      // `real` = el cruce llegó dentro de la ventana tras el final y va con su
      // tiempo cronometrado; sin él, la vuelta se repuso por contador con la media.
      const real = !!p.real;
      const vars = { v: who(d, es), n: n };
      const base = real
        ? (n > 1 ? I18N.t('client.js.bandera_cronometrada_n', vars) : I18N.t('client.js.bandera_cronometrada_1', vars))
        : (n > 1 ? I18N.t('client.js.bandera_repuesta_n', vars)     : I18N.t('client.js.bandera_repuesta_1', vars));
      return base + ` (${fmtS(p.lapTimeMs)}s${real ? '' : (I18N.t('client.js.avg'))})`;
    },
  };

  TEXT.correction = (d) => {
    const p = d.payload || {};
    const vars = { v: who(d), n: p.lapNumber, s: p.lapTimeMs != null ? fmtS(p.lapTimeMs) : '' };
    switch (p.action) {
      case 'delete':   return I18N.t('client.js.corr_delete', vars);
      case 'edit':     return I18N.t('client.js.corr_edit', { v: vars.v, n: p.lapNumber, a: fmtS(p.beforeMs), b: fmtS(p.afterMs) });
      case 'add':      return I18N.t('client.js.corr_add', { v: vars.v, n: p.count || 1, s: fmtS(p.lapTimeMs) });
      case 'ghost':    return I18N.t('client.js.corr_ghost', vars);
      case 'restore':  return I18N.t('client.js.corr_restore', vars);
      case 'transfer': return I18N.t('client.js.corr_transfer', { n: p.lapNumber, from: p.fromLane, to: p.toLane, s: vars.s });
      default:         return p.action || 'correction';
    }
  };
  TEXT.box_time = (d) => {
    const p = d.payload || {};
    const mmss = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    const vars = { box: p.boxMs != null ? mmss(p.boxMs) : '—', quedan: mmss(p.remainingMs) };
    return p.match ? I18N.t('client.js.box_time_ok', vars) : I18N.t('client.js.box_time_mismatch', vars);
  };
  TEXT.laps_discarded = (d) => {
    const p = d.payload || {};
    return I18N.t('client.js.laps_discarded', { n: p.count, motivo: motivo(p.reason) }) + (d.mangaNumber ? ` — M${d.mangaNumber}` : '');
  };
  TEXT.laps_restored = (d) => {
    const p = d.payload || {};
    return I18N.t('client.js.laps_restored', { n: p.count }) + (d.mangaNumber ? ` — M${d.mangaNumber}` : '');
  };

  // `evt`: { type, circuit, lane, entityName, mangaNumber, payload, ... }
  // `opts`: { lang: 'es'|'en', multiCircuit: bool }
  function formatRaceEvent(evt, opts) {
    opts = opts || {};
    const es = opts.lang !== 'en';
    const mc = !!opts.multiCircuit;
    const fn = TEXT[evt.type];
    return {
      icon:  ICON[evt.type] || '•',
      color: COLOR[evt.type] || '#8b949e',
      text:  fn ? fn(evt, es, mc) : evt.type,
    };
  }

  global.formatRaceEvent = formatRaceEvent;
})(window);
