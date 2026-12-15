// Treinzicht — live treinen in België, Nederland, Duitsland (geschatte posities) en Finland (GPS)
//  - Finland: Digitraffic (Fintraffic), open data CC BY 4.0, echte GPS-posities
//  - België, Nederland, Duitsland: Transitous (MOTIS), positie berekend uit dienstregeling + realtime vertraging
// De server vraagt alleen data op zolang iemand de kaart bekijkt.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATIONS } from './stations.js';
import { IB, startInfrabel, setUA, ibKey } from './infrabel.js';
import { setupHinder, startHinder, hinder } from './hinder.js';
import { setupBE, liveboard, vehicle, stiptheid, kmPalen, etcs, punten, beCat, liveTick, live, SRC, route as beRoute } from './be.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const PUB = existsSync(join(DIR, 'public', 'index.html')) ? join(DIR, 'public') : DIR;
const FILES = new Set(['index.html', 'land-110m.json', 'land-50m.json', 'countries-50m.json', 'manifest.webmanifest', 'sw.js', 'icon-180.png', 'icon-192.png', 'icon-512.png']);
const PORT = +process.env.PORT || 3000;
const CONTACT = process.env.CONTACT || 'https://github.com/anthonykerkhofs';
const UA = `TreinzichtBE/1.0 (${CONTACT})`;
const TR = 'https://api.transitous.org';
setUA(UA);
setupBE(UA);
setupHinder(UA, () => stationList(), code => { const s = FIST.get(code); return s ? { name: s.name, lat: s.lat, lon: s.lon } : null; });
const DT = 'https://rata.digitraffic.fi';
const now = () => Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ST = { started: now(), lastView: 0, fi: { ok: 0, err: null, last: 0 }, tr: { ok: 0, err: null, last: 0, ver: null } };
const active = () => now() - ST.lastView < 3 * 60 * 1000;
const get = (url, h = {}) => fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip', ...h }, signal: AbortSignal.timeout(20000) });

/* ---------- Hulpfuncties ---------- */
const R = Math.PI / 180;
const km = (a, b) => { const dy = (b[1] - a[1]) * 111.2, dx = (b[0] - a[0]) * 111.2 * Math.cos((a[1] + b[1]) / 2 * R); return Math.sqrt(dx * dx + dy * dy); };
const brg = (a, b) => { const f1 = a[1] * R, f2 = b[1] * R, dl = (b[0] - a[0]) * R; return (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) / R + 360) % 360; };
function decode(str, prec = 5) {
  const f = 10 ** prec, out = []; let i = 0, lat = 0, lng = 0;
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, sh = 0, r = 0;
      do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << sh; sh += 5; } while (b >= 32);
      const d = r & 1 ? ~(r >> 1) : r >> 1;
      if (k === 0) lat += d; else lng += d;
    }
    out.push([lng / f, lat / f]);
  }
  return out;
}
function withLen(pts) { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + km(pts[i - 1], pts[i])); return { pts, c, len: c[c.length - 1] }; }
function along(g, frac) {
  const d = Math.max(0, Math.min(1, frac)) * g.len; let i = 0;
  while (i < g.c.length - 2 && g.c[i + 1] < d) i++;
  const sl = g.c[i + 1] - g.c[i], f = sl > 0 ? (d - g.c[i]) / sl : 0, a = g.pts[i], b = g.pts[i + 1] || a;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}

/* ---------- Categorieën ---------- */
const MODE = { HIGHSPEED_RAIL: 'hsr', LONG_DISTANCE: 'ld', NIGHT_RAIL: 'night', REGIONAL_FAST_RAIL: 'reg', REGIONAL_RAIL: 'reg', RAIL: 'reg', SUBURBAN: 'sub' };
const RAILMODES = Object.keys(MODE);
function fiCat(type, catName) {
  if (type === 'S') return 'hsr';
  if (type === 'PYO' || type === 'MV') return 'night';
  if (catName === 'Long-distance') return 'ld';
  if (catName === 'Commuter') return 'sub';
  if (catName === 'Cargo') return 'cargo';
  return 'oth';
}

