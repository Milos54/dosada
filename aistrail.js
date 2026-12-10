// AIS Trail provider (https://aistrail.com): live vessels in an area, no API key needed.
// It is exposed as an MCP server (JSON-RPC over plain HTTP), so we:
//   1. ask it for its tool list and find the "vessels in area" tool + its parameter names
//   2. call that tool every POLL_MS for the Boka box
//   3. normalise whatever vessel objects come back into { mmsi, name, lat, lon, sog, cog, heading, shipType, len, beam, posT }
// The field mapping is deliberately forgiving because the response format isn't publicly documented.

const ENDPOINT = process.env.AISTRAIL_URL || 'https://api.aistrail.com/mcp';
const POLL_MS = Number(process.env.AISTRAIL_POLL_MS || 20000);
const PROTOCOL = '2025-06-18';

let rpcId = 1;
async function rpc(method, params) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': PROTOCOL,
    'User-Agent': 'dosada-game/1.0 (hobby three.js game)',
  };
  if (process.env.AISTRAIL_API_KEY) headers.Authorization = 'Bearer ' + process.env.AISTRAIL_API_KEY.trim();
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId++, method, params }),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  // normally plain JSON; tolerate an SSE-framed reply too
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    const data = text
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .pop();
    body = JSON.parse(data);
  }
  if (body.error) throw new Error(`RPC error ${body.error.code}: ${body.error.message}`);
  return body.result;
}

// ------------------------------------------------------------ discover the tool & its arguments
function pickTool(tools) {
  return (
    tools.find((t) => t.name === 'vessels_in_area') ||
    tools.find((t) => /area|bbox|box|region/i.test(t.name) && /vessel|ship/i.test(t.name))
  );
}

/** Build the arguments object for a bbox from the tool's JSON schema. */
export function buildArgs(schema, box, limit = 100) {
  const props = schema?.properties || {};
  const names = Object.keys(props);
  const find = (...res) => names.find((n) => res.some((r) => r.test(n)));
  const args = {};
  const south = find(/^(south|s|min_?lat|lat_?min|minlat|latmin|lat1|bottom)$/i);
  const north = find(/^(north|n|max_?lat|lat_?max|maxlat|latmax|lat2|top)$/i);
  const west = find(/^(west|w|min_?lon|lon_?min|minlon|lonmin|min_?lng|lng_?min|lon1|left)$/i);
  const east = find(/^(east|e|max_?lon|lon_?max|maxlon|lonmax|max_?lng|lng_?max|lon2|right)$/i);
  if (south && north && west && east) {
    args[south] = box.south;
    args[north] = box.north;
    args[west] = box.west;
    args[east] = box.east;
  } else {
    const boxName = find(/bbox|box|bounds|area|extent/i);
    if (!boxName) throw new Error('could not find bounding-box parameters in schema: ' + JSON.stringify(schema));
    const p = props[boxName];
    const desc = (p.description || '') + ' ' + (schema.description || '');
    if (p.type === 'object' || p.properties) {
      args[boxName] = buildArgs(p, box, undefined);
    } else if (p.type === 'string') {
      // e.g. "minLon,minLat,maxLon,maxLat"
      args[boxName] = lonFirst(desc) ? `${box.west},${box.south},${box.east},${box.north}` : `${box.south},${box.west},${box.north},${box.east}`;
    } else if (p.items?.type === 'array' || p.items?.items) {
      args[boxName] = lonFirst(desc) ? [[box.west, box.south], [box.east, box.north]] : [[box.south, box.west], [box.north, box.east]];
    } else {
      args[boxName] = lonFirst(desc) ? [box.west, box.south, box.east, box.north] : [box.south, box.west, box.north, box.east];
    }
  }
  const lim = find(/^(limit|max|max_?results|count|size)$/i);
  if (lim && limit) args[lim] = Math.min(limit, props[lim].maximum ?? limit);
  return args;
}
// GeoJSON-style bboxes are [west, south, east, north]; anything mentioning "lat" first is lat-first
function lonFirst(desc) {
  const d = desc.toLowerCase();
  const iLon = d.search(/lon|lng|west|min_?x/),
    iLat = d.search(/lat|south|min_?y/);
  if (iLon < 0 && iLat < 0) return true;
  if (iLon < 0) return false;
  if (iLat < 0) return true;
  return iLon < iLat;
}

