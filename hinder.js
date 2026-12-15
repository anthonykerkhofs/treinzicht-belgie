// Hinder op het Belgische spoor
//  - NMBS-berichten via iRail: actuele storingen ("disturbance") en geplande werken ("planned")
//  - Infrabel: langetermijnplanning van tijdelijke capaciteitsbeperkingen (TCR)
// De getroffen stations worden uit de tekst herkend; het traject ertussen volgt het spoornet van Infrabel.
import { IB, ibKey } from './infrabel.js';

export const HD = { items: [], tcr: [], fi: [], t: 0, err: null, tcrErr: null, fiErr: null, fiT: 0 };
let UA = 'Treinzicht/1.0', getStations = () => [], fiStation = () => null;
export function setupHinder(ua, stationsFn, fiFn) { UA = ua; getStations = stationsFn; if (fiFn) fiStation = fiFn; }

/* ---------- Spoornet als graaf ---------- */
let G = null, GKEY = 0;
const K = (lo, la) => Math.round(lo * 500) + ',' + Math.round(la * 500); // ~150 m raster
const kmd = (a, b) => { const dy = (b[1] - a[1]) * 111.2, dx = (b[0] - a[0]) * 111.2 * Math.cos(a[1] * Math.PI / 180); return Math.sqrt(dx * dx + dy * dy); };
function graph() {
  if (!IB.lines || !IB.lines.length) return null;
  if (G && GKEY === IB.loadedAt) return G;
  const nodes = new Map(), adj = new Map();
  const node = (lo, la) => { const k = K(lo, la); if (!nodes.has(k)) { nodes.set(k, [lo, la]); adj.set(k, []); } return k; };
  for (const [lab, c] of IB.lines) {
    const pts = []; for (let i = 0; i < c.length; i += 2) pts.push([c[i], c[i + 1]]);
    if (pts.length < 2) continue;
    let len = 0; for (let i = 1; i < pts.length; i++) len += kmd(pts[i - 1], pts[i]);
    const a = node(...pts[0]), b = node(...pts[pts.length - 1]);
    adj.get(a).push([b, len, pts, lab]); adj.get(b).push([a, len, [...pts].reverse(), lab]);
  }
  G = { nodes, adj }; GKEY = IB.loadedAt;
  return G;
}
function nearest(g, p, maxKm = 4) { let best = null, bd = maxKm; for (const [k, q] of g.nodes) { if (Math.abs(q[1] - p[1]) > 0.05) continue; const d = kmd(p, q); if (d < bd) { bd = d; best = k; } } return best; }
function route(p1, p2) {
  const g = graph(); if (!g) return null;
  const a = nearest(g, p1), b = nearest(g, p2); if (!a || !b || a === b) return null;
  const dist = new Map([[a, 0]]), prev = new Map(), done = new Set(), limit = kmd(p1, p2) * 2.5 + 10;
  for (;;) {
    let u = null, du = Infinity; for (const [k, v] of dist) if (!done.has(k) && v < du) { u = k; du = v; }
    if (!u || du > limit) return null;
    if (u === b) break;
    done.add(u);
    for (const [v, w, pts] of g.adj.get(u)) { const nd = du + w; if (nd < (dist.has(v) ? dist.get(v) : Infinity)) { dist.set(v, nd); prev.set(v, [u, pts]); } }
  }
  const out = []; let c = b;
  while (prev.has(c)) { const [u, pts] = prev.get(c); out.unshift(pts); c = u; }
  return out.flat();
}
function lineGeom(nr) {
  if (!IB.lines) return null;
  const n = String(nr).replace(/^L\s*/i, '').trim().toUpperCase(); if (!n) return null;
  const parts = IB.lines.filter(([lab]) => String(lab).replace(/^L\s*/i, '').trim().toUpperCase() === n).map(([, c]) => c);
  return parts.length ? parts : null;
}

