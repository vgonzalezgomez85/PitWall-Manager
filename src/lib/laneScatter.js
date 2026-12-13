'use strict';

// Dispersión de los tiempos de vuelta de cada carril. PURO (sin BD): lo usan
// Resultados y las estadísticas en vivo.
//
// laps: [{ lane, ms, key, mangaIdx, lap, exit, pit }] — ya sin fantasmas,
//       vueltas de salida (warmup) ni repuestas (no son tiempos medidos)
// names: key → nombre
//
// Devuelve por carril las vueltas como tuplas compactas
// [ms, índice de entidad, mangaIdx, nº de vuelta, tipo (0 limpia, 1 salida, 2 pit), pase]
// y la mediana/mejor de las limpias calculadas con TODAS las vueltas. «Pase» es
// la vez que la entidad corre en ese carril (1.ª manga en él = 1, la siguiente
// = 2…): en una resistencia cada equipo vuelve varias veces a cada carril.
// `passes` y `groups` llevan esas medianas por pase y por entidad (pase 0 = todos
// sus pases juntos), exactas aunque los puntos sean una muestra. Una 24 h
// tiene 160.000 vueltas en 22 carriles: Chart.js no las pinta con soltura y el
// JSON pesaba 1,7 MB, así que las limpias se reparten un presupuesto total
// (`maxPoints`, con un mínimo por carril) y por encima se toma una muestra
// equiespaciada en orden de carrera, avisando con `sampled`. Las salidas y pits
// se guardan siempre: son pocas y son justo lo que se quiere ver.
const MAX_POINTS = 15000;
const MIN_PER_LANE = 600;

function median(sorted) {
  const n = sorted.length;
  if (!n) return null;
  return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function cleanStats(list) {
  const ms = list.filter(l => !l.exit && !l.pit).map(l => l.ms).sort((a, b) => a - b);
  return { cleanCount: ms.length, medianMs: median(ms), bestMs: ms.length ? ms[0] : null };
}

function buildLaneScatter({ laps = [], names = {}, maxPoints = MAX_POINTS, minPerLane = MIN_PER_LANE }) {
  const entKeys = [];
  const entIdx = new Map();
  const byLane = new Map();
  for (const l of laps) {
    if (!(l.lane > 0) || !(l.ms > 0)) continue;
    if (!entIdx.has(l.key)) { entIdx.set(l.key, entKeys.length); entKeys.push(l.key); }
    if (!byLane.has(l.lane)) byLane.set(l.lane, []);
    byLane.get(l.lane).push(l);
  }

  // Pase de cada vuelta: orden de las mangas de esa entidad en ese carril.
  const passOf = new Map();
  for (const all of byLane.values()) {
    const passByManga = new Map();
    const count = new Map();
    for (const l of [...all].sort((a, b) => a.mangaIdx - b.mangaIdx)) {
      const k = l.key + '|' + l.mangaIdx;
      if (!passByManga.has(k)) {
        const n = (count.get(l.key) || 0) + 1;
        count.set(l.key, n);
        passByManga.set(k, n);
      }
      passOf.set(l, passByManga.get(k));
    }
  }

  let sampled = false;
  const maxPerLane = Math.max(minPerLane, Math.floor(maxPoints / Math.max(1, byLane.size)));
  const lanes = [...byLane.keys()].sort((a, b) => a - b).map(lane => {
    const all = byLane.get(lane);
    const clean = all.filter(l => !l.exit && !l.pit);
    const cleanMs = clean.map(l => l.ms).sort((a, b) => a - b);
    const tuple = l => [l.ms, entIdx.get(l.key), l.mangaIdx, l.lap, l.pit ? 2 : (l.exit ? 1 : 0), passOf.get(l)];
    let kept;
    if (clean.length > maxPerLane) {
      sampled = true;
      const step = clean.length / maxPerLane;
      const pick = new Set();
      for (let i = 0; i < maxPerLane; i++) pick.add(clean[Math.floor(i * step)]);
      kept = all.filter(l => l.exit || l.pit || pick.has(l));
    } else {
      kept = all;
    }
    const byPass = new Map();
    const byGroup = new Map();
    for (const l of all) {
      const p = passOf.get(l), e = entIdx.get(l.key);
      if (!byPass.has(p)) byPass.set(p, []);
      byPass.get(p).push(l);
      for (const g of [e + '|0', e + '|' + p]) {
        if (!byGroup.has(g)) byGroup.set(g, { ent: e, pass: g === e + '|0' ? 0 : p, mangaIdx: g === e + '|0' ? null : l.mangaIdx, laps: [] });
        byGroup.get(g).laps.push(l);
      }
    }
    const passes = [...byPass.keys()].sort((a, b) => a - b)
      .map(p => ({ pass: p, ...cleanStats(byPass.get(p)) }));
    // [entidad, pase, mangaIdx, limpias, mediana, mejor]
    const groups = [...byGroup.values()]
      .sort((a, b) => a.ent - b.ent || a.pass - b.pass)
      .map(g => { const st = cleanStats(g.laps); return [g.ent, g.pass, g.mangaIdx, st.cleanCount, st.medianMs, st.bestMs]; });
    return {
      lane,
      passCount: passes.length ? passes[passes.length - 1].pass : 0,
      passes,
      groups,
      total: all.length,
      cleanCount: clean.length,
      medianMs: median(cleanMs),
      bestMs: cleanMs.length ? cleanMs[0] : null,
      laps: kept.map(tuple),
    };
  });

  return {
    entities: entKeys.map(k => ({ key: k, name: names[k] || k })),
    lanes,
    sampled,
  };
}

module.exports = { buildLaneScatter, MAX_POINTS };