/* ---------- Finland: Digitraffic (GPS) ---------- */
const FI = new Map();      // id -> trein
const FIST = new Map();    // stationShortCode -> {name, lat, lon}
const FIMETA = new Map();  // id -> {type, cat, line, op, from, to}
const DTH = { 'Digitraffic-User': `Treinzicht/1.0` };
/* ---------- Treinen: Transitous ---------- */
// De server haalt alleen de gebieden op die iemand op de kaart bekijkt (in vakken), om de bron te sparen.
const BEBOX = [49.45, 2.5, 51.55, 6.45];
// Tramgebieden van De Lijn: Antwerpen, Gent, kust
const TRAMBOX = [[51.13, 4.28, 51.31, 4.56], [50.98, 3.62, 51.12, 3.83], [51.05, 2.52, 51.40, 3.32]];
// Tramnet: opgebouwd uit de stukjes tussen haltes die de trams afleggen (geen extra opvragingen nodig)
const TNET = new Map(); // lijn -> {line, col, segs: Map(key -> coords plat)}
function tramNet(line, col, a, b, pts) {
  let L = TNET.get(line); if (!L) { L = { line, col: col || null, segs: new Map() }; TNET.set(line, L); }
  if (col && !L.col) L.col = col;
  const k = [a, b].sort().join('>'); if (L.segs.has(k) || pts.length < 2) return;
  const o = []; let lx = 1e9, ly = 1e9;
  pts.forEach((q, i) => { if (i === 0 || i === pts.length - 1 || Math.abs(q[0] - lx) + Math.abs(q[1] - ly) > 0.0002) { o.push(Math.round(q[0] * 1e5) / 1e5, Math.round(q[1] * 1e5) / 1e5); lx = q[0]; ly = q[1]; } });
  L.segs.set(k, o);
}
const EVERY = (+process.env.TRANSITOUS_EVERY || 60) * 1000, MAXT = +process.env.TRANSITOUS_MAX_TILES || 10;
const FINE = { dlat: 2.5, dlon: 3.5, zoom: +process.env.TRANSITOUS_ZOOM || 8, tag: 'f' }, COARSE = { dlat: 7.5, dlon: 10.5, zoom: 6, tag: 'c' };
const VIEWS = [], TF = new Map();
function noteView(b) { if (b.some(isNaN)) return; VIEWS.push({ b, t: now() }); while (VIEWS.length > 40) VIEWS.shift(); }
function tilesFor(b) {
  const L = (b[2] - b[0]) > 14 ? COARSE : FINE, out = [], cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
  const r0 = Math.floor((Math.max(b[1], 34) - 34) / L.dlat), r1 = Math.floor((Math.min(b[3], 71.9) - 34) / L.dlat);
  const c0 = Math.floor((Math.max(b[0], -12) + 12) / L.dlon), c1 = Math.floor((Math.min(b[2], 41.9) + 12) / L.dlon);
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const box = [34 + r * L.dlat, -12 + c * L.dlon, 34 + (r + 1) * L.dlat, -12 + (c + 1) * L.dlon];
    out.push({ key: L.tag + r + ',' + c, box, zoom: L.zoom, d: Math.hypot((box[1] + box[3]) / 2 - cx, (box[0] + box[2]) / 2 - cy) });
  }
  return out.sort((a, b) => a.d - b.d);
}
const SEG = new Map(); // tripId -> {name, cat, cc, segs:[...]}
const ccOf = id => { const m = /^([a-z]{2})[-_]/i.exec(id || ''); return m ? m[1].toUpperCase() : ''; };
const inFinland = p => p[1] > 59.7 && p[0] > 19.4 && p[0] < 31.7; // Finland komt van Digitraffic (GPS)
const VERS = ['v6', 'v5', 'v4'];
async function trFetchTile(tile, t0) {
  const [s, w, n, e] = tile.box;
  const qs = `min=${s},${w}&max=${n},${e}&startTime=${new Date(t0 - 60000).toISOString()}&endTime=${new Date(t0 + EVERY + 60000).toISOString()}&zoom=${tile.zoom}&precision=5&language=nl`;
  for (const v of ST.tr.ver ? [ST.tr.ver] : VERS) {
    const r = await get(`${TR}/api/${v}/map/trips?${qs}`);
    if (r.status === 404 && !ST.tr.ver) continue;
    if (!r.ok) throw Error('HTTP ' + r.status);
    ST.tr.ver = v;
    return r.json();
  }
  throw Error('geen geschikte API-versie');
}
async function trUpdate() {
  const t0 = now(), seen = new Set(), todo = [];
  // België: altijd één vak rond het land (ook net over de grens), zolang iemand de site bekijkt
  if (active() && t0 - (TF.get('be') || 0) >= EVERY) todo.push({ key: 'be', box: BEBOX, zoom: FINE.zoom });
  let got = 0;
  for (const tile of todo.slice(0, MAXT)) {
    try {
      const list = await trFetchTile(tile, t0);
      TF.set(tile.key, now());
      for (const g of list) {
        const cat = MODE[g.mode]; if (!cat || !g.polyline) continue;
        if (inFinland([g.from.lon, g.from.lat])) continue;
        const ti = (g.trips && g.trips[0]) || {}, id = ti.tripId; if (!id) continue;
        let t = SEG.get(id);
        if (!t) { t = { id, src: 'tr', name: ti.displayName || ti.routeShortName || '', cat, cc: ccOf(id), segs: [] }; SEG.set(id, t); }
        const dep = Date.parse(g.departure), arr = Date.parse(g.arrival);
        if (t.segs.some(x => x.dep === dep && x.from === g.from.name)) continue;
        t.segs.push({ dep, arr, sdep: Date.parse(g.scheduledDeparture), sarr: Date.parse(g.scheduledArrival), rt: !!g.realTime, from: g.from.name, to: g.to.name, geo: withLen(decode(g.polyline, 5)) });
        t.segs.sort((a, b) => a.dep - b.dep);
        got++;
      }
      ST.tr.err = null;
    } catch (e) { ST.tr.err = 'Transitous: ' + e.message; TF.set(tile.key, now() - EVERY / 2); }
    await sleep(1200);
  }
  // Trams van De Lijn (Antwerpen, Gent, Kusttram): enkel die van De Lijn, op detailniveau 11
  if (active() && t0 - (TF.get('tram') || 0) >= EVERY) {
    TF.set('tram', t0);
    for (const box of TRAMBOX) {
      try {
        const list = await trFetchTile({ box, zoom: 11 }, t0);
        for (const g of list) {
          if (g.mode !== 'TRAM' || !g.polyline) continue;
          const ti = (g.trips && g.trips[0]) || {}, id = ti.tripId; if (!id || !/delijn/i.test(id)) continue;
          const ln = String(ti.displayName || ti.routeShortName || '').replace(/^T(?=\d)/, 'T');
          let t = SEG.get(id);
          if (!t) { t = { id, src: 'tr', name: 'Tram ' + ln, line: ln, col: g.routeColor || null, cat: 'tram', cc: 'BE', segs: [] }; SEG.set(id, t); }
          const dep = Date.parse(g.departure), arr = Date.parse(g.arrival);
          if (t.segs.some(x => x.dep === dep && x.from === g.from.name)) continue;
          const pts = decode(g.polyline, 5);
          t.segs.push({ dep, arr, sdep: Date.parse(g.scheduledDeparture), sarr: Date.parse(g.scheduledArrival), rt: !!g.realTime, from: g.from.name, to: g.to.name, geo: withLen(pts) });
          t.segs.sort((a, b) => a.dep - b.dep);
          tramNet(ln, g.routeColor, g.from.name, g.to.name, pts);
        }
      } catch (e) { ST.tr.err = 'Transitous (tram): ' + e.message; }
      await sleep(1200);
    }
  }
  for (const [id, t] of SEG) { t.segs = t.segs.filter(x => x.arr > t0 - 5 * 60 * 1000); if (!t.segs.length) SEG.delete(id); }
  if (got) { ST.tr.ok++; ST.tr.last = now(); }
}
async function trLoop() {
  for (;;) { if (active()) await trUpdate(); await sleep(8000); }
}
// Positie van een Transitous-trein op tijdstip t (null = rijdt nu niet)
function trPos(t, at) {
  const s = t.segs;
  for (let i = 0; i < s.length; i++) {
    const g = s[i];
    if (at >= g.dep && at <= g.arr) return { p: along(g.geo, (at - g.dep) / Math.max(1, g.arr - g.dep)), g, moving: true };
    if (at < g.dep) { if (i > 0 && at > s[i - 1].arr) return { p: g.geo.pts[0], g, moving: false }; if (i === 0 && g.dep - at < 3 * 60 * 1000) return { p: g.geo.pts[0], g, moving: false }; return null; }
  }
  return null;
}

