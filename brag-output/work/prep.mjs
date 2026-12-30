// Writes stage/data.js: per-song waveform peaks (for the player page) and per-frame
// signal levels of the montage (for the popup VU meter).
import { readFileSync, writeFileSync } from 'node:fs';
import './timeline.js';

const { DURATION, FPS } = globalThis.TIMELINE;

function f32(path) {
  const raw = readFileSync(path);
  const copy = new Uint8Array(raw.byteLength); copy.set(raw);
  return new Float32Array(copy.buffer);
}

const BARS = 120;
const peaks = {};
for (const id of [1, 2, 3, 4]) {
  const x = f32(`songs/s${id}.f32`);
  const per = Math.floor(x.length / BARS), out = [];
  for (let b = 0; b < BARS; b++) {
    let s = 0;
    for (let i = b * per; i < (b + 1) * per; i += 16) s += x[i] * x[i];
    out.push(Math.sqrt(s / (per / 16)));
  }
  const max = Math.max(...out);
  peaks[id] = out.map((v) => +(v / max).toFixed(3));
}

// montage levels: 32-bit float stereo wav written by mixaudio.mjs (44-byte header)
const wav = readFileSync('songs-mix.wav');
const copy = new Uint8Array(wav.byteLength - 44); copy.set(wav.subarray(44));
const st = new Float32Array(copy.buffer);
const SR = 48000, frames = Math.round(DURATION * FPS), win = Math.round(SR * 0.05);
const levels = [];
for (let f = 0; f < frames; f++) {
  const c = Math.round((f / FPS) * SR);
  let s = 0, n = 0;
  for (let i = Math.max(0, c - win); i < c; i++) { const v = (st[i * 2] + st[i * 2 + 1]) / 2; s += v * v; n++; }
  levels.push(n ? +(10 * Math.log10(s / n + 1e-12) + 3).toFixed(1) : -60);
}
writeFileSync('stage/data.js', `globalThis.DATA = ${JSON.stringify({ peaks, levels })};\n`);
console.log(`peaks for 4 songs, ${levels.length} frame levels, range ${Math.min(...levels)}..${Math.max(...levels)} dB`);
