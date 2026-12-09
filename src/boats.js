// Boat traffic: live AIS vessels (dead-reckoned between reports) + simulated filler traffic + police
import { toWorld, BBOX, PLACES, DEG, angleDiff, bearing, clamp, rand } from './geo.js';
import { makeBoatMesh, makeLabel, charBoat } from './models.js';

const SPEED = { ferry: 5, cruise: 5, passenger: 7, cargo: 6, sail: 4, yacht: 9, speed: 15, fishing: 4, tug: 6, police: 31 };
const POINTS = { ferry: 1500, cruise: 6000, passenger: 900, cargo: 2500, sail: 400, yacht: 1200, speed: 300, fishing: 350, tug: 800, police: 2000 };
const DIMS = { ferry: [62, 15], cruise: [250, 32], passenger: [24, 7], cargo: [110, 18], sail: [12, 4], yacht: [24, 6], speed: [7, 2.6], fishing: [14, 4.5], tug: [28, 9], police: [11, 3.4] };
const LABELS = { ferry: 'Ferry', cruise: 'Cruise ship', passenger: 'Excursion boat', cargo: 'Cargo', sail: 'Sailboat', yacht: 'Yacht', speed: 'Rent-a-boat', fishing: 'Fishing boat', tug: 'Tug', police: 'POLICE' };
const SIM_NAMES = {
  yacht: ['M/Y Lazy Oligarch', 'M/Y Porto Dreams', 'M/Y Kešovina', 'M/Y Bez Brige', 'M/Y Tivat Tax Haven'],
  speed: ['Rent-a-boat Mićo', 'Blue Cave Express', 'Turbo Đorđe', 'Gliser 3000'],
  sail: ['S/Y Bura', 'S/Y Jugo', 'S/Y Maestral', 'S/Y Lagano'],
  fishing: ['Ribar Pero', 'Sveti Nikola', 'Lignja'],
  passenger: ['Perast Tours', 'Blue Cave Tour', 'Gospa od Škrpjela Shuttle'],
  tug: ['Tug Lovćen'],
  cargo: ['MV Bijela Shipyard'],
  cruise: ['MSC Overbooked', 'Kotor Crowd Delivery'],
};
const SIM_MIX = [['yacht', 3], ['speed', 3], ['sail', 3], ['fishing', 2], ['passenger', 2], ['tug', 0.6], ['cargo', 0.4], ['cruise', 0.4]];

export const FLAVOUR = {
  ferry: 'Kamenari–Lepetane line suspended. Tivat commuters weep.',
  cruise: 'Kotor cruise schedule: cancelled. The Old Town breathes again.',
  yacht: 'Somebody in Porto Montenegro is calling a lawyer.',
  sail: 'One less boat in the regatta.',
  speed: 'Rent-a-boat deposit: forfeited.',
  fishing: "Tonight's fresh fish special is off the menu.",
  cargo: 'Supply chain: disrupted.',
  passenger: 'Blue Cave tour cancelled. Refunds unlikely.',
  tug: 'Who tugs the tugs now?',
  police: 'The harbour police are NOT amused.',
};

export function classify(v) {
  const t = v.shipType || 0,
    L = v.len || 0,
    name = (v.name || '').toUpperCase();
  if (/FERRY|TRAJEKT|KAMENARI|LEPETANE/.test(name)) return 'ferry';
  if (t === 55) return 'police';
  if (t >= 60 && t < 70) return L > 150 ? 'cruise' : L >= 40 && L <= 95 ? 'ferry' : 'passenger';
  if (t >= 70 && t < 90) return 'cargo';
  if (t === 36) return 'sail';
  if (t === 37) return L > 14 ? 'yacht' : 'speed';
  if (t === 30) return 'fishing';
  if (t === 31 || t === 32 || t === 52) return 'tug';
  if (L > 150) return 'cruise';
  if (L > 60) return 'cargo';
  if (L > 0 && L < 9) return 'speed';
  return 'yacht';
}

// Direct hits needed to sink a hull, from its length in metres.
// Health is stored in thirds so a graze is exactly 2/3 of a direct hit.
export function hitsForLength(len) {
  if (len < 15) return 1;
  if (len <= 50) return 2;
  if (len < 100) return 3;
  if (len <= 200) return 4;
  return 5;
}

