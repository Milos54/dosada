import * as THREE from 'three';
import { Water } from 'three/addons/objects/Water.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { buildWorld } from './world.js';
import { toWorld, PLACES, bearing, angleDiff, clamp, rand } from './geo.js';
import { BoatManager, FLAVOUR } from './boats.js';
import { Player, MAG, MAX_BOOST } from './player.js';
import { FX } from './fx.js';
import { makeRocket } from './models.js';
import * as audio from './audio.js';
import { connectAis } from './ais.js';

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.6;
$('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xb7cadb, 2500, 30000);
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.5, 70000);

const sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 22), THREE.MathUtils.degToRad(205));
const sky = new Sky();
sky.scale.setScalar(60000);
const su = sky.material.uniforms;
su.turbidity.value = 5;
su.rayleigh.value = 1.4;
su.mieCoefficient.value = 0.005;
su.mieDirectionalG.value = 0.8;
su.sunPosition.value.copy(sun);
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(sky);
scene.environment = pmrem.fromScene(envScene).texture;
scene.add(sky);

scene.add(new THREE.HemisphereLight(0xcfe6ff, 0x3a4a2a, 0.9));
const sunLight = new THREE.DirectionalLight(0xfff1dc, 2.6);
sunLight.position.copy(sun).multiplyScalar(1000);
scene.add(sunLight);

const water = new Water(new THREE.PlaneGeometry(100000, 100000), {
  textureWidth: 512,
  textureHeight: 512,
  waterNormals: makeWaterNormals(),
  sunDirection: sun.clone().normalize(),
  sunColor: 0xfff4e0,
  waterColor: 0x0a4152,
  distortionScale: 1.6,
  fog: true,
});
water.rotation.x = -Math.PI / 2;
water.material.uniforms.size.value = 2.5;
scene.add(water);

const fx = new FX(scene);
fx.setPixelHeight(renderer.domElement.height);

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  fx.setPixelHeight(renderer.domElement.height);
});

// ------------------------------------------------------------------ state
let world, boats, player;
const state = { mode: 'loading', score: 0, combo: 0, comboT: 0, heat: 0, heatT: 0, kills: 0, best: Number(localStorage.getItem('dosada-best') || 0) };
const rockets = [];
const input = { up: false, down: false, left: false, right: false, boost: false, fire: false };
let feedStatus = { state: 'connecting', msg: 'Connecting to AIS relay…' };
let pendingVessels = null;

// ------------------------------------------------------------------ boot
(async function boot() {
  let coast = null;
  try {
    const r = await fetch('/api/coastline');
    if (r.ok) coast = await r.json();
    else console.warn('server could not get the coastline:', await r.text());
  } catch (e) {
    console.warn('coastline fetch failed', e);
  }
  if (!coast?.ways?.length) coast = await coastlineFromBrowser();
  $('loadtxt').textContent = 'Raising the mountains of Boka…';
  await new Promise((r) => setTimeout(r, 30));
  world = buildWorld(coast?.ways);
  scene.add(world.terrain, world.houses);

  boats = new BoatManager(scene, world, fx);
  boats.onEvent = (type, v) => {
    if (type === 'realferry') msg('📡 The real Kamenari ferry is on AIS. The simulated ones went home.', 'live', 5000);
    if (type === 'rebuilt') msg(`📡 ${v.name || 'MMSI ' + v.mmsi} is back on AIS. Rebuilt suspiciously fast.`, 'live');
  };
  player = new Player(scene);
  respawnPlayer();
  if (pendingVessels) boats.applyLive(pendingVessels);

  $('loading').classList.add('hidden');
  $('start').classList.remove('hidden');
  state.mode = 'menu';
  if (world.source === 'fallback') msg('⚠ Could not download the real coastline, so this is a rough sketch of the bay. Restart the server when you are online.', 'warn', 9000);
  window.__dosada = { world, boats, player, state, scene, camera, fx }; // handy for poking in the console
})();

connectAis(
  (vessels) => {
    if (boats) boats.applyLive(vessels);
    else pendingVessels = vessels;
  },
  (s) => {
    feedStatus = s;
    renderFeed();
  }
);

