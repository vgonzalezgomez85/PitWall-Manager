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
// Prueba de IO de las placas Phidget (Diagnóstico → Prueba de entradas y salidas).
// Pregunta el estado cada 250 ms; mientras pregunta, el servidor mantiene abiertas
// las placas que no usa la fuente.
(function () {
  const cont  = document.getElementById('phPlacas');
  const aviso = document.getElementById('phAviso');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let bloqueada = false;
  let firma = '';

  function pintar(r) {
    bloqueada = !!r.bloqueada;
    const avisos = [];
    if (!r.available) avisos.push(I18N.t('client.phidget.sin_modulo'));
    if (bloqueada)    avisos.push(I18N.t('client.phidget.io_bloqueada'));
    aviso.style.display = avisos.length ? '' : 'none';
    aviso.textContent = avisos.join(' · ');

    if (!r.placas || !r.placas.length) {
      cont.innerHTML = '<p class="vt-note">' + esc(I18N.t('client.phidget.ninguna_detectada')) + '</p>';
      firma = '';
      return;
    }
    // Se repinta entero solo si cambian las placas; si no, se actualizan las clases.
    const nueva = r.placas.map(p => p.serial + ':' + p.conectada).join('|');
    if (nueva !== firma) {
      firma = nueva;
      cont.innerHTML = r.placas.map(estructura).join('');
    }
    r.placas.forEach(actualizar);
  }

  function estructura(p) {
    let h = '<section class="ph-board vt-card" data-serie="' + esc(p.serial) + '" style="padding:14px 16px">'
      + '<div class="ph-board__h"><h3>' + esc(p.modelo) + '</h3>'
      + '<span class="vt-mono">SN ' + esc(p.serial || '?') + ' · v' + esc(p.version) + '</span>'
      + (p.enUso ? '<span class="vt-badge is-ok">' + esc(I18N.t('client.phidget.io_en_uso')) + '</span>' : '')
      + '<span class="vt-note ph-err" style="margin:0"></span></div>';
    if (!p.soportada) return h + '<p class="vt-note">' + esc(I18N.t('client.phidget.no_soportada')) + '</p></section>';
    if (p.nEntradas) {
      h += '<div class="vt-sub__p">' + esc(I18N.t('client.phidget.io_entradas')) + '</div><div class="ph-grid">';
      for (let i = 0; i < p.nEntradas; i++) h += '<div class="ph-io" data-di="' + i + '">DI' + i + '</div>';
      h += '</div>';
    }
    if (p.analogicas) {
      h += '<div class="vt-sub__p">' + esc(I18N.t('client.phidget.io_analogicas')) + '</div><div class="ph-grid">';
      for (let i = 0; i < p.analogicas; i++) {
        h += '<div class="ph-io" data-ai="' + i + '">AI' + i + '<span class="ph-io__v">—</span><div class="ph-io__bar"><i style="width:0"></i></div></div>';
      }
      h += '</div>';
    }
    if (p.nSalidas) {
      h += '<div class="vt-sub__p">' + esc(I18N.t('client.phidget.io_salidas')) + '</div><div class="ph-grid">';
      for (let i = 0; i < p.nSalidas; i++) h += '<button type="button" class="ph-io" data-do="' + i + '">DO' + i + '<span class="ph-io__eco"></span></button>';
      h += '</div>';
    }
    return h + '</section>';
  }

  function actualizar(p) {
    const sec = cont.querySelector('[data-serie="' + CSS.escape(String(p.serial)) + '"]');
    if (!sec) return;
    const err = sec.querySelector('.ph-err');
    if (err) err.textContent = p.conectada ? '' : (p.error || I18N.t('client.phidget.io_abriendo'));
    (p.entradas || []).forEach((v, i) => sec.querySelector('[data-di="' + i + '"]')?.classList.toggle('is-on', !!v));
    (p.sensores || []).forEach((v, i) => {
      const el = sec.querySelector('[data-ai="' + i + '"]');
      if (!el) return;
      el.querySelector('.ph-io__v').textContent = v == null ? '—' : v;
      el.querySelector('.ph-io__bar > i').style.width = (v == null ? 0 : v / 10) + '%';
    });
    (p.salidas || []).forEach((v, i) => {
      const b = sec.querySelector('[data-do="' + i + '"]');
      if (!b) return;
      b.classList.toggle('is-on', !!v);
      b.disabled = bloqueada || !p.conectada;
      const eco = p.salidasEco ? p.salidasEco[i] : null;
      b.querySelector('.ph-io__eco').textContent = eco == null ? '' : (eco ? I18N.t('client.phidget.io_eco_on') : I18N.t('client.phidget.io_eco_off'));
    });
  }

  cont.addEventListener('click', async e => {
    const b = e.target.closest('button[data-do]');
    if (!b || b.disabled) return;
    const serial = b.closest('[data-serie]').dataset.serie;
    const on = !b.classList.contains('is-on');
    try {
      const r = await fetch('/api/diagnostico/phidget/salida', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serial, n: parseInt(b.dataset.do, 10), on }),
      });
      if (r.status === 409) { const j = await r.json(); aviso.style.display = ''; aviso.textContent = j.message || ''; }
    } catch {}
    sondear();
  });

  let enCurso = false;
  async function sondear() {
    if (enCurso) return;
    enCurso = true;
    try { pintar(await (await fetch('/api/diagnostico/phidget', { cache: 'no-store' })).json()); }
    catch {}
    finally { enCurso = false; }
  }
  sondear();
  setInterval(() => { if (!document.hidden) sondear(); }, 250);
})();
