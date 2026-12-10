import * as THREE from 'three';
import { makeSurfer, makeBoatMesh } from './models.js';
import { clamp } from './geo.js';
import { MAG, MAX_BOOST, stepPlayer } from './sim/step.js';

export { MAG, MAX_BOOST };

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
  // Smuggler Run: driving a stolen boat. Swap the surfer for that boat's model.
  setDisguise(d) {
    const key = d ? d.kind + '|' + d.len.toFixed(1) : '';
    if (key === (this.disKey || '')) return;
    this.disKey = key;
    if (this.boatMesh) {
      this.group.remove(this.boatMesh);
      this.boatMesh.traverse((o) => o.isMesh && o.geometry && o.geometry.dispose());
      this.boatMesh = null;
    }
    this.rig.visible = !d;
    if (d) {
      this.boatMesh = makeBoatMesh(d.kind, d.len, d.beam).group;
      this.group.add(this.boatMesh);
    }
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
  /** returns impact speed if we hit the shore. Movement matches the server tick. */
  update(dt, input, world, t) {
    const bonk = stepPlayer(this, dt, input, world);
    this.pose(dt, t, input, 0);
    return bonk;
  }
  // ex is seconds of motion to draw ahead of the last fixed step, so 20 Hz physics still looks smooth
  pose(dt, t, input, ex = 0) {
    const bob = Math.sin(t * 2.1) * 0.08 + Math.sin(t * 3.3 + 1) * 0.05;
    this.y = this.alive ? bob + Math.min(0.25, this.speed * 0.006) : this.y - dt * 0.8;
    const f = this.forward();
    const ox = (f.x * this.speed + this.kx) * ex;
    const oz = (f.z * this.speed + this.kz) * ex;
    this.group.position.set(this.x + ox, this.y, this.z + oz);
    this.group.rotation.y = -this.h;
    const tilt = this.boatMesh ? 0.08 : 1; // a ferry shouldn't carve like a surfboard
    this.group.rotation.z = this.alive ? this.lean * tilt : clamp(this.group.rotation.z + dt * 1.5, -2, 2);
    this.group.rotation.x = clamp(this.speed * 0.004 + (input && input.up ? 0.04 : 0), -0.1, 0.25) + Math.sin(t * 2.6) * 0.03;
    this.rig.rotation.y = this.lean * 0.3;
    const a = clamp(this.aimYaw, -1.4, 1.4);
    this.baz.rotation.y += (-a - this.baz.rotation.y) * Math.min(1, dt * 12);
  }
}