// If the server can't reach Overpass (proxy, IPv6, firewall), try from the browser and hand the result to the server to cache.
async function coastlineFromBrowser() {
  $('loadtxt').textContent = 'Server could not reach OpenStreetMap, so I am trying from the browser…';
  const q = '[out:json][timeout:90];way["natural"="coastline"](42.28,18.38,42.62,18.9);out geom;';
  for (const url of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try {
      const r = await fetch(url + '?data=' + encodeURIComponent(q));
      if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
      const j = await r.json();
      const ways = j.elements.filter((e) => e.type === 'way' && e.geometry).map((e) => e.geometry.map((g) => [+g.lon.toFixed(5), +g.lat.toFixed(5)]));
      if (!ways.length) throw new Error('empty');
      const coast = { source: 'OpenStreetMap contributors (ODbL)', fetched: new Date().toISOString(), ways };
      fetch('/api/coastline', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(coast) }).catch(() => {});
      return coast;
    } catch (e) {
      console.warn('browser coastline fetch failed:', e.message);
    }
  }
  return null;
}

function respawnPlayer() {
  const p = toWorld(...PLACES.spawn);
  const w = world.nearestWater(p.x, p.z, 60) || world.randomWaterPoint(80);
  player.reset(w.x, w.z, -0.6);
  // face the ferry crossing if we can see it
  if (boats.ferryRoute) player.h = bearing(w.x, w.z, boats.ferryRoute.a.x, boats.ferryRoute.a.z);
  camPos.set(w.x, 8, w.z + 20);
  look.yaw = 0;
  look.pitch = 0.15;
}

function start() {
  audio.initAudio();
  $('start').classList.add('hidden');
  $('over').classList.add('hidden');
  $('cross').style.display = 'block';
  state.mode = 'play';
  lockMouse();
  $('mousehint').classList.toggle('hidden', mouseLocked());
  msg('Disrupt the traffic. The bazooka only reaches ~150 m, so get close.', 'big', 5000);
}
function restart() {
  for (const b of boats.list) if (b.kind === 'police') boats.remove(b);
  Object.assign(state, { score: 0, combo: 0, comboT: 0, heat: 0, heatT: 0, kills: 0 });
  respawnPlayer();
  start();
}
$('gobtn').onclick = start;
$('againbtn').onclick = restart;

// ------------------------------------------------------------------ input
const KEYMAP = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right', ShiftLeft: 'boost', ShiftRight: 'boost', Space: 'fire' };
addEventListener('keydown', (e) => {
  if (KEYMAP[e.code]) {
    input[KEYMAP[e.code]] = true;
    e.preventDefault();
  }
  if (e.code === 'Enter' && state.mode === 'menu') start();
  if (e.code === 'KeyR' && state.mode === 'over') restart();
  if (e.code === 'KeyM') msg(audio.toggleMute() ? '🔇 Muted' : '🔊 Sound on');
});
addEventListener('keyup', (e) => {
  if (KEYMAP[e.code]) input[KEYMAP[e.code]] = false;
});
// Mouse look: the pointer is captured while playing (Esc releases it). Right-drag works without capture.
const look = { yaw: 0, pitch: 0.15, idle: 0, drag: false };
const canvas = renderer.domElement;
const mouseLocked = () => document.pointerLockElement === canvas;
function lockMouse() {
  try {
    canvas.requestPointerLock()?.catch?.(() => {});
  } catch {}
}
document.addEventListener('pointerlockchange', () => $('mousehint').classList.toggle('hidden', mouseLocked() || state.mode !== 'play'));
addEventListener('mousedown', (e) => {
  if (state.mode !== 'play') return;
  if (e.button === 2) look.drag = true;
  if (e.button === 0) {
    if (!mouseLocked() && e.target === canvas) lockMouse(); // first click only captures the mouse
    else input.fire = true;
  }
});
addEventListener('mouseup', (e) => {
  if (e.button === 0) input.fire = false;
  if (e.button === 2) look.drag = false;
});
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('mousemove', (e) => {
  if (state.mode !== 'play' || !(mouseLocked() || look.drag)) return;
  look.yaw = angleDiff(look.yaw + e.movementX * 0.0026, 0);
  look.pitch = clamp(look.pitch + e.movementY * 0.002, -0.22, 0.95);
  look.idle = 0;
});
addEventListener('keydown', (e) => {
  if (e.code === 'KeyC') look.yaw = 0; // snap the camera back behind you
});
function updateLook(dt) {
  look.idle += dt;
  // while you're riding and not touching the mouse, the camera drifts back behind the board
  if (look.idle > 1.4 && Math.abs(player.speed) > 6) {
    const k = 1 - Math.exp(-dt * (1.5 + Math.abs(player.speed) / 40));
    look.yaw -= look.yaw * k;
    look.pitch += (0.15 - look.pitch) * k;
  }
  player.aimYaw = look.yaw;
}
const aimDir = () => ({ x: Math.sin(player.h + look.yaw), z: -Math.cos(player.h + look.yaw) });
addEventListener('blur', () => Object.keys(input).forEach((k) => (input[k] = false)));

