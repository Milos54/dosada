// One shared Boka. Clients send inputs; this ticks the bay at 20 Hz and broadcasts snapshots.
import { mulberry32 } from './rng.js';
import { buildWaterMask } from './watermask.js';
import { Fleet } from './fleet.js';
import { STEP, EMPTY_INPUT, freshPlayer, stepPlayer, damage, knock, muzzle, spawnPose } from './step.js';
import { clamp } from '../geo.js';

const MAX_PLAYERS = 8;

function cleanName(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f]/g, '')
    .trim()
    .slice(0, 16);
}
const DT = STEP;

export function createGame(getVessels) {
  const players = new Map();
  const rockets = [];
  const rng = mulberry32(0xd05ada);
  let world = null;
  let fleet = null;
  let tickN = 0;
  let rocketSeq = 1;
  let pid = 9; // first id is "a"

  function send(ws, obj) {
    if (ws.readyState === 1) ws.send(JSON.stringify(obj));
  }

  function place(p) {
    const s = spawnPose(world, 0);
    const keep = { id: p.id, ws: p.ws, queue: p.queue, ack: p.ack, held: null, heldAt: 0, name: p.name || '' };
    Object.assign(p, freshPlayer(s.x, s.z, s.h), keep);
    p.playing = true;
  }

  function setWays(ways) {
    if (world?.source === 'osm') return;
    const mask = buildWaterMask(ways);
    world = mask;
    fleet = new Fleet(world, rng);
    rockets.length = 0;
    for (const p of players.values()) place(p);
    console.log(`[game] water mask ${mask.source}, ${(mask.waterFrac * 100).toFixed(1)}% water, ${mask.cols}×${mask.rows}`);
  }

  function snapshotPlayer(p) {
    return {
      id: p.id,
      name: p.name || p.id,
      x: p.x,
      z: p.z,
      h: p.h,
      speed: p.speed,
      lean: p.lean,
      aimYaw: p.aimYaw || 0,
      hp: p.health,
      ammo: p.ammo,
      alive: p.alive,
      heat: p.heat || 0,
      score: p.score || 0,
      boost: p.boost,
      kx: p.kx,
      kz: p.kz,
      cool: p.cool,
      reload: p.reload,
      combo: p.combo || 0,
      comboT: p.comboT || 0,
      kills: p.kills || 0,
      hurtT: p.hurtT,
    };
  }

  function broadcastSnap() {
    const body = {
      type: 'snap',
      tick: tickN,
      players: [...players.values()].map(snapshotPlayer),
      boats: fleet.snapshot(),
      rockets: rockets.map((r) => ({ id: r.id, owner: r.owner, x: r.x, y: r.y, z: r.z, vx: r.vx, vy: r.vy, vz: r.vz })),
    };
    for (const p of players.values()) {
      body.ack = p.ack;
      send(p.ws, body);
    }
  }

  function broadcastEvents(events) {
    for (const e of events) {
      const s = JSON.stringify(e);
      for (const p of players.values()) if (p.ws.readyState === 1) p.ws.send(s);
    }
  }

  function addClient(ws) {
    if (players.size >= MAX_PLAYERS) {
      send(ws, { type: 'full', msg: 'The bay is full (8 surfers).' });
      setTimeout(() => { try { ws.close(); } catch {} }, 30);
      return;
    }
    const id = (++pid).toString(36);
    const p = { id, ws, queue: [], ack: 0, held: null, heldAt: 0, ...freshPlayer() };
    players.set(id, p);
    if (world) place(p);
    else p.playing = false;
    send(ws, { type: 'welcome', id, tick: tickN });
    if (world) {
      const snap = {
        type: 'snap',
        tick: tickN,
        ack: p.ack,
        players: [...players.values()].map(snapshotPlayer),
        boats: fleet.snapshot(),
        rockets: rockets.map((r) => ({ id: r.id, owner: r.owner, x: r.x, y: r.y, z: r.z, vx: r.vx, vy: r.vy, vz: r.vz })),
      };
      send(ws, snap);
    }
    console.log(`[game] ${id} joined (${players.size}/${MAX_PLAYERS})`);

    ws.on('message', (data) => {
      let m;
      try {
        m = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'input') {
        const seq = m.seq | 0;
        if (seq <= p.ack) return;
        if (p.queue.length && seq <= p.queue[p.queue.length - 1].seq) return;
        p.queue.push({
          seq,
          up: !!m.up,
          down: !!m.down,
          left: !!m.left,
          right: !!m.right,
          boost: !!m.boost,
          fire: !!m.fire,
          aimYaw: Number.isFinite(+m.aimYaw) ? clamp(+m.aimYaw, -Math.PI, Math.PI) : 0,
        });
        if (p.queue.length > 12) p.queue.splice(0, p.queue.length - 12);
      } else if (m.type === 'play') {
        const name = cleanName(m.name);
        if (name) p.name = name;
        p.playing = true;
      } else if (m.type === 'respawn') {
        const seq = m.seq | 0;
        if (seq > p.ack) p.ack = seq;
        p.queue = p.queue.filter((i) => i.seq > p.ack);
        p.held = null;
        if (fleet) fleet.removeOwner(p.id);
        if (world) place(p);
        p.playing = true;
      }
    });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (!players.has(id)) return;
      players.delete(id);
      if (fleet) fleet.removeOwner(id);
      for (let i = rockets.length - 1; i >= 0; i--) if (rockets[i].owner === id) rockets.splice(i, 1);
      console.log(`[game] ${id} left (${players.size}/${MAX_PLAYERS})`);
    });
  }

  function takeInputs(p, now) {
    if (!p.alive || !p.playing) {
      while (p.queue.length) p.ack = p.queue.shift().seq;
      return [EMPTY_INPUT];
    }
    // One command per tick, in order. A late packet skips a tick instead of inventing a second step.
    // If nothing has arrived for a bit, coast to a stop so a closed throttle doesn't stay boosted.
    if (!p.queue.length) {
      if (p.held && now - p.heldAt > 200) return [EMPTY_INPUT];
      return [];
    }
    const budget = p.queue.length >= 4 ? 2 : 1;
    const out = [];
    const n = Math.min(budget, p.queue.length);
    for (let i = 0; i < n; i++) {
      const inp = p.queue.shift();
      p.ack = inp.seq;
      p.held = inp;
      p.heldAt = now;
      p.aimYaw = inp.aimYaw;
      out.push(inp);
    }
    return out;
  }

  function tryFire(p, inp, events) {
    if (!inp.fire || !p.alive || !p.playing) return;
    if (p.cool > 0 || p.reload > 0 || p.ammo <= 0) return;
    p.ammo--;
    p.cool = 0.35;
    if (p.ammo === 0) p.reload = 1.8;
    const m = muzzle(p);
    const aim = p.aimYaw || 0;
    const f = { x: Math.sin(p.h + aim), z: -Math.cos(p.h + aim) };
    const pf = { x: Math.sin(p.h), z: -Math.cos(p.h) };
    const speed = 125 + Math.max(0, p.speed * (f.x * pf.x + f.z * pf.z));
    const target = acquireTarget(p, f);
    const r = {
      id: rocketSeq++,
      owner: p.id,
      x: m.x,
      y: m.y,
      z: m.z,
      vx: f.x * speed,
      vy: 2.5,
      vz: f.z * speed,
      life: 1.05,
      targetId: target ? target.id : null,
    };
    rockets.push(r);
    events.push({ type: 'event', kind: 'rocket', id: r.id, owner: p.id, x: r.x, y: r.y, z: r.z, vx: r.vx, vy: r.vy, vz: r.vz });
  }

  function acquireTarget(p, f) {
    let best = null,
      bs = Infinity;
    for (const b of fleet.boats.values()) {
      if (!b.alive) continue;
      const dx = b.x - p.x,
        dz = b.z - p.z;
      const dist = Math.hypot(dx, dz);
      const d = dist - b.len * 0.3;
      if (d > 230) continue;
      const ang = Math.acos(clamp((dx * f.x + dz * f.z) / (dist || 1), -1, 1));
      if (ang > 0.38) continue;
      const s = d * (1 + ang * 3);
      if (s < bs) {
        bs = s;
        best = b;
      }
    }
    return best;
  }

  function award(p, b, now, events, rocketId) {
    const base = fleet.kill(b, now);
    let pts = 0;
    if (p) {
      p.combo = p.comboT > 0 ? p.combo + 1 : 1;
      p.comboT = 9;
      const mult = Math.min(4, 1 + (p.combo - 1) * 0.5);
      pts = Math.round(base * mult * (b.live ? 2 : 1));
      p.score += pts;
      p.kills = (p.kills || 0) + 1;
      p.heat = Math.min(5, p.heat + (b.kind === 'police' ? 1.5 : 0.75));
      p.heatT = 0;
    }
    events.push({
      type: 'event',
      kind: 'kill',
      boatId: b.id,
      by: p ? p.id : '',
      x: b.x,
      z: b.z,
      pts,
      name: b.name,
      boatKind: b.kind,
      live: !!b.live,
      len: b.len,
      rocketId,
    });
  }

  function updateHeat(p, events) {
    if (!p.playing || !p.alive) return;
    p.comboT -= DT;
    p.heatT += DT;
    if (p.heatT > 22 && p.heat > 0) {
      const before = p.heat;
      p.heat = Math.max(0, p.heat - 1);
      p.heatT = 12;
      if (before >= 1 && p.heat < 1) events.push({ type: 'event', kind: 'calm', by: p.id });
    }
  }

  function collide(p, events) {
    if (!p.alive) return;
    for (const b of fleet.boats.values()) {
      if (!b.alive) continue;
      const dx = p.x - b.x,
        dz = p.z - b.z;
      const d = Math.hypot(dx, dz);
      if (d > b.len) continue;
      const fx = Math.sin(b.h),
        fz = -Math.cos(b.h);
      const lf = dx * fx + dz * fz,
        lr = dx * -fz + dz * fx;
      if (Math.abs(lf) < b.len / 2 + 1 && Math.abs(lr) < b.beam / 2 + 1) {
        const push = b.beam / 2 + 1.2 - Math.abs(lr);
        const s = Math.sign(lr) || 1;
        const nx = p.x + -fz * s * push,
          nz = p.z + fx * s * push;
        if (world.isWater(nx, nz)) {
          p.x = nx;
          p.z = nz;
        }
        const impact = Math.abs(p.speed) + b.speed;
        if (b.kind === 'police' && p.hurtT > 1 && p.playing) {
          damage(p, 20);
          knock(p, -fz * s, fx * s, 22);
          events.push({ type: 'event', kind: 'ram', by: p.id, boatId: b.id, x: p.x, z: p.z, police: true });
          if (!p.alive) p.playing = false;
        } else if (impact > 20 && p.hurtT > 1 && p.playing) {
          damage(p, 8);
          knock(p, -fz * s, fx * s, 10);
          events.push({ type: 'event', kind: 'ram', by: p.id, boatId: b.id, x: p.x, z: p.z, police: false });
          if (!p.alive) p.playing = false;
        }
        p.speed *= 0.5;
      }
    }
  }

  function updateRockets(now, events) {
    for (let i = rockets.length - 1; i >= 0; i--) {
      const r = rockets[i];
      r.life -= DT;
      const target = r.targetId ? fleet.get(r.targetId) : null;
      if (target && target.alive) {
        const tx = target.x - r.x,
          ty = Math.min(target.top * 0.45, 6) - r.y,
          tz = target.z - r.z;
        const mag = Math.hypot(tx, ty, tz) || 1;
        const sp = Math.hypot(r.vx, r.vy, r.vz) || 1;
        let dx = r.vx / sp,
          dy = r.vy / sp,
          dz = r.vz / sp;
        const k = Math.min(1, DT * 4);
        dx += (tx / mag - dx) * k;
        dy += (ty / mag - dy) * k;
        dz += (tz / mag - dz) * k;
        const m2 = Math.hypot(dx, dy, dz) || 1;
        r.vx = (dx / m2) * sp;
        r.vy = (dy / m2) * sp;
        r.vz = (dz / m2) * sp;
      } else r.vy -= 6 * DT;
      r.x += r.vx * DT;
      r.y += r.vy * DT;
      r.z += r.vz * DT;

      let done = false;
      const hit = fleet.hitTest(r.x, r.y, r.z, 1.8);
      if (hit) {
        const owner = players.get(r.owner);
        if (fleet.hurt(hit.b, hit.direct)) award(owner, hit.b, now, events, r.id);
        else events.push({ type: 'event', kind: 'hit', rocketId: r.id, by: r.owner, x: r.x, y: r.y, z: r.z });
        done = true;
      } else if (r.y < world.heightAt(r.x, r.z) && !world.isWater(r.x, r.z)) {
        events.push({ type: 'event', kind: 'hit', rocketId: r.id, by: r.owner, x: r.x, y: r.y, z: r.z, ground: true });
        done = true;
      } else if (r.y < 0 || r.life <= 0) {
        events.push({ type: 'event', kind: 'splash', rocketId: r.id, by: r.owner, x: r.x, z: r.z, range: r.life <= 0 });
        done = true;
      }
      if (done) rockets.splice(i, 1);
    }
  }

  function tick(now) {
    if (!world || !fleet) return;
    const events = [];
    const list = [...players.values()];
    for (const p of list) {
      const inputs = takeInputs(p, now);
      let shore = false;
      for (const inp of inputs) {
        const bonk = stepPlayer(p, DT, inp, world);
        if (bonk > 18 && p.alive) {
          damage(p, Math.min(30, bonk * 0.4));
          shore = true;
          if (!p.alive) p.playing = false;
        }
        tryFire(p, inp, events);
      }
      if (shore && now - (p.lastShore || 0) > 1400) {
        p.lastShore = now;
        events.push({ type: 'event', kind: 'shore', by: p.id });
      }
      updateHeat(p, events);
    }
    fleet.applyLive(getVessels(), now);
    fleet.update(DT, list, now, events);
    for (const p of list) collide(p, events);
    updateRockets(now, events);
    tickN++;
    broadcastSnap();
    if (events.length) broadcastEvents(events);
  }

  return {
    setWays,
    addClient,
    tick,
    get ready() {
      return !!world;
    },
  };
}
