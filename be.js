// Extra's voor Treinzicht België: live vertrekborden (iRail), live stiptheid (Infrabel)
// en extra kaartlagen van het spoornet (kilometerpalen, ETCS, technische punten).
let UA = 'TreinzichtBE/1.0';
export const setupBE = ua => { UA = ua; };
const get = (url, ms = 20000) => fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip' }, signal: AbortSignal.timeout(ms) });
const IBAPI = 'https://opendata.infrabel.be/api/explore/v2.1/catalog/datasets/';
const r5 = x => Math.round(x * 1e5) / 1e5;
const iso = s => s ? new Date(+s * 1000).toISOString() : null;

/* ---------- iRail: vertrek- en aankomstborden ---------- */
// iRail vraagt om zuinig gebruik (max. enkele verzoeken per seconde) en een User-Agent met contact.
// Soort trein uit het treinnummer: internationaal, IC, L/S, goederen, Infrabel
export function beCat(name, mode) {
  const n = String(name || '').toUpperCase().trim();
  if (mode === 'tram' || /^TRAM\b/.test(n)) return 'tram';
  if (/^(ICE|EST|EUR|EUROSTAR|TGV|THA|THALYS|ECD|ECC|EC|EN|NJ|IZY|OUIGO|TRN|INT)\b/.test(n)) return 'int';
  if (/^IC\s?\d|^IC$|^IC\b/.test(n)) return 'ic';
  if (/^(L|P|S\d*|RE\d*|RB\d*|R\d*|EXP)\b/.test(n)) return 'ls';
  if (/GOED|FRET|CARGO|^E\s?\d{5}/.test(n)) return 'cargo';
  if (/INFRABEL|WERK|DIENST|^Z\s?\d/.test(n)) return 'infra';
  return { hsr: 'int', ld: 'ic', reg: 'ls', sub: 'ls', night: 'int', cargo: 'cargo' }[mode] || 'oth';
}
const CAT = t => beCat(t);
const BOARD = new Map();
let last = 0;
export const SRC = { irail: { ok: 0, err: null, t: 0 }, infrabel: { ok: 0, err: null, t: 0 } };
const mark = (k, e) => { const x = SRC[k]; x.t = Date.now(); if (e) x.err = e; else { x.ok = x.t; x.err = null; } };
async function irail(path) {
  for (let poging = 0; poging < 2; poging++) {
    const wait = last + 400 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); last = Date.now();
    let r;
    try { r = await get('https://api.irail.be/v1/' + path + (path.includes('?') ? '&' : '?') + 'format=json&lang=nl'); }
    catch (e) { if (poging === 0) { await new Promise(r => setTimeout(r, 1500)); continue; } mark('irail', 'geen verbinding'); throw Error('iRail niet bereikbaar'); }
    if (r.ok) { mark('irail'); return r.json(); }
    if (r.status === 404) throw Error('niet gevonden bij iRail');
    if ((r.status === 429 || r.status >= 500) && poging === 0) { await new Promise(r => setTimeout(r, 1500)); continue; }
    mark('irail', 'HTTP ' + r.status); throw Error('iRail HTTP ' + r.status);
  }
}
const row = (x, kind) => {
  const vi = x.vehicleinfo || {}, t = +x.time, d = +x.delay || 0;
  return {
    name: vi.shortname || (x.vehicle || '').replace('BE.NMBS.', ''), nr: vi.number || '', type: vi.type || '', cat: CAT(vi.type || ''),
    to: kind === 'dep' ? x.station : null, from: kind === 'arr' ? x.station : null,
    sdep: iso(t), dep: iso(t + d), delay: Math.round(d / 60), track: x.platform || '', trackChanged: x.platforminfo && x.platforminfo.normal === '0',
    cancelled: x.canceled === '1', left: x.left === '1' || x.arrived === '1', rt: true, agency: 'NMBS', vid: 'irail:' + (x.vehicle || '').replace('BE.NMBS.', ''),
    occ: x.occupancy && x.occupancy.name !== 'unknown' ? x.occupancy.name : null
  };
};
export async function liveboard(name) {
  const c = BOARD.get(name);
  if (c && Date.now() - c.t < 60000) return c.d;
  const q = encodeURIComponent(name);
  const [a, b] = await Promise.all([irail(`liveboard/?station=${q}&arrdep=departure`), irail(`liveboard/?station=${q}&arrdep=arrival`)]);
  const d = { dep: ((a.departures || {}).departure || []).map(x => row(x, 'dep')), arr: ((b.arrivals || {}).arrival || []).map(x => row(x, 'arr')), irail: a.stationinfo && a.stationinfo.standardname };
  BOARD.set(name, { d, t: Date.now() });
  if (BOARD.size > 300) BOARD.delete(BOARD.keys().next().value);
  return d;
}
// Volledige rit van één trein (iRail), in hetzelfde formaat als de andere treindetails
const VEH = new Map();
export async function vehicle(nr) {
  const c = VEH.get(nr);
  if (c && Date.now() - c.t < 45000) return c.d;
  const j = await irail(`vehicle/?id=BE.NMBS.${encodeURIComponent(nr)}`);
  const vi = j.vehicleinfo || {}, S = (j.stops || {}).stop || [];
  const stops = S.map(s => ({
    name: s.station, lat: +(s.stationinfo || {}).locationY, lon: +(s.stationinfo || {}).locationX,
    sarr: iso(s.scheduledArrivalTime || s.time), arr: iso(+(s.scheduledArrivalTime || s.time) + (+s.arrivalDelay || 0)),
    sdep: iso(s.scheduledDepartureTime || s.time), dep: iso(+(s.scheduledDepartureTime || s.time) + (+s.departureDelay || 0)),
    track: s.platform || '', passed: s.left === '1' || s.arrived === '1' && s === S[S.length - 1], cancelled: s.canceled === '1', delay: Math.round((+s.departureDelay || +s.arrivalDelay || 0) / 60)
  }));
  const nx = stops.find(s => !s.passed), lastP = [...stops].reverse().find(s => s.passed);
  const d = {
    id: 'irail:' + nr, name: vi.shortname || nr, type: (vi.shortname || '').split(' ')[0], cat: CAT((vi.shortname || '').split(' ')[0]), cc: 'BE', agency: 'NMBS',
    stops, delay: nx ? nx.delay : lastP ? lastP.delay : null, rt: true, gps: false, irail: true,
    lo: lastP ? lastP.lon : stops[0] && stops[0].lon, la: lastP ? lastP.lat : stops[0] && stops[0].lat,
    between: lastP && nx ? [lastP.name, nx.name] : null, cancelled: stops.length > 0 && stops.every(s => s.cancelled)
  };
  VEH.set(nr, { d, t: Date.now() });
  if (VEH.size > 300) VEH.delete(VEH.keys().next().value);
  return d;
}