/* ---------- Gemeenschappelijke treinlijst ---------- */
function allTrains() {
  const t0 = now(), out = [];
  for (const t of FI.values()) {
    const m = FIMETA.get(t.id) || {};
    const delay = null;
    out.push({ id: t.id, lo: t.lo, la: t.la, v: t.v || 0, b: t.b ?? null, name: m.type ? (m.line ? m.line + ' ' : '') + m.type + ' ' + t.nr : String(t.nr), cat: m.type || m.cat ? fiCat(m.type, m.cat) : 'oth', cc: 'FI', delay, age: Math.round((t0 - t.ts) / 1000), est: 0, to: m.to ? (FIST.get(m.to) || {}).name || m.to : '' });
  }
  for (const t of SEG.values()) {
    const a = trPos(t, t0); if (!a) continue;
    const b = trPos(t, t0 + 15000), p2 = b ? b.p : a.p, d = km(a.p, p2);
    const delay = a.g.rt ? Math.round((a.g.dep - a.g.sdep) / 60000) : null;
    out.push({ id: t.id, lo: a.p[0], la: a.p[1], v: Math.round(d / 15 * 3600), b: d > 0.005 ? brg(a.p, p2) : null, name: t.name, cat: beCat(t.name, t.cat), cc: t.cc, delay, age: 0, est: 1, to: nl(a.g.to), rt: a.g.rt ? 1 : 0 });
  }
  return out;
}

