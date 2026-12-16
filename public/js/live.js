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
// ── Helpers ───────────────────────────────────────────────────────────────────
// Bandera del país del equipo. country viene como "Nombre|🇪🇸" o "Nombre|__SVG__"
// (senyera). Devuelve el HTML de la bandera (+ espacio) o '' si no hay.
const SENYERA_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 6" width="16" height="11" style="border-radius:2px;flex-shrink:0;vertical-align:middle"><rect width="9" height="6" fill="#FCDD09"/><rect y="0.667" width="9" height="0.889" fill="#DA121A"/><rect y="2.222" width="9" height="0.889" fill="#DA121A"/><rect y="3.778" width="9" height="0.889" fill="#DA121A"/><rect y="5.333" width="9" height="0.667" fill="#DA121A"/></svg>';
const IKURRINA_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 6" width="16" height="11" style="border-radius:2px;flex-shrink:0;vertical-align:middle"><rect width="9" height="6" fill="#DC0A2D"/><line x1="0" y1="0" x2="9" y2="6" stroke="#00933C" stroke-width="1.8"/><line x1="0" y1="6" x2="9" y2="0" stroke="#00933C" stroke-width="1.8"/><rect x="0" y="2.4" width="9" height="1.2" fill="#FFFFFF"/><rect x="3.9" y="0" width="1.2" height="6" fill="#FFFFFF"/></svg>';
// Windows no pinta banderas emoji: se sirve el SVG de public/flags/4x3/ por
// código ISO (mismo cálculo que countries.js#flagEmojiToIso).
function flagEmojiToIso(flag) {
  const codePoints = [...flag].map(c => c.codePointAt(0));
  if (codePoints.length !== 2) return null;
  return codePoints.map(cp => String.fromCharCode(cp - 0x1F1E6 + 65)).join('').toLowerCase();
}
function flagHtml(country) {
  if (!country) return '';
  const flag = String(country).split('|')[1];
  if (!flag) return '';
  const iso = flagEmojiToIso(flag);
  const inner = flag === '__SVG__'     ? SENYERA_SVG
              : flag === '__SVG_EUS__' ? IKURRINA_SVG
              : iso ? `<img src="/flags/4x3/${iso}.svg" alt="" width="16" height="11" style="object-fit:cover;border-radius:2px;vertical-align:middle">`
              : `<span style="line-height:1">${flag}</span>`;
  return `<span class="lane-flag">${inner}</span>`;
}
// Color determinista por categoría (mismo string → mismo color, sin
// coordinación entre ventanas): así el directo y el resto de paneles pintan
// la categoría del mismo color aunque sean páginas distintas. Paleta FIJA
// (no hue continuo): dos categorías de la MISMA carrera (p.ej. "C1"/"C2")
// necesitan verse claramente distintas, y un hash sobre un círculo de tonos
// continuo puede acercarlas por casualidad (visto con C1/C2). Con una
// paleta corta y curada, cualquier carrera con un puñado de categorías
// (lo habitual) sale con colores nítidamente diferentes.
const CAT_PALETTE = ['#58a6ff','#f6c90e','#3fb950','#ff6b9d','#ff9800','#ba68c8','#00bcd4','#e63946','#8bc34a','#ce93d8','#4dd0e1','#ffab40'];
function catColor(cat) {
  if (!cat) return null;
  let h = 0;
  for (let i = 0; i < cat.length; i++) h = (h * 31 + cat.charCodeAt(i)) >>> 0;
  return CAT_PALETTE[h % CAT_PALETTE.length];
}
function teamHtml(name, cat) {
  return cat ? `${name}<span class="cat-suffix" style="color:${catColor(cat)}"> - ${cat}</span>` : name;
}
function teamPlain(name, cat) { return cat ? `${name} - ${cat}` : name; }

// Coma decimal (convención de toda la app). Recibe el resultado ya redondeado de
// un toFixed() y le cambia el separador; de paso quita los ceros de relleno
// («-0,50» → «-0,5») porque parseFloat los descarta.
function num(str) { return String(parseFloat(str)).replace('.', ','); }

function formatMs(ms) {
  if (ms == null) return '—';
  // 2 decimales (centésimas) TRUNCANDO, sin redondear (12.069s → 12,06).
  // Truncamos el total de centésimas; también evita la basura de coma flotante
  // (los tiempos del DS llegan en float).
  // Coma decimal: es la convención de la app en toda la interfaz (resultados,
  // estadísticas, Le Mans). El directo era el único sitio que sacaba punto.
  const cs = Math.floor(ms / 10);            // centésimas totales (truncadas)
  const totalSec   = Math.floor(cs / 100);
  const hundredths = cs % 100;
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60);
  return `${mins > 0 ? mins + ':' : ''}${String(secs).padStart(mins > 0 ? 2 : 1, '0')},${String(hundredths).padStart(2, '0')}`;
}


function formatDelta(bestMs, avgMs) {
  if (bestMs == null || avgMs == null) return '—';
  const d = avgMs - bestMs;
  if (d < 0) return '—';
  return '+' + formatMs(d);
}

// "Gap V" de la tarjeta y de la tabla "Clasificación": vueltas PROYECTADAS
// de distancia respecto al que tiene delante (projGapAhead de
// renderProjected), mismo formato en los dos sitios.
function formatProjGapV(g) {
  // Sin ceros de relleno: «-6» y «-0,5», no «-6,00» y «-0,50».
  return (g && Math.abs(g) >= 0.01) ? `-${num(g.toFixed(2))}` : '—';
}

// Color para ÚLTIMA: verde si ≤ mejor, blanco si ≤ media, ámbar si ≤ mejor*1.05, rojo si peor.
function ultColor(lastMs, bestMs, avgMs) {
  if (lastMs == null || bestMs == null) return null;
  if (lastMs <= bestMs + 1)      return 'green';
  if (avgMs != null && lastMs <= avgMs) return 'white';
  if (lastMs <= bestMs * 1.05)   return 'amber';
  return 'red';
}
// Color para Δ por % (med-mej)/mej*100: <1.5 verde, <3 blanco, <5 ámbar, ≥5 rojo.
function deltaColor(bestMs, avgMs) {
  if (bestMs == null || avgMs == null || avgMs < bestMs) return null;
  const pct = ((avgMs - bestMs) / bestMs) * 100;
  if (pct < 1.5) return 'green';
  if (pct < 3)   return 'white';
  if (pct < 5)   return 'amber';
  return 'red';
}
function _setLvColor(el, color) {
  if (!el) return;
  el.classList.remove('lv-color-green', 'lv-color-white', 'lv-color-amber', 'lv-color-red', 'lv-color-purple', 'lv-color-pit');
  if (color) el.classList.add('lv-color-' + color);
}