/* ---------- Infrabel: live stiptheid ---------- */
const STIPT = { d: null, t: 0 };
export async function stiptheid() {
  if (STIPT.d && Date.now() - STIPT.t < 5 * 60000) return STIPT.d;
  const [a, b] = await Promise.all([
    get(IBAPI + 'realtime-stiptheid/records?order_by=uur%20asc&limit=100').then(r => r.json()),
    get(IBAPI + 'stiptheid-van-vandaag-per-uur/records?limit=30').then(r => r.json())
  ]);
  const rt = (a.results || []).map(x => ({ t: x.uur, n: x.tot_aantalmetingen, ok: x.tot_aantal_6, pct: x.stiptheid }));
  const uur = (b.results || []).map(x => ({ h: x.uurinterval, n: x.aantalmetingen, ok: x.aantal_stipt, pct: x.uur_stiptheid }))
    .sort((p, q) => parseInt(p.h.replace(/\D+/, '')) - parseInt(q.h.replace(/\D+/, '')));
  if (!rt.length) { mark('infrabel', 'geen gegevens'); } else mark('infrabel');
  STIPT.d = { rt, uur, now: rt[rt.length - 1] || null };
  STIPT.t = Date.now();
  return STIPT.d;
}

/* ---------- Infrabel: extra kaartlagen ---------- */
async function all(ds, select) {
  const r = await get(IBAPI + ds + '/exports/json' + (select ? '?select=' + encodeURIComponent(select) : ''), 60000);
  if (!r.ok) throw Error(ds + ' HTTP ' + r.status);
  return r.json();
}
const LAY = {};
async function cached(k, fn) {
  const c = LAY[k];
  if (c && (c.d || Date.now() - c.t < 10 * 60000) && Date.now() - c.t < 24 * 36e5) { if (c.err) throw Error(c.err); return c.d; }
  try { const d = await fn(); LAY[k] = { d, t: Date.now() }; return d; }
  catch (e) { LAY[k] = { d: null, t: Date.now(), err: e.message }; throw e; }
}
const pt = g => g && g.lon != null ? [r5(g.lon), r5(g.lat)] : null;
// Kilometerpalen met lijnnummer: [lon, lat, km, lijn]
export const kmPalen = () => cached('km', async () => {
  const rows = await all('relatie-tussen-kilometerpalen-en-lijnen', 'name,linecalfa,geo_point_2d');
  const seen = new Set(), out = [];
  for (const x of rows) { const p = pt(x.geo_point_2d); if (!p) continue; const k = x.linecalfa + '|' + x.name; if (seen.has(k)) continue; seen.add(k); out.push([p[0], p[1], x.name, x.linecalfa]); }
  return out;
});
// ETCS per spoor: [niveau, lijn, coords plat]
function flatLines(g) {
  const geo = g && (g.geometry || g); if (!geo) return [];
  const parts = geo.type === 'LineString' ? [geo.coordinates] : geo.type === 'MultiLineString' ? geo.coordinates : [];
  return parts.map(c => { const o = []; let lx = 1e9, ly = 1e9; c.forEach((q, i) => { if (i === 0 || i === c.length - 1 || Math.abs(q[0] - lx) + Math.abs(q[1] - ly) > 0.0008) { o.push(r5(q[0]), r5(q[1])); lx = q[0]; ly = q[1]; } }); return o; }).filter(o => o.length >= 4);
}
export const etcs = () => cached('etcs', async () => {
  const rows = await all('geo-etcs', 'etcs_level,line_name_input,track_code,geom');
  const out = [];
  for (const x of rows) for (const c of flatLines(x.geom)) out.push([x.etcs_level, x.line_name_input, c]);
  return out;
});
// Technische punten: vertakkingen, verbindingen, blokseinen, bundels, netgrenzen, beweegbare bruggen
const KLAS = { 'Vertakking': 'Vertakking', 'Verbinding': 'Verbinding', 'Blocksein met melding': 'Bloksein', 'Rooster': 'Bundel', 'Netgrens': 'Netgrens', 'Beweegbare brug': 'Beweegbare brug', 'Dienstinstallatie': 'Dienstinstallatie', 'Diensthalte': 'Diensthalte' };
export const punten = () => cached('punten', async () => {
  const rows = await all('operationele-punten-van-het-netwerk', 'classification,commerciallongnamedutch,longnamedutch,longnamefrench,ptcarid,symbolicname,geo_point_2d');
  const out = [];
  for (const x of rows) {
    const k = KLAS[x.classification]; if (!k) continue;
    const g = x.geo_point_2d || x.geopoint || x.geo_point; const p = pt(g); if (!p) continue;
    out.push([p[0], p[1], x.commerciallongnamedutch || x.longnamedutch || x.longnamefrench || x.ptcarid || '', k, x.symbolicname || '']);
  }
  return out;
});

