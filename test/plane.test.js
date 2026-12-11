import test from 'node:test';
import assert from 'node:assert/strict';
import { freshPlayer, stepPlayer, PLANE, planeBasis } from '../src/sim/step.js';

const dt = 0.05;
const flat = { up: false, down: false, left: false, right: false, boost: false, fire: false, net: false, act: false, rudderL: false, rudderR: false, pitchUp: false, pitchDown: false };

function sea() {
  return { isWater: () => true, heightAt: () => -12 };
}
function hill(h) {
  return { isWater: () => false, heightAt: () => h };
}

function jet(over = sea()) {
  const p = freshPlayer(0, 0, 0);
  p.craft = 'plane';
  p.playing = true;
  p.alt = PLANE.spawnAlt;
  p.speed = PLANE.spawnSpeed;
  return { p, over };
}

test('a level jet holds altitude and flies forward', () => {
  const { p, over } = jet();
  for (let i = 0; i < 40; i++) stepPlayer(p, dt, { ...flat, up: true }, over);
  assert.equal(p.alive, true);
  assert.ok(p.alt > 40, `alt ${p.alt}`);
  assert.ok(p.z < -10, `z ${p.z}`);
  assert.ok(p.speed > PLANE.spawnSpeed);
});

test('holding left can roll the canopy through upside down', () => {
  const { p, over } = jet();
  let inverted = 1;
  for (let i = 0; i < 40; i++) {
    stepPlayer(p, dt, { ...flat, left: true, up: true }, over);
    inverted = Math.min(inverted, planeBasis(p).up.y);
  }
  assert.ok(inverted < -0.5, `canopy up ${inverted}`);
  assert.ok(p.alt > 40, `alt ${p.alt}`);
  assert.equal(p.alive, true);
});

test('pitch toward the canopy climbs upright and dives when inverted', () => {
  const level = jet();
  const alt0 = level.p.alt;
  for (let i = 0; i < 8; i++) stepPlayer(level.p, dt, { ...flat, pitchUp: true, up: true }, level.over);
  assert.ok(level.p.alt > alt0 + 2, `level alt ${level.p.alt}`);

  const inv = jet();
  inv.p.qx = 0;
  inv.p.qy = 0;
  inv.p.qz = 1;
  inv.p.qw = 0;
  assert.ok(planeBasis(inv.p).up.y < -0.9, `setup up ${planeBasis(inv.p).up.y}`);
  const alt1 = inv.p.alt;
  for (let i = 0; i < 8; i++) stepPlayer(inv.p, dt, { ...flat, pitchUp: true, up: true }, inv.over);
  assert.ok(inv.p.alt < alt1 - 1, `inverted alt ${inv.p.alt} from ${alt1}`);
});

test('rudder and aileron both yaw the jet', () => {
  const a = jet();
  const b = jet();
  stepPlayer(a.p, dt, { ...flat, left: true }, a.over);
  stepPlayer(b.p, dt, { ...flat, rudderL: true }, b.over);
  assert.ok(a.p.h < 0);
  assert.ok(b.p.h < 0);
  assert.ok(Math.abs(a.p.h) > Math.abs(b.p.h));
});

test('holding climb loops over the top instead of stopping', () => {
  const { p, over } = jet();
  p.alt = 400;
  let climbed = false;
  let overTheTop = false;
  for (let i = 0; i < 50; i++) {
    stepPlayer(p, dt, { ...flat, pitchUp: true, up: true }, over);
    if (planeBasis(p).nose.y > 0.8) climbed = true;
    if (climbed && planeBasis(p).nose.y < -0.5) overTheTop = true;
  }
  assert.equal(climbed, true);
  assert.equal(overTheTop, true);
  assert.equal(p.alive, true);
});

test('holding dive pitches into the sea and crashes', () => {
  const { p, over } = jet();
  p.alt = 8;
  let crashed = false;
  for (let i = 0; i < 40 && p.alive; i++) {
    const r = stepPlayer(p, dt, { ...flat, pitchDown: true }, over);
    if (r === 'crash') crashed = true;
  }
  assert.equal(crashed, true);
  assert.equal(p.alive, false);
  assert.equal(p.health, 0);
});

test('up arrow climbs and holds when released', () => {
  const { p, over } = jet();
  const start = p.alt;
  for (let i = 0; i < 20; i++) stepPlayer(p, dt, { ...flat, pitchUp: true }, over);
  const climbed = p.alt;
  const nose = p.pitch;
  for (let i = 0; i < 10; i++) stepPlayer(p, dt, flat, over);
  assert.ok(climbed > start + 5, `alt ${climbed}`);
  assert.ok(Math.abs(p.pitch - nose) < 0.02);
});

test('flying into a hill crashes, clearing it does not', () => {
  const low = jet(hill(80));
  low.p.alt = 40;
  assert.equal(stepPlayer(low.p, dt, flat, low.over), 'crash');
  assert.equal(low.p.alive, false);

  const high = jet(hill(30));
  high.p.alt = 50;
  assert.equal(stepPlayer(high.p, dt, flat, high.over), 0);
  assert.equal(high.p.alive, true);
});

test('a parked jet in the lobby is not stepped into the ground', () => {
  const { p, over } = jet();
  p.playing = false;
  p.alt = 0;
  assert.equal(stepPlayer(p, dt, { ...flat, pitchDown: true }, over), 0);
  assert.equal(p.alive, true);
});

test('the paddle still bonks the shore instead of crashing', () => {
  const p = freshPlayer(0, 0, 0);
  p.playing = true;
  p.speed = 20;
  const world = { isWater: () => false, heightAt: () => 40 };
  const bonk = stepPlayer(p, dt, { ...flat, up: true }, world);
  assert.equal(typeof bonk, 'number');
  assert.equal(p.alive, true);
});
