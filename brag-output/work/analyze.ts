// Runs Pulsekey's own tempo and key estimators on the decoded songs, then finds a beat phase
// and a per-bar energy profile so the edit can cut on downbeats.
// Usage: node ../../node_modules/tsx/dist/cli.mjs analyze.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { estimateTempo } from '../../src/dsp/tempo/estimator';
import { estimateKey } from '../../src/dsp/key/estimator';
import { formatKey } from '../../src/shared/key-notation';

const SR = 22050;
const SONGS = [
  { id: 1, title: 'I Gotta Feeling', artist: 'The Black Eyed Peas' },
  { id: 2, title: 'Fireball', artist: 'Pitbull' },
  { id: 3, title: 'Timber', artist: 'Pitbull, Kesha' },
  { id: 4, title: 'Temperature', artist: 'Sean Paul' },
];

function load(id: number): Float32Array {
  const raw = readFileSync(`songs/s${id}.f32`);
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  return new Float32Array(copy.buffer);
}

/** Half-wave rectified energy-difference onset envelope at 100 Hz. */
function onsetEnvelope(x: Float32Array): Float32Array {
  const hop = Math.round(SR / 100);
  const n = Math.floor(x.length / hop);
  const env = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let j = 0; j < hop; j++) { const v = x[i * hop + j]; e += v * v; }
    const le = Math.log1p(e * 100);
    env[i] = Math.max(0, le - prev);
    prev = le;
  }
  return env;
}

/** Best beat phase (seconds) for a fixed period within [t0, t1]. */
function beatPhase(env: Float32Array, period: number, t0: number, t1: number): number {
  let best = 0, bestScore = -1;
  for (let ph = 0; ph < period; ph += 0.005) {
    let s = 0;
    for (let t = t0 + ph; t < t1; t += period) {
      const i = Math.round(t * 100);
      if (i < env.length) s += env[i] + 0.5 * (env[i - 1] ?? 0) + 0.5 * (env[i + 1] ?? 0);
    }
    if (s > bestScore) { bestScore = s; best = ph; }
  }
  return best;
}

const results = [];
for (const song of SONGS) {
  const x = load(song.id);
  const dur = x.length / SR;
  const tempo = estimateTempo(x, SR, { lowPowerMode: false });
  const key = estimateKey(x, SR, {});
  // also the 90 s ring-buffer view the extension would see mid-song
  const mid = x.subarray(Math.floor(SR * 30), Math.floor(SR * 120));
  const tempoMid = estimateTempo(mid, SR, { lowPowerMode: false });
  const keyMid = estimateKey(mid, SR, {});
  const env = onsetEnvelope(x);
  const period = 60 / tempo.bpm;
  const phase = beatPhase(env, period, 20, dur - 20);
  // RMS per 4-beat bar, to find the loud sections
  const bars = [];
  for (let t = phase; t + period * 4 < dur; t += period * 4) {
    let e = 0, c = 0;
    for (let i = Math.floor(t * SR); i < Math.floor((t + period * 4) * SR); i += 8) { e += x[i] * x[i]; c++; }
    bars.push({ t: +t.toFixed(3), db: +(10 * Math.log10(e / c + 1e-12)).toFixed(1) });
  }
  results.push({
    ...song, dur: +dur.toFixed(2),
    bpm: +tempo.bpm.toFixed(2), tempoConf: +tempo.confidence.toFixed(2), stability: tempo.stability,
    bpmMid: +tempoMid.bpm.toFixed(2),
    key: formatKey(key.pitchClass, key.mode), camelot: key.camelot, keyConf: +key.confidence.toFixed(2),
    runnerUp: key.runnerUp ? formatKey(key.runnerUp.pitchClass, key.runnerUp.mode) : null,
    keyMid: formatKey(keyMid.pitchClass, keyMid.mode), camelotMid: keyMid.camelot,
    phase: +phase.toFixed(3), bars,
  });
  console.log(`${song.title}: ${tempo.bpm.toFixed(2)} BPM (${tempo.stability}, conf ${tempo.confidence.toFixed(2)}; mid ${tempoMid.bpm.toFixed(2)}) | ${formatKey(key.pitchClass, key.mode)} ${key.camelot} conf ${key.confidence.toFixed(2)} (mid ${formatKey(keyMid.pitchClass, keyMid.mode)} ${keyMid.camelot}) | phase ${phase.toFixed(3)}s`);
}
writeFileSync('songs/analysis.json', JSON.stringify(results, null, 1));