/* ---------- Afgeschafte treinen en spoorwijzigingen in de grote stations ---------- */
// Peilt de vertrekborden van de grootste stations (iRail), alleen zolang iemand de site bekijkt.
const GROOT = ['Brussel-Zuid', 'Brussel-Centraal', 'Brussel-Noord', 'Antwerpen-Centraal', 'Gent-Sint-Pieters', 'Luik-Guillemins', 'Leuven', 'Mechelen', 'Brugge', 'Namen', 'Charleroi-Centraal', 'Bergen', 'Hasselt', 'Oostende', 'Kortrijk', 'Ottignies', 'Brussels Airport - Zaventem', 'Aalst', 'Sint-Niklaas', 'Denderleeuw'];
const LIVE = { cancelled: [], platform: [], late: [], t: 0, i: 0, busy: false, per: new Map() };
export async function liveTick() {
  if (LIVE.busy) return; LIVE.busy = true;
  try {
    // per ronde 5 stations, zo blijft het verbruik bij iRail laag (alle 20 binnen ~4 rondes)
    for (let k = 0; k < 5; k++) {
      const st = GROOT[LIVE.i++ % GROOT.length];
      try { const d = await liveboard(st); LIVE.per.set(st, d.dep.map(x => ({ ...x, station: st }))); } catch { }
    }
    const all = [...LIVE.per.values()].flat(), now = Date.now(), seen = new Set();
    const up = all.filter(x => Date.parse(x.dep) > now - 5 * 60000 && Date.parse(x.sdep) < now + 3 * 36e5);
    const uniq = arr => arr.filter(x => { const k = x.station + x.nr; if (seen.has(k)) return false; seen.add(k); return true; });
    LIVE.cancelled = uniq(up.filter(x => x.cancelled)).sort((a, b) => Date.parse(a.sdep) - Date.parse(b.sdep)).slice(0, 60);
    LIVE.platform = uniq(up.filter(x => x.trackChanged && !x.cancelled)).sort((a, b) => Date.parse(a.sdep) - Date.parse(b.sdep)).slice(0, 60);
    LIVE.late = uniq(up.filter(x => x.delay >= 10 && !x.cancelled)).sort((a, b) => b.delay - a.delay).slice(0, 40);
    LIVE.t = now; LIVE.n = LIVE.per.size;
  } finally { LIVE.busy = false; }
}
export const live = () => ({ cancelled: LIVE.cancelled, platform: LIVE.platform, late: LIVE.late, t: LIVE.t, stations: LIVE.n || 0, of: GROOT.length });