// ------------------------------------------------------------------ weapons
const tmpV = new THREE.Vector3();
function fire() {
  if (player.cool > 0 || player.reload > 0 || !player.alive) return;
  if (player.ammo <= 0) return;
  player.ammo--;
  player.cool = 0.35;
  if (player.ammo === 0) player.reload = 1.8;
  const m = player.muzzle(tmpV.set(0, 0, 0)).clone();
  const f = aimDir();
  const pf = player.forward();
  // inherit only the part of the board's speed that goes the way you're shooting
  const speed = 125 + Math.max(0, player.speed * (f.x * pf.x + f.z * pf.z));
  const target = acquireTarget();
  const mesh = makeRocket();
  mesh.position.copy(m);
  scene.add(mesh);
  rockets.push({ mesh, pos: m, vel: new THREE.Vector3(f.x * speed, 2.5, f.z * speed), life: 1.05, target });
  fx.shake = Math.min(1.5, fx.shake + 0.25);
  for (let i = 0; i < 10; i++) fx.smoke.spawn(m.x, m.y, m.z, -f.x * rand(4, 12) + rand(-2, 2), rand(0, 2), -f.z * rand(4, 12) + rand(-2, 2), 0.8, 0.8, 0.8, rand(0.8, 1.6), rand(0.6, 1.2), { grow: 3, drag: 2, alpha: 0.6 });
  audio.launch();
}
function acquireTarget() {
  const f = aimDir();
  let best = null,
    bs = Infinity;
  for (const b of boats.boats.values()) {
    if (!b.alive) continue;
    const dx = b.x - player.x,
      dz = b.z - player.z;
    const d = Math.hypot(dx, dz) - b.len * 0.3;
    if (d > 230) continue;
    const ang = Math.acos(clamp((dx * f.x + dz * f.z) / (Math.hypot(dx, dz) || 1), -1, 1));
    if (ang > 0.38) continue;
    const s = d * (1 + ang * 3);
    if (s < bs) {
      bs = s;
      best = b;
    }
  }
  return best;
}
function updateRockets(dt) {
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i];
    r.life -= dt;
    if (r.target && r.target.alive) {
      // light homing
      const want = tmpV.set(r.target.x - r.pos.x, Math.min(r.target.top * 0.45, 6) - r.pos.y, r.target.z - r.pos.z).normalize();
      const sp = r.vel.length();
      r.vel.normalize().lerp(want, Math.min(1, dt * 4)).normalize().multiplyScalar(sp);
    } else r.vel.y -= 6 * dt;
    r.pos.addScaledVector(r.vel, dt);
    r.mesh.position.copy(r.pos);
    r.mesh.lookAt(tmpV.copy(r.pos).sub(r.vel));
    fx.fire.spawn(r.pos.x, r.pos.y, r.pos.z, rand(-1, 1), rand(-1, 1), rand(-1, 1), 1, 0.7, 0.3, rand(0.6, 1.1), 0.18, { grow: 0.5 });
    fx.smoke.spawn(r.pos.x, r.pos.y, r.pos.z, rand(-0.6, 0.6), rand(0, 1), rand(-0.6, 0.6), 0.85, 0.85, 0.85, rand(0.6, 1), rand(1, 1.8), { grow: 3.5, drag: 1, alpha: 0.55 });
    let done = false;
    const hit = boats.hitTest(r.pos.x, r.pos.y, r.pos.z, 1.8);
    const camD = camera.position.distanceTo(r.pos);
    if (hit) {
      if (boats.hurt(hit.b, hit.direct)) onKill(hit.b, camD);
      else {
        fx.explosion(r.pos.x, Math.max(0.4, r.pos.y), r.pos.z, 0.4, camD);
        audio.boom(0.35, camD);
      }
      done = true;
    } else if (r.pos.y < world.heightAt(r.pos.x, r.pos.z) && !world.isWater(r.pos.x, r.pos.z)) {
      fx.explosion(r.pos.x, r.pos.y, r.pos.z, 0.5, camD);
      audio.boom(0.5, camD);
      done = true;
    } else if (r.pos.y < 0 || r.life <= 0) {
      // out of range: fizzles into the sea
      fx.splash(r.pos.x, r.pos.z, 0.8);
      fx.explosion(r.pos.x, 0.5, r.pos.z, 0.35, camD);
      audio.splash();
      if (r.life <= 0 && !r.warned) msg('Out of range. Get closer!', 'warn', 1800);
      done = true;
    }
    if (done) {
      scene.remove(r.mesh);
      rockets.splice(i, 1);
    }
  }
}