/* ---------- Stations ---------- */
// België: alle stations en stopplaatsen van Infrabel (zodra geladen); andere landen: de vaste lijst
const SIZE = Object.fromEntries(STATIONS.filter(s => s.cc === 'BE').map(s => [ibKey(s.name), s.size]));
let SLIST = STATIONS.filter(s => s.cc === 'BE'), SLKEY = 0;
function stationList() {
  if (IB.points.length && SLKEY !== IB.loadedAt) {
    SLKEY = IB.loadedAt;
    const be = IB.points.map(p => ({ id: p.id, name: p.name, nameFr: p.nameFr, cc: 'BE', lat: p.lat, lon: p.lon, size: SIZE[p.key] || (p.cls === 'Station' ? 2 : 1), key: p.key, cls: p.cls }));
    SLIST = be;
  }
  return SLIST;
}
let SS = new Map();
setInterval(() => {
  const L = allTrains(), m = new Map();
  for (const s of stationList()) { const n = L.filter(t => Math.abs(t.la - s.lat) < 0.03 && km([t.lo, t.la], [s.lon, s.lat]) < 1.2).length; if (n) m.set(s.id, n); }
  SS = m;
}, 20000);
const ydOf = s => { if (s.cc !== 'BE') return null; const y = IB.stations.get(s.key || ibKey(s.name)); return y ? { n: y.n, pct: Math.round(y.ok / y.n * 1000) / 10, avg: Math.round(y.sum / y.n / 6) / 10, max: Math.round(y.max / 60) } : null; };
// Gisteren voor een Belgische trein (zelfde treinnummer in de Infrabel-gegevens van gisteren)
// Nederlandse stationsnamen voor België (Infrabel kent de Franse en Nederlandse naam van elk station)
let NLM = new Map(), NLK = -1;
function nl(name) {
  if (!name) return name;
  if (NLK !== IB.loadedAt) { NLM = new Map(); for (const p of IB.points) { if (p.nameFr) NLM.set(ibKey(p.nameFr), p.name); NLM.set(p.key, p.name); NLM.set(ibKey(p.name), p.name); } NLK = IB.loadedAt; }
  return NLM.get(ibKey(name)) || name;
}
const nlStops = st => st.map(x => [nl(x[0]), ...x.slice(1)]);
const alertsOf = arr => { const out = [], seen = new Set(); for (const a of arr || []) { if (!a || !a.headerText) continue; const k = a.headerText + '|' + (a.descriptionText || ''); if (seen.has(k)) continue; seen.add(k); out.push({ h: a.headerText, d: a.descriptionText || '', url: a.url || null, effect: a.effect || null }); } return out.slice(0, 8); };
function ydTrain(name, stops) {
  const m = /(\d{2,5})\)?\s*$/.exec(name || ''); if (!m) return null;
  const t = IB.trains.get(m[1]); if (!t) return null;
  if (stops && stops.length) { const keys = new Set(t.stops.map(s => ibKey(s[0]))); if (!stops.some(s => keys.has(ibKey(s.name)))) return null; }
  return { date: IB.date, nr: t.nr, rel: t.rel, dir: t.dir, final: t.final, stops: nlStops(t.stops) };
}
// Treinnummer -> trein op de kaart (Transitous), om een vertrekbord te koppelen aan de trein op de kaart
let NRM = new Map(), NRT = 0;
function trainByNr(nr) {
  if (!nr) return null;
  if (now() - NRT > 30000) { NRM = new Map(); for (const t of SEG.values()) { if (t.cat === 'tram') continue; const m = /(\d{2,5})\)?\s*$/.exec(t.name || ''); if (m) NRM.set(m[1], t.id); } NRT = now(); }
  return NRM.get(String(nr)) || null;
}
// Koppelen zonder treinnummer: zelfde station (binnen 1,5 km) en dezelfde geplande tijd (±90 s)
const LINK = new Map(); // treinnummer -> {id, t}
function matchSeg(lon, lat, ts, arr) {
  if (!ts || isNaN(ts)) return null;
  for (const t of SEG.values()) if (t.cat !== 'tram') for (const g of t.segs) {
    const tt = arr ? g.sarr : g.sdep, p = arr ? g.geo.pts[g.geo.pts.length - 1] : g.geo.pts[0];
    if (Math.abs(tt - ts) <= 90000 && p && km(p, [lon, lat]) < 1.5) return t.id;
  }
  return null;
}
function linkNr(nr, id) { if (nr && id) LINK.set(String(nr), { id, t: now() }); }
function linked(nr) { const l = LINK.get(String(nr)); if (l && SEG.has(l.id)) return l.id; if (l) LINK.delete(String(nr)); return null; }
setInterval(() => { for (const [k, v] of LINK) if (now() - v.t > 6 * 36e5 || !SEG.has(v.id)) LINK.delete(k); }, 10 * 60000);
const BOARD = new Map();
async function board(s) {
  const c = BOARD.get(s.id);
  if (c && now() - c.t < 60000) return c.d;
  const r = await get(`${TR}/api/${ST.tr.ver || 'v6'}/stoptimes?center=${s.lat},${s.lon}&radius=500&n=16&mode=${RAILMODES.join(',')}&language=nl&withAlerts=true`);
  if (!r.ok) throw Error('HTTP ' + r.status);
  const j = await r.json();
  const d = (j.stopTimes || []).map(x => ({ alerts: alertsOf([...(x.place.alerts || []), ...(x.alerts || [])]), name: x.displayName || x.routeShortName || x.tripShortName || '', to: nl((x.tripTo && x.tripTo.name) || x.headsign || ''), dep: x.place.departure || x.place.arrival, sdep: x.place.scheduledDeparture || x.place.scheduledArrival, track: x.place.track || '', rt: x.realTime, cancelled: x.cancelled || x.tripCancelled, cat: MODE[x.mode] || 'oth', tripId: x.tripId, agency: x.agencyName || '' }));
  BOARD.set(s.id, { d, t: now() });
  return d;
}