/* ---------- Mijn traject: volgende verbindingen tussen twee stations (iRail) ---------- */
const ROUTE = new Map();
const leg = x => x && ({
  station: x.station, sdep: iso(x.time), dep: iso(+x.time + (+x.delay || 0)), delay: Math.round((+x.delay || 0) / 60),
  track: x.platform || '', trackChanged: x.platforminfo && x.platforminfo.normal === '0', cancelled: x.canceled === '1',
  name: (x.vehicleinfo && x.vehicleinfo.shortname) || (x.vehicle || '').replace('BE.NMBS.', ''), vid: x.vehicle ? 'irail:' + x.vehicle.replace('BE.NMBS.', '') : null,
  cat: CAT((x.vehicleinfo && x.vehicleinfo.type) || ''), dir: x.direction && x.direction.name
});
export async function route(from, to) {
  const k = from + '|' + to, c = ROUTE.get(k);
  if (c && Date.now() - c.t < 60000) return c.d;
  const j = await irail(`connections/?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&results=6`);
  const d = (j.connection || []).map(c => {
    const vias = (c.vias && c.vias.via) || [];
    return {
      dep: leg(c.departure), arr: leg(c.arrival), dur: Math.round((+c.duration || 0) / 60),
      transfers: vias.length, vias: vias.map(v => ({ station: v.station, arr: leg(v.arrival), dep: leg(v.departure), wait: Math.round((+v.timebetween || 0) / 60) })),
      alerts: ((c.alerts && c.alerts.alert) || []).map(a => a.header).filter(Boolean).slice(0, 3)
    };
  });
  ROUTE.set(k, { d, t: Date.now() });
  if (ROUTE.size > 200) ROUTE.delete(ROUTE.keys().next().value);
  return d;
}
