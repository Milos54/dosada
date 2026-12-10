// Headless boat traffic. Same steering as the old BoatManager, no meshes.
import { toWorld, BBOX, PLACES, DEG, angleDiff, bearing, clamp } from '../geo.js';
import { SPEED, DIMS, SIM_NAMES, SIM_MIX, classify, hitsForLength, pointsFor, topFor } from './boatdata.js';

let seq = 1;

// Traffic density: the base simulated count, extra per player on the water, and a hard cap.
// Each player wants NEAR_WANT boats within NEAR metres; boats farther than FAR from everyone get recycled.
const PER_PLAYER = 6;
const SIM_CAP = 48;
const NEAR = 2500;
const NEAR_WANT = 8;
const FAR = 5000;

export class Fleet {
  constructor(world, rng) {
    this.world = world;
    this.rng = rng;
    this.boats = new Map();
    this.destroyed = new Map();
    this.stolen = new Map(); // boats a smuggler is driving: out of the fleet until released
    this.respawns = [];
    this.simTarget = 14;
    this.pinned = () => false; // the game marks boats a mode needs kept (the bounty target)
    this.realFerry = false;
    this.ferryRoute = null;
    this.setupFerries();
  }

  get(id) {
    return this.boats.get(id);
  }

  rngRange(a, b) {
    return a + this.rng() * (b - a);
  }

  make(o) {
    const d = DIMS[o.kind] || DIMS.yacht;
    const len = o.len || d[0] * this.rngRange(0.85, 1.15);
    const beam = o.beam || Math.max(1.5, d[1] * (len / d[0]));
    const maxHp = hitsForLength(len) * 3;
    const h = o.h ?? this.rng() * Math.PI * 2;
    const b = {
      id: o.id,
      kind: o.kind,
      name: o.name || '',
      live: !!o.live,
      mmsi: o.mmsi || 0,
      len,
      beam,
      maxHp,
      hp: maxHp,
      top: topFor(o.kind, len),
      x: o.x,
      z: o.z,
      h,
      targetH: h,
      speed: 0,
      alive: true,
      sinkT: 0,
      avoidT: 0,
      avoidH: 0,
      wanderT: this.rngRange(4, 12),
      speedMul: this.rngRange(0.7, 1.2),
      route: o.route || null,
      anchored: !!o.anchored,
      owner: o.owner || '',
      rep: null,
      age: 0,
    };
    this.boats.set(b.id, b);
    return b;
  }

  setupFerries() {
    const w = this.world;
    const ka = toWorld(...PLACES.kamenari),
      le = toWorld(...PLACES.lepetane);
    const a = w.nearestWater(ka.x, ka.z, 25, 50),
      b = w.nearestWater(le.x, le.z, 25, 50);
    if (!a || !b || Math.hypot(a.x - b.x, a.z - b.z) < 150) return;
    this.ferryRoute = { a, b };
    for (let i = 0; i < 2; i++) this.spawnFerry(i);
  }

  spawnFerry(i) {
    const { a, b } = this.ferryRoute;
    const start = i ? b : a;
    const boat = this.make({
      id: 'sim-ferry-' + i + '-' + seq++,
      kind: 'ferry',
      name: i ? 'Ferry Lepetane' : 'Ferry Kamenari',
      live: false,
      x: start.x,
      z: start.z,
      h: bearing(start.x, start.z, (i ? a : b).x, (i ? a : b).z),
    });
    boat.route = { a, b, leg: i ? 0 : 1, dwell: this.rngRange(0, 15), idx: i };
    return boat;
  }

  spawnSim(px, pz, nearPlayer = true) {
    let tot = 0;
    for (const [, w] of SIM_MIX) tot += w;
    let r = this.rng() * tot,
      kind = 'yacht';
    for (const [k, w] of SIM_MIX)
      if ((r -= w) <= 0) {
        kind = k;
        break;
      }
    const minD = kind === 'cruise' || kind === 'cargo' ? 180 : 45;
    const p = nearPlayer ? this.world.randomWaterPoint(minD, px, pz, 500, 3500, this.rng) : this.world.randomWaterPoint(minD, null, null, 0, Infinity, this.rng);
    const names = SIM_NAMES[kind];
    const b = this.make({ id: 'sim-' + seq++, kind, name: names[(this.rng() * names.length) | 0], live: false, x: p.x, z: p.z });
    if (kind === 'cruise') b.anchored = this.rng() < 0.6;
    return b;
  }

