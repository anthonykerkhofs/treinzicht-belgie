// Infrabel open data (opendata.infrabel.be, licentie CC0): niet live, maar aanvullend voor België
//  - Ruwe stiptheid D-1: elke aankomst en elk vertrek van gisteren, per trein en per halte
//  - Operationele punten: alle stations en stopplaatsen met hun ligging
//  - Lijnsecties: het spoornet met lijnnummers
//  - Overwegen: ligging en type beveiliging
//  - Nationale stiptheid per maand en de belangrijkste incidenten
const BASE = 'https://opendata.infrabel.be/api/explore/v2.1/catalog/datasets';
export const IB = { trains: new Map(), stations: new Map(), points: [], lines: null, crossings: null, months: [], incidents: [], yday: null, date: null, err: {}, loadedAt: 0 };
let UA = 'Treinzicht/1.0';
export const setUA = u => { UA = u; };

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const ibKey = norm;
const fetchT = (u, ms = 120000) => fetch(u, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(ms) }).then(r => { if (!r.ok) throw Error('HTTP ' + r.status); return r; });
const lc = o => { const r = {}; for (const k in o) r[k.toLowerCase().replace(/^﻿/, '')] = o[k]; return r; };
const pick = (o, re, num) => { for (const k in o) if (re.test(k)) { const v = o[k]; if (v == null || v === '') continue; if (num) { const n = parseFloat(String(v).replace(',', '.')); if (!isNaN(n)) return n; } else if (typeof v !== 'object') return v; } return null; };
function geoOf(o) { for (const k in o) { const v = o[k]; if (v && typeof v === 'object' && typeof v.lon === 'number' && typeof v.lat === 'number') return [v.lon, v.lat]; } return null; }

