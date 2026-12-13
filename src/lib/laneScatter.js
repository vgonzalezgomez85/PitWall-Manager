'use strict';

// Dispersión de los tiempos de vuelta de cada carril. PURO (sin BD): lo usan
// Resultados y las estadísticas en vivo.
//
// laps: [{ lane, ms, key, mangaIdx, lap, exit, pit }] — ya sin fantasmas,
//       vueltas de salida (warmup) ni repuestas (no son tiempos medidos)
// names: key → nombre
//
// Devuelve por carril las vueltas como tuplas compactas
// [ms, índice de entidad, mangaIdx, nº de vuelta, tipo (0 limpia, 1 salida, 2 pit)]
// y la mediana/mejor de las limpias calculadas con TODAS las vueltas. Una 24 h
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

  let sampled = false;
  const maxPerLane = Math.max(minPerLane, Math.floor(maxPoints / Math.max(1, byLane.size)));
  const lanes = [...byLane.keys()].sort((a, b) => a - b).map(lane => {
    const all = byLane.get(lane);
    const clean = all.filter(l => !l.exit && !l.pit);
    const cleanMs = clean.map(l => l.ms).sort((a, b) => a - b);
    const tuple = l => [l.ms, entIdx.get(l.key), l.mangaIdx, l.lap, l.pit ? 2 : (l.exit ? 1 : 0)];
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
    return {
      lane,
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
