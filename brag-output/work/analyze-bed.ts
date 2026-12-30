// Reads the tutorial bed with Pulsekey's own estimators (for the popup reading in step 07).
import { readFileSync } from 'node:fs';
import { estimateTempo } from '../../src/dsp/tempo/estimator';
import { estimateKey } from '../../src/dsp/key/estimator';
import { formatKey } from '../../src/shared/key-notation';
const raw = readFileSync('songs/s5.f32');
const copy = new Uint8Array(raw.byteLength); copy.set(raw);
const x = new Float32Array(copy.buffer);
const t = estimateTempo(x, 22050, { lowPowerMode: false });
const k = estimateKey(x, 22050, {});
console.log(JSON.stringify({ bpm: t.bpm.toFixed(1), conf: t.confidence.toFixed(2), key: formatKey(k.pitchClass, k.mode), camelot: k.camelot, keyConf: k.confidence.toFixed(2) }));