function csv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const h = (rows.shift() || []).map(x => x.replace(/^﻿/, '').trim().toLowerCase());
  return rows.filter(r => r.length === h.length).map(r => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

/* ---------- Stations en stopplaatsen ---------- */
async function loadPoints() {
  const j = await (await fetchT(`${BASE}/operationele-punten-van-het-netwerk/exports/json`)).json();
  const out = [];
  for (const r0 of j) {
    const r = lc(r0), cls = String(r.classification || r.classificationnl || r.class_nl || r.class_fr || '');
    if (!/^(station|stopplaats|gare|point d.arr)/i.test(cls)) continue;
    const g = geoOf(r); if (!g) continue;
    const nl = r.longnamedutch || r.longnamefrench;
    out.push({ id: 'be-' + (r.ptcarid ?? norm(nl)), name: r.commerciallongnamedutch || nl, nameFr: r.commerciallongnamefrench || r.longnamefrench || '', key: norm(nl), cls: /stopplaats|arr/i.test(cls) ? 'Stopplaats' : 'Station', cc: 'BE', lon: g[0], lat: g[1] });
  }
  if (out.length > 50) IB.points = out;
}

/* ---------- Stiptheid van gisteren ---------- */
const secs = t => { const m = /^(\d{1,2}):(\d{2}):?(\d{2})?/.exec(t || ''); return m ? +m[1] * 3600 + +m[2] * 60 + +(m[3] || 0) : null; };
async function loadD1() {
  const rows = csv(await (await fetchT(`${BASE}/ruwe-gegevens-van-stiptheid-d-1/exports/csv?delimiter=%2C`, 240000)).text());
  const trains = new Map(), st = new Map(), ln = new Map();
  let date = null, n = 0, ok = 0, sum = 0;
  for (const r of rows) {
    const nr = String(r.train_no || '').trim(); if (!nr) continue;
    date = date || r.datdep;
    const da = r.delay_arr === '' || r.delay_arr == null ? null : +r.delay_arr, dd = r.delay_dep === '' || r.delay_dep == null ? null : +r.delay_dep;
    const name = r.ptcar_lg_nm_nl || '', pa = r.planned_time_arr || '', pd = r.planned_time_dep || '';
    let t = trains.get(nr);
    if (!t) { t = { nr, rel: r.relation || '', dir: r.relation_direction || '', op: r.train_serv || '', stops: [] }; trains.set(nr, t); }
    t.stops.push([name, pa.slice(0, 5), da, pd.slice(0, 5), dd, (r.planned_date_dep || r.planned_date_arr || '') + ' ' + (pd || pa)]);
    if (da != null) {
      const k = norm(name); let s = st.get(k);
      if (!s) { s = { name, n: 0, ok: 0, sum: 0, max: 0 }; st.set(k, s); }
      s.n++; if (da < 360) s.ok++; s.sum += Math.max(0, da); s.max = Math.max(s.max, da);
      n++; if (da < 360) ok++; sum += Math.max(0, da);
      const L = String(r.line_no_arr || '').trim();
      if (L) { let l = ln.get(L); if (!l) { l = { line: L, n: 0, ok: 0, sum: 0, st: new Map() }; ln.set(L, l); } l.n++; if (da < 360) l.ok++; l.sum += Math.max(0, da); l.st.set(name, (l.st.get(name) || 0) + 1); }
    }
  }
  const finals = [];
  for (const t of trains.values()) {
    t.stops.sort((a, b) => a[5] < b[5] ? -1 : a[5] > b[5] ? 1 : 0);
    t.stops = t.stops.map(s => s.slice(0, 5));
    const last = [...t.stops].reverse().find(s => s[2] != null);
    t.final = last ? Math.round(last[2] / 60) : null;
    t.from = t.stops[0] ? t.stops[0][0] : ''; t.to = t.stops.length ? t.stops[t.stops.length - 1][0] : '';
    if (t.final != null) finals.push(t);
  }
  const fOk = finals.filter(t => t.final < 6).length;
  const worstT = finals.sort((a, b) => b.final - a.final).slice(0, 10).map(t => ({ nr: t.nr, rel: t.rel, from: t.from, to: t.to, min: t.final }));
  const worstS = [...st.values()].filter(s => s.n >= 25).map(s => ({ name: s.name, n: s.n, pct: Math.round(s.ok / s.n * 1000) / 10, avg: Math.round(s.sum / s.n / 6) / 10 })).sort((a, b) => a.pct - b.pct).slice(0, 10);
  // Stiptheid per spoorlijn (aankomsten op die lijn), met de drukste stations als herkenning
  const lines = [...ln.values()].filter(l => l.n >= 40).map(l => ({ line: l.line, n: l.n, pct: Math.round(l.ok / l.n * 1000) / 10, avg: Math.round(l.sum / l.n / 6) / 10, via: [...l.st.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]) })).sort((a, b) => a.pct - b.pct);
  IB.trains = trains; IB.stations = st; IB.date = date; IB.perLine = lines;
  IB.yday = { date, trains: trains.size, arrivals: n, pct: n ? Math.round(ok / n * 1000) / 10 : null, avg: n ? Math.round(sum / n / 6) / 10 : null, finalPct: finals.length ? Math.round(fOk / finals.length * 1000) / 10 : null, worstT, worstS };
}

