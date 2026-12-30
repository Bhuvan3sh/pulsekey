// Builds the v2 soundtrack: song excerpts cut on downbeats per timeline.js, soft UI clicks,
// fade at the end. Reads the 48 kHz float WAVs decoded into songs/.
// Usage: node mixaudio.mjs <out.wav>
import { readFileSync, writeFileSync } from 'node:fs';
import './timeline.js';

const { SEGS, DURATION, CLICKS } = globalThis.TIMELINE;
const SR = 48000;
const N = Math.round(DURATION * SR);
const L = new Float32Array(N), R = new Float32Array(N);

/** Minimal WAV reader for 32-bit float stereo (skips LIST and other chunks). */
function readWav(path) {
  const b = readFileSync(path);
  let p = 12, fmt = null, data = null;
  while (p + 8 <= b.length) {
    const id = b.toString('ascii', p, p + 4), size = b.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(p + 8), ch: b.readUInt16LE(p + 10), sr: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === 'data') { data = b.subarray(p + 8, p + 8 + size); break; }
    p += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`bad wav ${path}`);
  if (fmt.bits !== 32 || fmt.ch !== 2 || fmt.sr !== SR) throw new Error(`unexpected wav format ${JSON.stringify(fmt)}`);
  const copy = new Uint8Array(data.byteLength); copy.set(data);
  return new Float32Array(copy.buffer);
}

const cache = {};
const song = (id) => (cache[id] ??= readWav(`songs/s${id}.wav`));

const FADE_IN = Math.round(0.004 * SR);   // keeps the downbeat transient
const TAIL = Math.round(0.014 * SR);      // outgoing song rings 14 ms past the cut
for (const seg of SEGS) {
  const src = song(seg.song);
  const s0 = Math.round(seg.start * SR), s1 = Math.round(seg.end * SR);
  const srcStart = Math.round(seg.src * SR);
  const continuesNext = SEGS.find((x) => x.start === seg.end && x.song === seg.song);
  const isLast = seg === SEGS[SEGS.length - 1];
  const len = s1 - s0 + (continuesNext || isLast ? 0 : TAIL);
  const prevSame = SEGS.find((x) => x.end === seg.start && x.song === seg.song);
  for (let i = 0; i < len && s0 + i < N; i++) {
    let g = 1;
    if (!prevSame && i < FADE_IN) g *= i / FADE_IN;
    if (!continuesNext && !isLast && i > s1 - s0) g *= 1 - (i - (s1 - s0)) / TAIL;
    const j = (srcStart + i) * 2;
    L[s0 + i] += src[j] * g;
    R[s0 + i] += src[j + 1] * g;
  }
}

// soft mouse clicks, well under the music
let seed = 99;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
for (const t of CLICKS) {
  const s = Math.round(t * SR);
  let lp = 0;
  for (let i = 0; i < Math.round(0.03 * SR); i++) {
    const tt = i / SR;
    const n = rnd(); const hp = n - lp; lp = lp * 0.6 + n * 0.4;
    const v = (hp * Math.exp(-tt * 700) * 0.6 + Math.sin(2 * Math.PI * 2400 * tt) * Math.exp(-tt * 300) * 0.25) * 0.09;
    if (s + i < N) { L[s + i] += v; R[s + i] += v; }
  }
}

// fade the last 0.7 s
const fade = Math.round(0.7 * SR);
for (let i = 0; i < fade; i++) { const g = Math.pow(1 - i / fade, 1.6); L[N - fade + i] *= g; R[N - fade + i] *= g; }

const out = Buffer.alloc(44 + N * 8);
out.write('RIFF', 0); out.writeUInt32LE(36 + N * 8, 4); out.write('WAVE', 8);
out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(3, 20); out.writeUInt16LE(2, 22);
out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 8, 28); out.writeUInt16LE(8, 32); out.writeUInt16LE(32, 34);
out.write('data', 36); out.writeUInt32LE(N * 8, 40);
for (let i = 0; i < N; i++) { out.writeFloatLE(L[i], 44 + i * 8); out.writeFloatLE(R[i], 48 + i * 8); }
const path = process.argv[2] ?? 'songs-mix.wav';
writeFileSync(path, out);
console.log(`wrote ${path}: ${DURATION.toFixed(3)} s, segments ${SEGS.map((s) => `${s.id}@${s.start.toFixed(3)}`).join(' ')}`);