function onKill(b, camD) {
  const base = boats.kill(b, camD);
  audio.boom(Math.min(1.5, b.len / 20 + 0.5), camD);
  state.combo = state.comboT > 0 ? state.combo + 1 : 1;
  state.comboT = 9;
  const mult = Math.min(4, 1 + (state.combo - 1) * 0.5);
  const liveBonus = b.live ? 2 : 1;
  const pts = Math.round(base * mult * liveBonus);
  state.score += pts;
  state.kills++;
  state.heat = Math.min(5, state.heat + (b.kind === 'police' ? 1.5 : 0.75));
  state.heatT = 0;
  const tag = b.live ? ' <span style="color:#4ade80">[REAL VESSEL ×2]</span>' : '';
  msg(`💥 ${b.name} (${b.typeLabel}) +${pts.toLocaleString()}${tag}`, 'big', 3500);
  msg(FLAVOUR[b.kind], '', 4000);
}

// ------------------------------------------------------------------ HUD
const msgBox = $('msgs');
function msg(html, cls = '', ms = 3500) {
  const d = document.createElement('div');
  d.innerHTML = html;
  if (cls) d.className = cls;
  msgBox.appendChild(d);
  while (msgBox.children.length > 5) msgBox.firstChild.remove();
  setTimeout(() => (d.style.opacity = '0'), ms);
  setTimeout(() => d.remove(), ms + 700);
}
function renderFeed() {
  const live = feedStatus.state === 'live';
  $('feed').classList.toggle('live', live && feedStatus.vessels > 0);
  $('feedtxt').textContent = feedStatus.msg;
  if (feedStatus.source && feedStatus.source !== 'none') $('attrib').textContent = `Coastline © OpenStreetMap contributors · Vessel data: ${feedStatus.attribution || feedStatus.source} (not for navigation)`;
  const sf = $('startfeed');
  if (sf)
    sf.innerHTML =
      feedStatus.state === 'nokey'
        ? 'Live AIS is off, so all boats are simulated.'
        : feedStatus.msg + (live ? '<br>Real vessels are labelled <span style="color:#4ade80">LIVE AIS</span> and score double.' : '');
}

const ammoEl = $('ammo');
let hudT = 0;
function updateHud(dt, stats) {
  $('hp').firstChild.style.width = player.health + '%';
  $('bo').firstChild.style.width = player.boost * 100 + '%';
  $('kmh').textContent = Math.round(Math.abs(player.speed) * 3.6);
  $('speedo').classList.toggle('fast', player.speed > 60);
  $('hurt').style.opacity = player.hurtT < 0.4 ? String(0.9 - player.hurtT * 2) : player.health < 30 ? '0.35' : '0';
  hudT -= dt;
  if (hudT > 0) return;
  hudT = 0.1;
  $('score').textContent = state.score.toLocaleString();
  const mult = Math.min(4, 1 + (state.combo - 1) * 0.5);
  $('combo').textContent = state.comboT > 0 && state.combo > 1 ? `COMBO ×${mult.toFixed(1)}` : '';
  const pct = stats.total ? Math.round((stats.sunk / stats.total) * 100) : 0;
  $('disrupt').textContent = `Traffic disrupted: ${pct}%  ·  ${state.kills} sunk`;
  $('disruptbar').firstChild.style.width = pct + '%';
  const stars = Math.ceil(state.heat - 0.01);
  $('heat').innerHTML = '<b>' + '★'.repeat(stars) + '</b>' + '★'.repeat(5 - stars);
  let s = '';
  for (let i = 0; i < MAG; i++) s += `<i class="${i < player.ammo && player.reload <= 0 ? '' : 'e'}"></i>`;
  if (player.reload > 0) s += '<span>RELOADING</span>';
  ammoEl.innerHTML = s;
  // nearest target (prefer real vessels)
  let best = null,
    bd = Infinity;
  for (const b of boats.boats.values()) {
    if (!b.alive || b.kind === 'police') continue;
    const d = Math.hypot(b.x - player.x, b.z - player.z) * (b.live ? 0.5 : 1);
    if (d < bd) {
      bd = d;
      best = b;
    }
  }
  if (best) {
    const d = Math.hypot(best.x - player.x, best.z - player.z);
    const rel = angleDiff(bearing(player.x, player.z, best.x, best.z), player.h);
    $('arrow').style.transform = `rotate(${rel}rad)`;
    $('arrow').style.color = best.live ? '#4ade80' : '#fbbf24';
    $('tname').textContent = `${best.name} · ${d > 1000 ? (d / 1000).toFixed(1) + ' km' : Math.round(d) + ' m'}${best.live ? ' · LIVE' : ''}`;
  }
  renderFeed();
}