// ------------------------------------------------------------ normalise the response
function flatten(o, out = {}) {
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, out);
    else if (Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) && /coord|pos|loc|point/i.test(k)) {
      out.__coords = v; // assume GeoJSON [lon, lat]
    } else if (!(k.toLowerCase() in out)) out[k.toLowerCase()] = v;
  }
  return out;
}
const pick = (o, ...keys) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
};
const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));

const TYPE_WORDS = [
  [/law|police|patrol|coast ?guard/i, 55],
  [/passenger|ferry|cruise/i, 60],
  [/high.?speed/i, 40],
  [/tanker/i, 80],
  [/cargo|container|bulk/i, 70],
  [/sail/i, 36],
  [/pleasure|yacht|leisure/i, 37],
  [/fish/i, 30],
  [/tug|tow/i, 52],
  [/pilot/i, 50],
  [/search|rescue|sar/i, 51],
];
function shipTypeOf(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (/^\d+$/.test(v)) return Number(v);
    for (const [re, code] of TYPE_WORDS) if (re.test(v)) return code;
  }
  return 0;
}
function timeOf(v) {
  if (v === undefined) return undefined;
  if (typeof v === 'number') return v < 1e12 ? v * 1000 : v; // seconds or ms epoch
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : undefined;
}

function findVesselArray(x, depth = 0) {
  if (depth > 5 || !x) return null;
  if (Array.isArray(x)) {
    if (x.length && typeof x[0] === 'object' && x.some((e) => e && Object.keys(flatten(e)).some((k) => /mmsi/.test(k)))) return x;
    for (const e of x) {
      const r = findVesselArray(e, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (typeof x === 'object') {
    for (const v of Object.values(x)) {
      const r = findVesselArray(v, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

// An empty reply ("results": []) has no mmsi to recognise, so also accept a list under a usual name.
function findNamedList(x, depth = 0) {
  if (depth > 3 || !x || typeof x !== 'object' || Array.isArray(x)) return null;
  for (const [k, v] of Object.entries(x)) if (Array.isArray(v) && /^(results|vessels|ships|items|data|positions)$/i.test(k)) return v;
  for (const v of Object.values(x)) {
    const r = findNamedList(v, depth + 1);
    if (r) return r;
  }
  return null;
}

export function normalise(result) {
  // MCP results: structuredContent (preferred) or content[] with JSON text
  let payload = result?.structuredContent;
  let vesselsRaw = payload ? findVesselArray(payload) || findNamedList(payload) : null;
  let attribution = '';
  if (!vesselsRaw && Array.isArray(result?.content)) {
    for (const c of result.content) {
      if (c.type !== 'text' || !c.text) continue;
      try {
        const j = JSON.parse(c.text);
        const found = vesselsRaw ? null : findVesselArray(j) || findNamedList(j);
        if (found) {
          vesselsRaw = found;
          payload = j;
        }
      } catch {
        if (/source|credit|©|attribution/i.test(c.text) && c.text.length < 400) attribution = c.text.trim().replace(/^(sources?|credits?|data)\s*:\s*/i, '');
      }
    }
  }
  if (payload && typeof payload === 'object') {
    const a = payload.attribution ?? payload.sources ?? payload.source ?? payload.credits;
    if (a && !attribution) attribution = Array.isArray(a) ? a.map((s) => (typeof s === 'string' ? s : s.name || s.title || s.text || s.source || '')).filter(Boolean).join(', ') : String(a.name || a);
  }
  const out = [];
  for (const raw of vesselsRaw || []) {
    const f = flatten(raw);
    const mmsi = num(pick(f, 'mmsi', 'userid', 'mmsi_number'));
    let lat = num(pick(f, 'lat', 'latitude', 'y'));
    let lon = num(pick(f, 'lon', 'lng', 'long', 'longitude', 'x'));
    if ((lat === undefined || lon === undefined) && f.__coords) [lon, lat] = f.__coords;
    if (!mmsi || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const len = num(pick(f, 'length', 'len', 'loa', 'length_m'));
    const beam = num(pick(f, 'width', 'beam', 'breadth', 'width_m'));
    const t = timeOf(pick(f, 'timestamp', 'time', 'last_seen', 'lastseen', 'last_position_at', 'position_time', 'updated_at', 'received_at', 'ts', 'seen'));
    let sog = num(pick(f, 'sog', 'speed', 'speed_kn', 'speed_knots', 'speed_over_ground'));
    if (sog !== undefined && f.speed_kmh !== undefined && f.sog === undefined) sog = sog / 1.852;
    out.push({
      mmsi,
      name: String(pick(f, 'name', 'ship_name', 'shipname', 'vessel_name', 'vesselname') || '').trim(),
      lat,
      lon,
      sog,
      cog: num(pick(f, 'cog', 'course', 'course_over_ground')),
      heading: num(pick(f, 'heading', 'true_heading', 'hdg')),
      shipType: shipTypeOf(pick(f, 'ship_type_code', 'type_code', 'shiptype', 'ship_type', 'type', 'vessel_type', 'category')),
      len: len > 2 && len < 400 ? len : 0,
      beam: beam > 1 && beam < 60 ? beam : 0,
      posT: t && t <= Date.now() + 60000 ? Math.min(t, Date.now()) : Date.now(),
    });
  }
  return { vessels: out, found: !!vesselsRaw, attribution };
}

// ------------------------------------------------------------ polling loop
export function startAisTrail(box, onVessels, onStatus) {
  let tool = null,
    args = null,
    timer = null,
    fails = 0,
    logged = false;

  async function setup() {
    try {
      await rpc('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'dosada', version: '1.0' } }).catch(() => {});
      const { tools = [] } = await rpc('tools/list', {});
      tool = pickTool(tools);
      if (!tool) throw new Error('no vessels-in-area tool found. Tools: ' + tools.map((t) => t.name).join(', '));
      args = buildArgs(tool.inputSchema, box);
      console.log(`[aistrail] using tool "${tool.name}" with args ${JSON.stringify(args)}`);
      onStatus({ state: 'connecting', msg: 'AIS Trail connected, fetching Boka traffic…' });
      poll();
    } catch (e) {
      fail(e, setup);
    }
  }

  async function poll() {
    try {
      const result = await rpc('tools/call', { name: tool.name, arguments: args });
      if (result?.isError) throw new Error('tool error: ' + JSON.stringify(result.content).slice(0, 300));
      const { vessels, found, attribution } = normalise(result);
      if (!found && !logged) {
        logged = true;
        console.warn('[aistrail] could not find a vessel list in the reply. First 1500 chars, please send these to whoever maintains this:\n' + JSON.stringify(result).slice(0, 1500));
      }
      fails = 0;
      onVessels(vessels);
      onStatus({ state: 'live', msg: null, attribution: attribution || 'AIS Trail' });
      timer = setTimeout(poll, POLL_MS);
    } catch (e) {
      fail(e, poll);
    }
  }

  function fail(e, retry) {
    fails++;
    const wait = Math.min(120000, 5000 * 2 ** Math.min(fails, 5));
    console.warn(`[aistrail] ${e.message}${e.cause ? ` (${e.cause.code || e.cause.message})` : ''}; retrying in ${wait / 1000}s`);
    onStatus({ state: 'connecting', msg: `AIS Trail unreachable (${e.message.slice(0, 80)}). Retrying…`, error: e.message });
    timer = setTimeout(retry, wait);
  }

  setup();
  return () => clearTimeout(timer);
}
