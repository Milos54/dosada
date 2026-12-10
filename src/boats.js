// Boat meshes posed from server snapshots. Steering runs on the server.
import { makeBoatMesh, makeLabel, charBoat } from './models.js';
import { hpBars, hpColor } from './sim/boatdata.js';
import { rand } from './geo.js';

export class BoatPuppets {
  constructor(scene, fx) {
    this.scene = scene;
    this.fx = fx;
    this.boats = new Map();
    this.goalId = null; // the current mode's target boat, if any
  }

  apply(list, dt, camera) {
    const now = performance.now();
    const seen = new Set();
    for (const s of list) {
      seen.add(s.id);
      let b = this.boats.get(s.id);
      if (!b) b = this.create(s);
      const wasAlive = b.alive;
      b.x = s.x;
      b.z = s.z;
      b.h = s.h;
      b.hp = s.hp;
      b.maxHp = s.maxHp || b.maxHp;
      b.speed = s.speed || 0;
      b.name = s.name || b.name;
      b.age = s.age || 0;
      b.live = !!s.live;
      b.kind = s.kind;
      b.smuggler = !!s.smuggler; // a stolen boat whose smuggler just blew his cover
      if (wasAlive && !s.alive) this.beginSink(b);
      b.alive = !!s.alive;
      if (!b.alive) {
        if (s.sinkT > b.sinkT) b.sinkT = s.sinkT;
        this.poseSink(b, dt);
      } else {
        this.poseLive(b, now, dt);
      }
      this.updateLabel(b, camera, now);
    }
    for (const [id, b] of this.boats) if (!seen.has(id)) this.remove(b);
  }

  create(s) {
    const len = s.len || 12;
    const beam = s.beam || 4;
    const { group, top, lights } = makeBoatMesh(s.kind, len, beam);
    const b = {
      id: s.id,
      kind: s.kind,
      name: s.name || '',
      live: !!s.live,
      len,
      beam,
      top: s.top || top,
      maxHp: s.maxHp || 3,
      hp: s.hp,
      mesh: group,
      lights,
      x: s.x,
      z: s.z,
      h: s.h,
      speed: s.speed || 0,
      alive: s.alive !== false,
      sinkT: s.sinkT || 0,
      sinkRoll: 1,
      sinkPitch: 0,
      wakeAcc: 0,
      phase: phaseOf(s.id),
      age: s.age || 0,
      label: null,
      labelKey: '',
    };
    this.boats.set(b.id, b);
    this.scene.add(group);
    if (!b.alive) this.beginSink(b);
    return b;
  }

  beginSink(b) {
    b.sinkRoll = rand(-1, 1) > 0 ? 1 : -1;
    b.sinkPitch = rand(-1, 1);
    charBoat(b.mesh);
    if (b.label) b.label.visible = false;
    b.labelKey = '';
  }

  poseLive(b, now, dt) {
    const bob = Math.sin(now * 0.0011 + b.phase) * 0.12 * Math.min(1, 12 / b.len);
    b.mesh.position.set(b.x, bob, b.z);
    b.mesh.rotation.y = -b.h;
    b.mesh.rotation.x = (Math.sin(now * 0.0009 + b.phase) * 0.6) / b.len + Math.min(0.08, b.speed * 0.004);
    b.mesh.rotation.z = (Math.sin(now * 0.0013 + b.phase * 2) * 0.8) / b.len;
    if (b.lights) {
      const on = Math.floor(now / 180) % 2 === 0;
      b.lights[0].visible = on;
      b.lights[1].visible = !on;
    }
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
  }

  poseSink(b, dt) {
    b.sinkT += dt;
    const t = b.sinkT;
    b.mesh.position.set(b.x, -Math.pow(t, 1.4) * (0.25 + b.top * 0.03), b.z);
    b.mesh.rotation.y = -b.h;
    b.mesh.rotation.z += b.sinkRoll * dt * 0.08;
    b.mesh.rotation.x += b.sinkPitch * dt * 0.05;
    if (t < 7 && Math.random() < 0.7) this.fx.burn(b.x + rand(-0.3, 0.3) * b.len, Math.max(0.5, b.mesh.position.y + b.top * 0.6), b.z + rand(-0.3, 0.3) * b.len, Math.min(3, b.len / 15 + 0.5));
    if (t < 12 && Math.random() < 0.3) this.fx.foam(b.x + rand(-0.5, 0.5) * b.len, b.z + rand(-0.5, 0.5) * b.len, b.beam, 0.6);
  }

  updateLabel(b, camera) {
    const d = Math.hypot(camera.position.x - b.x, camera.position.z - b.z);
    const goal = b.id === this.goalId;
    const show = goal || b.smuggler ? d < 8000 : b.live ? d < 4000 : d < 900;
    if (!show) {
      if (b.label) b.label.visible = false;
      return;
    }
    const baseTxt = b.live ? (b.age > 600 ? `AIS · last seen ${Math.round(b.age / 60)} min ago` : 'LIVE AIS') : b.kind === 'police' ? 'Harbour police' : 'simulated';
    const ageTxt = b.smuggler ? '🚨 SMUGGLER' : goal ? '🎯 TARGET · ' + baseTxt : baseTxt;
    const bars = hpBars(b.hp, b.maxHp);
    const key = b.name + '|' + ageTxt + '|' + b.alive + '|' + bars;
    if (key !== b.labelKey) {
      if (b.label) {
        b.mesh.remove(b.label);
        b.label.userData.dispose();
      }
      const accent = !b.alive ? '#f87171' : goal || b.smuggler ? '#f43f5e' : b.live ? '#4ade80' : b.kind === 'police' ? '#60a5fa' : '#fbbf24';
      b.label = makeLabel(b.alive ? b.name : `${b.name} (sunk)`, ageTxt, accent, { filled: bars, color: hpColor(b.hp, b.maxHp) });
      b.label.position.set(0, b.top + 3, 0);
      b.mesh.add(b.label);
      b.labelKey = key;
    }
    b.label.visible = b.alive;
  }

  remove(b) {
    this.boats.delete(b.id);
    this.scene.remove(b.mesh);
    if (b.label) b.label.userData.dispose();
    b.mesh.traverse((o) => o.isMesh && o.geometry && o.geometry.dispose());
  }
}

function phaseOf(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 33 + id.charCodeAt(i)) >>> 0;
  return (h % 1000) / 80;
}