/* ---------- Stations in een tekst herkennen ---------- */
let NAMES = null, NKEY = '';
function names() {
  const st = getStations().filter(s => s.cc === 'BE');
  const key = st.length + ':' + IB.loadedAt;
  if (NAMES && NKEY === key) return NAMES;
  const list = [];
  for (const s of st) for (const n of [s.name, s.nameFr]) if (n && n.length >= 3) list.push({ n, re: new RegExp('(^|[^\\p{L}])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[- ]+/g, '[- ]+') + '(?![\\p{L}])', n.length > 5 ? 'iu' : 'u'), s });
  list.sort((a, b) => b.n.length - a.n.length);
  NAMES = list; NKEY = key; return list;
}
function findStations(text) {
  const hits = [], used = [];
  for (const { re, s } of names()) {
    const m = re.exec(text); if (!m) continue;
    const at = m.index + m[1].length, end = at + m[0].length - m[1].length;
    if (used.some(([a, b]) => at < b && end > a)) continue; // al gedekt door een langere naam
    used.push([at, end]);
    if (!hits.some(h => h.s.id === s.id)) hits.push({ at, s });
  }
  return hits.sort((a, b) => a.at - b.at).map(h => h.s);
}
function geomFor(text, title) {
  const st = findStations(title); const all = st.length ? st : findStations(text);
  const S = all.slice(0, 3);
  if (S.length >= 2) {
    const segs = [];
    for (let i = 0; i < S.length - 1; i++) { const r = route([S[i].lon, S[i].lat], [S[i + 1].lon, S[i + 1].lat]); segs.push(r || [[S[i].lon, S[i].lat], [S[i + 1].lon, S[i + 1].lat]]); }
    return { stations: S.map(s => s.name), lines: segs.map(r => r.flatMap(p => [+p[0].toFixed(5), +p[1].toFixed(5)])), point: null };
  }
  if (S.length === 1) return { stations: [S[0].name], lines: null, point: [S[0].lon, S[0].lat] };
  const ln = /\b(?:lijn|ligne)\s*(\d{1,3}[A-Z]?)\b/i.exec(text);
  if (ln) { const g = lineGeom(ln[1]); if (g) return { stations: [], lines: g, point: null, line: ln[1] }; }
  return { stations: [], lines: null, point: null };
}

/* ---------- NMBS-berichten via iRail ---------- */
const strip = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
export async function loadDisturbances() {
  try {
    const r = await fetch('https://api.irail.be/v1/disturbances/?format=json&lang=nl&lineBreakCharacter=%0A', { headers: { 'User-Agent': UA, 'Accept': 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    const j = await r.json();
    const list = Array.isArray(j.disturbance) ? j.disturbance : j.disturbance ? [j.disturbance] : [];
    HD.items = list.map((d, i) => {
      const title = strip(d.title), desc = strip(d.description || d.richtext);
      const links = ((d.descriptionLinks && d.descriptionLinks.descriptionLink) || []).map(l => ({ text: strip(l.text) || 'Meer info', link: l.link })).filter(l => /^https?:/.test(l.link || ''));
      return { id: 'n' + (d.id ?? i) + '-' + (d.timestamp || ''), src: 'nmbs', cc: 'BE', type: d.type === 'planned' ? 'planned' : 'disturbance', title, desc: desc.slice(0, 1500), link: /^https?:/.test(d.link || '') ? d.link : null, links, ts: d.timestamp ? +d.timestamp * 1000 : null, ...geomFor(title + '\n' + desc, title) };
    });
    HD.t = Date.now(); HD.err = null; HD.gk = IB.loadedAt;
  } catch (e) { HD.err = 'NMBS-berichten: ' + e.message; }
}

/* ---------- Infrabel: langetermijnplanning werken (TCR) ---------- */
const lc = o => { const r = {}; for (const k in o) r[k.toLowerCase()] = o[k]; return r; };
const pick = (o, re, notRe) => { for (const k in o) if (re.test(k) && !(notRe && notRe.test(k))) { const v = o[k]; if (v != null && v !== '' && typeof v !== 'object') return v; } return null; };
export async function loadTCR() {
  try {
    const r = await fetch('https://opendata.infrabel.be/api/explore/v2.1/catalog/datasets/langetermijnplanning-tcr-spoornetwerk/exports/json', { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw Error('HTTP ' + r.status);
    const j = await r.json(), now = Date.now();
    const out = [];
    for (const r0 of j) {
      const o = lc(r0);
      const start = pick(o, /start|begin|debut|from_?date|datum_?van|van_?datum|date_?from/), end = pick(o, /end|einde|fin|to_?date|datum_?tot|tot_?datum|date_?to/);
      const line = pick(o, /^(lijn|line|ligne)|lijnnummer|line_?n/), from = pick(o, /(van|from|origine|depart|begin).*(punt|ptcar|station|point|naam|name)|^(van|from|de)$/, /datum|date/), to = pick(o, /(naar|tot|to|destination|fin|eind).*(punt|ptcar|station|point|naam|name)|^(naar|to|a)$/, /datum|date/);
      const what = pick(o, /type|soort|nature|aard|impact|categor|omschrijving|descr|reden|reason/);
      const raw = Object.entries(o).filter(([, v]) => v != null && v !== '' && typeof v !== 'object').slice(0, 10).map(([k, v]) => [k, String(v)]);
      const te = end ? Date.parse(end) : null;
      if (te && te < now) continue;
      let g = { stations: [], lines: null, point: null };
      const txt = [from, to].filter(Boolean).join(' - ');
      if (txt) g = geomFor(txt, txt);
      if (!g.lines && !g.point && line) { const lg = lineGeom(line); if (lg) g = { stations: g.stations, lines: lg, point: null }; }
      out.push({ id: 't' + out.length, src: 'infrabel', cc: 'BE', type: 'tcr', title: [line ? 'Lijn ' + String(line).replace(/^L\s*/i, '') : '', txt].filter(Boolean).join(': ') || 'Geplande capaciteitsbeperking', desc: what ? String(what) : '', start, end, raw, line, ...g });
    }
    out.sort((a, b) => String(a.start || '') < String(b.start || '') ? -1 : 1);
    HD.tcr = out.slice(0, 300); HD.tcrErr = null; HD.tk = IB.loadedAt;
  } catch (e) { HD.tcrErr = 'Infrabel TCR: ' + e.message; }
}
/* ---------- Finland: spoorwerken en verkeersbeperkingen (RUMA) + reizigersberichten ---------- */
// ETRS-TM35FIN (EPSG:3067) naar WGS84, voor het geval de coördinaten in het Finse stelsel staan
function tm35(E, N) {
  const a = 6378137, f = 1 / 298.257222101, k0 = 0.9996, l0 = 27 * Math.PI / 180, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const x = E - 500000, M = N / k0, mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const p1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu) + (21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu) + (151 * e1 ** 3 / 96) * Math.sin(6 * mu);
  const C1 = ep2 * Math.cos(p1) ** 2, T1 = Math.tan(p1) ** 2, N1 = a / Math.sqrt(1 - e2 * Math.sin(p1) ** 2), R1 = a * (1 - e2) / (1 - e2 * Math.sin(p1) ** 2) ** 1.5, D = x / (N1 * k0);
  const lat = p1 - (N1 * Math.tan(p1) / R1) * (D * D / 2 - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24 + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lon = l0 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6 + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / Math.cos(p1);
  return [lon * 180 / Math.PI, lat * 180 / Math.PI];
}
const fix = c => Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90 ? tm35(c[0], c[1]) : [c[0], c[1]];
function geoParts(g, lines, points) {
  if (!g) return;
  if (g.type === 'Point') points.push(fix(g.coordinates));
  else if (g.type === 'MultiPoint') g.coordinates.forEach(c => points.push(fix(c)));
  else if (g.type === 'LineString') lines.push(g.coordinates.map(fix));
  else if (g.type === 'MultiLineString') g.coordinates.forEach(l => lines.push(l.map(fix)));
  else if (g.type === 'GeometryCollection') (g.geometries || []).forEach(x => geoParts(x, lines, points));
}
const LIM = [[/CLOSED.*ELECTRIC|ELECTRIC/i, 'Gesloten voor elektrische treinen'], [/CLOSED|SULJETTU/i, 'Gesloten voor treinverkeer'], [/SPEED|NOPEUS/i, 'Tijdelijke snelheidsbeperking'], [/AXLE|AKSELI/i, 'Beperkte aslast'], [/SWITCH|VAIHDE/i, 'Wissel buiten dienst'], [/TRACK.*OUT|RAIDE/i, 'Spoor buiten dienst']];
const limNl = v => { if (!v) return null; for (const [re, t] of LIM) if (re.test(v)) return t; return String(v).toLowerCase().replace(/_/g, ' '); };
const pk = (o, re) => { for (const k in o) if (re.test(k)) { const v = o[k]; if (v != null && v !== '' && typeof v !== 'object') return v; } return null; };
async function fiNotices(kind) {
  const H = { 'User-Agent': UA, 'Digitraffic-User': 'Treinzicht/1.0', 'Accept-Encoding': 'gzip' };
  for (const q of ['?state=ACTIVE', '']) {
    try {
      const r = await fetch(`https://rata.digitraffic.fi/api/v1/${kind}-notifications.geojson${q}`, { headers: H, signal: AbortSignal.timeout(60000) });
      if (!r.ok) continue;
      const j = await r.json(); const f = j.features || (Array.isArray(j) ? j : []);
      if (f.length || q === '') return f;
    } catch { }
  }
  return [];
}
async function loadFinland() {
  const out = [], t0 = Date.now();
  try {
    for (const kind of ['trafficrestriction', 'trackwork']) {
      const feats = await fiNotices(kind), seen = new Map(), start = out.length;
      for (const ft of feats) {
        const p = ft.properties || ft, lines = [], points = [];
        const st = pk(p, /^state$/i); if (st && /FINISHED|SENT|DRAFT/i.test(st)) continue;
        const sd = Date.parse(pk(p, /start/i) || ''), ed = Date.parse(pk(p, /^end|finish/i) || '');
        if (ed && ed < t0) continue;
        // Werken: alleen wat nu loopt of binnen 3 dagen begint (Finland publiceert er honderden)
        if (sd && sd > t0 + (kind === 'trackwork' ? 3 : 14) * 864e5) continue;
        geoParts(ft.geometry, lines, points);
        if (!lines.length && !points.length) continue;
        const nid = String(pk(p, /^id$/i) || '');
        if (nid && seen.has(nid)) { const o = seen.get(nid); if (o.lines && lines.length && o.lines.length < 20) o.lines.push(...lines.slice(0, 20 - o.lines.length).map(l => l.flatMap(c => [+c[0].toFixed(5), +c[1].toFixed(5)]))); continue; }
        const lim = limNl(pk(p, /limitation$/i)), descr = pk(p, /limitationDescription|description|reason/i);
        const now = !sd || sd <= t0;
        out.push({
          id: 'fi' + kind[5] + (pk(p, /^id$/i) || out.length), src: 'fintraffic', cc: 'FI',
          type: kind === 'trackwork' ? 'planned' : (now ? 'disturbance' : 'planned'),
          title: kind === 'trackwork' ? 'Spoorwerken' + (pk(p, /organization/i) ? '' : '') : (lim || 'Verkeersbeperking'),
          desc: [descr, pk(p, /location|liikennepaikka/i)].filter(Boolean).join(' · '),
          start: sd ? new Date(sd).toISOString() : null, end: ed ? new Date(ed).toISOString() : null, ts: sd || null,
          stations: [], lines: lines.length ? lines.slice(0, 20).map(l => l.flatMap(c => [+c[0].toFixed(5), +c[1].toFixed(5)])) : null,
          point: !lines.length && points.length ? points[0] : null
        });
        if (nid) seen.set(nid, out[out.length - 1]);
      }
      // Hoogstens 60 per soort: eerst wat al loopt, dan wat het eerst begint
      const part = out.splice(start).sort((a, b) => (a.ts || 0) - (b.ts || 0));
      out.push(...part.slice(0, 60));
    }
    // Reizigersberichten (Engelse tekst) bij een station, zonder treinnummer = algemene storing
    const r = await fetch('https://rata.digitraffic.fi/api/v1/passenger-information/active', { headers: { 'User-Agent': UA, 'Digitraffic-User': 'Treinzicht/1.0', 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(30000) });
    if (r.ok) {
      const j = await r.json(); let n = 0;
      for (const m of j) {
        if (m.trainNumber || n >= 30) continue;
        const txt = (m.video && m.video.text && (m.video.text.en || m.video.text.fi)) || (m.audio && m.audio.text && (m.audio.text.en || m.audio.text.fi)); if (!txt) continue;
        const sts = (m.stations || []).map(c => fiStation(c)).filter(Boolean); if (!sts.length) continue;
        n++;
        out.push({ id: 'fip' + m.id, src: 'fintraffic', cc: 'FI', type: 'disturbance', title: sts[0].name + ': reizigersbericht', desc: String(txt).slice(0, 800), lang: m.video && m.video.text && m.video.text.en ? 'en' : 'fi', ts: Date.parse(m.creationDateTime || m.startValidity || '') || null, stations: sts.map(s => s.name), lines: null, point: [sts[0].lon, sts[0].lat] });
      }
    }
    HD.fi = out; HD.fiErr = null; HD.fiT = Date.now();
  } catch (e) { HD.fiErr = 'Fintraffic: ' + e.message; HD.fiT = Date.now(); }
}

export async function hinder() {
  if (Date.now() - HD.t > 5 * 60 * 1000) await loadDisturbances();
  else if (HD.gk !== IB.loadedAt && IB.lines) { for (const it of HD.items) Object.assign(it, geomFor(it.title + '\n' + it.desc, it.title)); HD.gk = IB.loadedAt; }
  if (HD.tk !== IB.loadedAt && IB.lines && !HD.tcrBusy) { HD.tcrBusy = true; HD.tk = IB.loadedAt; loadTCR().finally(() => { HD.tcrBusy = false; }); }
  return HD;
}
export function startHinder() {
  setTimeout(() => { loadDisturbances(); loadTCR(); }, 15000); // eerst het spoornet laten laden
  setInterval(loadTCR, 12 * 60 * 60 * 1000);
}
export { findStations as _find, route as _route };
