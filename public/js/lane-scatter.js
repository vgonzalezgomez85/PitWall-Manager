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
// Dispersión de los tiempos de vuelta por carril: una columna de puntos por
// carril (desplazados en horizontal para que no se tapen) y una raya con la
// mediana de sus vueltas limpias. Lo usan Resultados y las estadísticas en
// vivo; los datos salen de src/lib/laneScatter.js.
(function () {
  'use strict';
  var FALLBACK = '#8b949e';
  var MS = 0, ENT = 1, MANGA = 2, LAP = 3, KIND = 4;

  function fmt(ms) {
    if (ms == null) return '—';
    var s = ms / 1000;
    if (s < 60) return s.toFixed(3);
    var m = Math.floor(s / 60);
    return m + ':' + (s - m * 60).toFixed(3).padStart(6, '0');
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  // Desplazamiento fijo por punto (no aleatorio): la nube no «baila» al refrescar.
  function jitter(i) { return (((i * 2654435761) >>> 0) % 1000) / 1000 - 0.5; }
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function mount(opts) {
    var canvas = opts.canvas, entitySel = opts.entitySel, outliersChk = opts.outliersChk;
    var info = opts.info, summary = opts.summary, laneColors = opts.laneColors || [];
    var c = null, payload = null, visible = false;

    function laneColor(lane) { return laneColors[lane - 1] || FALLBACK; }

    function fillEntities() {
      if (!entitySel || !payload) return;
      var prev = entitySel.value;
      var ents = payload.entities.map(function (e, i) { return { i: i, name: e.name, key: e.key }; })
        .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
      entitySel.innerHTML = '<option value="">' + esc(I18N.t('client.scatter.todos')) + '</option>' +
        ents.map(function (e) { return '<option value="' + esc(e.key) + '">' + esc(e.name) + '</option>'; }).join('');
      if (prev && ents.some(function (e) { return e.key === prev; })) entitySel.value = prev;
    }

    function selectedIdx() {
      if (!entitySel || !entitySel.value || !payload) return -1;
      for (var i = 0; i < payload.entities.length; i++) if (payload.entities[i].key === entitySel.value) return i;
      return -1;
    }

    function renderSummary(sel) {
      if (!summary || !payload) return;
      summary.innerHTML = payload.lanes.map(function (ln) {
        var med = ln.medianMs, n = ln.cleanCount;
        if (sel >= 0) {
          var mine = ln.laps.filter(function (p) { return p[ENT] === sel && p[KIND] === 0; })
            .map(function (p) { return p[MS]; }).sort(function (a, b) { return a - b; });
          med = quantile(mine, 0.5); n = mine.length;
        }
        return '<span class="lsc-chip"><span class="lsc-chip__dot" style="background:' + esc(laneColor(ln.lane)) + '"></span>' +
          esc(I18N.t('client.scatter.carril', { n: ln.lane })) + ' · ' +
          '<span data-help="' + esc(I18N.t('client.help.mediana')) + '">' + esc(I18N.t('client.scatter.mediana')) + '</span> <b>' + fmt(med) + '</b> · ' + esc(I18N.t('client.scatter.n_vueltas', { n: n })) + '</span>';
      }).join('');
    }

    function build() {
      if (!payload || typeof Chart === 'undefined' || !canvas) return;
      var sel = selectedIdx();
      var withOut = !!(outliersChk && outliersChk.checked);
      var laneDs = [], rest = [], medians = [], ys = [], selMax = 0;

      payload.lanes.forEach(function (ln) {
        var pts = [];
        ln.laps.forEach(function (p, i) {
          if (!withOut && p[KIND] !== 0) return;
          var pt = { x: ln.lane + jitter(i + ln.lane * 7919) * 0.7, y: p[MS] / 1000, p: p };
          if (sel >= 0 && p[ENT] !== sel) { rest.push(pt); return; }
          pts.push(pt);
          if (sel >= 0 && p[KIND] === 0 && p[MS] > selMax) selMax = p[MS];
        });
        var col = laneColor(ln.lane);
        laneDs.push({
          type: 'scatter', label: I18N.t('client.scatter.carril', { n: ln.lane }), data: pts,
          backgroundColor: col + (sel >= 0 ? 'ee' : '99'), borderColor: col,
          borderWidth: 0, pointRadius: sel >= 0 ? 3 : 2, pointHoverRadius: 5,
          pointStyle: pts.map(function (pt) { return pt.p[KIND] === 2 ? 'rectRot' : (pt.p[KIND] === 1 ? 'triangle' : 'circle'); }),
        });
        var m = ln.medianMs;
        if (sel >= 0) {
          var mine = pts.filter(function (pt) { return pt.p[KIND] === 0; }).map(function (pt) { return pt.p[MS]; }).sort(function (a, b) { return a - b; });
          m = quantile(mine, 0.5);
        }
        if (m != null) medians.push({ x: ln.lane, y: m / 1000, lane: ln.lane });
      });

      // Eje Y: lo que importa es la nube de vueltas limpias; una salida de 40 s
      // aplastaría todo contra el suelo. Con salidas, tope en 3× la mediana.
      // Con un equipo elegido, el eje sigue abarcando al resto y además todas sus
      // vueltas limpias (las de uno lento pueden quedar por encima del tope general).
      payload.lanes.forEach(function (ln) { ln.laps.forEach(function (p) { if (p[KIND] === 0) ys.push(p[MS]); }); });
      ys.sort(function (a, b) { return a - b; });
      var lo = quantile(ys, 0), hi = Math.max(quantile(ys, 0.995) || 0, selMax) || null, med = quantile(ys, 0.5);
      var yMin = lo != null ? Math.floor(lo * 0.985 / 100) / 10 : undefined;
      var yMax = hi != null ? Math.ceil(hi * 1.02 / 100) / 10 : undefined;
      if (withOut && med != null) yMax = Math.ceil(med * 3 / 1000);

      var datasets = [];
      if (rest.length) datasets.push({
        type: 'scatter', label: I18N.t('client.scatter.resto'), data: rest,
        backgroundColor: 'rgba(139,148,158,.18)', borderWidth: 0, pointRadius: 1.5, pointHoverRadius: 3,
      });
      datasets = datasets.concat(laneDs);
      datasets.push({
        type: 'scatter', label: I18N.t('client.scatter.mediana'), data: medians,
        pointStyle: 'line', pointRadius: 24, pointHoverRadius: 26, borderWidth: 3,
        borderColor: '#ffffff', backgroundColor: '#ffffff',
      });

      var lanes = payload.lanes.map(function (ln) { return ln.lane; });
      var short = lanes.length > 10;
      var minLane = lanes.length ? Math.min.apply(null, lanes) : 1;
      var maxLane = lanes.length ? Math.max.apply(null, lanes) : 1;

      if (c) c.destroy();
      c = new Chart(canvas, {
        type: 'scatter',
        data: { datasets: datasets },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                title: function (items) {
                  var r = items[0].raw;
                  if (r.lane != null) return I18N.t('client.scatter.carril', { n: r.lane });
                  return I18N.t('client.scatter.carril', { n: Math.round(r.x) });
                },
                label: function (ctx) {
                  var r = ctx.raw;
                  if (r.lane != null) return I18N.t('client.scatter.mediana') + ': ' + fmt(r.y * 1000);
                  var p = r.p, e = payload.entities[p[ENT]];
                  var kind = p[KIND] === 2 ? ' · ' + I18N.t('client.scatter.pit') : (p[KIND] === 1 ? ' · ' + I18N.t('client.scatter.salida') : '');
                  return (e ? e.name : '') + ' · ' + fmt(p[MS]) + ' · ' + (payload.mangaLabels[p[MANGA]] || '') +
                    ' · ' + I18N.t('client.scatter.vuelta', { n: p[LAP] }) + kind;
                }
              }
            }
          },
          scales: {
            x: {
              type: 'linear', min: minLane - 0.6, max: maxLane + 0.6,
              // Una marca por carril con datos: el min/max fraccionario del eje
              // dejaba sin etiqueta al primero y al último.
              afterBuildTicks: function (axis) { axis.ticks = lanes.map(function (v) { return { value: v }; }); },
              ticks: {
                color: '#8b949e', autoSkip: false, maxRotation: 0,
                callback: function (v) { return short ? I18N.t('client.scatter.carril_corto', { n: v }) : I18N.t('client.scatter.carril', { n: v }); }
              },
              grid: { color: '#21262d' },
            },
            y: {
              min: yMin, max: yMax,
              title: { display: true, text: I18N.t('client.scatter.tiempo_de_vuelta_s'), color: '#8b949e' },
              ticks: { color: '#8b949e', includeBounds: false },
              grid: { color: '#21262d' },
            }
          }
        }
      });

      if (info) {
        var total = payload.lanes.reduce(function (s, ln) { return s + ln.total; }, 0);
        info.textContent = I18N.t('client.scatter.n_vueltas', { n: total }) +
          (payload.sampled ? ' · ' + I18N.t('client.scatter.muestra') : '');
      }
      renderSummary(sel);
    }

    if (entitySel) entitySel.addEventListener('change', build);
    if (outliersChk) outliersChk.addEventListener('change', build);

    return {
      setData: function (d) {
        payload = d && d.lanes ? d : { entities: [], lanes: [], mangaLabels: [], sampled: false };
        fillEntities();
        if (visible) build();
      },
      show: function () { visible = true; if (!c) build(); else c.resize(); },
      hasData: function () { return !!(payload && payload.lanes.length); },
    };
  }

  window.PWLaneScatter = { mount: mount };
})();
