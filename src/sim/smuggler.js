// Smuggler Run. One player smuggles, everyone else is police.
//
// The smuggler starts out at sea and has to reach Kotor port. He is faster than the police on the
// jet surf but burns fuel; he refuels by stealing civilian boats (action key), which also disguises
// him as that boat until he bails out again. Firing, getting rammed (or netted, on the surf) blows his
// cover for a few seconds. His bazooka has a long cooldown, only hits police, and kills in one shot.
//
// Somewhere deep in the bay a few boats are rafted up, blasting music: the party. The smuggler can
// pull alongside and hand out drugs (G, long cooldown). From then on the police have OD_TIME to
// reach the party and break it up, or someone overdoses and the police lose the round. A party the
// police break up goes home and a new one starts elsewhere a little later.
//
// Police have nets and no bazooka. Ramming the smuggler hurts him, a lot more while he is netted.
// Police rams hurt civilian boats too: sink one and the police lose the round. Dead police respawn.
// The smuggler role rotates each round.
import { toWorld, bearing } from '../geo.js';
import { PLACE_LIST, placeOf } from './places.js';
import { SPEED } from './boatdata.js';
import { SMUGGLER, disguiseFor, damage, knock } from './step.js';

const ROUND_TIME = 12 * 60; // s; if time runs out the police win
const OVER_TIME = 8; // s of results before the next round
const RESPAWN_TIME = 3; // s before dead police come back
const EXPOSE_TIME = 10; // s the smuggler stays visible after blowing his cover
const REFUEL_TIME = 5; // s aboard a stolen boat to fill up; the tank fills gradually, so bailing early leaves it part-full
const PORT_RADIUS = 150; // m around Kotor port that counts as arrived
const PORT = [42.4255, 18.769];
const SEA_START = [42.383, 18.545]; // open sea off Mamula, outside the bay
const POLICE_POSTS = ['Kumbor', 'Bijela', 'Tivat', 'Verige', 'Herceg Novi', 'Perast'];
// The party is only ever held deep inside the bay, well away from where the smuggler starts.
const PARTY_SPOTS = ['Risan', 'Perast', 'Strp', 'Morinj', 'Kostanjica', 'Stoliv', 'Prčanj', 'Orahovac', 'Dobrota', 'Donja Lastva', 'Tivat', 'Krašići', 'Bijela', 'Baošići'];
const PARTY_MIN_SEA = 6000; // m from the smuggler's start, as the crow flies
const PARTY_MIN_PORT = 1200; // m from Kotor port, so dealing is a detour and not on the doorstep
const PARTY_BOATS = [
  ['yacht', 'M/Y Afterparty'],
  ['yacht', 'M/Y Bass Drop'],
  ['speed', 'Rent-a-boat Žurka'],
  ['speed', 'Gliser Rave'],
];
const DEAL_RANGE = 45; // m from the middle of the raft to hand the stuff over
const DEAL_COOL = 120; // s between deals
const OD_TIME = 60; // s the police have to break up a party once the drugs are in
const RAID_RANGE = 40; // m from the middle of the raft a cop has to reach to break it up
const PARTY_NEXT = 25; // s after a party ends before the next one starts somewhere else
let partySeq = 1;

