// Soundtrack for the Pulsekey reel: 128 BPM house in A minor, 20 s, 48 kHz stereo.
// Music and UI sounds share one beat grid counted from frame 0.
// Usage: node synth.mjs <out.wav>
import { writeFileSync } from 'node:fs';

const SR = 48000, DUR = 20, N = SR * DUR;
const BPM = 128, BEAT = 60 / BPM, BAR = BEAT * 4, S16 = BEAT / 4;
const L = new Float32Array(N), R = new Float32Array(N);
const revIn = new Float32Array(N), dlyIn = new Float32Array(N);
const duckEnv = new Float32Array(N);

let seed = 1234567;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const idx = (t) => Math.round(t * SR);

function add(i, l, r = l) { if (i >= 0 && i < N) { L[i] += l; R[i] += r; } }

/* RBJ biquad */
function biquad(type, f, q = 0.707) {
  const st = { x1: 0, x2: 0, y1: 0, y2: 0, b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
  st.set = (freq) => {
    const w = (2 * Math.PI * Math.min(freq, SR * 0.45)) / SR, c = Math.cos(w), a = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
    else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
    else { b0 = a; b1 = 0; b2 = -a; }
    const a0 = 1 + a;
    st.b0 = b0 / a0; st.b1 = b1 / a0; st.b2 = b2 / a0; st.a1 = (-2 * c) / a0; st.a2 = (1 - a) / a0;
  };
  st.run = (x) => {
    const y = st.b0 * x + st.b1 * st.x1 + st.b2 * st.x2 - st.a1 * st.y1 - st.a2 * st.y2;
    st.x2 = st.x1; st.x1 = x; st.y2 = st.y1; st.y1 = y;
    return y;
  };
  st.set(f);
  return st;
}

/* ---------- arrangement ---------- */
const CHORDS = {
  Am: { root: 45, notes: [57, 60, 64, 67] },
  F: { root: 41, notes: [53, 57, 60, 64] },
  C: { root: 48, notes: [55, 60, 64, 67] },
  G: { root: 43, notes: [55, 59, 62, 67] },
};
const PROG = ['Am', 'F', 'C', 'G'];
const chordAt = (t) => CHORDS[PROG[Math.floor(t / BAR + 1e-9) % 4]];
const BREAK_START = BEAT * 32, BREAK_END = BEAT * 36, FINAL = BEAT * 40;
const groove = (t) => (t >= BEAT * 8 && t < BREAK_START) || (t >= BREAK_END && t < FINAL);

/* Kick: tuned to A1, four on the floor except the breakdown; final hit at FINAL. */
function kick(t0, gain = 0.95) {
  const n = idx(0.5), s = idx(t0);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = 55 + 95 * Math.exp(-t * 38);
    ph += (2 * Math.PI * f) / SR;
    const env = Math.exp(-t * 7.5) * Math.min(1, t * 2000);
    const click = Math.exp(-t * 900) * 0.35 * rnd();
    const v = (Math.tanh(Math.sin(ph) * 1.6) * env + click) * gain;
    add(s + i, v);
    if (s + i < N) duckEnv[s + i] = Math.max(duckEnv[s + i], Math.exp(-t * 9));
  }
}

function clap(t0, gain = 0.32) {
  const bp = biquad('bp', 1400, 0.9), hp = biquad('hp', 600);
  const n = idx(0.35), s = idx(t0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const bursts = [0, 0.009, 0.018].reduce((a, o) => a + (t >= o ? Math.exp(-(t - o) * 180) : 0), 0);
    const env = bursts * 0.5 + Math.exp(-t * 16) * 0.6;
    const v = hp.run(bp.run(rnd())) * env * gain;
    add(s + i, v * 0.9, v);
    if (s + i < N) revIn[s + i] += v * 0.5;
  }
}

function hat(t0, open, gain) {
  const hp = biquad('hp', 7500, 0.8);
  const dec = open ? 11 : 60, n = idx(open ? 0.3 : 0.08), s = idx(t0);
  const pan = open ? 0.15 : -0.12;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v = hp.run(rnd()) * Math.exp(-t * dec) * gain;
    add(s + i, v * (1 - pan), v * (1 + pan));
  }
}

/* Bass: offbeat root notes, warm saw-ish additive tone. */
function bass(t0, midi, len, gain = 0.42) {
  const f = mtof(midi), n = idx(len + 0.05), s = idx(t0);
  const lp = biquad('lp', 900, 0.9);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let x = 0;
    for (let h = 1; h <= 6; h++) x += Math.sin(2 * Math.PI * f * h * t) / h;
    const env = Math.min(1, t * 400) * (t < len ? Math.exp(-t * 3) : Math.exp(-len * 3) * Math.exp(-(t - len) * 60));
    const v = Math.tanh(lp.run(x) * 1.3) * env * gain;
    add(s + i, v);
  }
}

