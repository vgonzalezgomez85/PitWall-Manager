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
// Gap de vueltas al cierre de cada manga (gráfica y rejilla). Lo usan
// Resultados y las estadísticas en vivo; los datos salen de
// src/lib/gapByManga.js: { key: { name, color, points: [{x: manga, y: gap, pit}] } }.
(function () {
  'use strict';
  var PALETTE = ['#1F6FEB','#F6C90E','#2DA44E','#FB6A6B','#A371F7','#16BDCA','#F97316','#E63946','#FBBF24','#34D399','#FF6B9D','#56D4DD'];

  function colorOf(e, i) { return e.color || PALETTE[i % PALETTE.length]; }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function maxMangaOf(data, field) {
    var mx = 0;
    Object.keys(data).forEach(function (k) {
      (data[k][field || 'points'] || []).forEach(function (p) { if (p.x > mx) mx = p.x; });
    });
    return mx;
  }
  // «Sin descansos» = racedPoints: eje X en mangas corridas por cada entidad.
  var RESTS_KEY = 'pw.gap.rests', GRID_RESTS_KEY = 'pw.gapgrid.rests';
  function loadRaced(key) {
    try { return localStorage.getItem(key) === 'raced'; } catch (e) { return false; }
  }
  function saveRaced(key, raced) {
    try { localStorage.setItem(key, raced ? 'raced' : 'all'); } catch (e) { /* sin almacenamiento */ }
  }
  // En una 24 h el gap llega a cientos de vueltas: divisiones de 200 en 200.
  // En una carrera corta eso dejaría el eje con una sola marca.
  function yStep(minGap) { return minGap <= -1000 ? 200 : undefined; }

  function chart(opts) {
    var canvas = opts.canvas, fromSel = opts.fromSel, toSel = opts.toSel, resetBtn = opts.resetBtn, restsSel = opts.restsSel;
    var c = null, data = {}, maxManga = 1;
    var raced = loadRaced(RESTS_KEY);
    if (restsSel) restsSel.value = raced ? 'raced' : 'all';
    function xLabel(i) { return raced ? String(i) : 'M' + i; }
    var hidden = new Set();
    var userRange = false;

    function fillSelects() {
      if (!fromSel || !toSel) return;
      var f = parseInt(fromSel.value, 10), t = parseInt(toSel.value, 10);
      fromSel.innerHTML = ''; toSel.innerHTML = '';
      for (var i = 1; i <= maxManga; i++) {
        fromSel.add(new Option(xLabel(i), i));
        toSel.add(new Option(xLabel(i), i));
      }
      fromSel.value = String(userRange && f >= 1 && f <= maxManga ? f : 1);
      toSel.value   = String(userRange && t >= 1 && t <= maxManga ? t : maxManga);
    }

    // Reescala el eje Y a lo VISIBLE (rango de mangas + equipos no ocultos). min
    // "duro" para que el eje también ENCOJA: suggestedMin solo expandía.
    function rescaleY() {
      if (!c) return;
      var from = parseInt(fromSel && fromSel.value, 10) || 1;
      var to   = parseInt(toSel && toSel.value, 10)   || maxManga;
      var minGap = 0;
      c.data.datasets.forEach(function (ds, i) {
        if (c.getDatasetMeta(i).hidden) return;
        (ds.data || []).forEach(function (p) { if (p.x >= from && p.x <= to && p.y < minGap) minGap = p.y; });
      });
      c.options.scales.y.min = Math.min(-1, Math.floor(minGap) - 1);
      c.options.scales.y.ticks.stepSize = yStep(minGap);
      c.update();
    }

    function applyRange() {
      if (!c) return;
      var from = parseInt(fromSel && fromSel.value, 10) || 1;
      var to   = parseInt(toSel && toSel.value, 10)   || maxManga;
      if (from > to) { var tmp = from; from = to; to = tmp; if (fromSel) fromSel.value = String(from); if (toSel) toSel.value = String(to); }
      c.options.scales.x.min = from;
      c.options.scales.x.max = Math.max(to, from + (maxManga > 1 ? 0 : 1));
      rescaleY();
    }

    function build() {
      if (typeof Chart === 'undefined' || !canvas) return;
      var keys = Object.keys(data);
      var field = raced ? 'racedPoints' : 'points';
      maxManga = Math.max(1, maxMangaOf(data, field));
      var datasets = keys.map(function (k, i) {
        var e = data[k], col = colorOf(e, i);
        return {
          label: e.name, _key: k,
          data: e[field] || [],
          borderColor: col, backgroundColor: col + '22',
          tension: 0.2, spanGaps: true,
          pointRadius: maxManga > 1 ? 2 : 4, pointHoverRadius: 6, borderWidth: 2.5,
          hidden: hidden.has(k),
        };
      });
      if (c) c.destroy();
      c = new Chart(canvas, {
        type: 'line',
        data: { datasets: datasets },
        options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          interaction: { mode: 'nearest', intersect: false },
          plugins: {
            legend: {
              position: opts.legendPosition || 'right',
              labels: { color: '#c9d1d9', boxWidth: 14 },
              onClick: function (e, item, legend) {
                var ci = legend.chart, ds = ci.data.datasets[item.datasetIndex];
                if (ci.getDatasetMeta(item.datasetIndex).hidden) { ci.show(item.datasetIndex); hidden.delete(ds._key); }
                else { ci.hide(item.datasetIndex); hidden.add(ds._key); }
                setTimeout(rescaleY, 0);
              }
            },
            tooltip: {
              callbacks: {
                title: function (items) {
                  return raced ? I18N.t('client.gap.manga_corrida_n', { n: items[0].parsed.x }) : 'M' + items[0].parsed.x;
                },
                label: function (ctx) {
                  return ctx.dataset.label + ': ' + (ctx.parsed.y === 0
                    ? I18N.t('client.gap.lider')
                    : I18N.t('client.gap.n_vueltas', { n: ctx.parsed.y }))
                    + (raced && ctx.raw && ctx.raw.m ? ' (M' + ctx.raw.m + ')' : '');
                }
              }
            }
          },
          scales: {
            x: {
              type: 'linear', min: 1, max: Math.max(2, maxManga),
              title: { display: true, text: raced ? I18N.t('client.gap.mangas_corridas') : I18N.t('client.gap.manga'), color: '#8b949e' },
              ticks: { color: '#8b949e', stepSize: 1, precision: 0, callback: xLabel },
              grid: { color: '#21262d' },
            },
            y: {
              // Líder en 0 (arriba); el resto NEGATIVO (vueltas perdidas) hacia abajo.
              max: 0, min: -1,
              title: { display: true, text: I18N.t('client.gap.vueltas_tras_el_lider'), color: '#8b949e' },
              ticks: { color: '#8b949e', precision: 0, maxTicksLimit: 30 },
              grid: { color: '#21262d' },
            }
          }
        }
      });
      fillSelects();
      applyRange();
    }

    if (fromSel) fromSel.addEventListener('change', function () { userRange = true; applyRange(); });
    if (toSel)   toSel.addEventListener('change',   function () { userRange = true; applyRange(); });
    if (restsSel) restsSel.addEventListener('change', function () {
      raced = restsSel.value === 'raced';
      saveRaced(RESTS_KEY, raced);
      userRange = false;
      if (c) build();
    });
    if (resetBtn) resetBtn.addEventListener('click', function () {
      userRange = false;
      if (fromSel) fromSel.value = '1';
      if (toSel) toSel.value = String(maxManga);
      applyRange();
    });

    return {
      setData: function (d) { data = d || {}; if (c) build(); },
      // La gráfica se crea al hacerse visible: oculta mediría 0 px.
      show: function () { if (!c) build(); else c.resize(); },
      isEmpty: function () { return Object.keys(data).length === 0; },
    };
  }

  // Rejilla: una fila por entidad, una columna por manga. Con 2–4 elegidas, el
  // gap es ENTRE ellas. Modo `leader` = vueltas tras el que más lleva; `ahead` =
  // tras el inmediatamente anterior (en vueltas) al cierre de esa manga.
  // Sin descansos, cada columna es la k-ésima manga corrida de cada entidad.
  function grid(opts) {
    var table = opts.table, chipsBox = opts.chipsBox, modeSel = opts.modeSel, restsSel = opts.restsSel;
    var data = {}, mangaTimes = {}, maxM = 0, byM = {};
    var selected = new Set();
    var mode = (modeSel && modeSel.value) || 'leader';
    var raced = loadRaced(GRID_RESTS_KEY);
    if (restsSel) restsSel.value = raced ? 'raced' : 'all';

    function timeHeader(m, state) {
      var iso = mangaTimes[m];
      if (!iso) return '';
      var d = new Date(iso);
      if (isNaN(d)) return '';
      var hhmm = d.toLocaleTimeString(I18N.locale || [], { hour: '2-digit', minute: '2-digit' });
      var day  = d.toLocaleDateString(I18N.locale || []);
      var changed = state.prevDay !== null && day !== state.prevDay;
      state.prevDay = day;
      return '<br><span class="gapgrid__time' + (changed ? ' gapgrid__time--newday' : '') + '" title="' + esc(d.toLocaleString(I18N.locale || [])) + '">' + hhmm + '</span>';
    }

    function index() {
      maxM = 0; byM = {};
      Object.keys(data).forEach(function (k) {
        byM[k] = {};
        (data[k][raced ? 'racedPoints' : 'points'] || []).forEach(function (p) { byM[k][p.x] = p; if (p.x > maxM) maxM = p.x; });
      });
      Array.from(selected).forEach(function (k) { if (!data[k]) selected.delete(k); });
    }

    function renderChips() {
      if (!chipsBox) return;
      chipsBox.innerHTML = Object.keys(data).map(function (k, i) {
        var e = data[k];
        return '<span class="prog-entity-chip' + (selected.has(k) ? ' active' : '') + '" data-k="' + esc(k) + '">' +
          '<span class="prog-entity-chip__dot" style="background:' + esc(colorOf(e, i)) + '"></span>' + esc(e.name) + '</span>';
      }).join('');
    }

    function build() {
      if (!table) return;
      var keys = Object.keys(data);
      if (!keys.length || !maxM) {
        table.innerHTML = '<tbody><tr><td class="gapgrid__empty">' + esc(I18N.t('client.gap.sin_mangas')) + '</td></tr></tbody>';
        return;
      }
      var useSel = selected.size >= 2 && selected.size <= 4;
      var rows = keys.filter(function (k) { return !useSel || selected.has(k); });
      var gapOf = {};   // k → m → gap
      var minGap = 0;
      for (var m = 1; m <= maxM; m++) {
        var present = rows.filter(function (k) { return byM[k][m]; })
          .sort(function (a, b) { return byM[b][m].y - byM[a][m].y; });
        for (var i = 0; i < present.length; i++) {
          var k = present[i], ref;
          if (mode === 'ahead') ref = i === 0 ? byM[k][m].y : byM[present[i - 1]][m].y;
          else ref = byM[present[0]][m].y;
          var g = byM[k][m].y - ref;
          (gapOf[k] = gapOf[k] || {})[m] = g;
          if (g < minGap) minGap = g;
        }
      }
      var state = { prevDay: null };
      var html = '<thead><tr><th class="gapgrid__name">' + esc(I18N.t('client.gap.equipo')) + '</th>';
      for (var mm = 1; mm <= maxM; mm++) {
        html += raced
          ? '<th title="' + esc(I18N.t('client.gap.manga_corrida_n', { n: mm })) + '">' + mm + '</th>'
          : '<th>M' + mm + timeHeader(mm, state) + '</th>';
      }
      html += '</tr></thead><tbody>';
      rows.forEach(function (k) {
        var e = data[k], idx = keys.indexOf(k);
        html += '<tr><td class="gapgrid__name" title="' + esc(e.name) + '"><span class="gapgrid__dot" style="background:' + esc(colorOf(e, idx)) + '"></span>' + esc(e.name) + '</td>';
        for (var m2 = 1; m2 <= maxM; m2++) {
          var p = byM[k][m2], g2 = gapOf[k] && gapOf[k][m2];
          if (!p || g2 === undefined) { html += '<td></td>'; continue; }
          var style = '';
          if (g2 < 0 && minGap < 0) style = 'background:rgba(248,81,73,' + Math.min(0.55, (g2 / minGap) * 0.55).toFixed(3) + ')';
          else if (g2 === 0) style = 'background:rgba(46,160,67,.18)';
          var isPit = p.pit > 0;
          var tips = [];
          if (raced && p.m) tips.push('M' + p.m);
          if (isPit) tips.push(I18N.t('client.gap.pits', { n: p.pit }));
          var tip = tips.length ? ' title="' + esc(tips.join(' · ')) + '"' : '';
          html += '<td' + (isPit ? ' class="gapgrid--pit"' : '') + ' style="' + style + '"' + tip + '>' + g2 + '</td>';
        }
        html += '</tr>';
      });
      table.innerHTML = html + '</tbody>';
    }

    if (chipsBox) chipsBox.addEventListener('click', function (e) {
      var chip = e.target.closest('.prog-entity-chip'); if (!chip) return;
      var k = chip.dataset.k;
      if (selected.has(k)) selected.delete(k);
      else { if (selected.size >= 4) return; selected.add(k); }
      renderChips(); build();
    });
    if (modeSel) modeSel.addEventListener('change', function () { mode = modeSel.value; build(); });
    if (restsSel) restsSel.addEventListener('change', function () {
      raced = restsSel.value === 'raced';
      saveRaced(GRID_RESTS_KEY, raced);
      index(); build();
    });

    return {
      setData: function (d, times) {
        data = d || {}; mangaTimes = times || {};
        index(); renderChips(); build();
      },
      show: build,
    };
  }

  window.PWGap = { chart: chart, grid: grid };
})();
