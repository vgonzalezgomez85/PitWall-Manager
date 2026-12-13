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
// carril (o por carril y pase, si se piden los pases por separado) y una raya
// con la mediana de sus vueltas limpias. Con un equipo elegido y hasta tres
// rivales, cada uno va en su franja dentro de la columna y el resto en gris.
// Lo usan Resultados y las estadísticas en vivo; los datos salen de
// src/lib/laneScatter.js.
(function () {
  'use strict';
  var FALLBACK = '#8b949e';
  var MS = 0, ENT = 1, MANGA = 2, LAP = 3, KIND = 4, PASS = 5;
  var G_ENT = 0, G_PASS = 1, G_MANGA = 2, G_N = 3, G_MED = 4;
  var CMP_COLORS = ['#58a6ff', '#ff7b72', '#3fb950', '#e3b341'];
  var MAX_RIVALS = 3;

  function fmt(ms) {
    if (ms == null) return '—';
    var s = ms / 1000;
    if (s < 60) return s.toFixed(3);
    var m = Math.floor(s / 60);
    return m + ':' + (s - m * 60).toFixed(3).padStart(6, '0');
  }
  function fmtDelta(ms) {
    if (ms == null) return '';
    return (ms > 0 ? '+' : (ms < 0 ? '−' : '±')) + (Math.abs(ms) / 1000).toFixed(3);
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
    var rivalSels = (opts.rivalSels || []).filter(Boolean).slice(0, MAX_RIVALS);
    var laneSel = opts.laneSel, passesChk = opts.passesChk, passesBox = opts.passesBox;
    var info = opts.info, summary = opts.summary, laneColors = opts.laneColors || [];
    var c = null, payload = null, visible = false;

    function laneColor(lane) { return laneColors[lane - 1] || FALLBACK; }
    function entIdx(key) {
      if (!key || !payload) return -1;
      for (var i = 0; i < payload.entities.length; i++) if (payload.entities[i].key === key) return i;
      return -1;
    }

    function fillSelect(sel, firstLabel, options) {
      if (!sel) return;
      var prev = sel.value;
      sel.innerHTML = '<option value="">' + esc(firstLabel) + '</option>' +
        options.map(function (o) { return '<option value="' + esc(o.value) + '">' + esc(o.label) + '</option>'; }).join('');
      if (prev && options.some(function (o) { return String(o.value) === prev; })) sel.value = prev;
    }

    function fillControls() {
      if (!payload) return;
      var ents = payload.entities.map(function (e) { return { value: e.key, label: e.name }; })
        .sort(function (a, b) { return String(a.label).localeCompare(String(b.label)); });
      fillSelect(entitySel, I18N.t('client.scatter.todos'), ents);
      rivalSels.forEach(function (s) { fillSelect(s, I18N.t('client.scatter.sin_rival'), ents); });
      fillSelect(laneSel, I18N.t('client.scatter.todos_carriles'),
        payload.lanes.map(function (ln) { return { value: ln.lane, label: I18N.t('client.scatter.carril', { n: ln.lane }) }; }));
      var repeats = payload.lanes.some(function (ln) { return ln.passCount > 1; });
      if (passesBox) passesBox.style.display = repeats ? '' : 'none';
      syncRivals();
    }

    function syncRivals() {
      var off = !entitySel || !entitySel.value;
      rivalSels.forEach(function (s) { s.disabled = off; });
    }

    // Elegido + rivales, sin repetidos; los rivales solo cuentan con un elegido.
    function selection() {
      var main = entIdx(entitySel && entitySel.value);
      if (main < 0) return [];
      var out = [main];
      rivalSels.forEach(function (s) {
        var i = entIdx(s.value);
        if (i >= 0 && out.indexOf(i) < 0) out.push(i);
      });
      return out;
    }

    function columns() {
      var lane = laneSel && laneSel.value ? Number(laneSel.value) : null;
      var split = !!(passesChk && passesChk.checked && (!passesBox || passesBox.style.display !== 'none'));
      var cols = [];
      payload.lanes.forEach(function (ln) {
        if (lane != null && ln.lane !== lane) return;
        if (split && ln.passCount > 1) {
          for (var p = 1; p <= ln.passCount; p++) cols.push({ ln: ln, pass: p });
        } else {
          cols.push({ ln: ln, pass: 0 });
        }
      });
      return cols;
    }

    function colLabel(col, short) {
      var l = short ? I18N.t('client.scatter.carril_corto', { n: col.ln.lane }) : I18N.t('client.scatter.carril', { n: col.ln.lane });
      if (!col.pass) return l;
      return [l, short ? I18N.t('client.scatter.pase_corto', { n: col.pass }) : I18N.t('client.scatter.pase', { n: col.pass })];
    }
    function colText(col) {
      var l = colLabel(col, false);
      return Array.isArray(l) ? l.join(' · ') : l;
    }

    function laneStat(col) {
      if (!col.pass) return { n: col.ln.cleanCount, med: col.ln.medianMs };
      var p = (col.ln.passes || []).filter(function (x) { return x.pass === col.pass; })[0];
      return p ? { n: p.cleanCount, med: p.medianMs } : { n: 0, med: null };
    }
    function entStat(col, ent) {
      var g = (col.ln.groups || []).filter(function (x) { return x[G_ENT] === ent && x[G_PASS] === col.pass; })[0];
      return g ? { n: g[G_N], med: g[G_MED], manga: g[G_MANGA] } : { n: 0, med: null, manga: null };
    }

    function renderSummary(cols, sel, colorOf) {
      if (!summary || !payload) return;
      var medHelp = '<span data-help="' + esc(I18N.t('client.help.mediana')) + '">' + esc(I18N.t('client.scatter.mediana')) + '</span>';
      if (!sel.length) {
        summary.innerHTML = '<div class="lsc-chips">' + cols.map(function (col) {
          var st = laneStat(col);
          return '<span class="lsc-chip"><span class="lsc-chip__dot" style="background:' + esc(laneColor(col.ln.lane)) + '"></span>' +
            esc(colText(col)) + ' · ' + medHelp + ' <b>' + fmt(st.med) + '</b> · ' + esc(I18N.t('client.scatter.n_vueltas', { n: st.n })) + '</span>';
        }).join('') + '</div>';
        return;
      }
      var base = cols.map(function (col) { return entStat(col, sel[0]).med; });
      var html = '<div class="lsc-table-wrap"><table class="lsc-table"><thead><tr><th>' + medHelp + '</th>' +
        cols.map(function (col) { return '<th>' + esc(colText(col)) + '</th>'; }).join('') + '</tr></thead><tbody>';
      sel.forEach(function (e, j) {
        var ent = payload.entities[e];
        html += '<tr><th><span class="lsc-chip__dot" style="background:' + esc(colorOf(j, null)) + '"></span>' + esc(ent ? ent.name : '') + '</th>';
        cols.forEach(function (col, ci) {
          var st = entStat(col, e);
          var cell = '<b>' + fmt(st.med) + '</b>';
          if (j > 0 && st.med != null && base[ci] != null) {
            var d = st.med - base[ci];
            cell += ' <span class="lsc-delta ' + (d > 0 ? 'is-slower' : (d < 0 ? 'is-faster' : '')) + '" data-help="' +
              esc(I18N.t('client.help.disp_delta')) + '">' + fmtDelta(d) + '</span>';
          }
          var sub = I18N.t('client.scatter.n_vueltas', { n: st.n });
          if (col.pass && st.manga != null && payload.mangaLabels[st.manga]) sub += ' · ' + payload.mangaLabels[st.manga];
          html += '<td>' + cell + '<small>' + esc(sub) + '</small></td>';
        });
        html += '</tr>';
      });
      summary.innerHTML = html + '</tbody></table></div>';
    }

    function build() {
      if (!payload || typeof Chart === 'undefined' || !canvas) return;
      syncRivals();
      var sel = selection();
      var cmp = sel.length > 1;
      var withOut = !!(outliersChk && outliersChk.checked);
      var cols = columns();
      var band = cmp ? 0.8 / sel.length : 0.7;
      function offset(j) { return cmp ? (j - (sel.length - 1) / 2) * band : 0; }
      function colorOf(j, lane) { return cmp ? CMP_COLORS[j % CMP_COLORS.length] : (lane != null ? laneColor(lane) : laneColor(cols[0] ? cols[0].ln.lane : 1)); }

      var rest = [], colDs = [], entPts = sel.map(function () { return []; }), medians = [], ys = [], selMax = 0;

      cols.forEach(function (col, ci) {
        var x0 = ci + 1, ln = col.ln, pts = [];
        ln.laps.forEach(function (p, i) {
          if (col.pass && p[PASS] !== col.pass) return;
          if (!withOut && p[KIND] !== 0) return;
          if (p[KIND] === 0) ys.push(p[MS]);
          var jit = jitter(i + ln.lane * 7919);
          var j = sel.indexOf(p[ENT]);
          if (sel.length && j < 0) { rest.push({ x: x0 + jit * 0.7, y: p[MS] / 1000, p: p, col: ci }); return; }
          var pt = { x: x0 + offset(j < 0 ? 0 : j) + jit * band, y: p[MS] / 1000, p: p, col: ci };
          if (j >= 0) {
            entPts[j].push(pt);
            if (p[KIND] === 0 && p[MS] > selMax) selMax = p[MS];
          } else {
            pts.push(pt);
          }
        });
        if (!sel.length) {
          var col_ = laneColor(ln.lane);
          colDs.push({
            type: 'scatter', label: colText(col), data: pts,
            backgroundColor: col_ + '99', borderColor: col_, borderWidth: 0, pointRadius: 2, pointHoverRadius: 5,
            pointStyle: pts.map(function (pt) { return pt.p[KIND] === 2 ? 'rectRot' : (pt.p[KIND] === 1 ? 'triangle' : 'circle'); }),
          });
          var ls = laneStat(col);
          if (ls.med != null) medians.push({ x: x0, y: ls.med / 1000, col: ci, n: ls.n, name: null });
        } else {
          sel.forEach(function (e, j) {
            var st = entStat(col, e);
            if (st.med != null) medians.push({ x: x0 + offset(j), y: st.med / 1000, col: ci, n: st.n, name: payload.entities[e] ? payload.entities[e].name : '' });
          });
        }
      });

      var datasets = [];
      if (rest.length) datasets.push({
        type: 'scatter', label: I18N.t('client.scatter.resto'), data: rest, _legend: false,
        backgroundColor: 'rgba(139,148,158,.18)', borderWidth: 0, pointRadius: 1.5, pointHoverRadius: 3,
      });
      colDs.forEach(function (d) { d._legend = false; datasets.push(d); });
      sel.forEach(function (e, j) {
        var pts = entPts[j];
        var colr = pts.map(function (pt) { return colorOf(j, cols[pt.col].ln.lane); });
        datasets.push({
          type: 'scatter', label: payload.entities[e] ? payload.entities[e].name : '', data: pts, _legend: cmp,
          backgroundColor: colr.map(function (x) { return x + 'ee'; }), borderColor: colorOf(j, null),
          borderWidth: 0, pointRadius: 3, pointHoverRadius: 5,
          pointStyle: pts.map(function (pt) { return pt.p[KIND] === 2 ? 'rectRot' : (pt.p[KIND] === 1 ? 'triangle' : 'circle'); }),
        });
      });
      datasets.push({
        type: 'scatter', label: I18N.t('client.scatter.mediana'), data: medians, _legend: false,
        pointStyle: 'line', borderWidth: 3, borderColor: '#ffffff', backgroundColor: '#ffffff',
        // Ancho de la raya = el de su franja, en píxeles del gráfico actual.
        pointRadius: function (ctx) {
          var area = ctx.chart.chartArea;
          if (!area || !cols.length) return 20;
          return Math.max(4, Math.min(28, (area.right - area.left) / (cols.length + 0.2) * band * 0.5));
        },
        pointHoverRadius: function (ctx) {
          var area = ctx.chart.chartArea;
          if (!area || !cols.length) return 22;
          return Math.max(5, Math.min(30, (area.right - area.left) / (cols.length + 0.2) * band * 0.55));
        },
      });

      // Eje Y: lo que importa es la nube de vueltas limpias de lo que se ve; una
      // salida de 40 s aplastaría todo contra el suelo. Con salidas, tope en 3× la
      // mediana. Con equipos elegidos, el eje abarca además todas sus vueltas limpias.
      ys.sort(function (a, b) { return a - b; });
      var lo = quantile(ys, 0), hi = Math.max(quantile(ys, 0.995) || 0, selMax) || null, med = quantile(ys, 0.5);
      var yMin = lo != null ? Math.floor(lo * 0.985 / 100) / 10 : undefined;
      var yMax = hi != null ? Math.ceil(hi * 1.02 / 100) / 10 : undefined;
      if (withOut && med != null) yMax = Math.ceil(med * 3 / 1000);

      var short = cols.length > 10;

      if (c) c.destroy();
      c = new Chart(canvas, {
        type: 'scatter',
        data: { datasets: datasets },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: {
            legend: {
              display: cmp, position: 'top',
              labels: {
                color: '#c9d1d9', usePointStyle: true, pointStyle: 'circle', boxWidth: 8,
                filter: function (item, data) { return !!data.datasets[item.datasetIndex]._legend; },
              },
              onClick: null,
            },
            tooltip: {
              callbacks: {
                title: function (items) {
                  var r = items[0].raw;
                  return cols[r.col] ? colText(cols[r.col]) : '';
                },
                label: function (ctx) {
                  var r = ctx.raw;
                  if (!r.p) {
                    return (r.name ? r.name + ' · ' : '') + I18N.t('client.scatter.mediana') + ': ' + fmt(r.y * 1000) +
                      ' · ' + I18N.t('client.scatter.n_vueltas', { n: r.n });
                  }
                  var p = r.p, e = payload.entities[p[ENT]];
                  var kind = p[KIND] === 2 ? ' · ' + I18N.t('client.scatter.pit') : (p[KIND] === 1 ? ' · ' + I18N.t('client.scatter.salida') : '');
                  var pass = cols[r.col] && cols[r.col].ln.passCount > 1 ? ' · ' + I18N.t('client.scatter.pase', { n: p[PASS] }) : '';
                  return (e ? e.name : '') + ' · ' + fmt(p[MS]) + ' · ' + (payload.mangaLabels[p[MANGA]] || '') +
                    ' · ' + I18N.t('client.scatter.vuelta', { n: p[LAP] }) + pass + kind;
                }
              }
            }
          },
          scales: {
            x: {
              type: 'linear', min: 0.4, max: cols.length + 0.6,
              // Una marca por columna: el min/max fraccionario del eje dejaba sin
              // etiqueta a la primera y a la última.
              afterBuildTicks: function (axis) { axis.ticks = cols.map(function (_, i) { return { value: i + 1 }; }); },
              ticks: {
                color: '#8b949e', autoSkip: false, maxRotation: 0,
                callback: function (v) { var col = cols[Math.round(v) - 1]; return col ? colLabel(col, short) : ''; }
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
        var seen = {}, total = 0;
        cols.forEach(function (col) { if (!seen[col.ln.lane]) { seen[col.ln.lane] = 1; total += col.ln.total; } });
        info.textContent = I18N.t('client.scatter.n_vueltas', { n: total }) +
          (payload.sampled ? ' · ' + I18N.t('client.scatter.muestra') : '');
      }
      renderSummary(cols, sel, colorOf);
    }

    [entitySel, outliersChk, laneSel, passesChk].concat(rivalSels).forEach(function (el) {
      if (el) el.addEventListener('change', build);
    });

    return {
      setData: function (d) {
        payload = d && d.lanes ? d : { entities: [], lanes: [], mangaLabels: [], sampled: false };
        fillControls();
        if (visible) build();
      },
      show: function () { visible = true; if (!c) build(); else c.resize(); },
      hasData: function () { return !!(payload && payload.lanes.length); },
    };
  }

  window.PWLaneScatter = { mount: mount };
})();