/* Chord stab: detuned saws through a lowpass, sent to delay + reverb. */
function stab(t0, notes, cutoff, gain, len = 0.22, decay = 9) {
  const n = idx(len + 0.3), s = idx(t0);
  const lpL = biquad('lp', cutoff, 1.1), lpR = biquad('lp', cutoff, 1.1);
  const voices = [];
  for (const m of notes) for (const d of [-0.07, 0.07]) voices.push(mtof(m) * Math.pow(2, d / 12));
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let xl = 0, xr = 0;
    voices.forEach((f, vi) => {
      let x = 0;
      for (let h = 1; h <= 7; h++) x += Math.sin(2 * Math.PI * f * h * t + vi) / h;
      if (vi % 2) xr += x; else xl += x;
    });
    const env = Math.min(1, t * 600) * Math.exp(-t * decay);
    const vl = lpL.run(xl) * env * gain * 0.12, vr = lpR.run(xr) * env * gain * 0.12;
    add(s + i, vl, vr);
    if (s + i < N) { dlyIn[s + i] += (vl + vr) * 0.5; revIn[s + i] += (vl + vr) * 0.35; }
  }
}

/* Pad: slow, soft Am9 for the breakdown and the tail. */
function pad(t0, t1, notes, gain, release = 1.2) {
  const n = idx(t1 - t0 + release), s = idx(t0);
  const lp = biquad('lp', 1200, 0.7), lp2 = biquad('lp', 1200, 0.7);
  const voices = notes.flatMap((m) => [mtof(m) * 1.0015, mtof(m) * 0.9985]);
  const hold = t1 - t0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let xl = 0, xr = 0;
    voices.forEach((f, vi) => {
      let x = 0;
      for (let h = 1; h <= 5; h++) x += Math.sin(2 * Math.PI * f * h * t + vi * 1.7) / (h * h * 0.6 + 0.4);
      if (vi % 2) xr += x; else xl += x;
    });
    const env = Math.min(1, t / 0.45) * (t < hold ? 1 : Math.exp(-(t - hold) * (4 / release)));
    const vl = lp.run(xl) * env * gain * 0.06, vr = lp2.run(xr) * env * gain * 0.06;
    add(s + i, vl, vr);
    if (s + i < N) revIn[s + i] += (vl + vr) * 0.4;
  }
}

/* Noise swell into the drop, and a soft impact on the drop. */
function swell(t0, t1, gain) {
  const hp = biquad('hp', 400, 0.7), n = idx(t1 - t0), s = idx(t0);
  for (let i = 0; i < n; i++) {
    const p = i / n;
    if (i % 64 === 0) hp.set(400 + 6000 * p * p);
    const v = hp.run(rnd()) * p * p * gain;
    add(s + i, v * (1 - 0.3 * p), v * (1 + 0.3 * p));
    if (s + i < N) revIn[s + i] += v * 0.3;
  }
}
function impact(t0, gain) {
  const lp = biquad('lp', 5000, 0.7), n = idx(1.4), s = idx(t0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if (i % 64 === 0) lp.set(5000 * Math.exp(-t * 2.2) + 300);
    const v = lp.run(rnd()) * Math.exp(-t * 3.2) * gain;
    add(s + i, v, v * 0.95);
    if (s + i < N) revIn[s + i] += v * 0.4;
  }
}

/* UI sounds, pitched to A minor, sitting under the mix. */
function blip(t0, midi, gain, dec = 22) {
  const f = mtof(midi), n = idx(0.4), s = idx(t0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const env = Math.min(1, t * 1500) * Math.exp(-t * dec);
    const v = (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(4 * Math.PI * f * t)) * env * gain;
    add(s + i, v);
    if (s + i < N) { revIn[s + i] += v * 0.6; dlyIn[s + i] += v * 0.4; }
  }
}
function uiClick(t0, gain) {
  const hp = biquad('hp', 2500), n = idx(0.05), s = idx(t0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const v = (hp.run(rnd()) * Math.exp(-t * 500) + Math.sin(2 * Math.PI * 1760 * t) * Math.exp(-t * 120) * 0.5) * gain;
    add(s + i, v);
  }
}

/* ---------- sequence ---------- */
for (let b = 0; b < 32; b++) kick(b * BEAT, b < 8 ? 0.68 : 0.82);
for (let b = 36; b < 40; b++) kick(b * BEAT, 0.82);
kick(FINAL, 1.0);

for (let b = 0; b < 40; b++) {
  const t = b * BEAT;
  if (b % 2 === 1 && groove(t)) clap(t);
  if (t < BREAK_START || (t >= BREAK_END && t < FINAL)) {
    for (let k = 0; k < 4; k++) hat(t + k * S16, false, k === 2 ? 0.07 : 0.035);
  }
  if (groove(t)) hat(t + BEAT / 2, true, 0.08);
  if (groove(t)) {
    const c = chordAt(t);
    bass(t + BEAT / 2, c.root, BEAT * 0.38);
  }
}

