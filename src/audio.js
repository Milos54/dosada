// Tiny synthesized sound effects (no audio files)
let ctx = null,
  master = null,
  noise = null,
  muted = false;
let engine = null,
  siren = null;

export function initAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0.7;
    master.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // engine hum
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 380;
    const g = ctx.createGain();
    g.gain.value = 0;
    o.connect(lp).connect(g).connect(master);
    o.start();
    engine = { o, g };
    // siren
    const so = ctx.createOscillator();
    so.type = 'square';
    const sg = ctx.createGain();
    sg.gain.value = 0;
    const slp = ctx.createBiquadFilter();
    slp.type = 'lowpass';
    slp.frequency.value = 1800;
    so.connect(slp).connect(sg).connect(master);
    so.start();
    siren = { o: so, g: sg };
  }
  if (ctx.state === 'suspended') ctx.resume();
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.7;
  return muted;
}

function noiseSrc() {
  const s = ctx.createBufferSource();
  s.buffer = noise;
  s.loop = true;
  return s;
}

export function boom(intensity = 1, dist = 0) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const vol = Math.min(1, intensity) * Math.max(0.08, 1 - dist / 900);
  const s = noiseSrc();
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(1600, t);
  f.frequency.exponentialRampToValueAtTime(90, t + 1.6);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
  s.connect(f).connect(g).connect(master);
  s.start(t, Math.random());
  s.stop(t + 2.3);
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(90, t);
  o.frequency.exponentialRampToValueAtTime(28, t + 0.8);
  const og = ctx.createGain();
  og.gain.setValueAtTime(vol * 0.9, t);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
  o.connect(og).connect(master);
  o.start(t);
  o.stop(t + 1);
}

export function launch() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const s = noiseSrc();
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.setValueAtTime(2400, t);
  f.frequency.exponentialRampToValueAtTime(500, t + 0.5);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.5, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  s.connect(f).connect(g).connect(master);
  s.start(t, Math.random());
  s.stop(t + 0.7);
}

export function splash() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const s = noiseSrc();
  const f = ctx.createBiquadFilter();
  f.type = 'highpass';
  f.frequency.value = 900;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.25, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
  s.connect(f).connect(g).connect(master);
  s.start(t, Math.random());
  s.stop(t + 0.6);
}

export function click() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator();
  o.type = 'square';
  o.frequency.value = 900;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.08, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + 0.06);
}

export function setEngine(speed) {
  if (!engine) return;
  engine.o.frequency.setTargetAtTime(38 + Math.abs(speed) * 2.2, ctx.currentTime, 0.1);
  engine.g.gain.setTargetAtTime(0.02 + Math.min(0.07, Math.abs(speed) * 0.0015), ctx.currentTime, 0.1);
}

export function setSiren(level) {
  if (!siren) return;
  const t = ctx.currentTime;
  siren.g.gain.setTargetAtTime(level * 0.06, t, 0.2);
  siren.o.frequency.setValueAtTime(Math.floor(t * 2) % 2 ? 640 : 860, t);
}