const mm = $('minimap').getContext('2d');
function drawMinimap() {
  const S = 230,
    R = 2200,
    k = S / (2 * R);
  mm.save();
  mm.clearRect(0, 0, S, S);
  mm.beginPath();
  mm.arc(S / 2, S / 2, S / 2, 0, Math.PI * 2);
  mm.clip();
  mm.fillStyle = '#4a5a3a';
  mm.fillRect(0, 0, S, S);
  const cx = (player.x - world.xmin) / world.CELL,
    cz = (player.z - world.zmin) / world.CELL,
    rc = R / world.CELL;
  mm.imageSmoothingEnabled = true;
  mm.drawImage(world.mapCanvas, cx - rc, cz - rc, rc * 2, rc * 2, 0, 0, S, S);
  for (const b of boats.boats.values()) {
    const x = S / 2 + (b.x - player.x) * k,
      y = S / 2 + (b.z - player.z) * k;
    if (x < -5 || y < -5 || x > S + 5 || y > S + 5) continue;
    mm.fillStyle = !b.alive ? '#555' : b.kind === 'police' ? '#60a5fa' : b.live ? '#4ade80' : '#fbbf24';
    const r = Math.max(2.5, Math.min(7, b.len * k * 0.6 + 2));
    mm.beginPath();
    mm.arc(x, y, r, 0, Math.PI * 2);
    mm.fill();
  }
  // range ring
  mm.strokeStyle = 'rgba(255,255,255,.35)';
  mm.beginPath();
  mm.arc(S / 2, S / 2, 150 * k, 0, Math.PI * 2);
  mm.stroke();
  mm.translate(S / 2, S / 2);
  mm.rotate(player.h);
  mm.fillStyle = '#fff';
  mm.beginPath();
  mm.moveTo(0, -9);
  mm.lineTo(6, 7);
  mm.lineTo(0, 3);
  mm.lineTo(-6, 7);
  mm.closePath();
  mm.fill();
  mm.restore();
  mm.fillStyle = 'rgba(255,255,255,.8)';
  mm.font = 'bold 12px system-ui';
  mm.fillText('N', S / 2 - 4, 14);
}

// ------------------------------------------------------------------ camera
const camPos = new THREE.Vector3(0, 10, 20),
  camLook = new THREE.Vector3(),
  desired = new THREE.Vector3(),
  lookPt = new THREE.Vector3();
function updateCamera(dt, t) {
  const f = aimDir(); // camera orbits with the mouse look
  if (state.mode === 'menu') {
    // slow orbit for the title screen
    const a = t * 0.08;
    desired.set(player.x + Math.sin(a) * 60, 22, player.z + Math.cos(a) * 60);
    camPos.lerp(desired, 1 - Math.exp(-dt * 2));
    camera.position.copy(camPos);
    camera.lookAt(player.x, 2, player.z);
    return;
  }
  const sp = Math.max(0, player.speed);
  const back = 13 + sp * 0.07;
  const p = look.pitch + 0.12;
  const flat = back * Math.cos(p);
  desired.set(player.x - f.x * flat, Math.max(1.4, 2.5 + back * Math.sin(p)), player.z - f.z * flat);
  desired.y = Math.max(desired.y, world.heightAt(desired.x, desired.z) + 3);
  camPos.lerp(desired, 1 - Math.exp(-dt * (look.idle < 0.3 ? 14 : 7)));
  lookPt.set(player.x + f.x * 16, 2.2, player.z + f.z * 16);
  camLook.lerp(lookPt, 1 - Math.exp(-dt * (look.idle < 0.3 ? 20 : 10)));
  camera.position.copy(camPos);
  const sh = fx.shake * fx.shake;
  camera.position.x += rand(-1, 1) * sh * 0.9;
  camera.position.y += rand(-1, 1) * sh * 0.9;
  camera.lookAt(camLook);
  const fov = Math.min(88, 62 + Math.max(0, player.speed - 30) * 0.32);
  if (player.boosting && sp > 60) fx.shake = Math.max(fx.shake, 0.12 + (sp - 60) * 0.003); // wind buffeting
  if (Math.abs(camera.fov - fov) > 0.05) {
    camera.fov += (fov - camera.fov) * Math.min(1, dt * 4);
    camera.updateProjectionMatrix();
  }
}