// stabs on syncopated 16ths: positions 3, 6, 10, 14 of each bar
for (let bar = 0; bar < 10; bar++) {
  if (bar === 8) continue; // breakdown bar
  for (const p of [3, 6, 10, 14]) {
    const t = bar * BAR + p * S16;
    if (t >= FINAL) continue;
    const intro = bar < 2;
    const cutoff = intro ? 350 + (t / (BAR * 2)) * 1300 : 2600;
    stab(t, chordAt(t).notes, cutoff, intro ? 0.8 : 1.25);
  }
}

// breakdown: pad under "100% local", swell back into the drop
pad(BEAT * 31, BREAK_END, [45, 52, 60, 67, 71], 1.5, 0.8);
swell(BREAK_END - BEAT * 2, BREAK_END, 0.11);
impact(BREAK_END, 0.12);
// final hit: Am stab that rings out, with a pad underneath
stab(FINAL, [57, 60, 64, 67, 72], 2200, 1.1, 1.0, 2.2);
pad(FINAL, FINAL + 0.4, [45, 52, 60, 64, 67], 0.9, 0.9);
bass(FINAL, 45, 0.9, 0.3);

// UI sounds on the grid
uiClick(BEAT * 9, 0.1);                 // toolbar icon click
blip(BEAT * 12, 76, 0.055);             // BPM lands (E5)
blip(BEAT * 13, 81, 0.05);              // key + 8A stamp lands (A5)
blip(BEAT * 17, 72, 0.035, 30);         // overlay pill appears (C5)
blip(BEAT * 22, 76, 0.04);              // overlay relocks on the new track
[69, 72, 74, 76, 79].forEach((m, i) => blip(BEAT * (25 + i), m, 0.032, 34)); // history rows, A minor pentatonic

/* ---------- effects buses ---------- */
// dotted-eighth ping-pong delay
const D = idx(BEAT * 0.75);
const dl = new Float32Array(N), dr = new Float32Array(N);
for (let i = 0; i < N; i++) {
  const inL = dlyIn[i] + (i >= D ? dr[i - D] * 0.38 : 0);
  const inR = i >= D ? dl[i - D] * 0.38 : 0;
  dl[i] = inL; dr[i] = inR;
}
const dlp = biquad('lp', 3000), drp = biquad('lp', 3000);
for (let i = 0; i < N; i++) {
  L[i] += dlp.run(i >= D ? dl[i - D] : 0) * 0.32;
  R[i] += drp.run(dr[i]) * 0.32;
}

// small Schroeder room
function reverb(input, combs, aps) {
  const out = new Float32Array(N);
  for (const [len, fb] of combs) {
    const buf = new Float32Array(len); let p = 0, lpS = 0;
    for (let i = 0; i < N; i++) {
      const y = buf[p];
      lpS = y * 0.6 + lpS * 0.4;
      buf[p] = input[i] + lpS * fb;
      out[i] += y;
      p = (p + 1) % len;
    }
  }
  for (const len of aps) {
    const buf = new Float32Array(len); let p = 0;
    for (let i = 0; i < N; i++) {
      const b = buf[p], x = out[i];
      const y = -x * 0.5 + b;
      buf[p] = x + b * 0.5;
      out[i] = y;
      p = (p + 1) % len;
    }
  }
  return out;
}
const rvL = reverb(revIn, [[1557, 0.82], [1617, 0.82], [1491, 0.82], [1422, 0.82]], [225, 556]);
const rvR = reverb(revIn, [[1587, 0.82], [1647, 0.82], [1521, 0.82], [1452, 0.82]], [241, 579]);
// reverb return is ducked by the kick so the low end stays clean
for (let i = 0; i < N; i++) {
  const duck = 1 - 0.55 * duckEnv[i];
  L[i] += rvL[i] * 0.16 * duck;
  R[i] += rvR[i] * 0.16 * duck;
}

/* ---------- master: gentle glue, soft clip, fade, normalize ---------- */
let peak = 0;
const fadeStart = N - idx(0.25);
for (let i = 0; i < N; i++) {
  const fade = i > fadeStart ? 1 - (i - fadeStart) / (N - fadeStart) : 1;
  L[i] = Math.tanh(L[i] * 1.05) * fade;
  R[i] = Math.tanh(R[i] * 1.05) * fade;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const norm = Math.pow(10, -1 / 20) / peak;

const out = Buffer.alloc(44 + N * 4);
out.write('RIFF', 0); out.writeUInt32LE(36 + N * 4, 4); out.write('WAVE', 8);
out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
out.write('data', 36); out.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), 44 + i * 4);
  out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), 46 + i * 4);
}
const outPath = process.argv[2] ?? 'music.wav';
writeFileSync(outPath, out);
console.log(`wrote ${outPath}, peak before norm ${peak.toFixed(3)}`);