  spawnPolice(player) {
    const p = this.world.randomWaterPoint(30, player.x, player.z, 550, 1000, this.rng);
    return this.make({
      id: 'police-' + player.id + '-' + seq++,
      kind: 'police',
      name: 'Lučka kapetanija',
      live: false,
      owner: player.id,
      x: p.x,
      z: p.z,
      h: bearing(p.x, p.z, player.x, player.z),
    });
  }

  /** Take a boat out of the traffic so a player can drive it. */
  steal(b) {
    this.boats.delete(b.id);
    this.stolen.set(b.id, b);
    return b;
  }

  /** Put a stolen boat back where the player left it. */
  release(id, x, z, h, speed = 0) {
    const b = this.stolen.get(id);
    if (!b) return null;
    this.stolen.delete(id);
    Object.assign(b, { x, z, h, targetH: h, speed, avoidT: 0, wanderT: this.rngRange(4, 10) });
    if (b.live) b.rep = null; // AIS will pull it back to the real ship's position on the next update
    this.boats.set(b.id, b);
    return b;
  }

  removeOwner(id) {
    for (const b of [...this.boats.values()]) if (b.owner === id) this.boats.delete(b.id);
  }

  applyLive(vessels, now) {
    const seen = new Set();
    for (const v of vessels) {
      if (!(v.lat > BBOX.south && v.lat < BBOX.north && v.lon > BBOX.west && v.lon < BBOX.east)) continue;
      const id = 'ais-' + v.mmsi;
      seen.add(id);
      if (this.stolen.has(id)) continue;
      const until = this.destroyed.get(v.mmsi);
      if (until) {
        if (now < until) continue;
        this.destroyed.delete(v.mmsi);
        this.pendingRebuilt = this.pendingRebuilt || [];
        this.pendingRebuilt.push(v);
      }
      let p = toWorld(v.lat, v.lon);
      if (!this.world.isWater(p.x, p.z)) {
        const w = this.world.nearestWater(p.x, p.z, 6, 40);
        if (!w) continue;
        p = w;
      }
      let b = this.boats.get(id);
      const hdg = v.heading != null && v.heading < 360 ? v.heading * DEG : null;
      const cog = v.cog != null && v.cog < 360 ? v.cog * DEG : null;
      if (!b) {
        const kind = classify(v);
        b = this.make({
          id,
          kind,
          live: true,
          mmsi: v.mmsi,
          name: v.name || 'MMSI ' + v.mmsi,
          len: v.len || 0,
          beam: v.beam || 0,
          x: p.x,
          z: p.z,
          h: hdg ?? cog ?? 0,
        });
      }
      if (!b.alive) continue;
      b.name = v.name || b.name;
      b.age = v.age || 0;
      b.rep = { x: p.x, z: p.z, sog: v.sog != null && v.sog < 102 ? v.sog * 0.5144 : 0, cog, hdg, t: now - (v.age || 0) * 1000 };
    }
    for (const b of [...this.boats.values()]) if (b.live && b.alive && !seen.has(b.id)) this.boats.delete(b.id);
  }

  update(dt, players, now, events) {
    if (this.pendingRebuilt) {
      for (const v of this.pendingRebuilt) events.push({ type: 'event', kind: 'rebuilt', name: v.name || '', mmsi: v.mmsi });
      this.pendingRebuilt = null;
    }
    let liveAlive = 0,
      simAlive = 0;
    for (const b of this.boats.values()) {
      if (b.kind === 'police' || !b.alive) continue;
      if (b.live) liveAlive++;
      else if (!b.route) simAlive++;
    }
    if (this.ferryRoute && !this.realFerry) {
      const a = this.ferryRoute.a;
      this.realFerry = [...this.boats.values()].some((b) => b.live && b.alive && b.kind === 'ferry' && Math.hypot(b.x - a.x, b.z - a.z) < 1500);
      if (this.realFerry) {
        for (const b of [...this.boats.values()]) if (b.route && b.alive) this.boats.delete(b.id);
        this.respawns = this.respawns.filter((r) => r.ferry === undefined);
        events.push({ type: 'event', kind: 'realferry' });
      }
    }
    this.keepTraffic(players, liveAlive, simAlive);
    this.respawns = this.respawns.filter((r) => {
      if (now < r.at) return true;
      if (r.ferry !== undefined && !this.realFerry) this.spawnFerry(r.ferry);
      return false;
    });

    for (const p of players) {
      const wanted = p.playing && p.alive && p.heat >= 1.5 ? Math.min(4, Math.floor(p.heat)) : 0;
      let have = 0,
        far = null,
        farD = 700;
      for (const b of this.boats.values()) {
        if (b.kind !== 'police' || b.owner !== p.id || !b.alive) continue;
        have++;
        const d = Math.hypot(b.x - p.x, b.z - p.z);
        if (d > farD) {
          far = b;
          farD = d;
        }
      }
      if (have < wanted) {
        this.spawnPolice(p);
        if (have === 0) events.push({ type: 'event', kind: 'police', by: p.id });
      } else if (have > wanted && far) this.boats.delete(far.id);
    }

    for (const b of [...this.boats.values()]) {
      if (!b.alive) {
        b.sinkT += dt;
        if (b.sinkT > 14) this.boats.delete(b.id);
        continue;
      }
      b.life = (b.life || 0) + dt;
      if (b.live) this.updateLive(b, dt, now);
      else if (b.kind === 'police') {
        const owner = players.find((p) => p.id === b.owner);
        const tx = owner ? owner.x : b.x,
          tz = owner ? owner.z : b.z;
        this.steer(b, dt, bearing(b.x, b.z, tx, tz), SPEED.police * (owner && owner.alive ? 1 : 0.2));
      } else if (b.route) this.updateFerry(b, dt);
      else if (b.anchored) b.speed = 0;
      else this.updateWander(b, dt);
    }
  }

