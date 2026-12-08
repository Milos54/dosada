// Particles, explosions, debris, shockwaves, flashes
import * as THREE from 'three';
import { rand } from './geo.js';

const VERT = `
attribute float size; attribute float alpha; attribute vec3 pcolor;
uniform float uPx;
varying float vA; varying vec3 vC;
void main(){
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  gl_PointSize = max(1.0, size * projectionMatrix[1][1] * uPx / -mv.z);
  gl_Position = projectionMatrix * mv;
  vA = alpha; vC = pcolor;
}`;
const FRAG = `
varying float vA; varying vec3 vC;
void main(){
  vec2 c = gl_PointCoord - 0.5; float d = length(c);
  if (d > 0.5) discard;
  float a = smoothstep(0.5, 0.05, d) * vA;
  gl_FragColor = vec4(vC, a);
}`;

class ParticlePool {
  constructor(scene, max, additive) {
    this.max = max;
    this.i = 0;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.alpha = new Float32Array(max);
    this.size = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.size0 = new Float32Array(max);
    this.a0 = new Float32Array(max);
    this.grow = new Float32Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('pcolor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.uniforms = { uPx: { value: 400 } };
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 11 : 10;
    scene.add(this.points);
    this.geo = g;
  }
  spawn(x, y, z, vx, vy, vz, r, g, b, size, life, o = {}) {
    const i = this.i;
    this.i = (i + 1) % this.max;
    const k = i * 3;
    this.pos[k] = x;
    this.pos[k + 1] = y;
    this.pos[k + 2] = z;
    this.vel[k] = vx;
    this.vel[k + 1] = vy;
    this.vel[k + 2] = vz;
    this.col[k] = r;
    this.col[k + 1] = g;
    this.col[k + 2] = b;
    this.size0[i] = this.size[i] = size;
    this.life[i] = this.maxLife[i] = life;
    this.a0[i] = this.alpha[i] = o.alpha ?? 1;
    this.grow[i] = o.grow ?? 0;
    this.drag[i] = o.drag ?? 0;
    this.grav[i] = o.grav ?? 0;
  }
  update(dt) {
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.alpha[i] = 0;
        continue;
      }
      const t = 1 - this.life[i] / this.maxLife[i];
      const k = i * 3;
      const dr = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[k] *= dr;
      this.vel[k + 1] = this.vel[k + 1] * dr + this.grav[i] * dt;
      this.vel[k + 2] *= dr;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      this.size[i] = this.size0[i] * (1 + this.grow[i] * t);
      this.alpha[i] = this.a0[i] * (1 - t) * Math.min(1, t * 12 + 0.25);
    }
    const a = this.geo.attributes;
    a.position.needsUpdate = a.pcolor.needsUpdate = a.alpha.needsUpdate = a.size.needsUpdate = true;
  }
}