/* ---------- Detail van één trein ---------- */
const TRIP = new Map();
async function detail(id) {
  if (id.startsWith('fi-')) {
    const t = FI.get(id), [, date, nr] = /^fi-(\d{4}-\d{2}-\d{2})-(\d+)$/.exec(id) || [];
    const j = await (await get(`${DT}/api/v1/trains/${date}/${nr}`, DTH)).json();
    const x = j[0] || {};
    const rows = (x.timeTableRows || []).filter(r => r.trainStopping && (r.commercialStop !== false));
    const stops = []; for (const r of rows) {
      const s = FIST.get(r.stationShortCode) || {}, last = stops[stops.length - 1];
      const tm = r.actualTime || r.liveEstimateTime || r.scheduledTime;
      if (last && last.code === r.stationShortCode) { if (r.type === 'DEPARTURE') { last.dep = tm; last.sdep = r.scheduledTime; last.passed = !!r.actualTime; } continue; }
      stops.push({ code: r.stationShortCode, name: s.name || r.stationShortCode, lat: s.lat, lon: s.lon, arr: r.type === 'ARRIVAL' ? tm : null, sarr: r.type === 'ARRIVAL' ? r.scheduledTime : null, dep: r.type === 'DEPARTURE' ? tm : null, sdep: r.type === 'DEPARTURE' ? r.scheduledTime : null, track: r.commercialTrack || '', passed: !!r.actualTime, delay: r.differenceInMinutes ?? null, cancelled: !!r.cancelled });
    }
    const lastPassed = [...stops].reverse().find(s => s.passed);
    return { id, src: 'fi', gps: true, name: `${x.commuterLineID ? x.commuterLineID + ' ' : ''}${x.trainType || ''} ${nr}`.trim(), type: x.trainType, catName: x.trainCategory, cat: fiCat(x.trainType, x.trainCategory), op: x.operatorShortCode, cc: 'FI', lo: t && t.lo, la: t && t.la, v: t && t.v, b: t && t.b, age: t ? Math.round((now() - t.ts) / 1000) : null, delay: lastPassed ? lastPassed.delay : null, cancelled: !!x.cancelled, stops, tr: t ? t.tr : [] };
  }
  const t = SEG.get(id);
  let it = TRIP.get(id);
  if (!it || now() - it.t > 60000) {
    const r = await get(`${TR}/api/${ST.tr.ver || 'v6'}/trip?tripId=${encodeURIComponent(id)}&language=nl`);
    if (!r.ok) throw Error('HTTP ' + r.status);
    it = { j: await r.json(), t: now() }; TRIP.set(id, it);
  }
  const legs = (it.j.legs || []).filter(l => MODE[l.mode] || l.tripId);
  const L = legs[0] || {};
  const stops = [];
  for (const l of legs) {
    const add = (p, first, last) => stops.push({ alerts: p.alerts && p.alerts.length ? alertsOf(p.alerts) : undefined, name: nl(p.name), lat: p.lat, lon: p.lon, arr: first ? null : p.arrival, sarr: first ? null : p.scheduledArrival, dep: last ? null : p.departure, sdep: last ? null : p.scheduledDeparture, track: p.track || '', cancelled: !!p.cancelled });
    if (!stops.length) add(l.from, true, false);
    for (const p of l.intermediateStops || []) add(p, false, false);
    add(l.to, false, true);
  }
  const t0 = now();
  for (const s of stops) s.passed = Date.parse(s.dep || s.arr) < t0;
  // Trams: de bron geeft soms de hele dagdienst van het voertuig; toon enkel het stuk rond nu
  if (stops.length > 80) { const keep = stops.filter(s => { const x = Date.parse(s.dep || s.arr || s.sdep || s.sarr); return x > t0 - 20 * 60000 && x < t0 + 75 * 60000; }); if (keep.length >= 2) stops.splice(0, stops.length, ...keep); }
  const geo = L.legGeometry ? decode(L.legGeometry.points, L.legGeometry.precision || 6) : [];
  const a = t ? trPos(t, t0) : null;
  const cur = a && a.g;
  const yd = ydTrain(L.displayName || L.routeShortName || (t && t.name) || '', stops);
  const alerts = alertsOf(legs.flatMap(l => [...(l.alerts || []), ...((l.intermediateStops || []).flatMap(p => p.alerts || [])), ...(l.from.alerts || []), ...(l.to.alerts || [])]));
  return { alerts, yd, id, src: 'tr', gps: false, name: t && t.cat === 'tram' ? t.name : (L.displayName || L.routeShortName || (t && t.name) || ''), longName: L.routeLongName || '', headsign: nl(L.headsign || ''), agency: L.agencyName || '', cat: beCat(L.displayName || L.routeShortName || (t && t.name) || '', MODE[L.mode] || (t && t.cat)), cc: t ? t.cc : '', lo: a ? a.p[0] : null, la: a ? a.p[1] : null, delay: cur && cur.rt ? Math.round((cur.dep - cur.sdep) / 60000) : null, rt: !!(cur && cur.rt), cancelled: !!L.cancelled, between: cur ? [nl(cur.from), nl(cur.to)] : null, stops, route: geo.length > 600 ? geo.filter((_, i) => i % Math.ceil(geo.length / 600) === 0) : geo };
}