function formatRemaining(ms) {
  const totalSec = Math.ceil(Math.max(0, ms) / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ── View picker: filas (1), tarjetas con detalles (3) o tarjetas fijas (4) ──
// La antigua «cuadrícula compacta» (2) se quitó al rediseñar las tarjetas: era
// la 3 con dos datos menos. Un '2' guardado o en ?view=2 abre las tarjetas.
// La 4 («tarjetas fijas por carril») es la 3 pero cada carril queda en su sitio
// (orden = nº de carril, no la clasificación) y a la derecha van la clasificación
// de la manga y, debajo, la general. Marca: body.view-fixed + .live-lanes--fixed.
function _viewStorageKey() {
  return `pitwall.liveView.race-${RACE_DATA.raceId}`;
}
// Vista y clasificación acoplada son POR VENTANA: con dos pantallas (filas en
// una, tarjetas en la otra) localStorage es compartido y, al recargar con el GO,
// las dos cogían lo último que se eligió en cualquiera. sessionStorage es de
// cada ventana y sobrevive a la recarga; localStorage queda como valor de
// partida para ventanas nuevas.
function _winPrefGet(key) {
  try { const v = sessionStorage.getItem(key); if (v !== null) return v; } catch {}
  try { return localStorage.getItem(key); } catch { return null; }
}
function _winPrefSet(key, v) {
  try { sessionStorage.setItem(key, v); } catch {}
  try { localStorage.setItem(key, v); } catch {}
}
function openViewPicker() {
  const ov = document.getElementById('viewPickerOverlay');
  if (!ov) return;
  ov.hidden = false;
  // Marcar la opción activa (la que se ve, guardada o por defecto)
  const grid = document.getElementById('lanesGrid');
  const current = document.body.classList.contains('view-fixed') ? '4'
    : (grid && grid.classList.contains('live-lanes--vertical') ? '3' : '1');
  ov.querySelectorAll('.vp-opt').forEach(b => {
    b.classList.toggle('is-active', b.dataset.mode === current);
  });
}
function closeViewPicker() {
  const ov = document.getElementById('viewPickerOverlay');
  if (ov) ov.hidden = true;
}
function selectView(mode, persist = true) {
  const grid = document.getElementById('lanesGrid');
  if (!grid) return;
  const m = String(mode) === '1' ? '1' : (String(mode) === '4' ? '4' : '3');
  const wasFixed = document.body.classList.contains('view-fixed');
  grid.classList.toggle('live-lanes--vertical', m !== '1');
  grid.classList.toggle('live-lanes--fixed', m === '4');
  document.body.classList.toggle('view-fixed', m === '4');
  // En la 4 la clasificación va SIEMPRE al lado (la pone el CSS), así que el
  // conmutador #sideBtn queda apartado (sin guardar nada). Al salir de la 4 se
  // recupera lo que el director tenía guardado.
  if (m === '4') _setSideStandings(false);
  else if (wasFixed) {
    _setSideStandings(_winPrefGet(_sideStorageKey()) === '1');
  }
  if (persist) _winPrefSet(_viewStorageKey(), m);
  closeViewPicker();
  // El orden de las tarjetas cambia con la vista (clasificación ↔ carril) y la
  // tabla de la manga solo se pinta en la 4: repintar con la última clasificación.
  if (_lastStandingsData) {
    if (typeof sortCards === 'function') sortCards(_lastStandingsData.standings);
    renderMangaStandings(_lastStandingsData);
  }
  if (typeof fitLaneCards === 'function') requestAnimationFrame(() => fitLaneCards());
  // Re-evaluar paginación de V1 al cambiar de vista
  requestAnimationFrame(_v1ApplyPaging);
  // La clasificación acoplada cambia de alto/ancho con la vista: reajustarla.
  if (typeof _refitSideStandings === 'function') requestAnimationFrame(_refitSideStandings);
}

// ── Clasificación estimada acoplada a la derecha (filas y tarjetas) ──────
// Conmutador #sideBtn. Estado por carrera en localStorage; el parámetro de
// URL ?side=standings (o ?side=none) lo fuerza SIN guardarlo: sirve para
// enlaces directos (pantalla de sala) y para capturas.
function _sideStorageKey() {
  return `pitwall.liveSide.race-${RACE_DATA.raceId}`;
}
function _setSideStandings(on) {
  document.body.classList.toggle('side-standings', !!on);
  const btn = document.getElementById('sideBtn');
  if (btn) {
    btn.classList.toggle('is-on', !!on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  requestAnimationFrame(() => {
    if (typeof fitLaneCards === 'function') fitLaneCards();
    _refitSideStandings();
    _v1SchedulePaging();
  });
}
function _refitSideStandings() {
  if (typeof fitSidebarTable !== 'function' || !projectedBody) return;
  fitSidebarTable();
  paintStandingsPage();
}
function toggleSideStandings() {
  const on = !document.body.classList.contains('side-standings');
  _winPrefSet(_sideStorageKey(), on ? '1' : '0');
  _setSideStandings(on);
}
function _initSideStandings() {
  let on = false;
  const q = new URLSearchParams(location.search).get('side');
  if (q === 'standings') on = true;
  else if (q === 'none') on = false;
  else on = _winPrefGet(_sideStorageKey()) === '1';
  if (document.body.classList.contains('view-fixed')) on = false;   // la 4 lleva su propia columna
  _setSideStandings(on);
  const sb = document.getElementById('liveSidebar');
  if (sb && 'ResizeObserver' in window) {
    // Solo si cambia el tamaño de verdad (evita bucles de re-ajuste).
    let raf = 0, lastW = -1, lastH = -1;
    new ResizeObserver(entries => {
      const r = entries[0].contentRect;
      if (Math.round(r.width) === lastW && Math.round(r.height) === lastH) return;
      lastW = Math.round(r.width); lastH = Math.round(r.height);
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => { raf = 0; _refitSideStandings(); });
    }).observe(sb);
  }
}

// ── Paginación rotatoria de V1 (filas) cuando hay overflow ───────────────
let _v1PageTimer = null;
let _v1Page = 0;
let _v1ScheduledRAF = false;
const V1_PAGE_MS = 10000;

function _v1ResetPaging(grid) {
  if (_v1PageTimer) { clearInterval(_v1PageTimer); _v1PageTimer = null; }
  _v1Page = 0;
  if (grid) {
    grid.querySelectorAll('.lane-card').forEach(c => { c.style.display = ''; });
  }
}

// Dos columnas (ver _v1UseTwoCols): caben `perCol` filas por columna; si no
// caben todas, páginas de 2×perCol que rotan igual que en una columna. Las
// filas se reparten de arriba abajo y luego a la segunda columna.
function _v1ApplyPagingCols2(grid, cards) {
  cards.forEach(c => { c.style.display = ''; });
  const ordered = cards.slice().sort((a, b) =>
    (parseInt(a.style.order || '0', 10)) - (parseInt(b.style.order || '0', 10)));
  const perCol = _v1RowsPerColumn(grid);
  const perPage = perCol * 2;
  if (ordered.length <= perPage) {
    grid.style.setProperty('--v1-rows', Math.ceil(ordered.length / 2));
    return _v1ResetPaging(grid);
  }
  const pages = [];
  for (let i = 0; i < ordered.length; i += perPage) pages.push(ordered.slice(i, i + perPage));
  _v1Page = _v1Page % pages.length;
  cards.forEach(c => { c.style.display = 'none'; });
  pages[_v1Page].forEach(c => { c.style.display = ''; });
  // Mismo alto de fila en todas las páginas: la última, más corta, no estira.
  grid.style.setProperty('--v1-rows', perCol);
  if (!_v1PageTimer) {
    _v1PageTimer = setInterval(() => { _v1Page = _v1Page + 1; _v1ApplyPaging(); }, V1_PAGE_MS);
  }
}

// Filas que caben en una columna de V1 con el alto mínimo de fila del CSS.
function _v1RowsPerColumn(grid) {
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.rowGap) || 0;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const lh = document.getElementById('lanesHeader');
  const headerH = lh && lh.offsetParent ? lh.offsetHeight + gap : 0;
  const ref = grid.querySelector('.lane-card:not(.is-rest)') || grid.querySelector('.lane-card');
  const minH = ref ? (parseFloat(getComputedStyle(ref).minHeight) || 40) : 40;
  return Math.max(1, Math.floor((grid.clientHeight - pad - headerH + gap) / (minH + gap)));
}

// V1 con muchos equipos: si no caben todos en una columna de filas, se
// reparten en DOS columnas (cada una con su cabecera) para verlos todos a la
// vez, como WinSlot. Solo si cada columna conserva un ancho legible.
const V1_COLS2_MIN_COL_W = 520;
function _v1UseTwoCols(W, H) {
  const cards = lanesGrid.querySelectorAll('.lane-card').length;
  const gap = parseFloat(getComputedStyle(lanesGrid).rowGap) || 0;
  const lh = document.getElementById('lanesHeader');
  const headerH = lh ? lh.offsetHeight + gap : 0;
  // min-height de una fila en UNA columna: clamp(46px, 5.5vh, 75px) (live.css).
  const minH1 = Math.min(75, Math.max(46, window.innerHeight * 0.055));
  const fitRows1 = Math.max(1, Math.floor((H - headerH + gap) / (minH1 + gap)));
  const two = cards > fitRows1 && W / 2 >= V1_COLS2_MIN_COL_W;
  lanesGrid.classList.toggle('v1-cols2', two);
  if (!two) lanesGrid.style.removeProperty('--v1-rows');
  else if (!lanesGrid.style.getPropertyValue('--v1-rows')) {
    lanesGrid.style.setProperty('--v1-rows', Math.ceil(cards / 2));
  }
}

function _v1ApplyPaging() {
  const grid = document.getElementById('lanesGrid');
  if (!grid) return;
  // Solo aplica en V1 (no V2 ni V3, que usan cuadrícula compacta)
  if (grid.classList.contains('live-lanes--vertical')) {
    return _v1ResetPaging(grid);
  }
  const cards = Array.from(grid.querySelectorAll('.lane-card'));
  if (cards.length === 0) return _v1ResetPaging(grid);
  if (grid.classList.contains('v1-cols2')) return _v1ApplyPagingCols2(grid, cards);
  // Mostrar todo para medir
  cards.forEach(c => { c.style.display = ''; });
  // ¿Cabe sin scroll? Si sí, no paginar.
  if (grid.scrollHeight <= grid.clientHeight + 1) {
    return _v1ResetPaging(grid);
  }
  // Ordenar visualmente por style.order (set por renderStandings)
  const orderedCards = cards.slice().sort((a, b) => {
    return (parseInt(a.style.order || '0', 10)) - (parseInt(b.style.order || '0', 10));
  });
  // Partir en páginas según altura
  const containerH = grid.clientHeight;
  const cs = getComputedStyle(grid);
  const gap = parseFloat(cs.rowGap || cs.gap) || 0;
  const padding = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  // La cabecera de columnas (PILOTO, VLT…) también ocupa sitio en el contenedor.
  const lh = document.getElementById('lanesHeader');
  const headerH = lh && lh.offsetParent ? lh.offsetHeight + gap : 0;
  const available = containerH - padding - headerH;
  const pages = [];
  let page = [];
  let usedH = 0;
  orderedCards.forEach(c => {
    const h = c.getBoundingClientRect().height + (page.length > 0 ? gap : 0);
    if (usedH + h > available && page.length > 0) {
      pages.push(page);
      page = [];
      usedH = 0;
    }
    page.push(c);
    usedH += h;
  });
  if (page.length > 0) pages.push(page);
  if (pages.length <= 1) return _v1ResetPaging(grid);
  function showPage(idx) {
    cards.forEach(c => { c.style.display = 'none'; });
    pages[idx % pages.length].forEach(c => { c.style.display = ''; });
  }
  _v1Page = _v1Page % pages.length;
  showPage(_v1Page);
  // Crear el temporizador UNA sola vez: antes se recreaba en cada llamada y
  // _v1ApplyPaging se invoca en cada actualización de standings, así que el
  // intervalo se reiniciaba antes de cumplirse y NUNCA rotaba. El callback
  // re-llama a _v1ApplyPaging (recalcula páginas, las tarjetas cambian).
  if (!_v1PageTimer) {
    _v1PageTimer = setInterval(() => {
      _v1Page = _v1Page + 1;
      _v1ApplyPaging();
    }, V1_PAGE_MS);
  }
}

function _v1SchedulePaging() {
  if (_v1ScheduledRAF) return;
  _v1ScheduledRAF = true;
  requestAnimationFrame(() => {
    _v1ScheduledRAF = false;
    _v1ApplyPaging();
  });
}

window.addEventListener('resize', _v1SchedulePaging);

// ── Swap meta/stats ↔ next-lane cada 10s cuando manga finalizada ────────
let _swapRotationTimer = null;
const SWAP_INTERVAL_MS = 6000;
function _startSwapRotation() {
  if (_swapRotationTimer) return;
  document.body.classList.add('swap-show-stats');
  _swapRotationTimer = setInterval(() => {
    const showingNext = document.body.classList.contains('swap-show-next');
    document.body.classList.toggle('swap-show-next', !showingNext);
    document.body.classList.toggle('swap-show-stats', showingNext);
  }, SWAP_INTERVAL_MS);
}
function _stopSwapRotation() {
  if (_swapRotationTimer) { clearInterval(_swapRotationTimer); _swapRotationTimer = null; }
  document.body.classList.remove('swap-show-stats', 'swap-show-next');
}

// ── Flip nombre de equipo ↔ piloto activo: 30s equipo / 10s piloto ──────────
// Solo afecta a tarjetas con piloto asignado (.has-driver). Inocuo si no hay.
let _driverFlipTimer = null;
function _startDriverFlip() {
  if (_driverFlipTimer) return;
  const TEAM_MS = 30000, DRIVER_MS = 10000;
  _driverFlipTimer = setInterval(() => {
    document.body.classList.add('show-driver');
    setTimeout(() => document.body.classList.remove('show-driver'), DRIVER_MS);
  }, TEAM_MS + DRIVER_MS);
}
// Restaurar la vista guardada. El botón siempre se muestra.
function _initViewPicker() {
  const nonRest = (RACE_DATA.lanes || []).filter(l => !l.isRest).length;
  // ?view=1|2|3|4 fuerza la vista sin guardarla (enlaces directos/capturas).
  const qv = new URLSearchParams(location.search).get('view');
  const saved = _winPrefGet(_viewStorageKey());
  if (['1', '2', '3', '4'].includes(qv)) selectView(qv, false);
  else if (saved) selectView(saved);
  else if (nonRest > 8) selectView('3');  // default sensato para muchos carriles
  _initSideStandings();
  // Cerrar con Escape
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeViewPicker();
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _initViewPicker);
} else {
  _initViewPicker();
}

// ── Semaphore ─────────────────────────────────────────────────────────────
// La lógica del semáforo (showSemaphore/semaphoreStep/semaphoreGo + beeps)
// está en /js/semaphore.js. La vista debe cargarlo ANTES de live.js.

// ── Countdown timer ───────────────────────────────────────────────────────────
let remainingMs = RACE_DATA.durationMs;
let lastTickAt  = null;
let timerInt    = null;
let _pendingActionReload = false;  // recarga tras semáforo verde para quien pulsó RESUME
const timerEl   = document.getElementById('raceTimer');
const circuitTimersEl = document.getElementById('circuitTimers');
const statusEl  = document.getElementById('timerStatus');
let warned60 = false;
let warned30 = false;

// Temporizadores POR CIRCUITO (multi-DS). Con un solo circuito se usa el timer
// global (raceTimer). Con varios, se oculta el global y se muestra el tiempo
// restante propio de cada circuito (refleja su GO y sus pausas). Alimentado por
// el payload `circuits` de los eventos tick/standings (resolución 1s, suficiente).
function renderCircuitTimers(circuits) {
  if (!circuitTimersEl || !timerEl) return;
  if (!Array.isArray(circuits) || circuits.length <= 1) {
    circuitTimersEl.hidden = true;
    timerEl.style.display = '';
    // Timer global (1 circuito): verde si corre, rojo si pausado/parado.
    const st = (circuits && circuits[0]) ? circuits[0].status : null;
    timerEl.classList.toggle('live-timer--running', st === 'running');
    timerEl.classList.toggle('live-timer--stopped', st != null && st !== 'running');
    return;
  }
  timerEl.style.display = 'none';
  circuitTimersEl.hidden = false;
  circuits.forEach(c => {
    let el = circuitTimersEl.querySelector(`[data-ci="${c.index}"]`);
    if (!el) {
      el = document.createElement('div');
      el.className = 'circuit-timer';
      el.dataset.ci = c.index;
      el.innerHTML = `<span class="circuit-timer__lbl">C${c.index + 1}</span><span class="circuit-timer__val"></span>`;
      circuitTimersEl.appendChild(el);
    }
    el.querySelector('.circuit-timer__val').textContent = formatRemaining(c.remainingMs);
    el.classList.toggle('circuit-timer--paused',   c.status === 'paused');
    el.classList.toggle('circuit-timer--pending',  c.status === 'pending');
    el.classList.toggle('circuit-timer--finished', c.status === 'finished');
  });
}

// Voz por idioma. Antes era un ternario es/en: con un tercer idioma la voz
// italiana habría leído con acento inglés.
const VOICE_LOCALES = { es: 'es-ES', en: 'en-US', it: 'it-IT' };
function speechLocale() { return VOICE_LOCALES[LANG] || VOICE_LOCALES.es; }

function announceWarning(text) {
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = speechLocale();
  u.rate = 1;
  speechSynthesis.speak(u);
}

function startCountdown(remaining) {
  remainingMs = remaining;
  lastTickAt  = Date.now();
  warned60 = remaining <= 60000;
  warned30 = remaining <= 30000;
  if (timerInt) clearInterval(timerInt);
  timerInt = setInterval(() => {
    const now     = Date.now();
    const elapsed = now - lastTickAt;
    lastTickAt    = now;
    remainingMs   = Math.max(0, remainingMs - elapsed);
    timerEl.textContent = formatRemaining(remainingMs);

    if (!warned60 && remainingMs <= 60000) {
      warned60 = true;
      announceWarning(I18N.t('client.js.queda_1_minuto'));
    }
    if (!warned30 && remainingMs <= 30000) {
      warned30 = true;
      announceWarning(I18N.t('client.js.quedan_30_segundos'));
    }

    if (remainingMs <= 0) {
      clearInterval(timerInt);
      timerInt = null;
      statusEl.innerHTML = `<span class="status-text status-text--finished">${I18N.t('client.common.finalizada_2')}</span>`;
      document.body.classList.add('manga-finished');
      _startSwapRotation();
    }
  }, 250);
}

// ── Previous-manga lap totals (race cumulative base per lane) ─────────────────
const prevLapCountMap = {};
// Tiempo (ms de manga) del último cruce de cada carril en la manga actual.
// Sirve para desempatar el líder de vueltas de la manga: a igual VLT, va
// delante quien cruzó antes (menor elapsed). Se rellena en el evento 'lap' y
// se reinicia solo, porque manga:started recarga la página.
const mangaCrossMs = {};
RACE_DATA.lanes.forEach(l => { prevLapCountMap[l.lane] = l.prevLapCount || 0; });
function getTotalLaps(lane, lapCount) { return (prevLapCountMap[lane] || 0) + lapCount; }

// Rest lanes for this manga (teams/drivers sitting out)
const restLanes = RACE_DATA.lanes.filter(l => l.isRest);

// ── Lane cards ────────────────────────────────────────────────────────────────
const lanesGrid = document.getElementById('lanesGrid');
const laneLabel = '';

// Líneas separadoras entre filas de la rejilla V2/V3 (ver fitVerticalGrid).
// Son DIVs propios, hermanos de las tarjetas dentro de #lanesGrid, en vez de
// un borde en cada tarjeta: las tarjetas tienen overflow:hidden, así que
// una línea pegada a su borde queda recortada o se confunde con el propio
// borde de color de la tarjeta. Al ser elementos independientes posicionados
// a mano en mitad del hueco entre filas, se ven como una línea suelta de un
// extremo a otro de la rejilla.
function renderRowDividers(pad, gap, cardH, rows) {
  const need = Math.max(0, rows - 1);
  const existing = Array.from(lanesGrid.children).filter(el => el.classList.contains('lv-row-divider'));
  while (existing.length < need) {
    const d = document.createElement('div');
    d.className = 'lv-row-divider';
    lanesGrid.appendChild(d);
    existing.push(d);
  }
  while (existing.length > need) existing.pop().remove();
  existing.forEach((d, k) => {
    const top = pad + (k + 1) * cardH + k * gap + gap / 2 - 2;   // -2 = mitad del alto de la línea (4px), para centrarla en el gap
    d.style.top = top.toFixed(1) + 'px';
  });
}
function clearRowDividers() {
  if (!lanesGrid) return;
  Array.from(lanesGrid.children).filter(el => el.classList.contains('lv-row-divider')).forEach(d => d.remove());
}

// Texto legible encima del color del carril (los colores son personalizables).
function laneInk(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return '#fff';
  const lin = (i) => {
    const v = parseInt(m[1].slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return (0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4)) > 0.4 ? '#000' : '#fff';
}

function buildCard(lane) {
  const card = document.createElement('div');
  card.className = 'lane-card' + (lane.isRest ? ' is-rest' : '');
  card.id = `card-${lane.cardId || lane.lane}`;
  card.dataset.rfxKey = lane.cardId || lane.lane;   // key estable para ReorderFX (ver sortCards)
  card.style.setProperty('--card-color', lane.color);
  card.style.setProperty('--card-ink', laneInk(lane.color));

  if (lane.isRest) {
    if (lane.finished) card.classList.add('is-final');
    const restTotal = lane.prevLapCount || 0;
    // FINAL: ya corrió todas sus mangas (fuera de la rueda de descansos).
    const posLabel = lane.finished
      ? 'FINAL'
      : (lane.restPos && lane.restTotal)
        ? `${I18N.t('client.common.descanso')} ${lane.restPos}/${lane.restTotal}`
        : (I18N.t('client.js.descansando'));
    const icon = lane.finished ? '🏁' : '💤';
    card.innerHTML = `
      <div class="lane-card__rest-head">
        <span class="lane-card__rest-icon">${icon}</span>
        <span class="lane-card__pos" id="card-pos-${lane.cardId || lane.lane}"></span>
      </div>
      <div class="lane-card__rest-name">${flagHtml(lane.country)}${teamHtml(lane.name, lane.categoria)}</div>
      <div class="lane-card__rest-laps" id="card-rest-laps-${lane.cardId || lane.lane}">${restTotal}</div>
      <div class="lane-card__rest-label">${posLabel}</div>`;
    return card;
  }

  const initTotal = getTotalLaps(lane.lane, lane.lapCount ?? 0);
  card.innerHTML = `
    <div class="lane-card__col lane-card__col--name">
      <div class="lane-card__label">
        <span class="lane-card__track-text">${I18N.t('client.js.pista')}</span>
        <span class="lane-card__lane-num">${lane.lane}</span>
      </div>
      <div class="lane-card__name-row">
        <span class="lane-card__pos" id="card-pos-${lane.lane}"></span>
        <span class="lane-card__trend" id="card-trend-${lane.lane}">
          <span class="lane-card__trend-up"></span>
          <span class="lane-card__trend-down"></span>
        </span>
        <span class="lane-card__name"><span class="lane-card__name-scroll">${flagHtml(lane.country)}${teamHtml(lane.name, lane.categoria)}</span></span>
        <span class="lane-card__chips">
          <span class="lane-card__exit" id="card-exit-${lane.lane}" hidden title="${I18N.t('client.common.salidas')}">
            ⚠️<span class="lane-card__exit-count" id="card-exit-count-${lane.lane}"></span>
          </span>
          <span class="lane-card__pit" id="card-pit-${lane.lane}" hidden title="Pit-stop">
            🔧<span class="lane-card__pit-count" id="card-pit-count-${lane.lane}"></span><span class="lane-card__pit-total" id="card-pit-total-${lane.lane}"></span>
          </span>
          <span class="lane-card__tire" id="card-tire-${lane.lane}" hidden title="${I18N.t('client.js.cambios_de_neumatico')}">
            🛞<span class="lane-card__tire-count" id="card-tire-count-${lane.lane}"></span><span class="lane-card__tire-max" id="card-tire-max-${lane.lane}"></span>
          </span>
          <span class="lane-card__no-driver">${I18N.t('client.js.sin_piloto')}</span>
        </span>
      </div>
      <div class="lane-card__driver-row" id="card-driver-${lane.lane}"></div>
      <div class="lane-card__drive" id="card-drive-${lane.lane}" hidden>
        <span class="lane-card__drive-bar"><span class="lane-card__drive-fill" id="card-drive-fill-${lane.lane}"></span></span>
        <span class="lane-card__drive-time" id="card-drive-time-${lane.lane}"></span>
      </div>
    </div>

    <div class="lane-card__col lane-card__col--laps" data-col="vlt">
      <div class="lane-card__col-label">${I18N.t('client.common.vlt')}</div>
      <div class="lane-card__laps" id="card-laps-${lane.lane}">${lane.lapCount ?? 0}</div>
    </div>

    <div class="lane-card__col lane-card__col--total" data-col="total">
      <div class="lane-card__col-label">${I18N.t('client.common.total')}</div>
      <div class="lane-card__col-val" id="card-total-${lane.lane}">${initTotal}</div>
    </div>

    <div class="lane-card__col lane-card__col--last" data-col="ultima">
      <div class="lane-card__col-label">${I18N.t('client.js.ultima')}</div>
      <div class="lane-card__col-val" id="card-last-${lane.lane}">${formatMs(lane.lastLapMs)}</div>
      <span class="lane-card__last-tag" id="card-last-tag-${lane.lane}" hidden></span>
    </div>

    <div class="lane-card__col lane-card__col--best" data-col="mejor">
      <div class="lane-card__col-label">${I18N.t('client.common.mejor')}</div>
      <div class="lane-card__col-val lane-card__col-val--best" id="card-best-${lane.lane}">${formatMs(lane.bestLapMs)}</div>
    </div>

    <div class="lane-card__col lane-card__col--avg" data-col="media">
      <div class="lane-card__col-label">${I18N.t('client.common.media')}</div>
      <div class="lane-card__col-val lane-card__col-val--avg" id="card-avg-${lane.lane}">${formatMs(lane.avgLapMs)}</div>
    </div>

    <div class="lane-card__col lane-card__col--delta" data-col="delta">
      <div class="lane-card__col-label">${I18N.t('client.common.gap_v')}</div>
      <div class="lane-card__col-val lane-card__col-val--delta" id="card-delta-${lane.lane}">—</div>
    </div>

`;
  return card;
}

function renderNextLaneHints() {
  // Carrera ACABADA (última manga finalizada): la columna PRÓX = FINAL para
  // todos los que corrían (ya no tienen próxima manga). Los que descansaban ya
  // salen como FINAL en su propio card.
  if (RACE_DATA.raceOver) {
    document.querySelectorAll('#lanesGrid .lane-card:not(.is-rest)').forEach(card => {
      if (card.querySelector('.next-lane-badge')) return;
      appendFinalBadge(card);
    });
    return;
  }
  const map = RACE_DATA.nextLaneByLane || {};
  Object.entries(map).forEach(([cardKey, info]) => {
    const card = document.getElementById(`card-${cardKey}`);
    if (!card) return;
    if (card.querySelector('.next-lane-badge')) return;
    appendNextLaneBadge(card, info);
  });
}

function appendFinalBadge(card) {
  const badge = document.createElement('div');
  badge.className = 'next-lane-badge next-lane-badge--final';
  badge.innerHTML = `<span class="next-lane-arrow">🏁</span> <strong>FINAL</strong>`;
  card.appendChild(badge);
}

function appendNextLaneBadge(card, info) {
  const badge = document.createElement('div');
  if (info && info.rest) {
    badge.className = 'next-lane-badge next-lane-badge--rest';
    const tail = info.total ? `${info.pos}/${info.total}` : '';
    badge.innerHTML = `<span class="next-lane-arrow">→</span> <strong>${I18N.t('client.common.descanso')}${tail ? ' ' + tail : ''}</strong>`;
  } else if (info && info.lane != null) {
    badge.className = 'next-lane-badge';
    badge.innerHTML = `<span class="next-lane-arrow">→</span> ${I18N.t('client.common.carril')} <strong>${info.lane}</strong>`;
  } else {
    // Fallback for legacy emission ('rest' string or bare number)
    if (info === 'rest') {
      badge.className = 'next-lane-badge next-lane-badge--rest';
      badge.innerHTML = `<span class="next-lane-arrow">→</span> <strong>${I18N.t('client.common.descanso')}</strong>`;
    } else {
      badge.className = 'next-lane-badge';
      badge.innerHTML = `<span class="next-lane-arrow">→</span> ${I18N.t('client.common.carril')} <strong>${info}</strong>`;
    }
  }
  card.appendChild(badge);
}

function initCards() {
  const activeLaneCount = RACE_DATA.lanes.filter(l => !l.isRest).length;
  // Por defecto: hasta 8 carriles → vista horizontal (filas anchas).
  //              más de 8         → tarjetas.
  // El botón "🖼 Vista" del header abre el picker para cambiarlo.
  if (activeLaneCount > 8) {
    lanesGrid.classList.add('live-lanes--vertical');
  }
  lanesGrid.style.setProperty('--lanes', activeLaneCount);
  // Ajustes → «Orden del directo» por vueltas reales: el Gap V (distancia en
  // la clasificación ESTIMADA) no cuadra con ese orden y se oculta.
  document.body.classList.toggle('live-order-laps', RACE_DATA.liveOrder === 'laps');
  // Reservar la línea del piloto aunque algún carril no haya fichado.
  lanesGrid.classList.toggle('live-lanes--drivers', !!RACE_DATA.driverControl);
  // Segunda cabecera de columnas para V1 a dos columnas (v1-cols2).
  const lh = document.getElementById('lanesHeader');
  if (lh && !document.getElementById('lanesHeader2')) {
    const lh2 = lh.cloneNode(true);
    lh2.id = 'lanesHeader2';
    lh2.classList.add('lanes-header--2');
    lh.after(lh2);
  }

  RACE_DATA.lanes.forEach(lane => {
    lanesGrid.appendChild(buildCard(lane));
    if (!lane.isRest) setActiveDriver(lane.lane, lane.activeDriver);
  });
  // Flip nombre↔piloto en filas con piloto asignado; con control de pilotos
  // el piloto ya va fijo en su propia línea (live-lanes--drivers).
  if (!RACE_DATA.driverControl) _startDriverFlip();
  // Mide los nombres una vez montadas las tarjetas (marquesina si no caben)
  setTimeout(() => window.refreshLaneMarquees?.(), 50);
  if (RACE_DATA.mangaStatus === 'finished') {
    document.body.classList.add('manga-finished');
    renderNextLaneHints();
    _startSwapRotation();
  }
  // Defer una vez para que el layout esté listo
  requestAnimationFrame(() => fitLaneCards());
}

function updateCard(lane, lapCount, lastLapMs, bestLapMs, avgLapMs, exitCount) {
  const lapsEl  = document.getElementById(`card-laps-${lane}`);
  const lastEl  = document.getElementById(`card-last-${lane}`);
  const bestEl  = document.getElementById(`card-best-${lane}`);
  const avgEl   = document.getElementById(`card-avg-${lane}`);
  const totalEl = document.getElementById(`card-total-${lane}`);
  const exitsEl = document.getElementById(`card-exits-${lane}`);
  const deltaEl = document.getElementById(`card-delta-${lane}`);
  if (lapsEl)  lapsEl.textContent  = lapCount;
  if (lastEl)  lastEl.textContent  = formatMs(lastLapMs);
  if (bestEl)  bestEl.textContent  = formatMs(bestLapMs);
  if (avgEl && avgLapMs != null) avgEl.textContent = formatMs(avgLapMs);
  if (totalEl) totalEl.textContent = getTotalLaps(lane, lapCount);
  if (exitsEl) {
    exitsEl.textContent = exitCount ?? 0;
    exitsEl.classList.toggle('lane-card__col-val--exits-active', (exitCount ?? 0) > 0);
  }
  // El Δ de la tarjeta ya NO es la consistencia (media−mejor): ahora muestra el
  // "Gap V" REAL (vueltas ya corridas de distancia respecto al que va delante
  // ahora mismo, entre vecinos del orden PROYECTADO). Lo rellena sortCards()
  // tras renderProjected, que es quien fija ese orden y las P.x.
  _lastLapState[lane] = { lastLapMs, bestLapMs, avgLapMs };
  paintLastLap(lane);
}

// Color y etiqueta de la ÚLTIMA vuelta. Además de los colores de ultColor
// (verde = su mejor vuelta, sin etiqueta): morado con «RÉCORD CARRERA» si es
// el récord de la carrera, y azul con «BOXES» si fue una parada (si no, la
// parada saldría en rojo como una vuelta lenta). La etiqueta solo se ve en
// las tarjetas.
const _lastLapState = {};   // lane → { lastLapMs, bestLapMs, avgLapMs }
const _pitLapMs     = {};   // lane → tiempo de la última vuelta que fue parada
function paintLastLap(lane) {
  const s = _lastLapState[lane];
  const lastEl = document.getElementById(`card-last-${lane}`);
  const tagEl  = document.getElementById(`card-last-tag-${lane}`);
  if (!s || !lastEl) return;
  const ms = s.lastLapMs;
  let color = ultColor(ms, s.bestLapMs, s.avgLapMs);
  let tag = null;
  if (ms != null && _pitLapMs[lane] === ms) {
    color = 'pit'; tag = I18N.t('client.js.boxes');
  } else if (ms != null && ms === _raceRecordMs() && _raceBestLaps[lane]?.bestLapMs === ms) {
    color = 'purple'; tag = I18N.t('client.js.record_carrera');
  }
  _setLvColor(lastEl, color);
  lastEl.parentElement.classList.toggle('has-tag', !!tag);
  if (tagEl) {
    tagEl.hidden = !tag;
    tagEl.textContent = tag || '';
    tagEl.className = 'lane-card__last-tag' + (tag ? ' lane-card__last-tag--' + color : '');
  }
}
function _raceRecordMs() {
  let min = null;
  Object.values(_raceBestLaps).forEach(b => {
    if (b && b.bestLapMs != null && (min == null || b.bestLapMs < min)) min = b.bestLapMs;
  });
  return min;
}


function flashCard(lane, isExit) {
  const el = document.getElementById(`card-${lane}`);
  if (!el) return;
  el.classList.remove('flash', 'exit-flash');
  void el.offsetWidth;
  el.classList.add(isExit ? 'exit-flash' : 'flash');
}

// Un aviso junto al nombre (⚠ 🔧 🛞) que aparece o gana una cifra a media
// manga le quita sitio al nombre: hay que recalcular las filas (V1), si no el
// nombre se queda cortado con «…» hasta el siguiente ajuste.
let _badgeRefitRaf = 0;
function _badgeSig(wrap, num) { return (wrap.hidden ? '0' : '1') + num.textContent.length; }
function _refitIfBadgeChanged(before, wrap, num) {
  if (before === _badgeSig(wrap, num) || _badgeRefitRaf) return;
  _badgeRefitRaf = requestAnimationFrame(() => {
    _badgeRefitRaf = 0;
    if (typeof fitLaneCards === 'function') fitLaneCards();
  });
}

// Show 🔧 next to the lane name once a pit-stop happens. The icon stays
// visible for the rest of the manga; if more than one pit-stop occurs, an
// "+N" suffix is appended where N = total pit-stops − 1.
function updatePitIndicator(lane, count) {
  const wrap = document.getElementById(`card-pit-${lane}`);
  const num  = document.getElementById(`card-pit-count-${lane}`);
  if (!wrap || !num) return;
  const _sig = _badgeSig(wrap, num);
  if (!count || count <= 0) {
    wrap.hidden = true;
    num.textContent = '';
    _refitIfBadgeChanged(_sig, wrap, num);
    return;
  }
  wrap.hidden = false;
  num.textContent = count > 1 ? `+${count - 1}` : '';
  const total = document.getElementById(`card-pit-total-${lane}`);
  if (total) total.textContent = `PIT ${count}`;
  _refitIfBadgeChanged(_sig, wrap, num);
}

// Resalta un aviso de la tarjeta (parada recién hecha, neumáticos recién
// cambiados) durante CHIP_RECENT_MS: en una pantalla de 24 carriles, el
// número solo no dice qué ha pasado ahora mismo.
const CHIP_RECENT_MS = 45000;
const _chipTimers = {};
function flashChip(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('is-recent');
  clearTimeout(_chipTimers[id]);
  _chipTimers[id] = setTimeout(() => el.classList.remove('is-recent'), CHIP_RECENT_MS);
}

// Badge ⚠️ pequeño junto al nombre con el nº de salidas de la manga — mismo
// estilo compacto que el indicador 🔧 de pit-stop. Muestra el total de salidas.
function updateExitIndicator(lane, count) {
  const wrap = document.getElementById(`card-exit-${lane}`);
  const num  = document.getElementById(`card-exit-count-${lane}`);
  if (!wrap || !num) return;
  const _sig = _badgeSig(wrap, num);
  if (!count || count <= 0) {
    wrap.hidden = true;
    num.textContent = '';
    _refitIfBadgeChanged(_sig, wrap, num);
    return;
  }
  wrap.hidden = false;
  num.textContent = count;
  _refitIfBadgeChanged(_sig, wrap, num);
}

// Badge 🛞 con el nº de cambios de neumático del equipo en la carrera. A
// diferencia de pit/salidas (que vienen del cronometraje), se alimenta del
// control de neumáticos vía `refreshTireIndicators()`. Destella al aumentar.
let _tireUsedByLane = {};
function updateTireIndicator(lane, used, allowance) {
  const wrap = document.getElementById(`card-tire-${lane}`);
  const num  = document.getElementById(`card-tire-count-${lane}`);
  if (!wrap || !num) return;
  const max = document.getElementById(`card-tire-max-${lane}`);
  if (max) max.textContent = allowance ? `/${allowance}` : '';
  const _sig = _badgeSig(wrap, num);
  if (!used || used <= 0) {
    wrap.hidden = true;
    num.textContent = '';
    _tireUsedByLane[lane] = 0;
    _refitIfBadgeChanged(_sig, wrap, num);
    return;
  }
  wrap.hidden = false;
  num.textContent = used;
  if ((_tireUsedByLane[lane] || 0) < used) {
    wrap.classList.remove('tire-flash');
    void wrap.offsetWidth;               // reinicia la animación
    wrap.classList.add('tire-flash');
    // En la carga inicial no hay «cambio reciente», solo el estado.
    if (_tireUsedByLane[lane] != null) flashChip(`card-tire-${lane}`);
  }
  _tireUsedByLane[lane] = used;
  _refitIfBadgeChanged(_sig, wrap, num);
}

// Refetchea el estado de neumáticos y repinta los badges. El cruce tarjeta↔
// equipo se hace por NOMBRE (standings no emite team_id, pero el nombre sale
// de teams.name en ambos lados). Solo corre si la carrera lleva control.
function refreshTireIndicators() {
  if (!RACE_DATA.tireControl) return;
  fetch(`/races/${RACE_DATA.raceId}/tires.json`)
    .then(r => r.json())
    .then(d => {
      if (!d.ok || !d.summary) return;
      const usedByName = {};
      d.summary.teams.forEach(t => { usedByName[t.name] = t.used; });
      (RACE_DATA.lanes || []).forEach(l => {
        if (l.isRest) return;
        updateTireIndicator(l.lane, usedByName[l.name] || 0, d.summary.allowance || 0);
      });
    })
    .catch(() => {});
}

// ── Sidebar standings ─────────────────────────────────────────────────────────
const standingsBody = document.getElementById('standingsBody');
const projectedBody = document.getElementById('projectedBody');

// Carousel: when more rows than fit, rotate visible window every N seconds.
const STANDINGS_PAGE_MS = 20000;
let standingsPage = 0;
let standingsTimer = null;

// Compute how many rows fit in the visible area without scrolling. Returns
// `null` when there's no overflow at all (i.e. carousel is not needed).
function computeStandingsPageSize() {
  if (!projectedBody) return null;
  const container = projectedBody.closest('.live-panel__body') || projectedBody.parentElement;
  if (!container) return null;
  const rows = Array.from(projectedBody.querySelectorAll('tr.srow'));
  rows.forEach(r => { r.style.display = ''; });
  if (rows.length === 0) return null;
  if (container.scrollHeight <= container.clientHeight + 1) return null;
  // Filas que caben ENTERAS (medidas una a una: no todas miden igual).
  const bottom = container.getBoundingClientRect().bottom + 0.5;
  let pageSize = 0;
  while (pageSize < rows.length && rows[pageSize].getBoundingClientRect().bottom <= bottom) pageSize++;
  pageSize = Math.max(1, pageSize);
  return pageSize < rows.length ? pageSize : null;
}

function paintStandingsPage() {
  const rows = Array.from(projectedBody.querySelectorAll('tr.srow'));
  const pageSize = computeStandingsPageSize();
  if (pageSize == null) {
    rows.forEach(r => { r.style.display = ''; });
    if (standingsTimer) { clearInterval(standingsTimer); standingsTimer = null; }
    standingsPage = 0;
    return false;
  }
  const pages = Math.ceil(rows.length / pageSize);
  if (standingsPage >= pages) standingsPage = 0;
  const start = standingsPage * pageSize;
  const end = start + pageSize;
  rows.forEach((r, i) => { r.style.display = (i >= start && i < end) ? '' : 'none'; });
  return true;
}

function applyStandingsCarousel() {
  if (!projectedBody) return;
  // Defer so the freshly-set innerHTML has been laid out; otherwise
  // scrollHeight/offsetHeight may read stale values.
  setTimeout(() => {
    fitSidebarTable();
    const active = paintStandingsPage();
    if (active && !standingsTimer) {
      standingsTimer = setInterval(() => {
        const rows = Array.from(projectedBody.querySelectorAll('tr.srow'));
        const pageSize = computeStandingsPageSize();
        if (pageSize == null) {
          rows.forEach(r => { r.style.display = ''; });
          clearInterval(standingsTimer); standingsTimer = null; standingsPage = 0;
          return;
        }
        const pages = Math.ceil(rows.length / pageSize);
        standingsPage = (standingsPage + 1) % pages;
        paintStandingsPage();
      }, STANDINGS_PAGE_MS);
    }
  }, 50);
}

window.addEventListener('resize', () => {
  if (projectedBody) { fitSidebarTable(); paintStandingsPage(); }
  fitLaneCards();
});

// ── Autofit lane cards (área central) ────────────────────────────────────────
// Calcula los tamaños de fuente de las tarjetas para que TODO el contenido
// quepa horizontal y verticalmente dentro de #lanesGrid. Toma el mínimo entre
// el factor altura (alto disponible / nº carriles) y el factor ancho (cada
// columna numérica debe caber tipo "11.06" / "+0.00").
function fitLaneCards() {
  if (!lanesGrid) return;
  const root = document.documentElement;
  const W = lanesGrid.clientWidth;
  const H = lanesGrid.clientHeight;
  if (W <= 0 || H <= 0) return;

  // Modo vertical (>8 carriles): el grid es una rejilla de columnas. Calculamos
  // el nº de columnas y el alto de fila para que TODAS las tarjetas llenen la
  // pantalla (sin franja negra ni scroll) y escalamos la fuente al tamaño real
  // de la tarjeta. Limpiamos las vars del modo horizontal.
  if (lanesGrid.classList.contains('live-lanes--vertical')) {
    root.style.removeProperty('--ln-font-num');
    root.style.removeProperty('--ln-font-label');
    root.style.removeProperty('--ln-font-name');
    root.style.removeProperty('--ln-font-lanenum');
    root.style.removeProperty('--ln-font-track');
    fitVerticalGrid(root, W, H);
    return;
  }
  // Modo horizontal: deshacemos cualquier rejilla inline que dejara el vertical.
  lanesGrid.style.removeProperty('grid-template-columns');
  lanesGrid.style.removeProperty('grid-auto-rows');
  lanesGrid.style.removeProperty('align-content');
  lanesGrid.style.removeProperty('overflow-y');
  root.style.removeProperty('--lv-scale');
  clearRowDividers();
  _v1UseTwoCols(W, H);

  // Modo horizontal (V1): una fila por carril. Todo se mide en el DOM real
  // (ancho de fila, chips, nombres, fuente computada) y con canvas.measureText
  // (ancho del texto más largo posible por columna), así ninguna cifra pisa a
  // su vecina a ningún tamaño. Prioridad TicTac: el nombre primero; las cifras
  // llevan un techo de tamaño para no comerse el ancho.
  _fitV1Rows(root, W, H);
}

// Columnas numéricas de V1: data-col (compartido por cabecera y celdas) y la
// plantilla mínima a reservar ('8' = dígito más ancho). Si un valor real crece
// (p. ej. TOTAL pasa de 999 a 1000) se re-ajusta (ver _v1CheckGrowth).
const V1_NUM_COLS = [
  { col: 'vlt',    tpl: '888'   },
  { col: 'total',  tpl: '888'   },
  { col: 'ultima', tpl: '88.88' },
  { col: 'mejor',  tpl: '88.88' },
  { col: 'media',  tpl: '88.88' },
  { col: 'delta',  tpl: '-8.88' },
];
const V1_NUM_MAX_PX  = 56;   // techo de las cifras (antes ~58px fijos por vh)
const V1_NUM_MIN_PX  = 14;
const V1_NAME_MAX_PX = 44;
const V1_NAME_MIN_PX = 15;
const V1_NAME_MIN_PX_COLS2 = 10;
// Fila muy estrecha (media pantalla + clasificación al lado): si ni con las
// cifras al mínimo le queda sitio al nombre, se ocultan columnas en este
// orden (Gap V también está en la clasificación; VLT queda dentro de TOTAL).
const V1_AUTO_HIDE = ['delta', 'vlt', 'ultima'];
let _v1TplLen = {};          // longitud de plantilla usada en el último ajuste
let _v1Canvas = null;

function _v1Tpl(text) { return String(text || '').trim().replace(/\d/g, '8'); }

// Ancho en px por cada px de font-size de `text` con la fuente real de `el`
// (incluye letter-spacing, que canvas no aplica por defecto).
function _v1TextWPerPx(el, text) {
  const cs = getComputedStyle(el);
  if (!_v1Canvas) _v1Canvas = document.createElement('canvas');
  const ctx = _v1Canvas.getContext('2d');
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} 100px ${cs.fontFamily}`;
  const fs = parseFloat(cs.fontSize) || 16;
  const lsEm = (parseFloat(cs.letterSpacing) || 0) / fs;
  return ctx.measureText(text).width / 100 + lsEm * text.length;
}

// Ancho del contenido de un elemento, independiente del ancho de su caja.
function _v1ContentW(el) {
  const r = document.createRange();
  r.selectNodeContents(el);
  return r.getBoundingClientRect().width;
}

function _fitV1Rows(root, W, H, pass = 0, autoHide = 0) {
  ['--ln-font-num', '--ln-font-label', '--ln-font-name', '--ln-font-lanenum', '--ln-font-track']
    .forEach(p => root.style.removeProperty(p));
  V1_AUTO_HIDE.forEach((c, i) => lanesGrid.classList.toggle('v1-hide-' + c, i < autoHide));
  const cards = Array.from(lanesGrid.querySelectorAll('.lane-card'));
  const racing = cards.filter(c => !c.classList.contains('is-rest'));
  // Referencia = una fila visible (la paginación oculta las de otras páginas).
  const ref = racing.find(c => c.offsetParent) || null;
  if (!ref) return;

  const gcs = getComputedStyle(lanesGrid);
  const rowGap = parseFloat(gcs.rowGap) || 0;
  const header = document.getElementById('lanesHeader');
  const headerH = header && header.offsetParent ? header.offsetHeight : 0;
  const availH = H - (parseFloat(gcs.paddingTop) || 0) - (parseFloat(gcs.paddingBottom) || 0) - headerH;

  // Alto de fila: si no caben todas respetando el min-height CSS, la
  // paginación de V1 mostrará solo las que caben → se dimensiona para esas.
  const ccs = getComputedStyle(ref);
  const minH = parseFloat(ccs.minHeight) || 46;
  const fitRows = Math.max(1, Math.floor((availH + rowGap) / (minH + rowGap)));
  const nRows = lanesGrid.classList.contains('v1-cols2') ? Math.ceil(cards.length / 2) : cards.length;
  const shown = Math.min(Math.max(1, nRows), fitRows);
  const cardH = Math.max(minH, (availH - rowGap * (shown - 1)) / shown);
  const padV = (parseFloat(ccs.paddingTop) || 0) + (parseFloat(ccs.paddingBottom) || 0)
             + (parseFloat(ccs.borderTopWidth) || 0) + (parseFloat(ccs.borderBottomWidth) || 0);
  const fontByHeight = ((cardH - padV) / 1.1) * 0.82;

  // Ancho útil de la fila (sin padding ni bordes).
  const rowW = ref.clientWidth - (parseFloat(ccs.paddingLeft) || 0) - (parseFloat(ccs.paddingRight) || 0);
  if (rowW <= 0) return;

  // Columnas visibles (el usuario puede ocultar algunas): ancho por px de
  // fuente de su texto más ancho posible + ancho mínimo de su rótulo.
  const cols = [];
  V1_NUM_COLS.forEach(def => {
    const cell = ref.querySelector(`.lane-card__col[data-col="${def.col}"]`);
    if (!cell || getComputedStyle(cell).display === 'none') return;
    const valEl = cell.querySelector('.lane-card__laps, .lane-card__col-val');
    if (!valEl) return;
    const tpls = new Set([def.tpl]);
    racing.forEach(c => {
      const v = c.querySelector(`.lane-card__col[data-col="${def.col}"] .lane-card__laps, .lane-card__col[data-col="${def.col}"] .lane-card__col-val`);
      if (v) tpls.add(_v1Tpl(v.textContent));
    });
    let wpp = 0, len = 0;
    tpls.forEach(t => { wpp = Math.max(wpp, _v1TextWPerPx(valEl, t)); len = Math.max(len, t.length); });
    _v1TplLen[def.col] = len;
    // Rótulo de la cabecera: su fuente escala con la cifra (--v1-lh-font).
    const lh = header && header.querySelector(`.lh-col[data-col="${def.col}"]`);
    const lhFs = lh ? (parseFloat(getComputedStyle(lh).fontSize) || 12) : 12;
    const labelWpp = lh && lh.offsetParent ? _v1ContentW(lh) / lhFs : 0;
    // +12%: margen para cifras tabulares (canvas mide las proporcionales) y aire.
    cols.push({ col: def.col, wpp: wpp * 1.12 + 0.16, labelWpp });
  });
  const lhFontOf = f => Math.max(10, Math.min(13.6, f * 0.4));
  const colW = (c, f) => Math.max(Math.ceil(c.wpp * f), c.labelWpp ? Math.ceil(c.labelWpp * lhFontOf(f)) + 6 : 0);

  // Columna PRÓX./FINAL (manga terminada): contenido del badge más ancho.
  let nextW = 0;
  if (document.body.classList.contains('manga-finished')) {
    nextW = 80;
    cards.forEach(c => {
      const b = c.querySelector('.next-lane-badge');
      if (!b) return;
      const bcs = getComputedStyle(b);
      const extra = (parseFloat(bcs.paddingLeft) || 0) + (parseFloat(bcs.paddingRight) || 0)
                  + (parseFloat(bcs.borderLeftWidth) || 0) + (parseFloat(bcs.borderRightWidth) || 0);
      nextW = Math.max(nextW, Math.ceil(_v1ContentW(b) + extra) + 4);
    });
  }

  // Lo que necesita el nombre: chips (P.x, flechas, carril) + avisos + texto.
  // Chips medidos en las filas visibles; el texto, con canvas en TODAS (las
  // de otras páginas también, aunque estén ocultas).
  let prefixW = 0, refPrefixW = 0, nameWpp = 0;
  const refName = ref.querySelector('.lane-card__name');
  racing.forEach(c => {
    const nameCol = c.querySelector('.lane-card__col--name');
    if (!nameCol) return;
    if (c.offsetParent) {
      const ngap = parseFloat(getComputedStyle(nameCol).columnGap) || 0;
      let fixed = 0, n = 0;
      nameCol.querySelectorAll('.lane-card__pos, .lane-card__trend, .lane-card__label, .lane-card__pit, .lane-card__exit, .lane-card__tire')
        .forEach(e => { if (e.offsetParent && !e.hidden) { fixed += e.getBoundingClientRect().width; n++; } });
      prefixW = Math.max(prefixW, fixed + ngap * n);
      if (c === ref) refPrefixW = fixed + ngap * n;
    }
    const scroll = c.querySelector('.lane-card__name-scroll');
    if (scroll && refName) {
      const flagEm = scroll.querySelector('.lane-flag') ? 1.6 : 0;
      nameWpp = Math.max(nameWpp, _v1TextWPerPx(refName, scroll.textContent.trim()) + flagEm);
    }
  });

  // Mayor tamaño de cifra f que deja sitio al nombre (entero, hasta el 55% de
  // la fila; nunca menos del 30%). Todo crece con f → búsqueda binaria.
  // A dos columnas caben TODOS los equipos a la vez: filas más bajas, así que
  // el nombre puede bajar más; con el piloto en 2ª línea, el nombre cede alto.
  const cols2 = lanesGrid.classList.contains('v1-cols2');
  const nameMinPx = cols2 ? V1_NAME_MIN_PX_COLS2 : V1_NAME_MIN_PX;
  const nameHFrac = lanesGrid.classList.contains('live-lanes--drivers') ? 0.42 : 0.46;
  const nameMinW = Math.max(rowW * 0.30, prefixW + nameMinPx * 6);
  const nameMaxW = rowW * 0.55;
  const nameFontOf = f => Math.max(nameMinPx, Math.min(V1_NAME_MAX_PX, f * 0.8, cardH * nameHFrac));
  const gapOf = f => Math.round(Math.max(5, Math.min(18, f * 0.25)));
  const nGaps = cols.length + (nextW ? 1 : 0);
  const nameNeedOf = f => prefixW + nameWpp * nameFontOf(f) * 1.04 + 16;
  const numsWOf = f => cols.reduce((s, c) => s + colW(c, f), 0);
  const fits = f => numsWOf(f) + nextW + gapOf(f) * nGaps
                  + Math.min(nameMaxW, Math.max(nameMinW, nameNeedOf(f))) <= rowW;
  let lo = V1_NUM_MIN_PX, hi = Math.max(V1_NUM_MIN_PX, Math.min(fontByHeight, V1_NUM_MAX_PX));
  if (!fits(V1_NUM_MIN_PX) && autoHide < V1_AUTO_HIDE.length && pass === 0) {
    return _fitV1Rows(root, W, H, 0, autoHide + 1);
  }
  if (fits(hi)) lo = hi;
  else for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
  const fontPx = lo;
  const gapPx = gapOf(fontPx);

  // El nombre se queda con el resto; si no cabe entero se reduce hasta un 20%
  // y, por debajo, la marquesina lo muestra completo.
  let namePx = nameFontOf(fontPx);
  const nameLeft = rowW - numsWOf(fontPx) - nextW - gapPx * nGaps;
  if (nameWpp > 0 && nameNeedOf(fontPx) > nameLeft) {
    const fitPx = (nameLeft - prefixW - 16) / (nameWpp * 1.04);
    namePx = Math.max(nameMinPx, Math.min(namePx, Math.max(fitPx, namePx * 0.8)));
  }

  const set = (k, v) => lanesGrid.style.setProperty(k, v);
  set('--v1-num-font', fontPx.toFixed(1) + 'px');
  set('--v1-name-font', namePx.toFixed(1) + 'px');
  set('--v1-gap', gapPx + 'px');
  set('--v1-lh-font', lhFontOf(fontPx).toFixed(1) + 'px');
  cols.forEach(c => set(`--v1-w-${c.col}`, colW(c, fontPx) + 'px'));
  set('--v1-w-next', (nextW || 80) + 'px');

  // Los chips escalan con la fuente del nombre: si cambian de ancho, una
  // segunda pasada con la medida nueva.
  if (pass === 0) {
    let fixed2 = 0, n2 = 0;
    const nameCol = ref.querySelector('.lane-card__col--name');
    const ngap = nameCol ? (parseFloat(getComputedStyle(nameCol).columnGap) || 0) : 0;
    ref.querySelectorAll('.lane-card__pos, .lane-card__trend, .lane-card__label, .lane-card__pit, .lane-card__exit, .lane-card__tire')
      .forEach(e => { if (e.offsetParent && !e.hidden) { fixed2 += e.getBoundingClientRect().width; n2++; } });
    if (Math.abs(fixed2 + ngap * n2 - refPrefixW) > 6) return _fitV1Rows(root, W, H, 1, autoHide);
  }
  setTimeout(() => window.refreshLaneMarquees?.(), 0);
  // El alto de las filas depende de la fuente: recalcular páginas de V1 ya.
  _v1ApplyPaging();
}

// Tras cada actualización: si algún valor de V1 tiene más caracteres que la
// plantilla con la que se ajustó (TOTAL 999→1000, Gap V «—»→«-12.34»…), reajusta.
function _v1CheckGrowth() {
  if (!lanesGrid || lanesGrid.classList.contains('live-lanes--vertical')) return;
  const grow = V1_NUM_COLS.some(def => {
    const max = _v1TplLen[def.col];
    if (max == null) return false;
    return Array.from(lanesGrid.querySelectorAll(
      `.lane-card__col[data-col="${def.col}"] .lane-card__laps, .lane-card__col[data-col="${def.col}"] .lane-card__col-val`))
      .some(v => _v1Tpl(v.textContent).length > max);
  });
  if (grow) requestAnimationFrame(() => fitLaneCards());
}

// Las medidas con canvas dependen de que Inter ya esté cargada.
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => requestAnimationFrame(() => fitLaneCards()));
}

// ── Autofit rejilla vertical (>8 carriles) ──────────────────────────────────
// Elige el nº de columnas y el alto de fila que MAXIMIZA el tamaño de tarjeta
// llenando #lanesGrid (todas las tarjetas visibles, sin scroll), y publica un
// factor --lv-scale para que la fuente crezca/mengüe con la tarjeta. Se adapta
// así a la resolución del dispositivo en cada momento.
function fitVerticalGrid(root, W, H) {
  const fixedView = lanesGrid.classList.contains('live-lanes--fixed');
  const N = lanesGrid.querySelectorAll(fixedView ? '.lane-card:not(.is-rest)' : '.lane-card').length;
  if (!N) return;
  const gap = 8;          // .5rem
  const pad = 8;          // .5rem de padding del contenedor
  const availW = W - pad * 2;
  const availH = H - pad * 2;
  // Las cifras de la tarjeta escalan con su ancho Y su alto (cqw/cqh): una
  // tarjeta muy apaisada desperdicia ancho, y los 4 datos de abajo piden
  // algo de anchura para no apretarse.
  const MIN_W = 180;   // por debajo el nombre no se lee
  const MIN_H = 110;   // cabecera + cifras + fila de datos
  const AR = 1.45;     // relación ancho:alto deseada

  let best = null;
  for (let cols = 1; cols <= N; cols++) {
    const rows = Math.ceil(N / cols);
    const cardW = (availW - gap * (cols - 1)) / cols;
    const cardH = (availH - gap * (rows - 1)) / rows;
    if (cols > 1 && cardW < MIN_W) continue;   // demasiado estrecha
    if (rows > 1 && cardH < MIN_H) continue;   // demasiado baja
    // Tamaño efectivo limitado por el eje más restrictivo respecto al AR ideal.
    const eff = Math.min(cardW / AR, cardH);
    if (!best || eff > best.eff) best = { cols, rows, cardW, cardH, eff };
  }

  let overflow = 'hidden';
  if (!best) {
    // Pantalla diminuta: ninguna combinación cumple los mínimos → permitimos scroll.
    const cols = Math.max(1, Math.floor((availW + gap) / (MIN_W + gap)));
    const rows = Math.ceil(N / cols);
    best = { cols, cardH: Math.max(MIN_H, (availH - gap * (rows - 1)) / rows) };
    overflow = 'auto';
  }

  lanesGrid.style.gridTemplateColumns = `repeat(${best.cols}, minmax(0, 1fr))`;
  lanesGrid.style.gridAutoRows = best.cardH.toFixed(1) + 'px';
  lanesGrid.style.alignContent = 'start';   // el sobrante (redondeo) queda abajo
  lanesGrid.style.overflowY = overflow;

  renderRowDividers(pad, gap, best.cardH, Math.ceil(N / best.cols));

  // Escala de fuente: 1 a ~150px de alto de tarjeta (donde el CSS base cuadra).
  const scale = Math.max(0.8, Math.min(2.4, best.cardH / 150));
  root.style.setProperty('--lv-scale', scale.toFixed(3));
}

// ── Pantalla completa ────────────────────────────────────────────────────────
// Alterna el modo pantalla completa del navegador sobre TODA la vista de directo.
// Al entrar/salir, el contenedor #lanesGrid cambia de tamaño → el ResizeObserver
// vuelve a llamar a fitLaneCards y las tarjetas rellenan la pantalla.
//
// La página se recarga sola varias veces durante una carrera (tras el
// semáforo, fin de manga, pausa/reanudación...) y el navegador SIEMPRE sale
// de pantalla completa al recargar/navegar — es una restricción de seguridad
// del propio navegador (la Fullscreen API exige un gesto del usuario), no
// hay forma de reentrar por JS nada más cargar. Lo que sí podemos hacer es
// recordar que estábamos en pantalla completa (sessionStorage, sobrevive a
// la recarga) y reentrar silenciosamente en el primer toque/clic/tecla que
// dé el director en la página nueva, sin que tenga que buscar el botón.
const FS_KEY = 'pw_live_fullscreen';

// En la app de escritorio se usa la pantalla completa de la VENTANA
// (preload → pitwallWindow), que sí sobrevive a las recargas: no hace falta
// ningún toque para recuperarla. La del documento queda para el navegador.
const nativeFs = window.pitwallWindow || null;
let _nativeFsOn = false;
let _nativeFsExitForPanel = false;

function isFullscreenOn() {
  return nativeFs ? _nativeFsOn : !!document.fullscreenElement;
}
function enterFullscreen() {
  if (nativeFs) return nativeFs.setFullScreen(true);
  const el = document.documentElement;
  const req = el.requestFullscreen || el.webkitRequestFullscreen;
  if (req) { const p = req.call(el); if (p && p.catch) p.catch(() => {}); }
}
function exitFullscreen() {
  if (nativeFs) return nativeFs.setFullScreen(false);
  return (document.exitFullscreen || document.webkitExitFullscreen || (() => {})).call(document);
}

function toggleFullscreen() {
  if (!isFullscreenOn()) {
    enterFullscreen();
  } else {
    try { sessionStorage.removeItem(FS_KEY); } catch {}
    exitFullscreen();
  }
}
// Salir con Esc no pasa por toggleFullscreen(): también hay que olvidar la
// preferencia. La pantalla completa de la ventana no sale sola con Esc.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !isFullscreenOn()) return;
  try { sessionStorage.removeItem(FS_KEY); } catch {}
  if (nativeFs) exitFullscreen();
});

// Abre una página auxiliar (clasificación, minimapa, sucesos...) en ventana
// aparte. Si el directo está en pantalla completa hay que salir Y ESPERAR A
// QUE TERMINE (exitFullscreen() es asíncrono; en macOS, por ejemplo, implica
// una animación de cambio de Space) antes de abrir la ventana: si se abre
// mientras el navegador todavía está saliendo, la ventana nueva hereda la
// pantalla completa o queda atrapada detrás, "bloqueada". Esperamos la
// confirmación por evento (con un margen por si el navegador no lo dispara).
// No borramos FS_KEY: al volver a esta pestaña, el primer toque restaura la
// pantalla completa sola (ver armFullscreenRestore).
function openPanel(url, features) {
  if (!isFullscreenOn()) {
    window.open(url, '_blank', features);
    return;
  }
  if (nativeFs) {
    _nativeFsExitForPanel = true;
    Promise.resolve(exitFullscreen()).finally(() => window.open(url, '_blank', features));
    return;
  }
  let opened = false;
  const doOpen = () => {
    if (opened) return;
    opened = true;
    document.removeEventListener('fullscreenchange', onExit);
    window.open(url, '_blank', features);
  };
  const onExit = () => { if (!document.fullscreenElement) doOpen(); };
  document.addEventListener('fullscreenchange', onExit);
  exitFullscreen();
  setTimeout(doOpen, 600); // red de seguridad si el evento no llega a tiempo
}

// Deja armado un listener de "un solo toque" que reentra en pantalla
// completa. Se usa tanto justo tras cargar la página (si veníamos de una
// recarga en pantalla completa) como cada vez que salimos de ella nosotros
// mismos (p. ej. desde openPanel) sin que el usuario lo pidiera explícitamente.
let _fsRestoreArmed = false;
function armFullscreenRestore() {
  if (_fsRestoreArmed) return;
  let wanted;
  try { wanted = sessionStorage.getItem(FS_KEY) === '1'; } catch { wanted = false; }
  if (!wanted) return;
  _fsRestoreArmed = true;
  // Un toque sobre un control (botón, enlace, campo) NO reentra: el cambio de
  // modo redimensiona la página entre el pointerdown y el click, y el clic se
  // perdía — había que pulsar dos veces. Ese toque hace su acción normal y la
  // reentrada queda armada para el siguiente toque en zona libre o tecla.
  const CONTROL = 'button, a, input, select, textarea, label, [role="button"], [onclick], [data-no-fs-restore]';
  const restore = (e) => {
    if (e && e.type === 'keydown' && e.key === 'Escape') return;
    const t = e && e.target && e.target.closest ? e.target : null;
    if (t && t.closest(CONTROL)) {
      // «Volver» sale de la vista: ya no se quiere pantalla completa.
      if (t.closest('[data-no-fs-restore]')) {
        try { sessionStorage.removeItem(FS_KEY); } catch {}
        disarm();
      }
      return;
    }
    disarm();
    if (isFullscreenOn()) return;
    enterFullscreen();
  };
  const disarm = () => {
    _fsRestoreArmed = false;
    document.removeEventListener('click', restore, true);
    document.removeEventListener('keydown', restore, true);
  };
  document.addEventListener('click', restore, true);
  document.addEventListener('keydown', restore, true);
}

// Refleja el estado en el icono del botón (expandir ↔ contraer) y reajusta.
function paintFullscreen(on) {
  const btn = document.getElementById('fsBtn');
  if (btn) {
    const open  = btn.querySelector('.fs-ico-open');
    const close = btn.querySelector('.fs-ico-close');
    // En un <svg> la propiedad .hidden no existe: hay que tocar el atributo.
    if (open)  open.toggleAttribute('hidden', on);
    if (close) close.toggleAttribute('hidden', !on);
    btn.title = on ? I18N.t('client.js.salir_pantalla_completa') : I18N.t('client.js.pantalla_completa');
  }
  if (typeof fitLaneCards === 'function') requestAnimationFrame(() => fitLaneCards());
}

if (nativeFs) {
  nativeFs.onFullScreenChange((on) => {
    _nativeFsOn = on;
    if (on) {
      try { sessionStorage.setItem(FS_KEY, '1'); } catch {}
    } else if (_nativeFsExitForPanel) {
      _nativeFsExitForPanel = false;
      armFullscreenRestore();
    } else {
      // Salida desde el botón verde / ⌃⌘F de macOS: es una decisión del usuario.
      try { sessionStorage.removeItem(FS_KEY); } catch {}
    }
    paintFullscreen(on);
  });
  Promise.resolve(nativeFs.isFullScreen()).then((on) => {
    _nativeFsOn = !!on;
    paintFullscreen(_nativeFsOn);
    if (!_nativeFsOn) armFullscreenRestore();
  });
  // «Volver» sale del directo: la ventana no debe quedarse en pantalla completa
  // en el resto de páginas.
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('[data-no-fs-restore]') : null;
    if (!t || !_nativeFsOn) return;
    try { sessionStorage.removeItem(FS_KEY); } catch {}
    exitFullscreen();
  }, true);
} else {
  document.addEventListener('fullscreenchange', () => {
    const on = !!document.fullscreenElement;
    if (on) {
      try { sessionStorage.setItem(FS_KEY, '1'); } catch {}
    } else {
      // Si seguimos "queriendo" pantalla completa (FS_KEY no se borró explícitamente
      // desde toggleFullscreen/Esc), es que ha salido por sí sola: arma la reentrada.
      armFullscreenRestore();
    }
    paintFullscreen(on);
  });
  // Tras una recarga, si veníamos de pantalla completa, reentra en el primer
  // gesto del usuario en la página nueva (clic/toque/tecla cualquiera).
  armFullscreenRestore();
}

// Reaplica fitLaneCards cuando el contenedor cambia (p. ej. arrastrar el
// resizer del sidebar). El window resize no se dispara en ese caso.
if (lanesGrid && 'ResizeObserver' in window) {
  let _rafId = 0, _roW = -1, _roH = -1;
  const ro = new ResizeObserver(entries => {
    // Solo si cambia el tamaño de verdad (evita bucles de re-ajuste).
    const r = entries[0].contentRect;
    if (Math.round(r.width) === _roW && Math.round(r.height) === _roH) return;
    _roW = Math.round(r.width); _roH = Math.round(r.height);
    if (_rafId) cancelAnimationFrame(_rafId);
    _rafId = requestAnimationFrame(() => { _rafId = 0; fitLaneCards(); });
  });
  ro.observe(lanesGrid);
}

// ── Autofit sidebar standings table ──────────────────────────────────────────
// Clasificación estimada acoplada (V1). Fuente por ALTO: que quepan todas las
// filas sin bajar de un mínimo legible a distancia (si no caben, la
// paginación de paintStandingsPage rota páginas). Por ANCHO: el nombre manda;
// si no le cabe el nombre más largo (hasta ~12 caracteres) se ocultan columnas secundarias en este
// orden: ↕, Total, Gap V, V. Proy. Siempre quedan #, nombre, Media y Gap V.T.
// (vueltas al líder, como el «a X,Xv» de TicTac).
// Columnas: 1 #, 2 nombre, 3 V. Proy., 4 Total, 5 Media, 6 ↕, 7 Gap V, 8 Gap V.T.
// Total y vueltas estimadas no se ocultan nunca (lo que mira el usuario).
const SB_HIDE_ORDER = [6, 8, 7, 5];
const SB_FONT_MIN = 11, SB_FONT_MAX = 15;
// Para que quepan TODOS los equipos (hasta 40) la letra puede bajar hasta
// aquí antes de paginar; el mínimo de arriba sigue valiendo para el ancho.
const SB_FONT_MIN_FIT = 8;
// Ancho automático (sin ancho manual): solo #, nombre, V. Proy., Total y Media.
const SB_AUTO_HIDE = [6, 8, 7];
function fitSidebarTable() {
  if (!projectedBody) return;
  const sidebar = document.getElementById('liveSidebar');
  if (!sidebar || !sidebar.offsetParent) return;   // oculta: nada que ajustar
  const container = projectedBody.closest('.live-panel__body') || projectedBody.parentElement;
  const table = projectedBody.parentElement;
  const rows = projectedBody.querySelectorAll('tr.srow');
  if (!container || !table || rows.length === 0) return;

  const thead = table.querySelector('thead');
  const headerH = thead ? thead.offsetHeight : 28;
  const usableH = Math.max(60, container.clientHeight - headerH);
  // Alto de fila ≈ 1.15 líneas + 2 × padding. Con pocas filas el padding es
  // 0.28em (filas holgadas); con muchas se estrecha hasta 0.1em para que
  // quepan todas (40 equipos) sin paginar antes de bajar la letra.
  let fontPx = Math.max(SB_FONT_MIN_FIT, Math.min(SB_FONT_MAX, usableH / rows.length / 1.4));
  const padOf = f => Math.max(f * 0.04, Math.min(f * 0.28, (usableH / rows.length - f * 1.15) / 2));

  const apply = f => {
    sidebar.style.setProperty('--sb-font', f.toFixed(1) + 'px');
    sidebar.style.setProperty('--sb-sub-font', f.toFixed(1) + 'px');
    sidebar.style.setProperty('--sb-pad', padOf(f).toFixed(1) + 'px');
    sidebar.style.setProperty('--sb-th-font', Math.max(10, Math.min(14, f * 0.55)).toFixed(1) + 'px');
  };
  // Mostrar todas las filas para medir (la paginación las vuelve a ocultar).
  rows.forEach(r => { r.style.display = ''; });
  SB_HIDE_ORDER.forEach(n => table.classList.remove('sb-hide-' + n));
  apply(fontPx);
  // La fila real puede medir algo más que la estimación (insignias, cifras
  // grandes): si así no caben todas, se baja la letra con la medida real.
  for (let i = 0; i < 3; i++) {
    const realK = rows[0].getBoundingClientRect().height / fontPx;
    if (!(realK > 0) || realK * fontPx * rows.length <= usableH || fontPx <= SB_FONT_MIN_FIT) break;
    fontPx = Math.max(SB_FONT_MIN_FIT, usableH / rows.length / realK - 0.1);
    apply(fontPx);
  }

  // Sin ancho manual (resizer), el panel mide lo que su tabla: la letra la
  // decide el alto y el ancho sale solo, con los nombres enteros.
  const auto = !document.documentElement.style.getPropertyValue('--sidebar-w');
  sidebar.classList.toggle('sb-auto', auto);
  if (auto) {
    SB_AUTO_HIDE.forEach(n => table.classList.add('sb-hide-' + n));
    return;
  }

  const nameCell = () => rows[0].children[1];
  // Objetivo: el nombre más largo entero, sin pedir más de ~12 caracteres.
  const nameMin = () => {
    let longest = 0;
    projectedBody.querySelectorAll('.sr-name').forEach(e => { longest = Math.max(longest, e.scrollWidth); });
    return Math.max(fontPx * 6, Math.min(longest + 2, fontPx * 12));
  };
  for (const n of SB_HIDE_ORDER) {
    if (nameCell().clientWidth >= nameMin() && table.scrollWidth <= container.clientWidth + 1) break;
    table.classList.add('sb-hide-' + n);
  }
  // Panel muy estrecho: reducir fuente hasta que el nombre respire.
  while (fontPx > SB_FONT_MIN && (nameCell().clientWidth < nameMin() || table.scrollWidth > container.clientWidth + 1)) {
    fontPx = Math.max(SB_FONT_MIN, fontPx - 1);
    apply(fontPx);
  }
}

function posClass(pos) {
  return ['p1','p2','p3'][pos - 1] || 'pn';
}

let prevLaneGap = {};

// Desempate a igualdad de vueltas reales (Ajustes → «Orden del directo» =
// vueltas): la misma regla que resultados y la clasificación estimada
// (src/utils/tieBreak.js). En la manga en curso manda quien cruzó antes; si no,
// la última manga cerrada: coma corregida a mano > instante del cruce > coma.
function lapsTieBreak(a, b) {
  if (!a.isRest && !b.isRest) {
    const ca = mangaCrossMs[a.lane], cb = mangaCrossMs[b.lane];
    if (ca != null && cb != null && ca !== cb) return ca - cb;
  }
  const pa = (RACE_DATA.allParticipants || []).find(p => p.entity_name === a.name);
  const pb = (RACE_DATA.allParticipants || []).find(p => p.entity_name === b.name);
  if (pa && pb) {
    if (!pa.last_manga_coma_manual && !pb.last_manga_coma_manual
        && pa.last_manga_id != null && pa.last_manga_id === pb.last_manga_id
        && pa.last_manga_cross_ms != null && pb.last_manga_cross_ms != null
        && pa.last_manga_cross_ms !== pb.last_manga_cross_ms) {
      return pa.last_manga_cross_ms - pb.last_manga_cross_ms;
    }
    const byComa = (pb.last_manga_coma || 0) - (pa.last_manga_coma || 0);
    if (byComa) return byComa;
  }
  return (a.totalTimeMs ?? Infinity) - (b.totalTimeMs ?? Infinity);
}

function sortCards(rows) {
  // Equipos que descansan ESTA manga: no corren, pero tienen vueltas totales
  // acumuladas. Se integran en la clasificación por sus vueltas totales para
  // que se vean en la posición (P.x) que les toca, no apartados al final.
  const restRows = RACE_DATA.lanes.filter(l => l.isRest).map(l => ({
    isRest: true,
    cardId: l.cardId || l.lane,
    name:   l.name,
    prevLapCount: l.prevLapCount || 0,
    bestLapMs:    l.bestLapMs ?? null,
    avgLapMs:     l.avgLapMs ?? null,
    totalTimeMs:  l.totalTimeMs ?? null,
  }));

  const totalOf = r => r.isRest ? (r.prevLapCount || 0) : getTotalLaps(r.lane, r.lapCount);
  const cardKey = r => r.isRest ? r.cardId : r.lane;

  // Posición GENERAL de carrera (todas las tandas) por vueltas proyectadas,
  // calculada en renderProjected. Si no está disponible, cae al total dentro
  // de la tanda (comportamiento anterior).
  // Ajustes → «Orden del directo»: con 'laps' se ordena por vueltas reales
  // aunque haya proyección.
  const hasGlobal = RACE_DATA.liveOrder !== 'laps' && _globalProjPos && _globalProjPos.size > 0;
  const posOf = r => { const g = _globalProjPos.get(r.name); return g ? g.pos : 9999; };
  const rawOf = r => { const g = _globalProjPos.get(r.name); return (g && g.raw != null) ? g.raw : (totalOf(r) || -1); };

  const sorted = [...rows.filter(r => !r.isRest), ...restRows].sort((a, b) =>
    hasGlobal ? (posOf(a) - posOf(b))
              : (totalOf(b) - totalOf(a) || lapsTieBreak(a, b)));

  // FLIP: mide la posición de cada tarjeta ANTES de tocar su `order` (ver
  // más abajo) para poder deslizarla a la nueva en vez de que salte de golpe.
  // Vista 4 (tarjetas fijas): el orden es el nº de carril y NO se anima nada.
  const fixedLanes = document.body.classList.contains('view-fixed');
  const finishReorderFx = (!fixedLanes && window.ReorderFX) ? window.ReorderFX.capture(lanesGrid) : null;

  // Gaps entre tarjetas consecutivas (en vueltas proyectadas si hay global).
  const gapAbove = {}, gapBelow = {};
  sorted.forEach((r, i) => {
    const k = cardKey(r);
    gapAbove[k] = i === 0 ? null : rawOf(sorted[i-1]) - rawOf(r);
    gapBelow[k] = i === sorted.length - 1 ? null : rawOf(r) - rawOf(sorted[i+1]);
  });

  sorted.forEach((r, i) => {
    const k = cardKey(r);
    const card = document.getElementById(`card-${k}`);
    if (card) card.style.order = fixedLanes ? (r.isRest ? 1000 + i : r.lane) : i;
    const posEl = document.getElementById(`card-pos-${k}`);
    if (posEl) {
      const gpos = hasGlobal ? posOf(r) : (i + 1);   // posición general real (1..N)
      posEl.textContent = `P.${gpos}`;
      posEl.className = `lane-card__pos lane-card__pos--${['1','2','3'][gpos-1] ?? 'n'}`;
    }

    // "Gap V" de la tarjeta = el mismo gap PROYECTADO que se ve en la tabla
    // "Clasificación" del sidebar (projGapAhead de renderProjected, por
    // nombre) — mismo número, mismo formato, ninguna divergencia entre los dos sitios.
    const deltaEl = document.getElementById(`card-delta-${k}`);
    if (deltaEl) deltaEl.textContent = formatProjGapV(_globalProjGapAhead[r.name]);

    if (r.isRest) return;   // los descansos ya tienen su orden y P.x; sin trend ni Gap V (no tienen ese elemento)

    const trendEl = document.getElementById(`card-trend-${r.lane}`);
    if (trendEl) {
      const upEl   = trendEl.querySelector('.lane-card__trend-up');
      const downEl = trendEl.querySelector('.lane-card__trend-down');
      const prev = prevLaneGap[r.lane] || {};
      const ga = gapAbove[r.lane], gb = gapBelow[r.lane];

      // ▲: closing on the one above = good (green), widening = bad (red)
      if (upEl) {
        upEl.classList.remove('good', 'bad');
        upEl.textContent = ga == null ? '' : '▲';
        if (ga != null && prev.above != null) {
          if (ga < prev.above)      upEl.classList.add('good');
          else if (ga > prev.above) upEl.classList.add('bad');
        }
      }
      // ▼: the one below is closing on me = bad (red), opening gap = good (green)
      if (downEl) {
        downEl.classList.remove('good', 'bad');
        downEl.textContent = gb == null ? '' : '▼';
        if (gb != null && prev.below != null) {
          if (gb < prev.below)      downEl.classList.add('bad');
          else if (gb > prev.below) downEl.classList.add('good');
        }
      }
    }
  });

  // El `order` de todas las tarjetas ya está fijado: dispara el FLIP (desliza
  // desde la posición de antes + destello verde/rojo en las que cambiaron de rank).
  if (finishReorderFx) finishReorderFx(sorted.map(cardKey));

  prevLaneGap = {};
  sorted.forEach(r => { const k = cardKey(r); prevLaneGap[k] = { above: gapAbove[k], below: gapBelow[k] }; });
}

// Tracks previous gap (in total laps) from each lane to the driver ahead
let prevGapToAhead = {};

// Resalta (en verde, vía CSS .is-manga-leader) la VLT del equipo que más
// vueltas lleva en la manga ACTUAL. A igualdad de vueltas, gana quien cruzó
// antes (menor elapsed de su último cruce). Solo carriles activos (no descanso).
function highlightMangaLeader(standings) {
  if (!Array.isArray(standings)) return;
  let best = null;
  standings.forEach(r => {
    if (r.isRest || (r.lapCount || 0) <= 0) return;
    if (!best || r.lapCount > best.lapCount) { best = r; return; }
    if (r.lapCount === best.lapCount) {
      const a = mangaCrossMs[r.lane]    ?? Infinity;
      const b = mangaCrossMs[best.lane] ?? Infinity;
      if (a < b) best = r;
    }
  });
  document.querySelectorAll('.lane-card__laps.is-manga-leader')
    .forEach(el => el.classList.remove('is-manga-leader'));
  if (best) {
    const el = document.getElementById('card-laps-' + best.lane);
    if (el) el.classList.add('is-manga-leader');
  }
}

// Fracción (0..~1) de la vuelta que lleva corrida AHORA MISMO un carril
// activo: tiempo transcurrido desde su último cruce (mangaCrossMs) ÷ su
// media de manga. Da la "coma viva en pista" para afinar el Gap V con
// decimales en vez de solo vueltas enteras. 0 si no es calculable (descanso,
// sin cruce todavía, sin media).
function lapFraction(r) {
  if (!r || r.isRest || r.avgLapMs == null || r.avgLapMs <= 0) return 0;
  const cross = mangaCrossMs[r.lane];
  if (cross == null) return 0;
  const elapsedNow = Math.max(0, (RACE_DATA.durationMs || 0) - remainingMs);
  const sinceCross = elapsedNow - cross;
  if (!(sinceCross > 0)) return 0;
  return Math.min(sinceCross / r.avgLapMs, 1.5); // clamp por si el reloj cliente/servidor se desincroniza
}

// Último paquete `standings` recibido: lo reusa selectView para repintar al
// cambiar de vista sin esperar al siguiente cruce.
var _lastStandingsData = null;   // var: selectView puede correr antes de esta línea

function renderStandings(data) {
  if (!data?.standings) return;
  _lastStandingsData = data;
  // Merge active lanes with resting entities (lapCount=0 this manga)
  const restRows = restLanes.map(l => ({
    lane: l.lane, name: l.name, color: l.color, country: l.country, categoria: l.categoria,
    lapCount: 0, lastLapMs: null, bestLapMs: null, avgLapMs: null,
    exitCount: 0, isRest: true, prevLapCount: l.prevLapCount || 0,
  }));

  const rowTotal = r => r.isRest ? (r.prevLapCount || 0) : getTotalLaps(r.lane, r.lapCount);

  // Sort sidebar by total race laps
  const rows = [...data.standings, ...restRows].sort((a, b) =>
    rowTotal(b) - rowTotal(a) || (a.bestLapMs ?? Infinity) - (b.bestLapMs ?? Infinity)
  );

  // Calculate gaps (vueltas y segundos)
  const gapInLaps = {};
  const gapInMs = {};
  rows.forEach((r, i) => {
    if (i === 0) {
      gapInLaps[r.lane] = 0;
      gapInMs[r.lane] = null;
      return;
    }
    const above = rows[i - 1];
    const prevTotal = rowTotal(above);
    const currTotal = rowTotal(r);
    const lapGap = prevTotal - currTotal;

    if (lapGap === 0) {
      // A la par en vueltas enteras: diferencia REAL en segundos entre sus
      // últimos cruces de esta manga (mangaCrossMs), para hacerse una idea de
      // lo lejos que están en pista. Solo tiene sentido entre dos carriles
      // activos (no en descanso) con cruce ya registrado esta manga.
      gapInLaps[r.lane] = 0;
      gapInMs[r.lane] = (!r.isRest && !above.isRest &&
        mangaCrossMs[r.lane] != null && mangaCrossMs[above.lane] != null)
        ? Math.abs(mangaCrossMs[r.lane] - mangaCrossMs[above.lane])
        : null;
    } else {
      // Con diferencia de vueltas enteras: afina con la fracción de vuelta
      // en curso de cada uno (coma viva en pista), en vez del entero pelado.
      gapInLaps[r.lane] = Math.max(0, lapGap + (lapFraction(above) - lapFraction(r)));
      gapInMs[r.lane] = null;
    }
  });
  if (projectedBody) projectedBody.innerHTML = rows.map((r, i) => {
    if (r.isRest) {
      return `
      <tr class="srow srow--rest" id="srow-rest-${i}">
        <td><span class="sr-pos">${i+1}</span></td>
        <td style="max-width:80px"><span class="sr-name sr-name--rest" title="${teamPlain(r.name, r.categoria)}">💤 ${flagHtml(r.country)}${teamHtml(r.name, r.categoria)}</span></td>
        <td class="sr-right">—</td>
        <td class="sr-right"><span class="sr-total">${r.prevLapCount}</span></td>
        <td class="sr-right">—</td>
        <td class="sr-right">—</td>
        <td class="sr-right">—</td>
        <td class="sr-right">—</td>
      </tr>`;
    }
    const gapLapDisplay = gapInLaps[r.lane] !== 0 ? `-${num(gapInLaps[r.lane].toFixed(1))}` : '—';
    const gapSecDisplay = gapInMs[r.lane] != null ? `-${formatMs(gapInMs[r.lane])}` : '—';

    return `
    <tr class="srow" id="srow-${r.lane}">
      <td style="width:28px"><span class="sr-pos ${posClass(i+1)}">${i+1}</span></td>
      <td style="max-width:80px"><span class="sr-name" title="${teamPlain(r.name, r.categoria)}">${flagHtml(r.country)}${teamHtml(r.name, r.categoria)}</span></td>
      <td class="sr-right"><span class="sr-laps">${r.lapCount}</span></td>
      <td class="sr-right"><span class="sr-total">${getTotalLaps(r.lane, r.lapCount)}</span></td>
      <td class="sr-right"><span class="sr-best">${formatMs(r.bestLapMs)}</span></td>
      <td class="sr-right"><span class="sr-avg">${formatMs(r.avgLapMs)}</span></td>
      <td class="sr-right"><span class="sr-delta">${gapLapDisplay}</span></td>
      <td class="sr-right"><span class="sr-delta">${gapSecDisplay}</span></td>
    </tr>`;
  }).join('');

  applyStandingsCarousel();

  data.standings.forEach(r => updateCard(r.lane, r.lapCount, r.lastLapMs, r.bestLapMs, r.avgLapMs, r.exitCount));
  data.standings.forEach(r => updatePitIndicator(r.lane, r.pitStopCount ?? 0));
  data.standings.forEach(r => updateExitIndicator(r.lane, r.exitCount ?? 0));
  highlightMangaLeader(data.standings);

  updateRaceBestLaps(data.raceBestLaps);
  // El récord de carrera puede cambiar con esta vuelta: repintar todas.
  Object.keys(_lastLapState).forEach(paintLastLap);
  // renderProjected ANTES que sortCards: calcula la posición general (todas las
  // tandas) que las tarjetas usan para su orden y su P.x.
  renderProjected(data);
  // sortCards calcula y vuelca el "Gap V" real de cada tarjeta (sobre los
  // vecinos del orden proyectado que fija aquí mismo, ver realGapAbove).
  sortCards(data.standings);
  renderMangaStandings(data);
  _v1CheckGrowth();
  // Re-evaluar paginación tras reordenar cards en V1
  _v1SchedulePaging();
}

let prevProjGap = {};
// Posición GENERAL de carrera (todas las tandas) por vueltas proyectadas.
// La rellena renderProjected y la consumen las tarjetas (sortCards) para
// mostrar la P.x real del conjunto de la carrera, no solo de la tanda.
let _globalProjPos = new Map();
// Gap V PROYECTADO por nombre (vs el de delante). La rellena renderProjected
// (projGapAhead) y la consume sortCards() para el Δ de cada tarjeta — mismo
// valor que se ve en la tabla "Clasificación" del sidebar, sin divergencia.
let _globalProjGapAhead = {};

function renderProjected(data) {
  if (!data?.standings) return;

  // ── Fórmula (estilo Tic Tac, media sucia, por piloto) ───────────────────
  //   projectedTotal = (planned_mangas_del_piloto × manga_duration) / avgLapMs
  //
  // - planned_mangas: número de mangas que tiene asignadas el piloto en BD
  //   (lo que realmente correrá; depende del rotation: si hay más pilotos
  //    que carriles, algunos pilotos descansan en algunas mangas).
  // - manga_duration: ms por manga.
  // - avgLapMs: media SUCIA (incluye salidas, excluye warmup) a través de
  //   todas las mangas que ha corrido el piloto hasta ahora.
  //
  // Pronóstico CONVERGENTE, anclado en lo ya hecho:
  //   proyección = vueltas_reales
  //              + (tiempo restante de SU manga actual / media)   [si corre ahora]
  //              + (mangas futuras pendientes × duración / media)
  // Quien ya terminó sus mangas proyecta su total real (no extrapola 6 enteras).
  const MANGA_DURATION_MS = RACE_DATA.mangaDurationMs || 0;
  const mangaRemainingMs  = (data && data.remainingMs > 0) ? data.remainingMs : 0;

  const allPMap = new Map();
  (RACE_DATA.allParticipants || []).forEach(p => allPMap.set(p.entity_name, p));

  // Activo en esta manga: usa raceAvgLapMs (combina histórico BD + manga actual
  // en memoria, ya excluye warmup). Total acumulado = prevLaps + lapCount.
  const activeMap = new Map();
  data.standings.forEach(r => {
    const prevLaps = prevLapCountMap[r.lane] || 0;
    const total    = prevLaps + r.lapCount;
    const avgLapMs = r.raceAvgLapMs ?? r.avgLapMs ?? null;
    activeMap.set(r.name, {
      name: r.name, color: r.color,
      total,
      avgLapMs,
      bestLapMs: r.bestLapMs,
      onTrack: true,   // corre la manga actual → le queda tiempo de esta manga
    });
  });

  // Combinar todos los participantes de la carrera
  const seen = new Set();
  const rows = [];
  (RACE_DATA.allParticipants || []).forEach(p => {
    const name = p.entity_name;
    if (seen.has(name)) return;
    seen.add(name);
    if (activeMap.has(name)) {
      rows.push(activeMap.get(name));
    } else {
      // No corre esta manga (descanso o tanda futura): usa media de BD
      rows.push({
        name, color: p.color || '#8b949e',
        total: p.total_laps,
        avgLapMs: p.avg_lap_ms != null ? Math.round(p.avg_lap_ms) : null,
        bestLapMs: p.best_lap_ms ?? null,
      });
    }
  });
  activeMap.forEach((r, name) => { if (!seen.has(name)) rows.push(r); });

  // Proyección anclada en lo ya hecho + lo que aún le queda por correr.
  rows.forEach(r => {
    const p = allPMap.get(r.name);
    const futureMangas = p?.remaining_mangas || 0;            // mangas futuras 'pending' (NO la activa)
    if (r.avgLapMs && r.avgLapMs > 0) {
      const currentLeftMs = r.onTrack ? mangaRemainingMs : 0; // lo que queda de su manga actual
      const futureMs      = futureMangas * MANGA_DURATION_MS;  // mangas futuras completas
      const remMs         = currentLeftMs + futureMs;
      // Al terminar (sin tiempo restante), ancla en la coma de la ÚLTIMA manga,
      // que es lo que desempata en resultados. (Fallback: en la práctica se usa la
      // proyección del servidor, ver más abajo.)
      const lastComa = (p && p.last_manga_coma) || 0;
      r.projectedTotalRaw = (r.total || 0) + (remMs > 0 ? remMs / r.avgLapMs : lastComa);
      r.projectedTotal    = Math.round(r.projectedTotalRaw);
    } else {
      r.projectedTotalRaw = null;
      r.projectedTotal    = null;
    }
  });

  // Sort: con proyección desc, sin proyección al final, desempate por mejor vuelta
  rows.sort((a, b) => {
    if (a.projectedTotalRaw == null && b.projectedTotalRaw == null) return 0;
    if (a.projectedTotalRaw == null) return 1;
    if (b.projectedTotalRaw == null) return -1;
    return b.projectedTotalRaw - a.projectedTotalRaw
        || (a.bestLapMs ?? Infinity) - (b.bestLapMs ?? Infinity);
  });

  // ── UNIFICACIÓN: si el servidor manda su proyección (getStandings /
  //    _buildProjection), se usa TAL CUAL — es la MISMA que la tabla
  //    "Clasificación General" y el panel Lap. Así las tarjetas dejan de
  //    recalcular su propia proyección (que difería 1-3 puestos) y todo PitWall
  //    muestra el mismo orden. El cálculo de arriba queda como fallback para
  //    servidores antiguos que no envíen `projection`.
  if (data.projection && data.projection.length) {
    rows.length = 0;
    data.projection.forEach(p => rows.push({
      name: p.name, categoria: p.categoria || null, total: p.total, avgLapMs: p.avgLapMs,
      projectedTotal: p.projectedTotal != null ? Math.round(p.projectedTotal) : null,
      projectedTotalRaw: p.projectedTotal, bestLapMs: null,
    }));
    // Participantes sin proyección todavía (0 vueltas): al final, sin estimación.
    const have = new Set(rows.map(r => r.name));
    (RACE_DATA.allParticipants || []).forEach(p => {
      if (!have.has(p.entity_name)) rows.push({
        name: p.entity_name, total: p.total_laps || 0, avgLapMs: null,
        projectedTotal: null, projectedTotalRaw: null, bestLapMs: null,
      });
    });
  }

  // Exponer la posición general (1..N) por entidad para que las tarjetas la usen.
  _globalProjPos = new Map();
  rows.forEach((r, i) => _globalProjPos.set(r.name, { pos: i + 1, raw: r.projectedTotalRaw }));

  // Calculate projected gaps en vueltas + a numeric score for trend tracking
  // score = projectedTotal*BIG - avgLapMs (so closer to leader = higher; avg as tiebreaker)
  const BIG = 1e9;
  const scoreOf = r => (r.projectedTotal || 0) * BIG - (r.avgLapMs ?? BIG);
  const projGapAhead  = {};   // Gap V:   vs el de delante (posición i-1)
  const projGapLeader = {};   // Gap V.T.: vs el primer clasificado (líder)
  const gapAboveNow   = {};
  const gapBelowNow   = {};

  // Dos gaps en vueltas proyectadas (el líder no muestra ninguno). Si alguien
  // no tiene proyección (null), se marca null → "—" en la UI.
  const leaderRaw = rows.length ? (rows[0].projectedTotalRaw ?? rows[0].projectedTotal) : null;
  rows.forEach((r, i) => {
    const rRaw = r.projectedTotalRaw ?? r.projectedTotal;
    const above = rows[i-1];
    const aboveRaw = above ? (above.projectedTotalRaw ?? above.projectedTotal) : null;
    projGapAhead[r.name]  = (i === 0) ? 0 : (aboveRaw  == null || rRaw == null) ? null : (aboveRaw  - rRaw);
    projGapLeader[r.name] = (i === 0) ? 0 : (leaderRaw == null || rRaw == null) ? null : (leaderRaw - rRaw);

    // Tendencia (↕): se sigue midiendo contra el rival de delante / detrás.
    gapAboveNow[r.name] = (i === 0 || r.projectedTotal == null || (above && above.projectedTotal == null))
      ? null : scoreOf(above) - scoreOf(r);
    const below = rows[i+1];
    gapBelowNow[r.name] = (below && r.projectedTotal != null && below.projectedTotal != null)
      ? scoreOf(r) - scoreOf(below) : null;
  });
  // Exponer para que sortCards() rinde el mismo Gap V en las tarjetas.
  _globalProjGapAhead = projGapAhead;

  // Compare with previous render to determine trend arrows
  const trend = {};
  rows.forEach(r => {
    const prev = prevProjGap[r.name] || {};
    const t = { up: 'neutral', down: 'neutral' };
    if (gapAboveNow[r.name] != null && prev.above != null) {
      if (gapAboveNow[r.name] < prev.above)      t.up = 'good'; // closing
      else if (gapAboveNow[r.name] > prev.above) t.up = 'bad';  // widening
    }
    if (gapBelowNow[r.name] != null && prev.below != null) {
      if (gapBelowNow[r.name] < prev.below)      t.down = 'bad';  // below is closing in
      else if (gapBelowNow[r.name] > prev.below) t.down = 'good'; // opening gap
    }
    trend[r.name] = t;
  });

  // Persist current gaps for next render
  prevProjGap = {};
  rows.forEach(r => {
    prevProjGap[r.name] = { above: gapAboveNow[r.name], below: gapBelowNow[r.name] };
  });

  // Puesto por vueltas reales: la flecha junto a la posición dice si la
  // estimada lo deja por delante (▲) o por detrás (▼) de donde va ahora.
  const realPos = new Map(rows.slice().sort((a, b) => (b.total || 0) - (a.total || 0))
    .map((r, i) => [r.name, i + 1]));
  const countryOf = new Map(RACE_DATA.lanes.map(l => [l.name, l.country]));

  if (projectedBody) projectedBody.innerHTML = rows.map((r, i) => {
    const gapVDisplay  = formatProjGapV(projGapAhead[r.name]);
    const gapVTDisplay = formatProjGapV(projGapLeader[r.name]);
    const tr = trend[r.name];
    const upCls   = tr.up === 'good' ? ' good' : tr.up === 'bad' ? ' bad' : '';
    const downCls = tr.down === 'good' ? ' good' : tr.down === 'bad' ? ' bad' : '';
    const upChar   = i === 0 ? '' : '▲';
    const downChar = i === rows.length - 1 ? '' : '▼';
    const moved = (realPos.get(r.name) || 0) - (i + 1);
    const move = moved > 0 ? '<span class="sr-move sr-move--up">▲</span>'
               : moved < 0 ? '<span class="sr-move sr-move--down">▼</span>'
               : '<span class="sr-move"></span>';

    return `
    <tr class="srow${activeMap.has(r.name) ? '' : ' srow--off'}">
      <td><span class="sr-pos ${posClass(i+1)}">${i+1}</span>${move}</td>
      <td><span class="sr-name" title="${teamPlain(r.name, r.categoria)}">${flagHtml(countryOf.get(r.name))}${teamHtml(r.name, r.categoria)}</span></td>
      <td class="sr-right"><span class="sr-proj">${r.projectedTotalRaw != null ? num(r.projectedTotalRaw.toFixed(1)) : '—'}</span></td>
      <td class="sr-right"><span class="sr-ontrack">${r.total}</span></td>
      <td class="sr-right"><span class="sr-avg">${formatMs(r.avgLapMs)}</span></td>
      <td class="sr-arrows">
        <span class="sr-arrow-up${upCls}">${upChar}</span>
        <span class="sr-arrow-down${downCls}">${downChar}</span>
      </td>
      <td class="sr-right"><span class="sr-delta">${gapVDisplay}</span></td>
      <td class="sr-right"><span class="sr-delta">${gapVTDisplay}</span></td>
    </tr>`;
  }).join('');

  applyStandingsCarousel();
}

// ── Clasificación de LA MANGA (solo vista 4 «tarjetas fijas por carril») ──────
// Orden: vueltas de esta manga; a igualdad, quien cruzó antes (mangaCrossMs).
// Gap contra el líder: vueltas (con la fracción en pista, como el resto del
// directo) o, a la par en vueltas enteras, segundos entre sus últimos cruces.
var _mangaPanelH = -1;
function renderMangaStandings(data) {
  const body = document.getElementById('mangaBody');
  if (!body || !document.body.classList.contains('view-fixed') || !data?.standings) return;
  const rows = data.standings.filter(r => !r.isRest).slice().sort((a, b) =>
    (b.lapCount || 0) - (a.lapCount || 0)
    || (mangaCrossMs[a.lane] ?? Infinity) - (mangaCrossMs[b.lane] ?? Infinity)
    || (a.bestLapMs ?? Infinity) - (b.bestLapMs ?? Infinity));
  const leader = rows[0];
  body.innerHTML = rows.map((r, i) => {
    let gap = '—';
    if (i > 0 && leader) {
      const lapGap = (leader.lapCount || 0) - (r.lapCount || 0);
      if (lapGap === 0) {
        const a = mangaCrossMs[r.lane], b = mangaCrossMs[leader.lane];
        if (a != null && b != null) gap = `-${formatMs(Math.abs(a - b))}`;
      } else {
        gap = `-${num(Math.max(0, lapGap + lapFraction(leader) - lapFraction(r)).toFixed(1))}`;
      }
    }
    const color = r.color || '#8b949e';
    return `
    <tr class="srow">
      <td><span class="sr-pos ${posClass(i + 1)}">${i + 1}</span></td>
      <td><span class="sr-name" title="${teamPlain(r.name, r.categoria)}"><span class="mp-lane" style="background:${color};color:${laneInk(color)}">${r.lane}</span>${flagHtml(r.country)}${teamHtml(r.name, r.categoria)}</span></td>
      <td class="sr-right"><span class="sr-ontrack">${r.lapCount || 0}</span></td>
      <td class="sr-right"><span class="sr-best">${formatMs(r.bestLapMs)}</span></td>
      <td class="sr-right"><span class="sr-delta">${gap}</span></td>
    </tr>`;
  }).join('');

  // Equipos que descansan esta manga (no ocupan carril): una línea bajo la tabla.
  const restEl = document.getElementById('mangaRest');
  if (restEl) {
    const names = restLanes.filter(l => !l.finished).map(l => teamPlain(l.name, l.categoria));
    restEl.hidden = names.length === 0;
    restEl.textContent = names.length ? `💤 ${I18N.t('client.common.descanso')}: ${names.join(' · ')}` : '';
  }

  // Si el panel cambia de alto, a la general (debajo) le queda otro hueco: reajustarla.
  const panel = document.getElementById('mangaPanel');
  const h = panel ? Math.round(panel.offsetHeight) : 0;
  if (h !== _mangaPanelH) {
    _mangaPanelH = h;
    requestAnimationFrame(_refitSideStandings);
  }
}

// ── Best laps panel ──────────────────────────────────────────────────────────
const bestLapsBody   = document.getElementById('bestLapsBody');   // sidebar/popup (table rows)
const bestLapsFooter = document.getElementById('bestLapsFooter'); // footer ticker (pills)
let   _raceBestLaps = { ...(RACE_DATA.raceBestLaps || {}) };

function renderBestLaps() {
  const rows = RACE_DATA.lanes
    .filter(l => !l.isRest)
    .map(l => ({
      lane:       l.lane,
      color:      l.color,
      name:       l.name,
      bestLapMs:  (_raceBestLaps[l.lane]?.bestLapMs) ?? null,
      entityName: (_raceBestLaps[l.lane]?.entityName) ?? null,
      categoria:  (_raceBestLaps[l.lane]?.categoria) ?? null,
    }))
    .filter(r => r.bestLapMs != null)
    .sort((a, b) => a.bestLapMs - b.bestLapMs);

  // Versión tabla (sidebar/popup)
  if (bestLapsBody) {
    if (rows.length === 0) {
      bestLapsBody.innerHTML = '';
    } else {
      bestLapsBody.innerHTML = rows.map((r, i) => {
        const cls = i === 0 ? 'best-lap-row--gold' : '';
        const dot = `<span class="ticker-dot" style="background:${r.color};display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;font-size:10px;color:#fff;font-weight:700">${r.lane}</span>`;
        return `<tr class="srow best-lap-row ${cls}">
          <td class="sr-center">${dot}</td>
          <td style="max-width:90px"><span class="sr-name" title="${teamPlain(r.entityName || r.name, r.categoria)}">${teamHtml(r.entityName || r.name, r.categoria)}</span></td>
          <td class="sr-right"><span class="sr-best" style="${i===0?'color:#ffd700;font-weight:700':''}">${formatMs(r.bestLapMs)}</span></td>
        </tr>`;
      }).join('');
    }
  }

  // Versión footer ticker (pills horizontales para TV) con paginación 30s
  if (bestLapsFooter) {
    if (rows.length === 0) {
      bestLapsFooter.innerHTML = `<span class="bl-footer__empty">${I18N.t('client.js.sin_vueltas_registradas')}</span>`;
      _bestLapsResetPager();
    } else {
      bestLapsFooter.innerHTML = rows.map((r, i) => {
        const cls = i === 0 ? ' bl-pill--gold' : '';
        return `<div class="bl-pill${cls}">
          <span class="bl-pill__lane" style="background:${r.color}">${r.lane}</span>
          <span class="bl-pill__name" title="${teamPlain(r.entityName || r.name, r.categoria)}">${teamHtml(r.entityName || r.name, r.categoria)}</span>
          <span class="bl-pill__time">${formatMs(r.bestLapMs)}</span>
        </div>`;
      }).join('');
      // Mide al siguiente frame para que el DOM ya esté pintado
      requestAnimationFrame(_bestLapsApplyPaging);
    }
  }
}

// ── Paginación rotatoria del ticker de vueltas rápidas ───────────────────
let _bestLapsPageTimer = null;
let _bestLapsCurrentPage = 0;
const BEST_LAPS_PAGE_MS = 30000;

function _bestLapsResetPager() {
  if (_bestLapsPageTimer) { clearInterval(_bestLapsPageTimer); _bestLapsPageTimer = null; }
  _bestLapsCurrentPage = 0;
}

function _bestLapsApplyPaging() {
  if (!bestLapsFooter) return;
  const pills = Array.from(bestLapsFooter.querySelectorAll('.bl-pill'));
  if (pills.length === 0) { _bestLapsResetPager(); return; }
  // Restaurar todos para medir el ancho natural
  pills.forEach(p => { p.style.display = ''; });
  const containerW = bestLapsFooter.clientWidth;
  // ¿Caben todos? Si scrollWidth <= clientWidth no hay overflow → sin paginación.
  if (bestLapsFooter.scrollWidth <= containerW + 1) {
    _bestLapsResetPager();
    return;
  }
  // Repartir en páginas según cuántas pills caben en el ancho disponible
  const pages = [];
  let page = [];
  let usedW = 0;
  // gap real del flex container
  const gap = parseFloat(getComputedStyle(bestLapsFooter).gap) || 0;
  pills.forEach((p) => {
    const w = p.getBoundingClientRect().width + gap;
    if (usedW + w > containerW && page.length > 0) {
      pages.push(page);
      page = [];
      usedW = 0;
    }
    page.push(p);
    usedW += w;
  });
  if (page.length > 0) pages.push(page);
  if (pages.length <= 1) { _bestLapsResetPager(); return; }
  // Estado: ocultar todas y mostrar solo la página actual
  function showPage(idx) {
    pills.forEach(p => { p.style.display = 'none'; });
    pages[idx % pages.length].forEach(p => { p.style.display = ''; });
  }
  _bestLapsCurrentPage = _bestLapsCurrentPage % pages.length;
  showPage(_bestLapsCurrentPage);
  // (re)arrancar timer de rotación
  if (_bestLapsPageTimer) clearInterval(_bestLapsPageTimer);
  _bestLapsPageTimer = setInterval(() => {
    _bestLapsCurrentPage = (_bestLapsCurrentPage + 1) % pages.length;
    showPage(_bestLapsCurrentPage);
  }, BEST_LAPS_PAGE_MS);
}

// Re-paginar al redimensionar la ventana
window.addEventListener('resize', () => {
  if (bestLapsFooter && bestLapsFooter.querySelector('.bl-pill')) {
    requestAnimationFrame(_bestLapsApplyPaging);
  }
});

function updateRaceBestLaps(raceBestLaps) {
  if (!raceBestLaps) return;
  let changed = false;
  Object.entries(raceBestLaps).forEach(([lane, info]) => {
    if (!info || info.bestLapMs == null) return;
    const prev = _raceBestLaps[lane];
    // Trust the server: if value or entity differs, accept the update. The
    // server already enforces "best across the race"; the client just mirrors.
    if (!prev
        || prev.bestLapMs !== info.bestLapMs
        || prev.entityName !== info.entityName) {
      _raceBestLaps[lane] = info;
      changed = true;
    }
  });
  if (changed) renderBestLaps();
}

// ── Lap ticker ────────────────────────────────────────────────────────────────
const ticker    = document.getElementById('lapTicker');
const MAX_TICKS = 20;

function addTick(lap) {
  if (!ticker) return;
  const el = document.createElement('div');
  el.className = 'ticker-item';
  el.style.borderLeftColor = lap.color;
  // Pit-stop takes precedence over plain exit (it's also an exit).
  const badge = lap.isPitStop ? '🔧' : (lap.isExit ? '⚠️' : '');
  el.innerHTML = `
    <span class="ticker-dot" style="background:${lap.color}">${lap.lane}</span>
    <span class="ticker-name">${teamHtml(lap.name, lap.categoria)}</span>
    <span class="ticker-lapn">V${lap.lapNumber}</span>
    <span class="ticker-time">${badge ? badge + ' ' : ''}${formatMs(lap.lapTimeMs)}</span>`;
  ticker.insertBefore(el, ticker.firstChild);
  setTimeout(() => el.classList.add('visible'), 10);
  const items = ticker.querySelectorAll('.ticker-item');
  if (items.length > MAX_TICKS) items[items.length - 1].remove();
}

// ── Next-tanda button (rendered by server on page load) ───────────────────────
(function () {
  const btn = document.getElementById('next-tanda-btn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled    = true;
    btn.textContent = I18N.t('client.js.cargando');
    try {
      const r = await fetch(
        `/races/${btn.dataset.raceId}/tandas/${btn.dataset.tandaId}/next-tanda`,
        { method: 'POST' }
      );
      const d = await r.json();
      if (d.ok) location.href = `/races/${btn.dataset.raceId}/mangas/${d.mangaId}/live`;
    } catch {
      btn.disabled    = false;
      btn.textContent = `▶ Tanda ${btn.dataset.nextTandaNumber}`;
    }
  });
})();

// ── Initialize ────────────────────────────────────────────────────────────────
initCards();
refreshTireIndicators();   // estado inicial de los badges de neumático (🛞)
// Primera evaluación de paginación en V1 una vez pintadas las tarjetas
requestAnimationFrame(_v1ApplyPaging);

// Default view: expanded para ≤8 carriles. El botón Vista lo gestiona el picker.
if (RACE_DATA.lanes.filter(l => !l.isRest).length <= 8) {
  lanesGrid.classList.add('live-lanes--expanded');
}

if (RACE_DATA.standings) {
  renderStandings(RACE_DATA.standings);
  renderCircuitTimers(RACE_DATA.standings.circuits);
  renderBestLaps();
  if (RACE_DATA.standings.remainingMs != null) {
    if (RACE_DATA.standings.elapsedMs != null)
      RACE_DATA.durationMs = RACE_DATA.standings.remainingMs + RACE_DATA.standings.elapsedMs;
    if (RACE_DATA.isPaused) {
      // Manga pausada: mostrar el tiempo congelado, sin arrancar la cuenta atrás.
      remainingMs = RACE_DATA.standings.remainingMs;
      if (timerEl) timerEl.textContent = formatRemaining(remainingMs);
    } else {
      startCountdown(RACE_DATA.standings.remainingMs);
    }
  }
} else {
  // Non-active: render initial state from DB laps (passed in lanes array)
  const initialData = {
    standings: RACE_DATA.lanes
      .filter(l => !l.isRest)
      .sort((a, b) => {
        const ta = getTotalLaps(a.lane, a.lapCount);
        const tb = getTotalLaps(b.lane, b.lapCount);
        return tb - ta || (a.bestLapMs ?? Infinity) - (b.bestLapMs ?? Infinity);
      })
      .map((r, i) => ({ ...r, position: i+1, gap: 0, exitCount: r.exitCount ?? 0 })),
    // Proyección de carrera COMPLETA calculada por el servidor (misma función
    // que el pop-up "Clasificación General"), para que el orden P.x y el Gap V
    // de las tarjetas coincidan con el pop-up también al ver una manga ya
    // finalizada (donde no hay socket 'standings' en vivo).
    projection: RACE_DATA.projection || [],
    elapsedMs: 0, remainingMs: 0
  };
  if (initialData.standings.length > 0) renderStandings(initialData);
  renderBestLaps();
}

// ── Voice announcements ───────────────────────────────────────────────────────
const speechQueue = [];
let   speechBusy  = false;

// Renombrado slotime.* → pitwall.* de las claves de localStorage: si el
// navegador trae un valor guardado con el nombre antiguo y aún no hay uno
// nuevo, se copia para no perder la preferencia del usuario.
function _lsMigrate(oldKey, newKey) {
  try {
    if (localStorage.getItem(newKey) === null) {
      const v = localStorage.getItem(oldKey);
      if (v !== null) localStorage.setItem(newKey, v);
    }
  } catch {}
}

// 3 modos: 'all' = canta cada cruce, 'best' = solo nueva vuelta rápida del
// carril, 'off' = silenciado. Default: 'best' (comportamiento histórico).
const RACE_VOICE_KEY = 'pitwall.race.voiceMode';
_lsMigrate('slotime.race.voiceMode', RACE_VOICE_KEY);
const RACE_VOICE_MODES = ['all', 'best', 'off'];
let voiceMode = localStorage.getItem(RACE_VOICE_KEY) || 'best';

// Iconos SVG (stroke-style) por estado de voiceMode.
// best = altavoz + rayo (canta solo las vueltas rápidas)
const VOICE_ICON = {
  off:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4z"/><path d="M22 9l-6 6M16 9l6 6"/></svg>',
  best: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6L4.5 9.5H1.5v5h3L9 18z"/><path d="M17 3.5l-3.2 6.5H17l-1 7 4.5-7h-3l1-6.5z" fill="currentColor" stroke="none"/></svg>',
  all:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4z"/><path d="M15 9a3 3 0 0 1 0 6"/><path d="M18 6a7 7 0 0 1 0 12"/></svg>',
};
function voiceLabel() {
  if (voiceMode === 'off')  return I18N.t('client.js.sin_voz');
  if (voiceMode === 'best') return I18N.t('client.js.solo_rapidas');
  return                          I18N.t('client.common.todas');
}
function voiceTitle() {
  return voiceMode === 'off'  ? I18N.t('client.js.voz_off_title') :
         voiceMode === 'best' ? I18N.t('client.js.voz_best_title') :
                                I18N.t('client.js.voz_all_title');
}
function refreshVoiceBtn() {
  const btn = document.getElementById('voiceBtn');
  if (!btn) return;
  const icon = VOICE_ICON[voiceMode] || VOICE_ICON.all;
  btn.innerHTML = icon + '<span>' + voiceLabel() + '</span>';
  btn.title     = voiceTitle();
  // Resalta como GO (ámbar/glow) cuando está en modo 'best' (sólo rápidas).
  btn.classList.toggle('lbtn--go',   voiceMode === 'best');
  btn.classList.toggle('lbtn--back', voiceMode !== 'best');
}
function toggleVoice() {
  const idx = RACE_VOICE_MODES.indexOf(voiceMode);
  voiceMode = RACE_VOICE_MODES[(idx + 1) % RACE_VOICE_MODES.length];
  try { localStorage.setItem(RACE_VOICE_KEY, voiceMode); } catch {}
  if (voiceMode === 'off') {
    speechQueue.length = 0;
    window.speechSynthesis?.cancel();
    speechBusy = false;
  }
  refreshVoiceBtn();
}
// Inicializa el botón al cargar
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', refreshVoiceBtn);
} else {
  refreshVoiceBtn();
}

function formatMsForSpeech(ms) {
  if (ms == null) return '';
  const totalSec   = Math.floor(ms / 1000);
  const hundredths = Math.floor((ms % 1000) / 10);
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60);
  const hStr = String(hundredths).padStart(2, '0');
  if (mins > 0) return `${mins}:${String(secs).padStart(2,'0')}.${hStr}`;
  // Spoken as "12 con 45" (ES) / "12 45" (EN) — sounds natural for lap times
  return I18N.t('client.js.secs_con_hstr', { secs: secs, hStr: hStr });
}

function drainSpeech() {
  if (!speechQueue.length) { speechBusy = false; return; }
  speechBusy = true;
  const utt = new SpeechSynthesisUtterance(speechQueue.shift());
  utt.lang  = speechLocale();
  utt.rate  = 1.15;
  utt.onend = utt.onerror = drainSpeech;
  window.speechSynthesis.speak(utt);
}

function announce(text) {
  if (!window.speechSynthesis || voiceMode === 'off') return;
  speechQueue.push(text);
  if (!speechBusy) drainSpeech();
}

// ── Socket.io ─────────────────────────────────────────────────────────────────
// Always open the socket on the live page (even when the current manga is
// finished) so the hardware GO can start the next pending manga and navigate
// here. The server only fires GO when at least one localhost client is on a
// live page — so we MUST emit race:live:join regardless of manga status.
{
  const socket = io();

  socket.on('connect', () => socket.emit('race:live:join'));
  window.addEventListener('beforeunload', () => socket.emit('race:live:leave'));

  // Franja «el GO no es de este directo» (solo en el ordenador de la pista y si
  // a la carrera le queda algo por correr: RACE_DATA.goStrip).
  function renderGoStrip(st) {
    const el = document.getElementById('goStrip');
    if (!el || !RACE_DATA.goStrip || !st) return;
    const mine = st.raceId === RACE_DATA.raceId || st.reason === 'sim_replay';
    // `no_live_viewer` de esta carrera: el join de este directo aún no ha llegado.
    if (mine && (st.owner === 'race' || st.reason === 'no_live_viewer')) { el.hidden = true; return; }
    // El warm-up de ESTA carrera tiene su propio panel: no es «otra carrera».
    if (mine && st.owner === 'warmup') { el.hidden = true; return; }
    const race = st.raceName || '';
    // Fin de tanda: el GO vuelve con «▶ Tanda N», no con «Recuperar».
    const atTandaEnd = RACE_DATA.nextTandaNumber != null || (mine && st.reason === 'tanda_boundary');
    let text, canClaim = false;
    if (st.owner === 'training' && atTandaEnd) {
      text = RACE_DATA.nextTandaNumber != null
        ? I18N.t('client.js.go_entreno_pulsa_tanda', { n: RACE_DATA.nextTandaNumber })
        : I18N.t('client.js.go_entreno_prepara_tanda');
    }
    else if (st.owner === 'training') { text = I18N.t('client.js.go_lo_tiene_el_entreno'); canClaim = true; }
    else if (st.owner === 'pole') { text = I18N.t('client.js.go_lo_tiene_la_pole', { race }); }
    else { text = I18N.t('client.js.go_lo_tiene_otra_carrera', { race }); canClaim = st.reason === 'claimed'; }
    el.textContent = '';
    const span = document.createElement('span');
    span.className = 'go-strip__text';
    span.textContent = text;
    el.appendChild(span);
    if (canClaim) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'go-strip__btn';
      btn.textContent = I18N.t('client.js.recuperar_el_go');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await fetch('/api/go-owner/claim', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ raceId: RACE_DATA.raceId }),
          });
          renderGoStrip(await r.json());
        } catch { btn.disabled = false; }
      });
      el.appendChild(btn);
    }
    el.hidden = false;
  }
  renderGoStrip(RACE_DATA.goOwner);
  socket.on('go:owner', renderGoStrip);

  // Cambios de neumático: repinta los badges 🛞 en cuanto el control registra
  // una entrega o edición. Vale con la manga activa o en espera.
  socket.on('tires:changed', (d) => {
    if (!d || d.raceId === RACE_DATA.raceId) refreshTireIndicators();
  });

  // Corrección de vueltas sin manga viva (la de esta página ya terminó): no
  // llega ningún 'standings', así que se recarga para traer lo corregido.
  socket.on('laps:corrected', (d) => {
    if (d && d.raceId === RACE_DATA.raceId && !d.running && !RACE_DATA.isActive) location.reload();
  });

  // ── DS-300 link status banner ─────────────────────────────────────────────
  const banner      = document.getElementById('serialBanner');
  const bannerText  = document.getElementById('serialBannerText');
  const bannerSince = document.getElementById('serialBannerSince');
  let serialDownSince = null;
  // `data.connected` es el OR de todas las fuentes: con 3 cajas y una muerta sigue
  // siendo true. El aviso se decide por `data.down` (las cajas caídas, 1-based).
  socket.on('serial:status', (data) => {
    if (!banner) return;
    const down = Array.isArray(data.down) ? data.down : [];
    const total = Array.isArray(data.circuits) ? data.circuits.length : 0;

    if (data.simulating || down.length === 0) {
      banner.hidden = true;
      serialDownSince = null;
      return;
    }

    if (bannerText) {
      if (down.length === total && total <= 1) {
        bannerText.textContent = banner.dataset.msgAll;
      } else {
        const label = banner.dataset.boxLabel;
        const cajas = down.map(n => `${label} ${n}`).join(', ');
        bannerText.textContent = banner.dataset.msgSome.replace('{cajas}',
          cajas.charAt(0).toUpperCase() + cajas.slice(1));
      }
    }

    // El primer corte manda: si cae una segunda caja, el contador sigue midiendo
    // desde el primer fallo, no se reinicia.
    if (serialDownSince === null) {
      const heartbeats = (data.circuits || [])
        .filter(c => !c.connected && c.lastHeartbeatTs)
        .map(c => c.lastHeartbeatTs);
      serialDownSince = heartbeats.length ? Math.max(...heartbeats) : Date.now();
    }
    banner.hidden = false;
    updateSerialSince();
  });
  function updateSerialSince() {
    if (!banner || banner.hidden || !bannerSince || !serialDownSince) return;
    const secs = Math.max(0, Math.floor((Date.now() - serialDownSince) / 1000));
    const mins = Math.floor(secs / 60);
    bannerSince.textContent = mins > 0 ? `· ${mins}m ${secs % 60}s` : `· ${secs}s`;
  }
  setInterval(updateSerialSince, 1000);

  if (RACE_DATA.isActive) {
    socket.on('connect', () => socket.emit('standings:request'));

    socket.on('standings', (data) => {
      renderStandings(data);
      renderCircuitTimers(data.circuits);
      if (data.remainingMs != null) {
        if (data.elapsedMs != null) RACE_DATA.durationMs = data.remainingMs + data.elapsedMs;
        if (RACE_DATA.isPaused) {
          // Pausada: sincroniza el valor congelado sin arrancar la cuenta atrás.
          remainingMs = data.remainingMs;
          if (timerEl) timerEl.textContent = formatRemaining(remainingMs);
        } else if (!timerInt) {
          startCountdown(data.remainingMs);
        } else if (lastTickAt) {
          remainingMs = data.remainingMs;
        }
      }
    });

    socket.on('lane:on_track', ({ lane }) => {
      const card = document.getElementById(`card-${lane}`);
      if (!card || card.classList.contains('is-rest')) return;
      const existing = card.querySelector('.on-track-msg');
      if (existing) existing.remove();
      const msg = document.createElement('div');
      msg.className = 'on-track-msg';
      msg.textContent = I18N.t('client.common.en_pista');
      card.appendChild(msg);
      setTimeout(() => msg.remove(), 3000);
    });

    // El servidor agrupa cruces en lote bajo carga (SocketService.emitLap):
    // el evento SIEMPRE llega como array (de 1 elemento con pocos clientes),
    // nunca se pierde ninguno aunque estén repartidos entre varios carriles.
    function processLap(lap) {
      addTick(lap);
      flashCard(lap.lane, lap.isExit);
      // Marca de tiempo del cruce, para desempatar el líder de vueltas de manga.
      if (lap.elapsedMs != null) mangaCrossMs[lap.lane] = lap.elapsedMs;

      // Pit-stop indicator next to the lane name. Stays visible once a lane
      // has had any pit-stop in the manga. If there's more than one, show
      // "+N" suffix so spectators can tell how many extra pit-stops it had.
      updatePitIndicator(lap.lane, lap.pitStopCount ?? 0);
      updateExitIndicator(lap.lane, lap.exitCount ?? 0);
      _pitLapMs[lap.lane] = lap.isPitStop ? lap.lapTimeMs : null;
      if (lap.isPitStop) flashChip(`card-pit-${lap.lane}`);

      // The "fastest laps by lane" panel updates via the `standings` event
      // that fires right after this lap (server emits both back-to-back), and
      // that payload carries the race-wide best — not just this manga's best.

      // Voz según modo:
      //   off  → nunca
      //   best → solo nueva vuelta rápida del carril (skip exits y vuelta 1)
      //   all  → cada cruce no-exit
      if (!lap.isExit) {
        const isLaneBest = lap.lapNumber > 1 && lap.lapTimeMs === lap.bestLapMs;
        if (voiceMode === 'all') {
          const time = formatMsForSpeech(lap.lapTimeMs);
          const text = I18N.t('client.js.v_time', { v: lap.name, time: time });
          announce(text);
        } else if (voiceMode === 'best' && isLaneBest) {
          const time = formatMsForSpeech(lap.lapTimeMs);
          const text = I18N.t('client.js.v_vuelta_rapida_time', { v: lap.name, time: time });
          announce(text);
        }
      }
    }
    socket.on('lap', (laps) => laps.forEach(processLap));

    // Ghost lap discarded by Pt: TTS announcement so the race director hears it
    // y pueda revisar/corregir desde la pantalla de correcciones.
    // Avisos críticos: se anuncian aunque la voz esté en "off" (igual que
    // "Queda 1 minuto" / "Quedan 30 segundos"), por eso usan announceWarning y no
    // announce (que respeta el mute).
    socket.on('lap:ghost', ({ lane }) => {
      announceWarning(I18N.t('client.js.vuelta_ignorada_pista_lane', { lane: lane }));
    });

    // Reasignación: cuando el carril que se saltó la vuelta cruza y se CERTIFICA,
    // se le ASIGNA el fantasma. La "Vuelta ignorada" YA se anunció al detectar el
    // fantasma (evento lap:ghost), así que aquí solo se anuncia la ASIGNACIÓN —
    // repetir "ignorada" sería redundante.
    socket.on('lap:reassigned', ({ toLane }) => {
      announceWarning(I18N.t('client.js.vuelta_asignada_pista_tolane', { toLane: toLane }));
    });

    // Retroactive crash: lap 1 turned out to be an exit once we saw lap 2.
    // No voice announcement — the UI will re-classify V1 on the next standings.
    socket.on('lap:retro_exit', () => {});

    socket.on('tick', ({ elapsedMs, circuits }) => {
      renderCircuitTimers(circuits);
      // durationMs is set from standings data; this fires only if standings was missed
      if (timerInt === null && RACE_DATA.durationMs && !RACE_DATA.isPaused) {
        startCountdown(RACE_DATA.durationMs - elapsedMs);
      }
    });

    socket.on('manga:stopped', (data) => {
      if (data?.mangaId && data.mangaId !== RACE_DATA.mangaId) return;
      RACE_DATA.isActive = false;
      if (timerInt) { clearInterval(timerInt); timerInt = null; }
      statusEl.innerHTML = `<span class="status-text status-text--finished">${I18N.t('client.common.finalizada_2')}</span>`;
      document.body.classList.add('manga-finished');
      _startSwapRotation();
      timerEl.textContent = '00:00';

      // Show next-lane indicator on each card
      if (data?.nextLanes && Object.keys(data.nextLanes).length > 0) {
        Object.entries(data.nextLanes).forEach(([cardKey, info]) => {
          const card = document.getElementById(`card-${cardKey}`);
          if (!card) return;
          const existing = card.querySelector('.next-lane-badge');
          if (existing) existing.remove();
          appendNextLaneBadge(card, info);
        });
      }

      // Tanda finished — show "Next Tanda" button if one exists
      if (data?.isTandaEnd && data.nextTandaId) {
        const actions = document.querySelector('.live-header__actions');
        if (actions && !document.getElementById('next-tanda-btn')) {
          const btn = document.createElement('button');
          btn.id        = 'next-tanda-btn';
          btn.className = 'lbtn lbtn--go';
          btn.innerHTML = I18N.t('client.js.tanda_v', { v: data.nextTandaNumber });
          btn.addEventListener('click', async () => {
            btn.disabled   = true;
            btn.textContent = I18N.t('client.js.cargando');
            try {
              const r = await fetch(
                `/races/${RACE_DATA.raceId}/tandas/${RACE_DATA.tandaId}/next-tanda`,
                { method: 'POST' }
              );
              const d = await r.json();
              if (d.ok) {
                location.href = `/races/${RACE_DATA.raceId}/mangas/${d.mangaId}/live`;
              }
            } catch {
              btn.disabled   = false;
              btn.textContent = I18N.t('client.js.tanda_v', { v: data.nextTandaNumber });
            }
          });
          actions.prepend(btn);
        }
      }

      // Refresh the page after a short delay so the server-rendered
      // "Repetir" button (which only appears when manga.status='finished')
      // is shown. The delay lets the director see the "Finalizada" badge
      // and next-lane indicators before the reload.
      setTimeout(() => location.reload(), 2000);
    });

    // Manga seguida tras un STOP con un DS: PitWall no puede cortar la corriente.
    (function () {
      const banner = document.getElementById('afterStopBanner');
      const text   = document.getElementById('afterStopText');
      if (!banner || !text) return;
      const mmss = (ms) => { const s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
      const show = (msg, red) => { text.textContent = msg; banner.classList.toggle('serial-banner--ok', !red); banner.hidden = false; };
      socket.on('afterstop:box', (d) => {
        if (d.match) show(I18N.t('client.js.afterstop_ok', { box: mmss(d.boxMs) }), false);
        else if (d.boxMs == null) show(I18N.t('client.js.afterstop_sin_tiempo', { quedan: mmss(d.remainingMs) }), true);
        else show(I18N.t('client.js.afterstop_mismatch', { box: mmss(d.boxMs), quedan: mmss(d.remainingMs) }), true);
      });
      socket.on('afterstop:stop_box', () => show(I18N.t('client.js.afterstop_parar'), true));
      socket.on('afterstop:box_stopped', () => { banner.hidden = true; });
    })();

    socket.on('manga:cancelled', (data) => {
      RACE_DATA.isActive = false;
      if (!data.mangaId || data.mangaId === RACE_DATA.mangaId) {
        location.reload();
      }
    });

    socket.on('manga:paused', () => {
      RACE_DATA.isPaused = true;
      if (timerInt) { clearInterval(timerInt); timerInt = null; }
      let ov = document.getElementById('pause-overlay');
      if (!ov) {
        ov = document.createElement('div');
        ov.id = 'pause-overlay';
        ov.className = 'pause-overlay';
        ov.textContent = I18N.t('client.js.pausa_2');
        // Dentro de .live-layout (no document.body): así cubre solo las
        // tarjetas y deja los botones de la cabecera clicables.
        (document.querySelector('.live-layout') || document.body).appendChild(ov);
      }
      if (statusEl) statusEl.innerHTML = `<span class="status-dot status-dot--paused"></span><span class="status-text status-text--paused">${I18N.t('client.common.pausada')}</span>`;
    });

    socket.on('manga:resumed', () => {
      RACE_DATA.isPaused = false;
      document.getElementById('pause-overlay')?.remove();
      if (statusEl) statusEl.innerHTML = `<span class="status-dot status-dot--active"></span><span class="status-text status-text--active">${I18N.t('client.common.en_carrera')}</span>`;
      const hasSema = !!document.getElementById('semaphore-overlay');
      // Quien pulsó RESUME (AJAX) recarga tras el verde para refrescar el botón
      // (RESUME → PAUSE) y el reloj. El resto de clientes reanudan en caliente.
      if (_pendingActionReload) {
        _pendingActionReload = false;
        if (hasSema) semaphoreGo(() => location.reload());
        else location.reload();
        return;
      }
      // Reanuda la cuenta atrás (clientes que no recargan, p.ej. la vista TV).
      if (!timerInt && remainingMs > 0) startCountdown(remainingMs);
      // If the resume semaphore is on screen (lit during the 3s A6→A3 window),
      // flip it to green and dismiss — same flow as the GO countdown.
      if (hasSema) semaphoreGo(null);
    });

    // Pausa POR CIRCUITO: marca/desmarca los carriles de ese circuito (cuando
    // se pausan TODOS aparece además el overlay global via manga:paused).
    socket.on('circuit:state', ({ status, lanes }) => {
      const paused = status === 'paused';
      (lanes || []).forEach(lane => {
        const card = document.getElementById(`card-${lane}`);
        if (!card) return;
        card.classList.toggle('lane-paused', paused);
        let badge = card.querySelector('.lane-pause-badge');
        if (paused && !badge) {
          badge = document.createElement('div');
          badge.className = 'lane-pause-badge';
          badge.textContent = I18N.t('client.js.pausa_2');
          card.appendChild(badge);
        } else if (!paused && badge) {
          badge.remove();
        }
      });
    });
  }

  // Sin dueño (GO por software, reanudación) el semáforo es de quien lo ve.
  socket.on('race:semaphore', (go) => {
    if (go && go.owner && !(go.owner === 'race' && (go.raceId == null || go.raceId === RACE_DATA.raceId))) return;
    showSemaphore();
  });
  socket.on('race:semaphore_step', () => semaphoreStep());

  // GO / REANUDAR manual (simulación/BART): enviar por AJAX para NO recargar la
  // página, así la animación del semáforo (race:semaphore) no se pierde. El
  // arranque/reanudación real lo dispara el server al ponerse verde:
  //   GO     → manga:started  (recarga todos los clientes a la carrera)
  //   RESUME → manga:resumed  (recarga SOLO a quien pulsó, vía _pendingActionReload)
  function wireAjaxAction(formId, reloadOnDone) {
    const form = document.getElementById(formId);
    if (!form) return;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      if (reloadOnDone) _pendingActionReload = true;
      try {
        const r = await fetch(form.action, {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(new FormData(form)),
        });
        if (r.status === 409) {
          const body = await r.json().catch(() => ({}));
          _pendingActionReload = false;
          if (btn) btn.disabled = false;
          if (body.message) alert(body.message);
          return;
        }
        // No recargamos aquí: los eventos socket conducen la transición.
      } catch (err) {
        _pendingActionReload = false;
        location.reload();   // fallback si el fetch falla
      }
    });
  }
  wireAjaxAction('goForm', false);      // GO: manga:started ya recarga
  wireAjaxAction('resumeForm', true);   // RESUME: recargar tras el verde

  // ── Driver check-in ────────────────────────────────────────────────────────
  socket.on('driver_checkin', ({ lane, driverName }) => {
    setActiveDriver(lane, driverName);
    refreshDriverTimes();
  });

  // Navigate to next manga when DS hardware GO starts it after current finished
  socket.on('manga:started', (data) => {
    if (RACE_DATA.isActive) return;
    if (data.mangaId && data.mangaId !== RACE_DATA.mangaId) {
      // Conservar ?view= / ?side= de esta ventana (pantalla de sala, segunda pantalla).
      semaphoreGo(() => { location.href = `/races/${RACE_DATA.raceId}/mangas/${data.mangaId}/live${location.search}`; });
    } else {
      semaphoreGo(() => location.reload());
    }
  });
}

// ── Driver check-in helpers ───────────────────────────────────────────────────
function setActiveDriver(lane, driverName) {
  const el = document.getElementById(`card-driver-${lane}`);
  const card = document.getElementById(`card-${lane}`);
  const nameSpan = card ? card.querySelector('.lane-card__name') : null;

  // 1) Row dedicado (visible en V2)
  if (el) {
    if (driverName) {
      el.innerHTML = `<span class="lane-card__driver-name">👤 ${driverName}</span>`;
      el.classList.add('lane-card__driver-row--active');
    } else {
      el.innerHTML = '';
      el.classList.remove('lane-card__driver-row--active');
    }
  }

  // 2) Flip nombre equipo ↔ piloto (V1). El span se superpone al nombre y solo
  //    se ve durante la ventana body.show-driver (10s de cada 40s).
  if (nameSpan) {
    nameSpan.querySelector('.lane-card__driver-inline')?.remove();
    if (driverName) {
      const inline = document.createElement('span');
      inline.className = 'lane-card__driver-inline';
      inline.textContent = '👤 ' + driverName;
      nameSpan.appendChild(inline);
      card?.classList.add('has-driver');
    } else {
      card?.classList.remove('has-driver');
    }
  }

  card?.classList.toggle('no-driver', !!RACE_DATA.driverControl && !driverName);
  if (!driverName) document.getElementById(`card-drive-${lane}`)?.setAttribute('hidden', '');

  // 3) Flash en la card al checkin
  if (driverName && card) {
    card.classList.add('card-checkin-flash');
    setTimeout(() => card.classList.remove('card-checkin-flash'), 800);
  }
}

// Tiempo conducido en la carrera por el piloto de cada carril, frente al
// máximo por piloto (barra en las tarjetas V2/V3). Ámbar desde el 85 %.
const DRIVER_TIMES_POLL_MS = 15000;
function _fmtHM(ms) {
  const min = Math.floor(Math.max(0, ms) / 60000);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}
function updateDriveTime(lane, totalMs, maxMs) {
  const wrap = document.getElementById(`card-drive-${lane}`);
  const fill = document.getElementById(`card-drive-fill-${lane}`);
  const time = document.getElementById(`card-drive-time-${lane}`);
  if (!wrap || !fill || !time) return;
  const frac = maxMs ? totalMs / maxMs : 0;
  wrap.hidden = false;
  time.textContent = maxMs ? `${_fmtHM(totalMs)} / ${_fmtHM(maxMs)}` : _fmtHM(totalMs);
  fill.style.width = (Math.min(1, frac) * 100).toFixed(1) + '%';
  wrap.classList.toggle('no-max', !maxMs);
  wrap.classList.toggle('is-near', !!maxMs && frac >= 0.85 && frac < 1);
  wrap.classList.toggle('is-over', !!maxMs && frac >= 1);
}
function refreshDriverTimes() {
  if (!RACE_DATA.driverControl) return;
  fetch(`/races/${RACE_DATA.raceId}/mangas/${RACE_DATA.mangaId}/driver-times.json`)
    .then(r => r.json())
    .then(d => {
      Object.entries(d.lanes || {}).forEach(([lane, info]) =>
        updateDriveTime(lane, info.totalMs || 0, d.maxMs || 0));
    })
    .catch(() => {});
}
if (RACE_DATA.driverControl) {
  refreshDriverTimes();
  if (RACE_DATA.isActive) setInterval(refreshDriverTimes, DRIVER_TIMES_POLL_MS);
}

// ── QR scanner input (USB reader acts as keyboard + Enter) ────────────────────
if (RACE_DATA.isTeam && RACE_DATA.hasQrCheckin) {
  const qrBuffer  = { value: '', timer: null };
  const QR_TIMEOUT = 80; // ms between keystrokes — scanner is faster than human

  document.addEventListener('keydown', e => {
    // Ignore if focus is on an interactive element (manual override inputs)
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.key === 'Enter') {
      const code = qrBuffer.value.trim();
      qrBuffer.value = '';
      if (code.startsWith('DRV:')) submitQR(code);
      return;
    }

    if (e.key.length === 1) {
      qrBuffer.value += e.key;
      clearTimeout(qrBuffer.timer);
      qrBuffer.timer = setTimeout(() => { qrBuffer.value = ''; }, 500);
    }
  });

  async function submitQR(qrCode) {
    try {
      const r = await fetch(`/races/${RACE_DATA.raceId}/mangas/${RACE_DATA.mangaId}/checkin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qr_code: qrCode }),
      });
      const data = await r.json();
      if (!data.ok) {
        showCheckinToast(data.error === 'driver_not_in_manga'
          ? (I18N.t('client.js.piloto_no_asignado_a_esta_manga'))
          : (I18N.t('client.js.qr_no_reconocido')), 'error');
      }
    } catch { /* ignore network errors */ }
  }

  function showCheckinToast(msg, type = 'ok') {
    let toast = document.getElementById('checkin-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'checkin-toast';
      toast.style.cssText = 'position:fixed;bottom:1.5rem;left:50%;transform:translateX(-50%);padding:.6rem 1.25rem;border-radius:8px;font-size:.9rem;font-weight:600;z-index:500;transition:opacity .3s;pointer-events:none';
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.background = type === 'error' ? '#b91c1c' : '#166534';
    toast.style.color = '#fff';
    toast.style.opacity = '1';
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { toast.style.opacity = '0'; }, 2500);
  }
}