/* ---------- Spoornet en overwegen ---------- */
function simplify(pts, tol = 0.0004) { if (pts.length < 3) return pts; const out = [pts[0]]; for (let i = 1; i < pts.length - 1; i++) { const p = out[out.length - 1]; if (Math.abs(pts[i][0] - p[0]) + Math.abs(pts[i][1] - p[1]) > tol) out.push(pts[i]); } out.push(pts[pts.length - 1]); return out; }
async function loadLines() {
  const j = await (await fetchT(`${BASE}/lijnsecties/exports/geojson`)).json();
  const out = [];
  for (const f of j.features || []) {
    const g = f.geometry; if (!g) continue;
    const p = lc(f.properties || {});
    let lab = pick(p, /^(lijn|ligne|line|lijnnummer|line_?nr|ls_?lijn)/);
    if (lab == null) lab = pick(p, /lijn|ligne|line/);
    const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const c of parts) { const s = simplify(c); if (s.length > 1) out.push([lab == null ? '' : String(lab), s.flat().map(x => Math.round(x * 1e5) / 1e5)]); }
  }
  if (out.length) IB.lines = out;
}
async function loadCrossings() {
  const j = await (await fetchT(`${BASE}/geoow/exports/geojson`)).json();
  const out = [];
  for (const f of j.features || []) {
    const g = f.geometry; if (!g || g.type !== 'Point') continue;
    const p = lc(f.properties || {});
    out.push([Math.round(g.coordinates[0] * 1e5) / 1e5, Math.round(g.coordinates[1] * 1e5) / 1e5, String(pick(p, /type|beveilig|signal|categ|uitrust|equip/) || ''), String(pick(p, /^(ref|num|nr|nummer|id|code)|referentie|reference/) || ''), String(pick(p, /lijn|ligne|line/) || '')]);
  }
  if (out.length) IB.crossings = out;
}

/* ---------- Stiptheid per maand en incidenten ---------- */
async function loadMonths() {
  for (const id of ['nationale-stiptheid-per-maand', 'nationale-stiptheid-per-moment-en-per-maand']) {
    try {
      const j = await (await fetchT(`${BASE}/${id}/exports/json`)).json();
      const by = new Map();
      for (const r0 of j) {
        const r = lc(r0);
        const mo = pick(r, /maand|month|mois|date|periode/), v = pick(r, /stiptheid|punctual|ponctual/, true);
        const moment = pick(r, /moment/);
        if (mo == null || v == null) continue;
        if (moment && !/total|globa|alle|all/i.test(moment) && by.has(String(mo).slice(0, 7))) continue;
        by.set(String(mo).slice(0, 7), v <= 1 ? Math.round(v * 1000) / 10 : Math.round(v * 10) / 10);
      }
      const m = [...by.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-13).map(([month, pct]) => ({ month, pct }));
      if (m.length) { IB.months = m; return; }
    } catch (e) { IB.err.months = e.message; }
  }
}
async function loadIncidents() {
  const j = await (await fetchT(`${BASE}/belangrijkste-incidenten/exports/json`)).json();
  const out = j.map(r0 => {
    const r = lc(r0);
    const raw = Object.entries(r).filter(([k, v]) => v != null && v !== '' && typeof v !== 'object').slice(0, 8);
    return { date: String(pick(r, /date|datum/) || ''), place: pick(r, /plaats|place|lieu|locat|station/), what: pick(r, /incident|omschrijving|descr|type|oorzaak|cause|nature|aard/), min: pick(r, /minu|vertrag|retard|delay/, true), canc: pick(r, /afgeschaft|suppr|cancel|schrap/, true), raw };
  }).sort((a, b) => b.date < a.date ? -1 : 1).slice(0, 40);
  if (out.length) IB.incidents = out;
}

/* ---------- Laden ---------- */
async function safe(name, f) { try { await f(); delete IB.err[name]; } catch (e) { IB.err[name] = e.message; console.error('Infrabel ' + name + ': ' + e.message); } }
export async function loadInfrabel() {
  await safe('points', loadPoints);
  await safe('d1', loadD1);
  await safe('lines', loadLines);
  await safe('crossings', loadCrossings);
  await safe('months', loadMonths);
  await safe('incidents', loadIncidents);
  IB.loadedAt = Date.now();
  console.log(`Infrabel: ${IB.points.length} stations, ${IB.trains.size} treinen van ${IB.date || '?'}, ${IB.lines ? IB.lines.length : 0} lijnstukken, ${IB.crossings ? IB.crossings.length : 0} overwegen`);
}
export function startInfrabel() {
  loadInfrabel();
  setInterval(loadInfrabel, 6 * 60 * 60 * 1000); // D-1 wordt elke ochtend vernieuwd
}
export { csv as _csv, loadD1 as _loadD1 };