let simId = 0;
export class Boat {
  constructor(o) {
    Object.assign(this, o);
    const d = DIMS[o.kind];
    this.len = o.len || d[0] * rand(0.85, 1.15);
    this.beam = o.beam || Math.max(1.5, d[1] * (this.len / d[0]));
    this.maxHp = hitsForLength(this.len) * 3;
    this.hp = this.maxHp;
    const { group, top, lights } = makeBoatMesh(o.kind, this.len, this.beam);
    this.mesh = group;
    this.top = top;
    this.lights = lights;
    this.h = o.h ?? Math.random() * 6.28;
    this.targetH = this.h;
    this.speed = 0;
    this.alive = true;
    this.sinkT = 0;
    this.avoidT = 0;
    this.avoidH = 0;
    this.wanderT = rand(4, 12);
    this.wakeAcc = 0;
    this.phase = Math.random() * 10;
    this.speedMul = rand(0.7, 1.2);
    this.label = null;
    this.labelKey = '';
  }
  get points() {
    return Math.round(POINTS[this.kind] * (0.75 + 0.25 * (this.len / DIMS[this.kind][0])));
  }
  get typeLabel() {
    return LABELS[this.kind];
  }
  get hpRatio() {
    return this.maxHp ? this.hp / this.maxHp : 0;
  }
  // Five segments. A sliver of health still lights the last one.
  get hpBars() {
    if (this.hp <= 0) return 0;
    return Math.ceil((this.hp * 5) / this.maxHp);
  }
  get hpColor() {
    const p = this.hpRatio;
    if (p < 0.21) return '#ef4444';
    if (p < 0.5) return '#f97316';
    return '#4ade80';
  }
}

export class BoatManager {
  constructor(scene, world, fx) {
    this.scene = scene;
    this.world = world;
    this.fx = fx;
    this.boats = new Map();
    this.destroyed = new Map(); // mmsi -> respawn time
    this.respawns = [];
    this.onEvent = () => {};
    this.simTarget = 14;
    this.setupFerries();
  }

  // ------------------------------------------------------------ population
  add(b) {
    this.boats.set(b.id, b);
    this.scene.add(b.mesh);
    b.mesh.position.set(b.x, 0, b.z);
  }
  remove(b) {
    this.boats.delete(b.id);
    this.scene.remove(b.mesh);
    if (b.label) b.label.userData.dispose();
    b.mesh.traverse((o) => o.isMesh && o.geometry.dispose());
  }
  get list() {
    return [...this.boats.values()];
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
    const boat = new Boat({ id: 'sim-ferry-' + i + '-' + simId++, kind: 'ferry', name: i ? 'Ferry Lepetane' : 'Ferry Kamenari', live: false, x: start.x, z: start.z, h: bearing(start.x, start.z, (i ? a : b).x, (i ? a : b).z) });
    boat.route = { a, b, leg: i ? 0 : 1, dwell: rand(0, 15), idx: i };
    this.add(boat);
  }

  spawnSim(px, pz, nearPlayer = true) {
    let tot = 0;
    for (const [, w] of SIM_MIX) tot += w;
    let r = Math.random() * tot,
      kind = 'yacht';
    for (const [k, w] of SIM_MIX) if ((r -= w) <= 0) {
      kind = k;
      break;
    }
    const minD = kind === 'cruise' || kind === 'cargo' ? 180 : 45;
    const p = nearPlayer ? this.world.randomWaterPoint(minD, px, pz, 500, 3500) : this.world.randomWaterPoint(minD);
    const names = SIM_NAMES[kind];
    const b = new Boat({ id: 'sim-' + simId++, kind, name: names[(Math.random() * names.length) | 0], live: false, x: p.x, z: p.z });
    if (kind === 'cruise') b.anchored = Math.random() < 0.6; // cruise ships anchor off Kotor/Tivat
    this.add(b);
    return b;
  }

  spawnPolice(px, pz) {
    const p = this.world.randomWaterPoint(30, px, pz, 550, 1000);
    const b = new Boat({ id: 'police-' + simId++, kind: 'police', name: 'Lučka kapetanija', live: false, x: p.x, z: p.z, h: bearing(p.x, p.z, px, pz) });
    this.add(b);
    return b;
  }

  // ------------------------------------------------------------ live AIS
  applyLive(vessels) {
    const now = performance.now();
    const seen = new Set();
    for (const v of vessels) {
      if (!(v.lat > BBOX.south && v.lat < BBOX.north && v.lon > BBOX.west && v.lon < BBOX.east)) continue;
      const id = 'ais-' + v.mmsi;
      seen.add(id);
      const until = this.destroyed.get(v.mmsi);
      if (until) {
        if (now < until) continue;
        this.destroyed.delete(v.mmsi);
        this.onEvent('rebuilt', v);
      }
      let p = toWorld(v.lat, v.lon);
      if (!this.world.isWater(p.x, p.z)) {
        const w = this.world.nearestWater(p.x, p.z, 6, 40); // moored at a pier: nudge into the water
        if (!w) continue;
        p = w;
      }
      let b = this.boats.get(id);
      const hdg = v.heading != null && v.heading < 360 ? v.heading * DEG : null;
      const cog = v.cog != null && v.cog < 360 ? v.cog * DEG : null;
      if (!b) {
        const kind = classify(v);
        b = new Boat({ id, kind, live: true, mmsi: v.mmsi, name: v.name || 'MMSI ' + v.mmsi, len: v.len || 0, beam: v.beam || 0, x: p.x, z: p.z, h: hdg ?? cog ?? 0 });
        this.add(b);
      }
      if (!b.alive) continue;
      b.name = v.name || b.name;
      b.age = v.age || 0;
      b.rep = { x: p.x, z: p.z, sog: v.sog != null && v.sog < 102 ? v.sog * 0.5144 : 0, cog, hdg, t: now - (v.age || 0) * 1000 };
    }
    for (const b of this.list) if (b.live && b.alive && !seen.has(b.id)) this.remove(b);
  }