/* ---------- HTTP ---------- */
function send(req, res, body, type = 'application/json; charset=utf-8', cache = 'no-store') {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const h = { 'Content-Type': type, 'Cache-Control': cache };
  if (buf.length > 1024 && /gzip/.test(req.headers['accept-encoding'] || '')) { buf = gzipSync(buf); h['Content-Encoding'] = 'gzip'; }
  h['Content-Length'] = buf.length;
  res.writeHead(200, h); res.end(buf);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png' };

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (p.startsWith('/api/')) ST.lastView = now();
    if (p === '/api/trains') {
      const bb = (u.searchParams.get('bbox') || '-180,-90,180,90').split(',').map(Number);
      if (u.searchParams.get('bbox')) noteView(bb);
      const L = allTrains().filter(t => t.lo >= bb[0] && t.la >= bb[1] && t.lo <= bb[2] && t.la <= bb[3]);
      return send(req, res, { v: L.map(t => [t.id, +t.lo.toFixed(5), +t.la.toFixed(5), Math.round(t.v || 0), t.b == null ? null : Math.round(t.b), t.name, t.cat, t.cc, t.delay, t.age, t.est, t.to]) });
    }
    if (p.startsWith('/api/train/')) {
      const tid = decodeURIComponent(p.slice(11));
      if (tid.startsWith('irail:')) { try { const d = await vehicle(tid.slice(6)); let mapId = trainByNr(d.nr || tid.replace(/\D+/g, '')) || linked(tid.replace(/\D+/g, ''));
          if (!mapId) for (const st of d.stops) { if (st.passed && st !== d.stops[d.stops.length - 2]) continue; mapId = matchSeg(st.lon, st.lat, Date.parse(st.sdep), false) || matchSeg(st.lon, st.lat, Date.parse(st.sarr), true); if (mapId) break; }
          if (mapId) linkNr(tid.replace(/\D+/g, ''), mapId);
          return send(req, res, { ...d, mapId, yd: ydTrain(d.name, d.stops) }); } catch (e) { return send(req, res, { gone: true, error: e.message }); } }
      try { return send(req, res, await detail(tid)); }
      catch (e) { return send(req, res, { gone: true, error: e.message }); }
    }
    if (p === '/api/stations') return send(req, res, stationList().map(s => { const y = ydOf(s); return [s.id, s.name, s.cc, +s.lat.toFixed(5), +s.lon.toFixed(5), s.size, SS.get(s.id) || 0, y ? y.pct : null]; }));
    if (p.startsWith('/api/station/')) {
      const s = stationList().find(x => x.id === decodeURIComponent(p.slice(13)));
      if (!s) return send(req, res, { error: 'onbekend' });
      const yd = ydOf(s);
      try { const lb = await liveboard(s.name).catch(async () => s.nameFr ? liveboard(s.nameFr) : Promise.reject(Error('iRail kent dit station niet')));
        for (const x of lb.dep) { const t = trainByNr(x.nr) || linked(x.nr) || matchSeg(s.lon, s.lat, Date.parse(x.sdep), false); if (t) { x.tripId = t; linkNr(x.nr, t); } }
        for (const x of lb.arr) { const t = trainByNr(x.nr) || linked(x.nr) || matchSeg(s.lon, s.lat, Date.parse(x.sdep), true); if (t) { x.tripId = t; linkNr(x.nr, t); } }
        return send(req, res, { ...lb, board: lb.dep, yd, cls: s.cls || null, nameFr: s.nameFr || null }); }
      catch (e) { return send(req, res, { board: [], yd, error: e.message }); }
    }
    if (p === '/api/hinder') { const h = await hinder(); return send(req, res, { items: h.items, tcr: h.tcr, err: h.err || null, tcrErr: h.tcrErr, t: h.t }); }
    if (p === '/api/infrabel') return send(req, res, { perLine: (IB.perLine || []).map(l => ({ ...l, via: l.via.map(nl) })), date: IB.date, yday: IB.yday && { ...IB.yday, worstT: IB.yday.worstT.map(t => ({ ...t, from: nl(t.from), to: nl(t.to) })), worstS: IB.yday.worstS.map(x => ({ ...x, name: nl(x.name) })) }, months: IB.months, incidents: IB.incidents, stations: IB.points.length, lines: IB.lines ? IB.lines.length : 0, crossings: IB.crossings ? IB.crossings.length : 0, err: IB.err, loadedAt: IB.loadedAt });
    if (p === '/api/infrabel/lines') return send(req, res, IB.lines || [], undefined, 'public, max-age=3600');
    if (p === '/api/be/route') { const f = u.searchParams.get('from') || '', t = u.searchParams.get('to') || ''; if (!f || !t) return send(req, res, { error: 'kies twee stations' }); try { const c = await beRoute(f, t); for (const x of c) for (const l of [x.dep, ...x.vias.map(v => v.dep)]) if (l) { const id = trainByNr(l.name.replace(/\D+/g, '')) || linked(l.name.replace(/\D+/g, '')); if (id) l.tripId = id; } return send(req, res, { from: f, to: t, c }); } catch (e) { return send(req, res, { error: e.message }); } }
    if (p === '/api/be/tram') return send(req, res, [...TNET.values()].map(L => ({ line: L.line, col: L.col, c: [...L.segs.values()] })));
    if (p === '/api/be/live') { const L = live(); for (const k of ['cancelled', 'platform', 'late']) L[k] = L[k].map(x => ({ ...x, tripId: trainByNr(x.nr) || linked(x.nr) || undefined })); return send(req, res, L); }
    if (p === '/api/stipt') { try { return send(req, res, await stiptheid()); } catch (e) { return send(req, res, { error: e.message }); } }
    if (p === '/api/be/km' || p === '/api/be/etcs' || p === '/api/be/punten') { try { return send(req, res, await ({ km: kmPalen, etcs, punten })[p.slice(8)](), undefined, 'public, max-age=3600'); } catch (e) { return send(req, res, { error: e.message }); } }
    if (p === '/api/infrabel/crossings') return send(req, res, IB.crossings || [], undefined, 'public, max-age=3600');
    if (p.startsWith('/api/infrabel/train/')) { const t = IB.trains.get(p.slice(20)); return send(req, res, t ? { date: IB.date, ...t, from: nl(t.from), to: nl(t.to), stops: nlStops(t.stops) } : { error: 'onbekend' }); }
    if (p === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim().toLowerCase().replace(/\s+/g, ' '), out = [];
      if (q.length >= 2) for (const t of allTrains()) { if (t.lo < 2.5 || t.lo > 6.45 || t.la < 49.45 || t.la > 51.55) continue; if ((t.name + ' ' + t.to).toLowerCase().includes(q)) { out.push([t.id, t.name, t.cat, t.cc, t.to]); if (out.length >= 14) break; } }
      return send(req, res, out);
    }
    if (p === '/api/status') {
      let fi = 0, tr = 0; for (const t of allTrains()) t.est ? tr++ : fi++;
      return send(req, res, { fi: { trains: fi, last: ST.fi.last ? Math.round((now() - ST.fi.last) / 1000) : null, error: ST.fi.err }, tr: { trains: tr, last: ST.tr.last ? Math.round((now() - ST.tr.last) / 1000) : null, error: ST.tr.err, every: EVERY / 1000 }, src: { treinen: { ok: !ST.tr.err && (ST.tr.last ? now() - ST.tr.last < 5 * 60000 : now() - ST.started < 180000), err: ST.tr.err || (ST.tr.last && now() - ST.tr.last >= 5 * 60000 ? 'geen nieuwe gegevens' : null) }, irail: { ok: !SRC.irail.err, err: SRC.irail.err, t: SRC.irail.t }, infrabel: { ok: !SRC.infrabel.err && !Object.values(IB.err || {}).some(Boolean), err: SRC.infrabel.err || (IB.err && Object.values(IB.err).filter(Boolean)[0]) || null } }, uptime: Math.round((now() - ST.started) / 1000) });
    }
    const f = p === '/' ? 'index.html' : p.slice(1);
    if (!FILES.has(f)) { res.writeHead(404); return res.end('Niet gevonden'); }
    return send(req, res, await readFile(join(PUB, f)), MIME[extname(f)], f.endsWith('.json') ? 'public, max-age=86400' : 'no-cache');
  } catch (e) { res.writeHead(500); res.end('Fout'); }
}).listen(PORT, () => console.log(`Treinzicht draait op poort ${PORT}`));

if (process.env.MOCK) import(process.env.MOCK).then(m => { m.start({ FI, FIMETA, FIST, SEG, decode, withLen, STATIONS }); startInfrabel(); startHinder(); setTimeout(liveTick, 3000); if (process.env.MOCK_TR) trLoop(); });
else { trLoop(); startInfrabel(); startHinder(); setInterval(() => { if (active()) liveTick(); }, 75000); setTimeout(liveTick, 8000); }