// ── Manual override popup ─────────────────────────────────────────────────────
if (RACE_DATA.isTeam && RACE_DATA.hasQrCheckin) {
  const lanesGrid = document.getElementById('lanesGrid');

  lanesGrid.addEventListener('click', e => {
    const card = e.target.closest('.lane-card:not(.is-rest)');
    if (!card) return;
    const lane = parseInt(card.id.replace('card-', ''));
    openManualOverride(lane);
  });

  function openManualOverride(lane) {
    const existing = document.getElementById('manual-override-popup');
    if (existing) existing.remove();

    // Get team members for this lane
    const laneData = RACE_DATA.lanes.find(l => l.lane === lane);
    if (!laneData || !laneData.teamMembers?.length) return;

    const popup = document.createElement('div');
    popup.id = 'manual-override-popup';
    popup.style.cssText = 'position:fixed;inset:0;z-index:500;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center';

    const members = laneData.teamMembers.map(m =>
      `<button class="btn btn--ghost" style="width:100%;text-align:left;padding:.6rem .75rem;font-size:1rem"
               data-driver-id="${m.id}" data-driver-name="${m.name}">
         👤 ${m.name}
       </button>`
    ).join('');

    popup.innerHTML = `
      <div style="background:#161b22;border:1px solid #30363d;border-radius:10px;padding:1.25rem;min-width:260px;max-width:90vw">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:1rem">
          <strong style="color:#e6edf3">${I18N.t('client.js.piloto_en_carril')} ${lane}</strong>
          <button id="closeOverride" class="btn btn--ghost btn--sm">✕</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:.4rem">${members}</div>
      </div>`;

    document.body.appendChild(popup);
    popup.querySelector('#closeOverride').addEventListener('click', () => popup.remove());
    popup.addEventListener('click', e => { if (e.target === popup) popup.remove(); });

    popup.querySelectorAll('[data-driver-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const driverId   = btn.dataset.driverId;
        const driverName = btn.dataset.driverName;
        popup.remove();
        await fetch(`/races/${RACE_DATA.raceId}/mangas/${RACE_DATA.mangaId}/checkin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lane, driver_id: driverId }),
        });
        setActiveDriver(lane, driverName);
      });
    });
  }
}

// ── Toolbar: columnas visibles + zoom ─────────────────────────────────────────
(function () {
  const COLS = ['vlt', 'total', 'ultima', 'mejor', 'media', 'delta'];
  const body = document.body;
  const LS_COLS = 'pitwall.live.cols';
  const LS_ZOOM = 'pitwall.live.zoom';
  _lsMigrate('slotime.live.cols', LS_COLS);
  _lsMigrate('slotime.live.zoom', LS_ZOOM);

  // Estado inicial
  let cols = {};
  try {
    const saved = JSON.parse(localStorage.getItem(LS_COLS) || '{}');
    COLS.forEach(c => { cols[c] = saved[c] !== false; });   // true por defecto
  } catch { COLS.forEach(c => { cols[c] = true; }); }

  let zoom = parseFloat(localStorage.getItem(LS_ZOOM) || '1');
  if (!isFinite(zoom) || zoom < 0.5 || zoom > 2.0) zoom = 1;

  function applyCols() {
    COLS.forEach(c => body.classList.toggle('hide-col-' + c, !cols[c]));
    document.querySelectorAll('.live-toolbar__cb').forEach(cb => {
      const k = cb.dataset.col;
      if (k && cols[k] !== undefined) cb.checked = !!cols[k];
    });
    try { localStorage.setItem(LS_COLS, JSON.stringify(cols)); } catch {}
    // Refit cards porque el ancho efectivo por columna cambia al ocultar
    if (typeof fitLaneCards === 'function') requestAnimationFrame(() => fitLaneCards());
    setTimeout(() => window.refreshLaneMarquees?.(), 50);
  }

  function applyZoom() {
    zoom = Math.max(0.5, Math.min(2.0, zoom));
    body.style.setProperty('--ln-zoom', String(zoom));
    const lbl = document.getElementById('zoomVal');
    if (lbl) lbl.textContent = Math.round(zoom * 100) + '%';
    try { localStorage.setItem(LS_ZOOM, String(zoom)); } catch {}
    setTimeout(() => window.refreshLaneMarquees?.(), 50);
  }

  // Bind eventos
  document.querySelectorAll('.live-toolbar__cb').forEach(cb => {
    cb.addEventListener('change', () => {
      cols[cb.dataset.col] = cb.checked;
      applyCols();
    });
  });
  document.getElementById('zoomPlus') ?.addEventListener('click', () => { zoom = Math.min(2.0, Math.round((zoom + 0.1) * 10) / 10); applyZoom(); });
  document.getElementById('zoomMinus')?.addEventListener('click', () => { zoom = Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10); applyZoom(); });
  document.getElementById('zoomReset')?.addEventListener('click', () => { zoom = 1; applyZoom(); });

  applyCols();
  applyZoom();
})();

// ── Marquee automático para nombres de piloto que no caben en su columna ────
// Detecta overflow del span .lane-card__name dentro de su contenedor y activa
// la animación CSS que lo desplaza. Recalcula al cargar, al cambiar zoom y al
// redimensionar la ventana.
(function () {
  function refreshMarquees() {
    document.querySelectorAll('.lane-card__name').forEach(el => {
      const container = el.parentElement;
      if (!container) return;
      // Quitamos el flag para medir el ancho real
      el.classList.remove('lane-card__name--overflow');
      el.style.removeProperty('--lane-name-shift');
      // El name-row es display:contents (mide 0): si el contenedor no tiene
      // caja, medimos contra el propio span (su ancho flex/grid asignado).
      const boxW = container.clientWidth > 0 ? container.clientWidth : el.clientWidth;
      const overflow = el.scrollWidth - boxW;
      if (overflow > 4) {
        // shift = -(overflow + un pequeño margen para que se vea el final)
        const shiftPx = -(overflow + 8);
        el.style.setProperty('--lane-name-shift', shiftPx + 'px');
        el.classList.add('lane-card__name--overflow');
      }
    });
  }
  // Expone globalmente por si lo necesita otro código
  window.refreshLaneMarquees = refreshMarquees;

  // Recalcula tras cualquier cambio relevante
  window.addEventListener('resize', refreshMarquees);
  // Inicial — defer para que el layout esté calculado
  requestAnimationFrame(() => requestAnimationFrame(refreshMarquees));
})();