// ------------------------------------------------------------------ speed effects
let wasSonic = false;
function speedFx(dt, playing) {
  const sp = player.speed;
  if (!playing) return;
  // streaks of spray whipping past the camera
  if (sp > 45) {
    const f = player.forward();
    const n = Math.min(6, Math.floor((sp - 45) / 12) + 1);
    for (let i = 0; i < n; i++) {
      const side = rand(-14, 14);
      const ahead = rand(25, 70);
      fx.smoke.spawn(player.x + f.x * ahead - f.z * side, rand(0.5, 7), player.z + f.z * ahead + f.x * side, 0, 0, 0, 1, 1, 1, rand(0.15, 0.35), rand(0.4, 0.8), { alpha: 0.55 });
    }
    // rooster tail
    const tail = sp / MAX_BOOST;
    for (let i = 0; i < 3; i++) fx.smoke.spawn(player.x - f.x * 1.6, 0.6, player.z - f.z * 1.6, -f.x * rand(5, 15) + rand(-2, 2), rand(4, 10) * tail, -f.z * rand(5, 15) + rand(-2, 2), 0.95, 0.98, 1, rand(0.6, 1.4), rand(0.6, 1.1), { grav: -16, grow: 2.5, alpha: 0.7 });
  }
  // sonic boom when you crack ~350 km/h
  const sonic = sp > MAX_BOOST * 0.88;
  if (sonic && !wasSonic) {
    fx.ring(player.x, player.z, 35, 0.6);
    fx.splash(player.x, player.z, 1.2);
    fx.shake += 0.5;
    audio.boom(0.45, 60);
    msg('💨 SONIC BOOM', 'big', 1200);
  }
  wasSonic = sp > MAX_BOOST * 0.8 && (wasSonic || sonic);
}

