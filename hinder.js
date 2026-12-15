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
