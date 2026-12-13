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
// Ayuda breve al pasar el ratón (o tocar, o enfocar con el teclado) sobre
// cualquier elemento con `data-help="…"`. Sustituye al `title` del navegador:
// ese tarda en salir, no se puede estilar y en el móvil no sale nunca, y las
// estadísticas en vivo se miran sobre todo desde el móvil. Escucha en
// `document`, así que vale también para lo que se pinta después por JS.
(function () {
  'use strict';
  if (window.PWHelpTips) return;

  var css = document.createElement('style');
  css.textContent =
    '.pw-help-tip{position:fixed;z-index:10000;max-width:280px;padding:.45rem .65rem;border-radius:8px;' +
    'background:#1c2330;border:1px solid #3d4757;color:#e6edf3;font:500 .8rem/1.35 Saira,system-ui,sans-serif;' +
    'text-transform:none;letter-spacing:normal;text-align:left;white-space:normal;' +
    'box-shadow:0 6px 18px rgba(0,0,0,.45);pointer-events:none;display:none}' +
    '[data-help]{cursor:help}' +
    'button[data-help],select[data-help]{cursor:pointer}' +
    '[data-help]:not(button):not(select):not(label){text-decoration-line:underline;text-decoration-style:dotted;' +
    'text-decoration-color:rgba(139,148,158,.7);text-underline-offset:3px}' +
    '@media print{[data-help]{text-decoration:none!important}.pw-help-tip{display:none!important}}';
  document.head.appendChild(css);

  var tip = null, cur = null;

  function place(el) {
    var r = el.getBoundingClientRect();
    tip.style.left = '0px'; tip.style.top = '0px';
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8));
    var y = r.top - h - 8;
    if (y < 8) y = r.bottom + 8;
    tip.style.left = x + 'px'; tip.style.top = y + 'px';
  }
  function show(el) {
    var text = el.getAttribute('data-help');
    if (!text) return;
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'pw-help-tip';
      tip.setAttribute('role', 'tooltip');
      document.body.appendChild(tip);
    }
    cur = el;
    tip.textContent = text;
    tip.style.display = 'block';
    place(el);
  }
  function hide() {
    cur = null;
    if (tip) tip.style.display = 'none';
  }
  function target(e) { return e.target && e.target.closest ? e.target.closest('[data-help]') : null; }

  // En el móvil, tocar emula un mouseover sobre lo tocado: abre esta ayuda y
  // cierra la anterior sin más código.
  document.addEventListener('mouseover', function (e) {
    var el = target(e);
    if (el === cur) return;
    if (el) show(el); else hide();
  });
  document.addEventListener('focusin', function (e) { var el = target(e); if (el) show(el); });
  document.addEventListener('focusout', hide);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);

  window.PWHelpTips = { hide: hide };
})();
