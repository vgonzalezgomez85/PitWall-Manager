'use strict';

// Gap de vueltas frente al líder al cierre de cada manga, de toda la carrera.
// PURO (sin BD): lo usan Resultados y las estadísticas en vivo.
//
// mangas:    en orden de carrera (tanda, manga) [{ id, status, started_at }]
// lapTotals: vueltas válidas por manga y entidad [{ manga_id, key, laps, pits }]
// entityKeys: si se da, solo esas entidades (Resultados: las clasificadas)
// onlyFinished: solo mangas acabadas (en directo, la que corre no tiene cierre)
// assigned:  [{ manga_id, key }] carril asignado (no descanso). Si falta, corre
//            quien tiene vueltas en la manga.
//
// Eje X = ordinal de manga disputada (M1, M2…, seguido entre tandas); las que
// no tienen vueltas no cuentan. Líder = quien más vueltas reales lleva a ese
// cierre (0); el resto, negativo. Quien aún no ha corrido no tiene punto.
//
// racedPoints = la misma gráfica SIN DESCANSOS: x = nº de mangas corridas por la
// entidad; y = sus vueltas tras su k-ésima manga corrida menos las del mejor tras
// la suya. Así el que descansa no se hunde hasta que descansan los demás. Una
// manga asignada sin vueltas (avería) sí cuenta como corrida. `m` = manga real.
function buildGapByManga({ mangas = [], lapTotals = [], entityKeys = null, onlyFinished = false, assigned = null }) {
  const byManga = new Map();
  for (const r of lapTotals) {
    if (!byManga.has(r.manga_id)) byManga.set(r.manga_id, []);
    byManga.get(r.manga_id).push(r);
  }
  const allowed = entityKeys ? new Set(entityKeys) : null;
  const cum = new Map();
  const points = {};
  if (entityKeys) entityKeys.forEach(k => { points[k] = []; cum.set(k, 0); });
  const mangaTimes = {};
  const assignedBy = new Map();
  for (const a of assigned || []) {
    if (!assignedBy.has(a.manga_id)) assignedBy.set(a.manga_id, []);
    assignedBy.get(a.manga_id).push(a.key);
  }
  const racedCum = new Map();   // key → [{ cum, m, pit }] tras cada manga corrida
  let ord = 0;

  for (const m of mangas) {
    if (onlyFinished && m.status !== 'finished') continue;
    const rows = byManga.get(m.id);
    if (!rows || rows.length === 0) continue;
    ord++;
    if (m.started_at) mangaTimes[ord] = m.started_at;
    const pit = {};
    const raced = new Set();
    for (const r of rows) {
      if (allowed && !allowed.has(r.key)) continue;
      cum.set(r.key, (cum.get(r.key) || 0) + (r.laps || 0));
      pit[r.key] = (pit[r.key] || 0) + (r.pits || 0);
      if (!points[r.key]) points[r.key] = [];
      if (r.laps > 0) raced.add(r.key);
    }
    for (const k of assignedBy.get(m.id) || []) {
      if (allowed && !allowed.has(k)) continue;
      raced.add(k);
      if (!cum.has(k)) cum.set(k, 0);
      if (!points[k]) points[k] = [];
    }
    for (const k of raced) {
      if (!racedCum.has(k)) racedCum.set(k, []);
      racedCum.get(k).push({ cum: cum.get(k) || 0, m: ord, pit: pit[k] || 0 });
    }
    let leader = 0;
    for (const v of cum.values()) if (v > leader) leader = v;
    for (const [k, v] of cum) {
      if (v <= 0) continue;
      points[k].push({ x: ord, y: v - leader, pit: pit[k] || 0 });
    }
  }
  const racedPoints = {};
  Object.keys(points).forEach(k => { racedPoints[k] = []; });
  const best = [];
  for (const seq of racedCum.values()) seq.forEach((p, i) => { if (best[i] === undefined || p.cum > best[i]) best[i] = p.cum; });
  for (const [k, seq] of racedCum) {
    racedPoints[k] = seq.map((p, i) => ({ x: i + 1, y: p.cum - best[i], m: p.m, pit: p.pit }));
  }
  return { points, racedPoints, mangaTimes, maxManga: ord, maxRaced: best.length };
}

module.exports = { buildGapByManga };