  // Every surfer should have boats around them, wherever they are in the bay. The neediest player
  // (fewest boats within NEAR) gets the next one. Simulated boats far from everyone are recycled,
  // so the boat count is spent where people are. One spawn and one recycle per tick at most.
  keepTraffic(players, liveAlive, simAlive) {
    const active = players.filter((p) => p.playing && p.alive);
    const wantSim = Math.min(SIM_CAP, Math.max(4, this.simTarget + PER_PLAYER * active.length - liveAlive)) - this.respawns.length;
    let needy = null,
      fewest = Infinity;
    for (const p of active) {
      let n = 0;
      for (const b of this.boats.values()) if (b.alive && b.kind !== 'police' && Math.abs(b.x - p.x) < NEAR && Math.abs(b.z - p.z) < NEAR && Math.hypot(b.x - p.x, b.z - p.z) < NEAR) n++;
      if (n < fewest) {
        fewest = n;
        needy = p;
      }
    }
    const short = needy && fewest < NEAR_WANT;
    if (simAlive < wantSim || (short && simAlive < SIM_CAP)) {
      if (needy) this.spawnSim(needy.x, needy.z, true);
      else if (players[0]) this.spawnSim(players[0].x, players[0].z, simAlive > 3);
      else this.spawnSim(0, 0, false);
    }
    if (!active.length || (simAlive <= wantSim && !short)) return;
    for (const b of this.boats.values()) {
      if (!b.alive || b.live || b.route || b.kind === 'police' || (b.life || 0) < 30 || this.pinned(b)) continue;
      if (active.every((p) => Math.hypot(b.x - p.x, b.z - p.z) > FAR)) {
        this.boats.delete(b.id);
        break;
      }
    }
  }

  updateLive(b, dt, now) {
    const r = b.rep;
    if (!r) return;
    const el = Math.min(120, (now - r.t) / 1000);
    let px = r.x,
      pz = r.z;
    const dir = r.cog ?? r.hdg ?? b.h;
    if (r.sog > 0.3) {
      const ex = px + Math.sin(dir) * r.sog * el,
        ez = pz - Math.cos(dir) * r.sog * el;
      if (this.world.isWater(ex, ez)) {
        px = ex;
        pz = ez;
      }
    }
    const dx = px - b.x,
      dz = pz - b.z;
    if (Math.hypot(dx, dz) > 400) {
      b.x = px;
      b.z = pz;
    } else {
      const k = 1 - Math.exp(-dt * 1.2);
      b.x += dx * k;
      b.z += dz * k;
    }
    b.speed = r.sog;
    const th = r.hdg ?? (r.sog > 0.5 ? r.cog : null);
    if (th != null) b.h += angleDiff(th, b.h) * Math.min(1, dt * 1.5);
  }

  updateFerry(b, dt) {
    const R = b.route;
    const t = R.leg ? R.b : R.a;
    const d = Math.hypot(t.x - b.x, t.z - b.z);
    if (d < 22) {
      R.dwell += dt;
      b.speed *= 1 - Math.min(1, dt * 2);
      if (R.dwell > 16) {
        R.leg ^= 1;
        R.dwell = 0;
      }
      return;
    }
    const want = bearing(b.x, b.z, t.x, t.z);
    const back = Math.abs(angleDiff(want, b.h)) > Math.PI / 2;
    const h = back ? want + Math.PI : want;
    b.h += clamp(angleDiff(h, b.h), -0.3 * dt, 0.3 * dt);
    const sp = Math.min(SPEED.ferry, d * 0.08 + 0.8);
    b.speed += (sp - b.speed) * Math.min(1, dt * 0.6);
    const s = back ? -1 : 1;
    b.x += Math.sin(b.h) * b.speed * s * dt;
    b.z -= Math.cos(b.h) * b.speed * s * dt;
  }