export class FX {
  constructor(scene) {
    this.scene = scene;
    this.fire = new ParticlePool(scene, 3500, true);
    this.smoke = new ParticlePool(scene, 9000, false);
    this.shake = 0;
    // debris
    this.debris = [];
    const dg = new THREE.BoxGeometry(1, 1, 1);
    const dm = [new THREE.MeshStandardMaterial({ color: 0x2a2420 }), new THREE.MeshStandardMaterial({ color: 0xe8e6e0 }), new THREE.MeshStandardMaterial({ color: 0x8a5a32 })];
    for (let i = 0; i < 90; i++) {
      const m = new THREE.Mesh(dg, dm[i % 3]);
      m.visible = false;
      scene.add(m);
      this.debris.push({ m, v: new THREE.Vector3(), w: new THREE.Vector3(), life: 0 });
    }
    this.di = 0;
    // shockwave rings
    this.rings = [];
    const rg = new THREE.RingGeometry(0.85, 1, 48).rotateX(-Math.PI / 2);
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ color: 0xffe0b0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.visible = false;
      scene.add(m);
      this.rings.push({ m, t: 1, s: 1 });
    }
    this.ri = 0;
    // flash lights (fixed count so shaders never recompile)
    this.lights = [];
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xffa050, 0, 0, 2);
      scene.add(l);
      this.lights.push({ l, t: 0, peak: 0 });
    }
    this.li = 0;
  }
  setPixelHeight(px) {
    this.fire.uniforms.uPx.value = this.smoke.uniforms.uPx.value = px / 2;
  }
  foam(x, z, size = 1.5, alpha = 0.5, vx = 0, vz = 0) {
    this.smoke.spawn(x, 0.25, z, vx, 0, vz, 0.95, 0.97, 1, size, rand(1.8, 3), { grow: 1.4, alpha: alpha * 0.7, drag: 1.5 });
  }
  splash(x, z, s = 1) {
    for (let i = 0; i < 26 * s; i++) {
      const a = Math.random() * 6.28,
        sp = rand(2, 9) * s;
      this.smoke.spawn(x, 0.5, z, Math.cos(a) * sp, rand(8, 22) * Math.sqrt(s), Math.sin(a) * sp, 0.92, 0.96, 1, rand(1.5, 3.5) * s, rand(0.9, 1.6), { grav: -24, alpha: 0.85, grow: 1.2 });
    }
    this.ring(x, z, 6 * s, 0.5);
  }
  ring(x, z, size, dur) {
    const r = this.rings[this.ri++ % this.rings.length];
    r.m.position.set(x, 0.6, z);
    r.t = 0;
    r.dur = dur;
    r.s = size;
    r.m.visible = true;
  }
  flash(x, y, z, peak) {
    const f = this.lights[this.li++ % this.lights.length];
    f.l.position.set(x, y + 6, z);
    f.t = 0;
    f.peak = peak;
  }
  explosion(x, y, z, s = 1, camDist = 50) {
    const n = Math.min(90, 34 * s);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28,
        e = Math.random() * 1.4,
        sp = rand(6, 26) * Math.sqrt(s);
      const vx = Math.cos(a) * Math.cos(e) * sp,
        vz = Math.sin(a) * Math.cos(e) * sp,
        vy = Math.sin(e) * sp + 4;
      const hot = Math.random();
      this.fire.spawn(x, y, z, vx, vy, vz, 1, 0.45 + hot * 0.45, 0.12 + hot * 0.2, rand(3, 7) * Math.sqrt(s), rand(0.5, 1.1), { grow: 1.3, drag: 2.5, grav: 3 });
    }
    for (let i = 0; i < n * 0.8; i++) {
      const a = Math.random() * 6.28,
        sp = rand(2, 10) * Math.sqrt(s);
      const g = rand(0.12, 0.3);
      this.smoke.spawn(x + rand(-2, 2) * s, y + rand(0, 3) * s, z + rand(-2, 2) * s, Math.cos(a) * sp, rand(3, 12), Math.sin(a) * sp, g, g, g * 0.95, rand(5, 10) * Math.sqrt(s), rand(2.5, 5), { grow: 3, drag: 1.2, grav: 2.5, alpha: 0.8 });
    }
    this.splash(x, z, Math.min(3, 0.8 * s + 0.4));
    for (let i = 0; i < Math.min(18, 7 * s); i++) {
      const d = this.debris[this.di++ % this.debris.length];
      d.m.visible = true;
      d.m.position.set(x, y + 1, z);
      d.m.scale.set(rand(0.3, 1.4), rand(0.15, 0.6), rand(0.4, 2)).multiplyScalar(Math.sqrt(s));
      d.v.set(rand(-1, 1), rand(0.6, 1.6), rand(-1, 1)).multiplyScalar(rand(8, 22) * Math.sqrt(s));
      d.w.set(rand(-8, 8), rand(-8, 8), rand(-8, 8));
      d.life = 6;
    }
    this.ring(x, z, 22 * s, 0.7);
    this.flash(x, y, z, 2.5e4 * s);
    this.shake = Math.min(1.4, this.shake + (0.9 * s * 60) / Math.max(30, camDist));
  }
  burn(x, y, z, s = 1) {
    // continuous fire + smoke column from a sinking wreck
    this.fire.spawn(x + rand(-1, 1) * s, y, z + rand(-1, 1) * s, rand(-1, 1), rand(3, 7), rand(-1, 1), 1, rand(0.4, 0.7), 0.15, rand(2, 4) * Math.sqrt(s), rand(0.5, 0.9), { grow: 1, grav: 2 });
    const g = rand(0.08, 0.2);
    this.smoke.spawn(x, y + 2, z, rand(-1, 1) + 1.5, rand(5, 9), rand(-1, 1), g, g, g, rand(4, 7) * Math.sqrt(s), rand(5, 8), { grow: 4, drag: 0.3, alpha: 0.6 });
  }
  update(dt) {
    this.fire.update(dt);
    this.smoke.update(dt);
    for (const d of this.debris) {
      if (d.life <= 0) continue;
      d.life -= dt;
      d.v.y -= 22 * dt;
      d.m.position.addScaledVector(d.v, dt);
      d.m.rotation.x += d.w.x * dt;
      d.m.rotation.y += d.w.y * dt;
      d.m.rotation.z += d.w.z * dt;
      if (d.m.position.y < 0 && d.v.y < 0) {
        this.foam(d.m.position.x, d.m.position.z, 2, 0.8);
        d.life = 0;
      }
      if (d.life <= 0) d.m.visible = false;
    }
    for (const r of this.rings) {
      if (!r.m.visible) continue;
      r.t += dt / r.dur;
      if (r.t >= 1) {
        r.m.visible = false;
        continue;
      }
      const e = 1 - Math.pow(1 - r.t, 3);
      r.m.scale.setScalar(1 + e * r.s);
      r.m.material.opacity = 0.9 * (1 - r.t);
    }
    for (const f of this.lights) {
      f.t += dt;
      f.l.intensity = f.peak * Math.max(0, 1 - f.t / 0.45) ** 2;
    }
    this.shake = Math.max(0, this.shake - dt * 1.8);
  }
}
