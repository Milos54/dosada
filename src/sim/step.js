// Player movement, shared by the browser (prediction) and the server (authority).
// Same rules as the old Player.update, without a Three.js mesh.
import { clamp, toWorld, PLACES, bearing } from '../geo.js';

export const MAG = 4;
export const MAX_BOOST = 110;
export const STEP = 0.05;

export const EMPTY_INPUT = { up: false, down: false, left: false, right: false, boost: false, fire: false, aimYaw: 0 };

export function freshPlayer(x = 0, z = 0, h = 0) {
  return {
    x,
    z,
    h,
    y: 0,
    speed: 0,
    kx: 0,
    kz: 0,
    boost: 1,
    health: 100,
    ammo: MAG,
    reload: 0,
    cool: 0,
    lean: 0,
    hurtT: 99,
    alive: true,
    airT: 0,
    aimYaw: 0,
    boosting: false,
    playing: false,
    score: 0,
    combo: 0,
    comboT: 0,
    heat: 0,
    heatT: 0,
    kills: 0,
  };
}

/** returns impact speed if we hit the shore */
export function stepPlayer(p, dt, input, world) {
  const inp = input || EMPTY_INPUT;
  let bonk = 0;
  if (p.alive) {
    const boosting = !!(inp.boost && !inp.down && p.boost > 0.02);
    p.boosting = boosting;
    const maxS = boosting ? MAX_BOOST : 30;
    if (boosting) p.speed += (p.speed < 30 ? 60 : 38) * dt;
    else if (inp.up) p.speed += 20 * dt;
    else p.speed -= Math.sign(p.speed) * Math.min(Math.abs(p.speed), 7 * dt);
    if (inp.down) p.speed -= 45 * dt;
    if (p.speed > maxS) p.speed -= Math.min(p.speed - maxS, 14 * dt);
    p.speed = Math.max(p.speed, -7);
    p.boost = boosting ? Math.max(0, p.boost - dt * 0.15) : Math.min(1, p.boost + dt * (p.speed > 35 ? 0.06 : 0.16));
    const steer = (inp.right ? 1 : 0) - (inp.left ? 1 : 0);
    const turnRate = 2.1 - Math.min(1, Math.abs(p.speed) / 90) * 1.1;
    p.h += steer * turnRate * dt * (p.speed < -0.5 ? -1 : 1);
    p.lean += (-steer * Math.min(1, Math.abs(p.speed) / 22) * 0.45 - p.lean) * Math.min(1, dt * 6);
    p.cool -= dt;
    if (p.reload > 0) {
      p.reload -= dt;
      if (p.reload <= 0) p.ammo = MAG;
    }
    p.hurtT += dt;
    if (p.hurtT > 5) p.health = Math.min(100, p.health + dt * 3);
  } else {
    p.boosting = false;
    p.speed *= 1 - Math.min(1, dt * 1.5);
  }
  const k = Math.exp(-dt * 2.2);
  p.kx *= k;
  p.kz *= k;
  const f = { x: Math.sin(p.h), z: -Math.cos(p.h) };
  const nx = p.x + (f.x * p.speed + p.kx) * dt;
  const nz = p.z + (f.z * p.speed + p.kz) * dt;
  if (world.isWater(nx, nz)) {
    p.x = nx;
    p.z = nz;
  } else if (world.isWater(nx, p.z)) {
    p.x = nx;
    p.speed *= 1 - dt * 3;
  } else if (world.isWater(p.x, nz)) {
    p.z = nz;
    p.speed *= 1 - dt * 3;
  } else {
    bonk = Math.abs(p.speed);
    p.speed *= -0.3;
    p.kx = p.kz = 0;
  }
  return bonk;
}

export function damage(p, n) {
  if (!p.alive) return;
  p.health = Math.max(0, p.health - n);
  p.hurtT = 0;
  if (p.health <= 0) p.alive = false;
}

export function knock(p, dx, dz, power) {
  const d = Math.hypot(dx, dz) || 1;
  p.kx += (dx / d) * power;
  p.kz += (dz / d) * power;
}

// Bazooka muzzle in world metres. Local offset matches models.js (baz at the shoulder, tube tip at z=-0.85).
export function muzzle(p) {
  const aim = clamp(p.aimYaw || 0, -1.4, 1.4);
  const lx = 0.24 + Math.sin(aim) * 0.85;
  const lz = -0.1 - Math.cos(aim) * 0.85;
  const yaw = -p.h;
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  return { x: p.x + c * lx + s * lz, y: 1.7, z: p.z - s * lx + c * lz };
}

export function spawnPose(world, slot = 0) {
  const p = toWorld(...PLACES.spawn);
  const w = world.nearestWater(p.x, p.z, 60) || world.randomWaterPoint(80);
  let h = -0.6;
  const ka = toWorld(...PLACES.kamenari);
  const a = world.nearestWater(ka.x, ka.z, 25, 50);
  if (a) h = bearing(w.x, w.z, a.x, a.z);
  const off = slot * 7;
  let x = w.x + Math.cos(h) * off;
  let z = w.z + Math.sin(h) * off;
  if (!world.isWater(x, z)) {
    x = w.x;
    z = w.z;
  }
  return { x, z, h };
}