  // ------------------------------------------------------------ per-frame
  update(dt, player, camera, policeWanted) {
    const now = performance.now();
    let liveAlive = 0,
      simAlive = 0,
      police = 0,
      total = 0,
      sunk = 0;
    for (const b of this.list) {
      if (b.kind === 'police') {
        if (b.alive) police++;
      } else {
        total++;
        if (!b.alive) sunk++;
        else if (b.live) liveAlive++;
        else if (!b.route) simAlive++;
      }
    }
    // a real ferry is crossing at Verige: retire the simulated pair
    if (this.ferryRoute && !this.realFerry) {
      const a = this.ferryRoute.a;
      this.realFerry = this.list.some((b) => b.live && b.alive && b.kind === 'ferry' && Math.hypot(b.x - a.x, b.z - a.z) < 1500);
      if (this.realFerry) {
        for (const b of this.list) if (b.route && b.alive) this.remove(b);
        this.respawns = this.respawns.filter((r) => r.ferry === undefined);
        this.onEvent('realferry');
      }
    }
    // keep the bay busy: simulated boats fill in when live traffic is thin
    const wantSim = Math.max(4, this.simTarget - liveAlive) - this.respawns.length;
    if (simAlive < wantSim) this.spawnSim(player.x, player.z, simAlive > 3);
    this.respawns = this.respawns.filter((r) => {
      if (now < r.at) return true;
      if (r.ferry !== undefined && !this.realFerry) this.spawnFerry(r.ferry);
      return false;
    });
    // police
    if (police < policeWanted) this.spawnPolice(player.x, player.z);
    else if (police > policeWanted) {
      const far = this.list.find((b) => b.kind === 'police' && b.alive && Math.hypot(b.x - player.x, b.z - player.z) > 700);
      if (far) this.remove(far);
    }

    for (const b of this.list) {
      if (!b.alive) {
        this.updateSinking(b, dt);
        continue;
      }
      if (b.live) this.updateLive(b, dt, now);
      else if (b.kind === 'police') this.steer(b, dt, bearing(b.x, b.z, player.x, player.z), SPEED.police * (player.alive ? 1 : 0.2));
      else if (b.route) this.updateFerry(b, dt);
      else if (b.anchored) b.speed = 0;
      else this.updateWander(b, dt);

      // pose
      const bob = Math.sin(now * 0.0011 + b.phase) * 0.12 * Math.min(1, 12 / b.len);
      b.mesh.position.set(b.x, bob, b.z);
      b.mesh.rotation.y = -b.h;
      b.mesh.rotation.x = Math.sin(now * 0.0009 + b.phase) * 0.6 / b.len + Math.min(0.08, b.speed * 0.004);
      b.mesh.rotation.z = Math.sin(now * 0.0013 + b.phase * 2) * 0.8 / b.len;
      if (b.lights) {
        const on = Math.floor(now / 180) % 2 === 0;
        b.lights[0].visible = on;
        b.lights[1].visible = !on;
      }
      // wake
      if (b.speed > 1) {
        b.wakeAcc += dt * (2 + b.speed * 0.6);
        const fx = Math.sin(b.h),
          fz = -Math.cos(b.h);
        while (b.wakeAcc > 1) {
          b.wakeAcc -= 1;
          const side = Math.random() < 0.5 ? -1 : 1;
          this.fx.foam(b.x - fx * b.len * 0.5 + fz * side * b.beam * 0.3, b.z - fz * b.len * 0.5 - fx * side * b.beam * 0.3, b.beam * 0.6, 0.55, -fz * side * 1.5, fx * side * 1.5);
          if (Math.random() < 0.4) this.fx.foam(b.x + fx * b.len * 0.45, b.z + fz * b.len * 0.45, b.beam * 0.4, 0.4, fz * side * 2, -fx * side * 2);
        }
      }
      this.updateLabel(b, camera);
    }
    return { liveAlive, total, sunk, police };
  }