  updateWander(b, dt) {
    b.wanderT -= dt;
    if (b.wanderT <= 0) {
      b.targetH = b.h + this.rngRange(-0.9, 0.9);
      b.wanderT = this.rngRange(6, 18);
    }
    this.steer(b, dt, b.targetH, SPEED[b.kind] * b.speedMul);
  }

  steer(b, dt, desired, speed) {
    const w = this.world;
    const look = Math.max(45, b.len * 1.6 + b.speed * 4);
    const fx = Math.sin(b.h),
      fz = -Math.cos(b.h);
    const ahead = Math.min(w.waterDist(b.x + fx * look, b.z + fz * look), w.waterDist(b.x + fx * look * 0.5, b.z + fz * look * 0.5) * 1.5);
    const clear = b.beam * 0.5 + 14;
    b.avoidT -= dt;
    if (ahead < clear && b.avoidT <= 0) {
      let best = b.h + Math.PI,
        bs = -1e9;
      for (let k = -10; k <= 10; k++) {
        const hh = b.h + k * 0.3;
        const d = Math.min(w.waterDist(b.x + Math.sin(hh) * look, b.z - Math.cos(hh) * look), w.waterDist(b.x + Math.sin(hh) * look * 0.5, b.z - Math.cos(hh) * look * 0.5) * 1.5);
        const s = Math.min(d, 120) - Math.abs(angleDiff(hh, desired)) * 10;
        if (s > bs) {
          bs = s;
          best = hh;
        }
      }
      b.avoidH = best;
      b.avoidT = 1.6;
      b.targetH = best;
    }
    const target = b.avoidT > 0 ? b.avoidH : desired;
    const turn = b.kind === 'police' ? 1.5 : Math.max(0.1, 5 / b.len);
    b.h += clamp(angleDiff(target, b.h), -turn * dt, turn * dt);
    const slow = ahead < clear ? 0.35 : 1;
    b.speed += (speed * slow - b.speed) * Math.min(1, dt * (b.kind === 'police' ? 1.5 : 0.4));
    const nx = b.x + Math.sin(b.h) * b.speed * dt,
      nz = b.z - Math.cos(b.h) * b.speed * dt;
    if (w.isWater(nx, nz)) {
      b.x = nx;
      b.z = nz;
    } else {
      b.speed *= 0.3;
      b.avoidH = b.h + Math.PI * (this.rng() < 0.5 ? 0.6 : -0.6);
      b.avoidT = 2;
    }
  }

  hitTest(x, y, z, pad = 1.5) {
    for (const b of this.boats.values()) {
      if (!b.alive) continue;
      const dx = x - b.x,
        dz = z - b.z;
      if (dx * dx + dz * dz > (b.len * 0.6 + pad + 2) ** 2) continue;
      const fx = Math.sin(b.h),
        fz = -Math.cos(b.h);
      const lf = dx * fx + dz * fz,
        lr = dx * -fz + dz * fx;
      if (Math.abs(lf) < b.len / 2 + pad && Math.abs(lr) < b.beam / 2 + pad && y < b.top + 2) return { b, direct: Math.abs(lf) <= b.len * 0.15 + 1e-4 };
    }
    return null;
  }

  hurt(b, direct) {
    if (!b.alive) return false;
    b.hp = Math.max(0, b.hp - (direct ? 3 : 2));
    return b.hp <= 0;
  }

  kill(b, now) {
    b.alive = false;
    b.sinkT = 0;
    b.hp = 0;
    const pts = pointsFor(b.kind, b.len);
    if (b.live) this.destroyed.set(b.mmsi, now + 150000);
    else if (b.route) this.respawns.push({ at: now + 45000, ferry: b.route.idx });
    else if (b.kind !== 'police') this.respawns.push({ at: now + 12000 });
    return pts;
  }

  snapshot() {
    const out = [];
    for (const b of this.boats.values()) {
      out.push({
        id: b.id,
        x: b.x,
        z: b.z,
        h: b.h,
        hp: b.hp,
        maxHp: b.maxHp,
        alive: b.alive,
        kind: b.kind,
        name: b.name,
        live: !!b.live,
        len: b.len,
        beam: b.beam,
        speed: b.speed,
        top: b.top,
        age: b.age || 0,
        owner: b.owner || '',
        sinkT: b.sinkT || 0,
      });
    }
    return out;
  }
}
