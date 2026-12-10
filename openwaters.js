// Open Waters AIS provider (https://openwaters.io/ais/): an open AIS network that merges volunteer
// receivers with AISHub, aisstream.io and government feeds. No account or key needed to read.
// We poll the REST snapshot for the Boka box: GET /v1/vessels?bbox=minLat,minLon,maxLat,maxLon,
// a GeoJSON FeatureCollection of vessels heard in the last 30 min (plus moored ones up to 7 days).
// The game dead-reckons between polls, so a poll every 15 s is plenty.
// Their terms ask for a User-Agent naming the app, its version and a URL or email: set
// OPENWATERS_CONTACT in .env to add yours. OPENWATERS_API_KEY (free personal token) is optional.

const ENDPOINT = process.env.OPENWATERS_URL || 'https://ais.openwaters.io/v1/vessels';
const POLL_MS = Math.max(5000, Number(process.env.OPENWATERS_POLL_MS || 15000));

function userAgent() {
  const contact = (process.env.OPENWATERS_CONTACT || '').trim();
  return `dosada-game/1.0 (${contact || 'hobby three.js game'})`;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One GeoJSON feature → the server's vessel shape. Exported for tests. */
export function fromFeature(f) {
  const p = f?.properties || {};
  const c = f?.geometry?.coordinates;
  if (p.kind && p.kind !== 'vessel') return null; // buoys, base stations, SAR aircraft
  const mmsi = num(p.mmsi ?? f.id);
  if (!mmsi || !Array.isArray(c)) return null;
  const [lon, lat] = c;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const t = Date.parse(p.seen);
  const len = num(p.length) || 0;
  const beam = num(p.beam) || 0;
  return {
    mmsi,
    name: String(p.name || '').trim(),
    lat,
    lon,
    sog: num(p.sog), // knots
    cog: num(p.cog),
    heading: num(p.heading),
    shipType: num(p.type) || 0, // ITU ship and cargo type code
    len: len > 2 && len < 400 ? len : 0,
    beam: beam > 1 && beam < 60 ? beam : 0,
    posT: Number.isFinite(t) ? Math.min(t, Date.now()) : Date.now(),
  };
}

/** The response names its sources per feed; show them all, each once. */
export function attributionOf(body) {
  const a = body?.attribution;
  if (!a || typeof a !== 'object') return 'Open Waters AIS';
  const parts = new Set();
  for (const s of Object.values(a)) for (const piece of String(s).split(/\.\s+/)) if (piece.trim()) parts.add(piece.trim().replace(/\.$/, ''));
  return [...parts].join(' · ') || 'Open Waters AIS';
}

export function startOpenWaters(box, onVessels, onStatus) {
  let fails = 0;
  const url = `${ENDPOINT}?bbox=${box.south},${box.west},${box.north},${box.east}`;
  console.log(`[openwaters] polling ${url} every ${POLL_MS / 1000}s`);
  onStatus({ state: 'connecting', msg: 'Connecting to Open Waters AIS…' });

  async function poll() {
    try {
      const headers = { 'User-Agent': userAgent(), Accept: 'application/geo+json, application/json' };
      if (process.env.OPENWATERS_API_KEY) headers.Authorization = 'Bearer ' + process.env.OPENWATERS_API_KEY.trim();
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      const body = JSON.parse(text);
      if (!Array.isArray(body.features)) throw new Error('no features in the reply: ' + text.slice(0, 200));
      const vessels = body.features.map(fromFeature).filter(Boolean);
      if (fails || !poll.ok) console.log(`[openwaters] ${vessels.length} vessel${vessels.length === 1 ? '' : 's'} in the box`);
      poll.ok = true;
      fails = 0;
      onVessels(vessels);
      onStatus({ state: 'live', msg: null, attribution: attributionOf(body) });
      setTimeout(poll, POLL_MS);
    } catch (e) {
      fails++;
      const wait = Math.min(120000, POLL_MS * 2 ** Math.min(fails, 4));
      console.warn(`[openwaters] ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}; retrying in ${wait / 1000}s`);
      onStatus({ state: 'connecting', msg: 'Open Waters AIS unreachable, retrying…', error: e.message });
      setTimeout(poll, wait);
    }
  }
  poll();
}