// ------------------------------------------------------------------ loop
const clock = new THREE.Timer();
let frame = 0;
renderer.setAnimationLoop(() => {
  clock.update();
  const dt = Math.min(0.05, clock.getDelta());
  const t = clock.getElapsed();
  water.material.uniforms.time.value += dt * 0.6;
  if (!world) {
    camera.position.set(0, 40, 200);
    camera.lookAt(0, 0, 0);
    renderer.render(scene, camera);
    return;
  }
  const playing = state.mode === 'play';
  const pin = playing ? input : { up: false, down: false, left: false, right: false, boost: false };
  const bonk = player.update(dt, pin, world, t);
  if (bonk > 18) {
    player.damage(Math.min(30, bonk * 0.4));
    msg('🪨 That was the shore.', 'warn', 1500);
    fx.shake += 0.5;
  }
  if (playing) updateLook(dt);
  if (playing && input.fire) fire();
  speedFx(dt, playing);

  // heat & police
  state.comboT -= dt;
  state.heatT += dt;
  if (state.heatT > 22 && state.heat > 0) {
    state.heat = Math.max(0, state.heat - 1);
    state.heatT = 12;
    if (state.heat < 1) msg('The harbour police lost interest.', 'warn');
  }
  const policeWanted = playing && player.alive ? (state.heat >= 1.5 ? Math.min(4, Math.floor(state.heat)) : 0) : 0;
  const stats = boats.update(dt, player, camera, policeWanted);
  if (stats.police > (state.lastPolice || 0) && playing) msg('🚨 Harbour police incoming!', 'warn', 2500);
  state.lastPolice = stats.police;

  // collisions with boats
  let sirenLevel = 0;
  for (const b of boats.boats.values()) {
    if (!b.alive) continue;
    const dx = player.x - b.x,
      dz = player.z - b.z;
    const d = Math.hypot(dx, dz);
    if (b.kind === 'police') sirenLevel = Math.max(sirenLevel, clamp(1 - d / 900, 0, 1));
    if (d > b.len) continue;
    const fx_ = Math.sin(b.h),
      fz_ = -Math.cos(b.h);
    const lf = dx * fx_ + dz * fz_,
      lr = dx * -fz_ + dz * fx_;
    if (Math.abs(lf) < b.len / 2 + 1 && Math.abs(lr) < b.beam / 2 + 1) {
      const push = b.beam / 2 + 1.2 - Math.abs(lr);
      const s = Math.sign(lr) || 1;
      const nx = player.x + -fz_ * s * push,
        nz = player.z + fx_ * s * push;
      if (world.isWater(nx, nz)) {
        player.x = nx;
        player.z = nz;
      }
      const impact = Math.abs(player.speed) + b.speed;
      if (b.kind === 'police' && player.hurtT > 1 && playing) {
        player.damage(20);
        player.knock(-fz_ * s, fx_ * s, 22);
        msg('🚔 Rammed by the harbour police!', 'warn', 1800);
        fx.shake += 0.6;
        audio.splash();
      } else if (impact > 20 && player.hurtT > 1 && playing) {
        player.damage(8);
        player.knock(-fz_ * s, fx_ * s, 10);
      }
      player.speed *= 0.5;
    }
  }
  audio.setSiren(playing ? sirenLevel : 0);
  audio.setEngine(playing ? player.speed : 0);

  // player wake & jet spray
  if (Math.abs(player.speed) > 3) {
    const f = player.forward();
    const n = Math.abs(player.speed) > 35 ? 3 : 1;
    for (let i = 0; i < n; i++) {
      fx.foam(player.x - f.x * 1.3 + rand(-0.3, 0.3), player.z - f.z * 1.3 + rand(-0.3, 0.3), rand(0.6, 1.1), 0.45, -f.z * rand(-2, 2), f.x * rand(-2, 2));
    }
    if (input.boost && player.boost > 0.02 && playing) fx.smoke.spawn(player.x - f.x * 1.4, 0.4, player.z - f.z * 1.4, -f.x * 8 + rand(-1, 1), rand(2, 5), -f.z * 8 + rand(-1, 1), 0.95, 0.98, 1, 0.8, 0.6, { grav: -10, grow: 2, alpha: 0.8 });
  }

  updateRockets(dt);
  fx.update(dt);
  updateCamera(dt, t);
  if (playing) {
    updateHud(dt, stats);
    if (frame % 3 === 0) drawMinimap();
  }
  if (playing && !player.alive) {
    state.mode = 'over';
    $('cross').style.display = 'none';
    document.exitPointerLock?.();
    $('mousehint').classList.add('hidden');
    if (state.score > state.best) {
      state.best = state.score;
      localStorage.setItem('dosada-best', String(state.best));
    }
    setTimeout(() => {
      $('overtxt').innerHTML = `Score <b>${state.score.toLocaleString()}</b> · ${state.kills} boats sunk<br>Best: ${state.best.toLocaleString()}`;
      $('over').classList.remove('hidden');
    }, 1200);
  }
  frame++;
  renderer.render(scene, camera);
});

// ------------------------------------------------------------------ helpers
function makeWaterNormals(size = 256) {
  const data = new Uint8Array(size * size * 4);
  const waves = [];
  for (let i = 0; i < 24; i++) {
    const kx = Math.round(rand(-9, 9)),
      ky = Math.round(rand(-9, 9));
    if (!kx && !ky) continue;
    waves.push([kx, ky, Math.random() * 6.28, 1 / Math.hypot(kx, ky)]);
  }
  const hgt = (x, y) => {
    let s = 0;
    for (const [kx, ky, p, a] of waves) s += Math.sin(((kx * x + ky * y) / size) * 6.2832 + p) * a;
    return s;
  };
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const dx = hgt(x + 1, y) - hgt(x - 1, y),
        dy = hgt(x, y + 1) - hgt(x, y - 1);
      const v = new THREE.Vector3(-dx * 2.5, -dy * 2.5, 1).normalize();
      const o = (y * size + x) * 4;
      data[o] = (v.x * 0.5 + 0.5) * 255;
      data[o + 1] = (v.y * 0.5 + 0.5) * 255;
      data[o + 2] = (v.z * 0.5 + 0.5) * 255;
      data[o + 3] = 255;
    }
  const tex = new THREE.DataTexture(data, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}