export function createSmugglerMode(ctx) {
  let phase = 'waiting'; // waiting | live | over
  let round = 0;
  let t = 0; // time left in the round, or in the results screen
  let result = null;
  let smugId = null;
  let rotation = [];
  let cursor = 0;
  let exposedT = 0;
  let lastSeen = null;
  let stolen = null; // what the smuggler is driving, so it can be faked for the police and put back
  let boardT = 0; // s aboard the stolen boat; at REFUEL_TIME the tank is topped up
  let boardFuel = 1; // tank level when he boarded: it fills linearly from here to full over REFUEL_TIME
  let spots = null;
  let postIdx = 0;
  let now = 0;
  let party = null; // { ids, x, z, place, dosed, odT }
  let partyT = 0; // s until the next party starts, while there is none
  let dealCool = 0;

  const dt = ctx.dt;
  const joined = () => ctx.players().filter((p) => p.joined);
  const smug = () => (smugId ? ctx.players().find((p) => p.id === smugId) || null : null);
  const visible = (s) => !s.disguise || exposedT > 0;
  const ev = (o) => ({ type: 'event', ...o });

  function geo() {
    if (spots) return spots;
    const w = ctx.world();
    const near = (lat, lon, min, cells) => {
      const p = toWorld(lat, lon);
      return w.nearestWater(p.x, p.z, min, cells) || w.randomWaterPoint(min);
    };
    const port = near(...PORT, 10, 200);
    const sea = near(...SEA_START, 40, 300);
    const posts = POLICE_POSTS.map((n) => PLACE_LIST.find((p) => p.name === n))
      .filter(Boolean)
      .map((p) => w.nearestWater(p.x, p.z, 25, 150))
      .filter(Boolean);
    spots = { port, sea, posts: posts.length ? posts : [sea] };
    return spots;
  }

  function expose(events, why) {
    const s = smug();
    if (!s) return;
    if (exposedT <= 0) events.push(ev({ kind: 'exposed', why, x: s.x, z: s.z, name: s.name || s.id }));
    exposedT = EXPOSE_TIME;
  }

  function stealNearest(p, events) {
    const fleet = ctx.fleet();
    let best = null,
      bd = Infinity;
    for (const b of fleet.boats.values()) {
      if (!b.alive || b.kind === 'police' || b.party) continue;
      const dx = p.x - b.x,
        dz = p.z - b.z;
      const fx = Math.sin(b.h),
        fz = -Math.cos(b.h);
      const lf = Math.abs(dx * fx + dz * fz) - b.len / 2,
        lr = Math.abs(dx * -fz + dz * fx) - b.beam / 2;
      const gap = Math.max(lf, lr, 0);
      if (gap < SMUGGLER.stealRange && gap < bd) {
        bd = gap;
        best = b;
      }
    }
    if (!best) {
      events.push(ev({ kind: 'nosteal', to: p.id }));
      return;
    }
    fleet.steal(best);
    stolen = { id: best.id, kind: best.kind, name: best.name, live: !!best.live, len: best.len, beam: best.beam, top: best.top, maxHp: best.maxHp, hp: best.hp, age: best.age || 0 };
    p.disguise = disguiseFor(best.kind, best.len, best.beam, SPEED[best.kind] || 8);
    Object.assign(p, { x: best.x, z: best.z, h: best.h, speed: best.speed, kx: 0, kz: 0 });
    boardT = 0;
    boardFuel = p.fuel ?? 1;
    events.push(ev({ kind: 'steal', to: p.id, name: best.name, boatKind: best.kind, refuel: REFUEL_TIME }));
  }

  /** Put the stolen boat back where the smuggler is. Returns the boat. */
  function dropBoat(p) {
    if (!stolen) return null;
    const b = ctx.fleet().release(stolen.id, p.x, p.z, p.h, 0);
    stolen = null;
    p.disguise = null;
    return b;
  }

  function bail(p, events) {
    const b = dropBoat(p);
    const refueled = (p.fuel ?? 1) >= 1;
    const fuel = Math.round((p.fuel ?? 1) * 100);
    if (b) {
      // Step off to the side so we're not inside the hull.
      const w = ctx.world();
      const side = b.beam / 2 + 3;
      const nx = p.x + Math.cos(p.h) * side,
        nz = p.z + Math.sin(p.h) * side;
      if (w.isWater(nx, nz)) {
        p.x = nx;
        p.z = nz;
      }
    }
    p.speed = 0;
    events.push(ev({ kind: 'bail', to: p.id, name: b ? b.name : '', refueled, fuel }));
  }

  function partyBoats() {
    const fleet = ctx.fleet();
    return party && fleet ? party.ids.map((id) => fleet.get(id)).filter((b) => b && b.alive) : [];
  }

  function startParty(events) {
    const w = ctx.world();
    const g = geo();
    const s = smug();
    const cands = PLACE_LIST.filter((p) => PARTY_SPOTS.includes(p.name))
      .map((p) => w.nearestWater(p.x, p.z, 70, 60))
      .filter((p) => p && Math.hypot(p.x - g.sea.x, p.z - g.sea.z) > PARTY_MIN_SEA && Math.hypot(p.x - g.port.x, p.z - g.port.z) > PARTY_MIN_PORT);
    // Not right next to the smuggler: he has to go and get there.
    const far = cands.filter((p) => !s || Math.hypot(p.x - s.x, p.z - s.z) > 2500);
    const pool = far.length ? far : cands;
    if (!pool.length) return;
    const at = pool[(Math.random() * pool.length) | 0];
    const fleet = ctx.fleet();
    const h = Math.random() * Math.PI * 2;
    const ids = [];
    // Rafted up side by side, bows roughly the same way.
    PARTY_BOATS.forEach(([kind, name], i) => {
      const off = (i - (PARTY_BOATS.length - 1) / 2) * 9;
      let x = at.x + Math.cos(h) * off,
        z = at.z + Math.sin(h) * off;
      if (!w.isWater(x, z)) {
        x = at.x;
        z = at.z;
      }
      const b = fleet.make({ id: `party-${partySeq++}`, kind, name, x, z, h: h + (Math.random() - 0.5) * 0.15, anchored: true });
      b.party = true;
      ids.push(b.id);
    });
    party = { ids, x: at.x, z: at.z, place: placeOf(at.x, at.z), dosed: false, odT: 0 };
    events.push(ev({ kind: 'party', what: 'start', place: party.place, x: party.x, z: party.z }));
  }

  /** The party is over: the boats weigh anchor and join the traffic. */
  function endParty() {
    for (const b of partyBoats()) {
      b.anchored = false;
      b.party = false;
    }
    party = null;
    partyT = PARTY_NEXT;
  }

  /** Round over or mode gone: the party boats just vanish. */
  function clearParty() {
    const fleet = ctx.fleet();
    if (party && fleet) for (const id of party.ids) fleet.boats.delete(id);
    party = null;
  }

  function deal(p, events) {
    if (!party || party.dosed) return events.push(ev({ kind: 'nodeal', to: p.id, why: party ? 'dosed' : 'noparty' }));
    if (dealCool > 0) return events.push(ev({ kind: 'nodeal', to: p.id, why: 'cool', cool: Math.ceil(dealCool) }));
    if (Math.hypot(p.x - party.x, p.z - party.z) > DEAL_RANGE) return events.push(ev({ kind: 'nodeal', to: p.id, why: 'far' }));
    party.dosed = true;
    party.odT = OD_TIME;
    dealCool = DEAL_COOL;
    events.push(ev({ kind: 'party', what: 'dosed', by: p.id, place: party.place, x: party.x, z: party.z, time: OD_TIME }));
    // Handing things out at a rave gets you noticed.
    expose(events, 'dealing');
  }

  function tickParty(events) {
    if (dealCool > 0) dealCool = Math.max(0, dealCool - dt);
    if (!party) {
      partyT -= dt;
      if (partyT <= 0) {
        partyT = 5; // try again shortly if no spot was free
        startParty(events);
      }
      return;
    }
    if (!partyBoats().length) {
      // Sunk, every last one of them. Nobody left to overdose.
      events.push(ev({ kind: 'party', what: 'sunk', place: party.place, x: party.x, z: party.z }));
      endParty();
      return;
    }
    if (!party.dosed) return;
    for (const q of joined()) {
      if (q.role !== 'police' || !q.alive || !q.playing) continue;
      if (Math.hypot(q.x - party.x, q.z - party.z) > RAID_RANGE) continue;
      events.push(ev({ kind: 'party', what: 'raided', by: q.id, byName: q.name || q.id, place: party.place, x: party.x, z: party.z }));
      endParty();
      return;
    }
    party.odT -= dt;
    if (party.odT <= 0) end('smuggler', 'overdose', events);
  }

  function startRound(events) {
    const list = joined();
    for (const p of list) if (!rotation.includes(p.id)) rotation.push(p.id);
    rotation = rotation.filter((id) => list.some((p) => p.id === id));
    smugId = rotation[cursor % rotation.length];
    cursor++;
    phase = 'live';
    round++;
    t = ROUND_TIME;
    exposedT = 0;
    lastSeen = null;
    stolen = null;
    result = null;
    postIdx = 0;
    clearParty();
    partyT = 0;
    dealCool = 0;
    for (const p of ctx.players()) {
      p.role = p.id === smugId ? 'smuggler' : 'police';
      p.disguise = null;
      p.netCool = 0;
      p.deadT = 0;
      if (p.joined) ctx.place(p);
    }
    const s = smug();
    events.push(ev({ kind: 'round', phase: 'start', round, smuggler: smugId, smugglerName: s ? s.name || s.id : '' }));
  }

  function end(winner, reason, events, by = null) {
    const s = smug();
    if (s && s.disguise) {
      const b = dropBoat(s);
      if (b && reason === 'busted') {
        ctx.fleet().kill(b, now);
        events.push(ev({ kind: 'kill', boatId: b.id, by: '', x: b.x, z: b.z, pts: 0, name: b.name, boatKind: b.kind, live: !!b.live, len: b.len }));
      }
    }
    clearParty();
    if (winner === 'smuggler' && s) s.goals = (s.goals || 0) + 1;
    if (winner === 'police') for (const p of joined()) if (p.role === 'police') p.goals = (p.goals || 0) + 1;
    phase = 'over';
    t = OVER_TIME;
    result = { winner, reason, smugglerName: s ? s.name || s.id : '', byName: by ? by.name || by.id : '' };
    events.push(ev({ kind: 'round', phase: 'end', round, ...result }));
  }

  function toWaiting(events) {
    const s = smug();
    if (s) dropBoat(s);
    clearParty();
    phase = 'waiting';
    smugId = null;
    result = null;
    for (const p of ctx.players()) {
      p.role = '';
      p.disguise = null;
    }
    events.push(ev({ kind: 'round', phase: 'waiting' }));
  }

  // Police ramming the smuggler: the only way they hurt him.
  function rams(s, events) {
    for (const q of joined()) {
      if (q.role !== 'police' || !q.alive || !q.playing || (q.ramT || 0) > 0) continue;
      const dx = q.x - s.x,
        dz = q.z - s.z;
      let touching;
      if (s.disguise) {
        const fx = Math.sin(s.h),
          fz = -Math.cos(s.h);
        touching = Math.abs(dx * fx + dz * fz) < s.disguise.len / 2 + 1.5 && Math.abs(dx * -fz + dz * fx) < s.disguise.beam / 2 + 1.5;
      } else touching = Math.hypot(dx, dz) < 2.6;
      if (!touching) continue;
      const fq = { x: Math.sin(q.h), z: -Math.cos(q.h) };
      const fs = { x: Math.sin(s.h), z: -Math.cos(s.h) };
      const rel = Math.hypot(fq.x * q.speed - fs.x * s.speed, fq.z * q.speed - fs.z * s.speed);
      if (rel < 10) continue;
      q.ramT = 1;
      const netted = (s.netT || 0) > 0;
      damage(s, netted ? 30 : 10);
      knock(s, -dx, -dz, 14);
      knock(q, dx, dz, 10);
      q.speed *= 0.4;
      events.push(ev({ kind: 'bust', by: q.id, byName: q.name || q.id, target: s.id, netted, hp: Math.round(s.health), x: s.x, z: s.z }));
      if (s.disguise) expose(events, 'rammed');
      if (!s.alive) s.playing = false;
    }
  }

  // Looks exactly like the civilian boat he took, even with his cover blown: the police only get
  // the ring and arrow to go on, never a red boat.
  function fakeBoat(s) {
    return {
      id: stolen.id,
      x: s.x,
      z: s.z,
      h: s.h,
      hp: Math.max(1, Math.round((stolen.maxHp * s.health) / 100)),
      maxHp: stolen.maxHp,
      alive: true,
      kind: stolen.kind,
      name: stolen.name,
      live: stolen.live,
      len: stolen.len,
      beam: stolen.beam,
      speed: Math.max(0, s.speed),
      top: stolen.top,
      age: stolen.age,
      owner: '',
      sinkT: 0,
    };
  }

  return {
    id: 'smuggler',
    name: 'Smuggler Run',
    heat: false, // the police are players, so no AI harbour police
    policeRam: true,

    // Keep the party boats out of the traffic recycler.
    pins: (b) => !!b.party,

    reset() {
      spots = null;
      stolen = null;
      party = null;
      phase = 'waiting';
      smugId = null;
    },

    spawnFor(p) {
      if (phase === 'waiting' || !p.role) return null;
      const g = geo();
      if (p.role === 'smuggler') {
        const k = PLACE_LIST.find((q) => q.name === 'Kumbor');
        return { x: g.sea.x, z: g.sea.z, h: k ? bearing(g.sea.x, g.sea.z, k.x, k.z) : 0 };
      }
      const post = g.posts[postIdx++ % g.posts.length];
      return { x: post.x, z: post.z, h: bearing(post.x, post.z, g.sea.x, g.sea.z) };
    },

    canRespawn: (p) => !(phase === 'live' && p.role === 'smuggler'),
    canFire: (p) => !p.role || p.role === 'smuggler',
    fireCooldown: (p) => (p.role === 'smuggler' ? SMUGGLER.rocketCool : null),
    canNet: (p) => !p.role || p.role === 'police',
    // A smuggler in a stolen boat looks like any civilian, so nets don't catch him there.
    netHits: (owner, q) => (!owner || !owner.role ? true : owner.role === 'police' && q.role === 'smuggler' && !q.disguise),
    canSee: (_viewer, q) => q.role !== 'smuggler' || visible(q),
    rocketHitsPlayer: (owner, q) => !!owner && owner.role === 'smuggler' && q.role === 'police',
    // One bazooka hit takes a cop out: the long cooldown is what keeps it fair.
    rocketDamage: () => 100,

    onNetHit(q, _owner, events) {
      if (q.role === 'smuggler' && phase === 'live') expose(events, 'netted');
    },
    onFire(p, events) {
      if (p.role === 'smuggler' && p.disguise) expose(events, 'fired');
    },
    // Police only, mid-round: blow up your own surf and come back at a post after the usual delay.
    onSelfDestruct(p, events) {
      if (phase !== 'live' || p.role !== 'police' || !p.alive || !p.playing) return;
      p.health = 0;
      p.alive = false;
      p.playing = false;
      p.deadT = 0;
      events.push(ev({ kind: 'selfdestruct', target: p.id, name: p.name || p.id, x: p.x, z: p.z }));
    },
    onAct(p, events) {
      if (phase !== 'live' || p.role !== 'smuggler') return;
      if (p.disguise) bail(p, events);
      else stealNearest(p, events);
    },
    onDeal(p, events) {
      if (phase !== 'live' || p.role !== 'smuggler' || !p.alive || !p.playing) return;
      deal(p, events);
    },
    onKill(p, b, events) {
      if (phase === 'live' && p && p.role === 'police' && b.kind !== 'police') end('smuggler', 'civilian', events, p);
    },
    onLeave(p, events) {
      rotation = rotation.filter((id) => id !== p.id);
      if (p.id === smugId && phase === 'live') {
        dropBoat(p);
        clearParty();
        smugId = null;
        phase = 'over';
        t = OVER_TIME;
        result = { winner: '', reason: 'left', smugglerName: p.name || p.id, byName: '' };
        events.push(ev({ kind: 'round', phase: 'end', round, ...result }));
      }
    },

    tick(tNow, events) {
      now = tNow;
      if (!ctx.fleet()) return;
      const g = geo();
      const list = joined();
      // Bring the dead back, except a smuggler mid-round: his death ends the round instead.
      for (const p of list) {
        if (p.alive) {
          p.deadT = 0;
          continue;
        }
        p.deadT = (p.deadT || 0) + dt;
        if (p.deadT > RESPAWN_TIME && !(phase === 'live' && p.id === smugId)) {
          p.deadT = 0;
          ctx.place(p);
        }
      }

      if (phase === 'waiting') {
        if (list.length >= 2) startRound(events);
        return;
      }
      if (phase === 'over') {
        t -= dt;
        if (t <= 0) {
          if (list.length >= 2) startRound(events);
          else toWaiting(events);
        }
        return;
      }

      // live
      for (const p of list)
        if (!p.role) {
          // joined mid-round: you're police
          p.role = 'police';
          ctx.place(p);
        }
      t -= dt;
      const s = smug();
      if (!s) return end('', 'left', events);
      if (exposedT > 0) exposedT -= dt;
      if (s.alive && visible(s)) lastSeen = { x: s.x, z: s.z, t: tNow };
      if (s.alive) rams(s, events);
      if (s.alive && s.disguise && boardT < REFUEL_TIME) {
        boardT = Math.min(REFUEL_TIME, boardT + dt);
        s.fuel = Math.max(s.fuel ?? 1, boardFuel + ((1 - boardFuel) * boardT) / REFUEL_TIME);
        if (boardT >= REFUEL_TIME) {
          s.fuel = 1;
          events.push(ev({ kind: 'refuel', to: s.id }));
        }
      }
      if (!s.alive) return end('police', 'busted', events);
      tickParty(events);
      if (phase !== 'live') return;
      if (Math.hypot(s.x - g.port.x, s.z - g.port.z) < PORT_RADIUS) return end('smuggler', 'port', events);
      if (t <= 0) return end('police', 'time', events);
    },

    snapshot() {
      const s = smug();
      const g = spots;
      return {
        id: 'smuggler',
        name: 'Smuggler Run',
        phase,
        round,
        timeLeft: Math.max(0, Math.ceil(t)),
        smuggler: smugId,
        smugglerName: s ? s.name || s.id : '',
        port: g ? { x: g.port.x, z: g.port.z, r: PORT_RADIUS } : null,
        exposed: exposedT > 0,
        party: party ? { x: party.x, z: party.z, place: party.place, ids: party.ids, dosed: party.dosed, odLeft: Math.max(0, Math.ceil(party.odT)) } : null,
        dealCool: Math.ceil(dealCool),
        dealRange: DEAL_RANGE,
        raidRange: RAID_RANGE,
        result,
        roster: ctx
          .players()
          .filter((p) => p.joined)
          .map((p) => ({ id: p.id, name: p.name || p.id, role: p.role || '', goals: p.goals || 0, alive: p.alive })),
      };
    },

    // The police must not learn where a disguised smuggler is: drop his surfer from their view and
    // show the stolen boat as ordinary traffic instead. The smuggler sees himself as usual.
    viewFor(viewer, base) {
      const s = smug();
      const body = { ...base, mode: { ...base.mode } };
      if (s && s.disguise && stolen && viewer.id !== s.id) {
        body.players = base.players.filter((p) => p.id !== s.id);
        body.boats = base.boats.concat([fakeBoat(s)]);
      }
      if (phase === 'live' && viewer.role === 'police' && s) {
        if (s.alive && visible(s)) body.mode.quarry = { x: s.x, z: s.z, seen: true };
        else if (lastSeen) body.mode.quarry = { x: lastSeen.x, z: lastSeen.z, seen: false, age: Math.round((now - lastSeen.t) / 1000) };
      }
      return body;
    },
  };
}
