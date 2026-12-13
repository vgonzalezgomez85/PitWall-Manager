'use strict';

// Gap de vueltas frente al líder al cierre de cada manga, de toda la carrera.
// PURO (sin BD): lo usan Resultados y las estadísticas en vivo.
//
// mangas:    en orden de carrera (tanda, manga) [{ id, status, started_at }]
// lapTotals: vueltas válidas por manga y entidad [{ manga_id, key, laps, pits }]
// entityKeys: si se da, solo esas entidades (Resultados: las clasificadas)
// onlyFinished: solo mangas acabadas (en directo, la que corre no tiene cierre)
//
// Eje X = ordinal de manga disputada (M1, M2…, seguido entre tandas); las que
// no tienen vueltas no cuentan. Líder = quien más vueltas reales lleva a ese
// cierre (0); el resto, negativo. Quien aún no ha corrido no tiene punto.
function buildGapByManga({ mangas = [], lapTotals = [], entityKeys = null, onlyFinished = false }) {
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
  let ord = 0;

  for (const m of mangas) {
    if (onlyFinished && m.status !== 'finished') continue;
    const rows = byManga.get(m.id);
    if (!rows || rows.length === 0) continue;
    ord++;
    if (m.started_at) mangaTimes[ord] = m.started_at;
    const pit = {};
    for (const r of rows) {
      if (allowed && !allowed.has(r.key)) continue;
      cum.set(r.key, (cum.get(r.key) || 0) + (r.laps || 0));
      pit[r.key] = (pit[r.key] || 0) + (r.pits || 0);
      if (!points[r.key]) points[r.key] = [];
    }
    let leader = 0;
    for (const v of cum.values()) if (v > leader) leader = v;
    for (const [k, v] of cum) {
      if (v <= 0) continue;
      points[k].push({ x: ord, y: v - leader, pit: pit[k] || 0 });
    }
  }
  return { points, mangaTimes, maxManga: ord };
}

module.exports = { buildGapByManga };
