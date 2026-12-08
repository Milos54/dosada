import * as THREE from 'three';
import { makeSurfer } from './models.js';
import { clamp } from './geo.js';

export const MAG = 4;
export const MAX_BOOST = 110; // m/s

const tmpM = new THREE.Vector3();

export class Player {
  constructor(scene) {
    const { group, rig, baz } = makeSurfer();
    this.group = group;
    this.rig = rig;
    this.baz = baz;
    this.aimYaw = 0; // bazooka yaw relative to the board (follows mouse look)
    scene.add(group);
    this.reset(0, 0, 0);
  }
  reset(x, z, h) {
    Object.assign(this, { x, z, h, y: 0, speed: 0, kx: 0, kz: 0, boost: 1, health: 100, ammo: MAG, reload: 0, cool: 0, lean: 0, hurtT: 99, alive: true, airT: 0 });
    this.group.visible = true;
    this.group.rotation.set(0, -h, 0);
  }
  forward() {
    return { x: Math.sin(this.h), z: -Math.cos(this.h) };
  }
  muzzle(out = new THREE.Vector3()) {
    this.group.updateMatrixWorld(true);
    return this.baz.localToWorld(out.copy(tmpM.set(0, 0, -0.85)));
  }
  damage(n) {
    if (!this.alive) return;
    this.health = Math.max(0, this.health - n);
    this.hurtT = 0;
    if (this.health <= 0) this.alive = false;
  }
  knock(dx, dz, power) {
    const d = Math.hypot(dx, dz) || 1;
    this.kx += (dx / d) * power;
    this.kz += (dz / d) * power;
  }
  /** returns impact speed if we hit the shore */
  update(dt, input, world, t) {
    let bonk = 0;
    if (this.alive) {
      // Shift alone is enough to boost; boost tops out around 400 km/h
      const boosting = input.boost && !input.down && this.boost > 0.02;
      this.boosting = boosting;
      const maxS = boosting ? MAX_BOOST : 30;
      if (boosting) this.speed += (this.speed < 30 ? 60 : 38) * dt;
      else if (input.up) this.speed += 20 * dt;
      else this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 7 * dt);
      if (input.down) this.speed -= 45 * dt;
      // after a boost you glide back down to cruising speed instead of stopping dead
      if (this.speed > maxS) this.speed -= Math.min(this.speed - maxS, 14 * dt);
      this.speed = Math.max(this.speed, -7);
      this.boost = boosting ? Math.max(0, this.boost - dt * 0.15) : Math.min(1, this.boost + dt * (this.speed > 35 ? 0.06 : 0.16));
      const steer = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const turnRate = 2.1 - Math.min(1, Math.abs(this.speed) / 90) * 1.1;
      this.h += steer * turnRate * dt * (this.speed < -0.5 ? -1 : 1);
      this.lean += (-steer * Math.min(1, Math.abs(this.speed) / 22) * 0.45 - this.lean) * Math.min(1, dt * 6);
      this.cool -= dt;
      if (this.reload > 0) {
        this.reload -= dt;
        if (this.reload <= 0) this.ammo = MAG;
      }
      this.hurtT += dt;
      if (this.hurtT > 5) this.health = Math.min(100, this.health + dt * 3);
    } else {
      this.speed *= 1 - Math.min(1, dt * 1.5);
    }
    const k = Math.exp(-dt * 2.2);
    this.kx *= k;
    this.kz *= k;
    const f = this.forward();
    const nx = this.x + (f.x * this.speed + this.kx) * dt;
    const nz = this.z + (f.z * this.speed + this.kz) * dt;
    if (world.isWater(nx, nz)) {
      this.x = nx;
      this.z = nz;
    } else if (world.isWater(nx, this.z)) {
      this.x = nx;
      this.speed *= 1 - dt * 3;
    } else if (world.isWater(this.x, nz)) {
      this.z = nz;
      this.speed *= 1 - dt * 3;
    } else {
      bonk = Math.abs(this.speed);
      this.speed *= -0.3;
      this.kx = this.kz = 0;
    }
    // pose
    const bob = Math.sin(t * 2.1) * 0.08 + Math.sin(t * 3.3 + 1) * 0.05;
    this.y = this.alive ? bob + Math.min(0.25, this.speed * 0.006) : this.y - dt * 0.8;
    this.group.position.set(this.x, this.y, this.z);
    this.group.rotation.y = -this.h;
    this.group.rotation.z = this.alive ? this.lean : clamp(this.group.rotation.z + dt * 1.5, -2, 2);
    this.group.rotation.x = clamp(this.speed * 0.004 + (input.up ? 0.04 : 0), -0.1, 0.25) + Math.sin(t * 2.6) * 0.03;
    this.rig.rotation.y = this.lean * 0.3;
    // swing the bazooka toward where the camera looks (shoulder can't turn all the way round)
    const a = clamp(this.aimYaw, -1.4, 1.4);
    this.baz.rotation.y += (-a - this.baz.rotation.y) * Math.min(1, dt * 12);
    return bonk;
  }
}