  updateLabel(b, camera) {
    const d = Math.hypot(camera.position.x - b.x, camera.position.z - b.z);
    const show = b.live ? d < 4000 : d < 900;
    if (!show) {
      if (b.label) b.label.visible = false;
      return;
    }
    const ageTxt = b.live ? (b.age > 600 ? `AIS · last seen ${Math.round(b.age / 60)} min ago` : 'LIVE AIS') : b.kind === 'police' ? 'Harbour police' : 'simulated';
    const key = b.name + '|' + ageTxt + '|' + b.alive + '|' + b.hp;
    if (key !== b.labelKey) {
      if (b.label) {
        b.mesh.remove(b.label);
        b.label.userData.dispose();
      }
      const accent = !b.alive ? '#f87171' : b.live ? '#4ade80' : b.kind === 'police' ? '#60a5fa' : '#fbbf24';
      b.label = makeLabel(b.alive ? b.name : `${b.name} (sunk)`, ageTxt, accent, { filled: b.hpBars, color: b.hpColor });
      b.label.position.set(0, b.top + 3, 0);
      b.mesh.add(b.label);
      b.labelKey = key;
    }
    b.label.visible = true;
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
    // double-ended: drive "backwards" instead of turning around
    const back = Math.abs(angleDiff(want, b.h)) > Math.PI / 2;
    const h = back ? want + Math.PI : want;
    b.h += clamp(angleDiff(h, b.h), -0.3 * dt, 0.3 * dt);
    const sp = Math.min(SPEED.ferry, d * 0.08 + 0.8);
    b.speed += (sp - b.speed) * Math.min(1, dt * 0.6);
    const s = back ? -1 : 1;
    const nx = b.x + Math.sin(b.h) * b.speed * s * dt,
      nz = b.z - Math.cos(b.h) * b.speed * s * dt;
    // ignore small land clips at the slipways
    b.x = nx;
    b.z = nz;
  }

  updateWander(b, dt) {
    b.wanderT -= dt;
    if (b.wanderT <= 0) {
      b.targetH = b.h + rand(-0.9, 0.9);
      b.wanderT = rand(6, 18);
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
      b.avoidH = b.h + Math.PI * (Math.random() < 0.5 ? 0.6 : -0.6);
      b.avoidT = 2;
    }
  }

  updateSinking(b, dt) {
    b.sinkT += dt;
    const t = b.sinkT;
    b.mesh.position.y = -Math.pow(t, 1.4) * (0.25 + b.top * 0.03);
    b.mesh.rotation.z += b.sinkRoll * dt * 0.08;
    b.mesh.rotation.x += b.sinkPitch * dt * 0.05;
    if (t < 7 && Math.random() < 0.7) this.fx.burn(b.x + rand(-0.3, 0.3) * b.len, Math.max(0.5, b.mesh.position.y + b.top * 0.6), b.z + rand(-0.3, 0.3) * b.len, Math.min(3, b.len / 15 + 0.5));
    if (t < 12 && Math.random() < 0.3) this.fx.foam(b.x + rand(-0.5, 0.5) * b.len, b.z + rand(-0.5, 0.5) * b.len, b.beam, 0.6);
    if (t > 14) this.remove(b);
  }

  // ------------------------------------------------------------ combat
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
      if (Math.abs(lf) < b.len / 2 + pad && Math.abs(lr) < b.beam / 2 + pad && y < b.top + 2) {
        // middle 30% of the length, measured from midships
        return { b, direct: Math.abs(lf) <= b.len * 0.15 + 1e-4 };
      }
    }
    return null;
  }

  // A direct hit removes one full hit of health. Anywhere else on the hull removes 2/3 of that.
  hurt(b, direct) {
    if (!b.alive) return false;
    b.hp = Math.max(0, b.hp - (direct ? 3 : 2));
    return b.hp <= 0;
  }

  kill(b, camDist) {
    b.alive = false;
    b.sinkT = 0;
    b.sinkRoll = rand(-1, 1) > 0 ? 1 : -1;
    b.sinkPitch = rand(-1, 1);
    charBoat(b.mesh);
    if (b.label) b.label.visible = false;
    const s = clamp(b.len / 18, 0.7, 4);
    this.fx.explosion(b.x, Math.min(b.top * 0.5, 8), b.z, s, camDist);
    // secondary explosions for the big ones
    if (b.len > 40)
      for (let i = 1; i <= Math.min(5, b.len / 30); i++)
        setTimeout(() => this.fx.explosion(b.x + rand(-0.4, 0.4) * b.len * Math.sin(b.h), b.top * 0.4, b.z + rand(-0.4, 0.4) * b.len * Math.cos(b.h), s * 0.6, camDist), i * 380);
    if (b.live) this.destroyed.set(b.mmsi, performance.now() + 150000);
    else if (b.route) this.respawns.push({ at: performance.now() + 45000, ferry: b.route.idx });
    else if (b.kind !== 'police') this.respawns.push({ at: performance.now() + 12000 });
    return b.points;
  }
}
