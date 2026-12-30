import { describe, expect, it } from 'vitest';
import { ANALYSIS_SAMPLE_RATE } from '../../src/shared/constants';
import { StreamingResampler } from '../../src/dsp/common/resampler';
import { computeTempoAutocorrelation } from '../../src/dsp/tempo/autocorrelation';
import { trackBeatsEllis } from '../../src/dsp/tempo/beat-tracker';
import { estimateTempo } from '../../src/dsp/tempo/estimator';
import { computeIoiTempoScores } from '../../src/dsp/tempo/ioi';
import { computeOnsetEnvelope } from '../../src/dsp/tempo/onset';
import { computeFourierTempogram } from '../../src/dsp/tempo/tempogram';

function makeClickTrack(
  bpm: number,
  durationSec = 24,
  sampleRate = ANALYSIS_SAMPLE_RATE,
): Float32Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(numSamples);
  const periodSamples = (60 / bpm) * sampleRate;

  // Synthesize punchy kick-like + transient click on each beat (no RNG for full determinism).
  for (let beat = 0; ; beat++) {
    const start = Math.round(beat * periodSamples);
    if (start >= numSamples) break;
    const hitLen = Math.min(Math.floor(0.09 * sampleRate), numSamples - start);
    for (let i = 0; i < hitLen; i++) {
      const t = i / sampleRate;
      const env = Math.exp(-t * 48);
      const body = Math.sin(2 * Math.PI * (55 + 110 * Math.exp(-t * 35)) * t);
      const snap = Math.sin(2 * Math.PI * 1850 * t) * Math.exp(-t * 140) * 0.45;
      out[start + i] += 0.65 * env * body + snap;
    }
  }
  return out;
}

function makeSoftTonalPulses(
  bpm: number,
  durationSec = 20,
  sampleRate = ANALYSIS_SAMPLE_RATE,
): Float32Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(numSamples);
  const periodSec = 60 / bpm;
  const chordRoots = [261.63, 293.66, 329.63, 220.0];

  for (let beat = 0; ; beat++) {
    const startSec = beat * periodSec;
    if (startSec >= durationSec) break;
    const start = Math.floor(startSec * sampleRate);
    const noteLen = Math.min(Math.floor(periodSec * 0.92 * sampleRate), numSamples - start);
    const f0 = chordRoots[beat % chordRoots.length];
    const attackSec = 0.055; // Gentle non-percussive attack

    for (let i = 0; i < noteLen; i++) {
      const t = i / sampleRate;
      const attack = t < attackSec ? 0.5 * (1 - Math.cos((Math.PI * t) / attackSec)) : 1;
      const release = Math.exp(-Math.max(0, t - attackSec) * 3.8);
      const env = attack * release;
      const tone =
        0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.25 * Math.sin(2 * Math.PI * f0 * 1.5 * t) +
        0.15 * Math.sin(2 * Math.PI * f0 * 2 * t);
      out[start + i] += 0.4 * env * tone;
    }
  }
  return out;
}

function makeTempoShiftTrack(
  bpmA: number,
  secA: number,
  bpmB: number,
  secB: number,
  sampleRate = ANALYSIS_SAMPLE_RATE,
): Float32Array {
  const partA = makeClickTrack(bpmA, secA, sampleRate);
  const partB = makeClickTrack(bpmB, secB, sampleRate);
  const combined = new Float32Array(partA.length + partB.length);
  combined.set(partA, 0);
  combined.set(partB, partA.length);
  return combined;
}

function makeBoomBapGroove(
  bpm: number,
  durationSec = 20,
  sampleRate = ANALYSIS_SAMPLE_RATE,
): Float32Array {
  const numSamples = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(numSamples);
  const beatSec = 60 / bpm;

  const addKick = (startSec: number, gain: number): void => {
    const start = Math.round(startSec * sampleRate);
    const len = Math.min(Math.floor(0.2 * sampleRate), numSamples - start);
    let phase = 0;
    for (let i = 0; i < len; i++) {
      if (start + i < 0) continue;
      const t = i / sampleRate;
      const freq = 48 + 120 * Math.exp(-t * 28);
      phase += (2 * Math.PI * freq) / sampleRate;
      out[start + i] += Math.sin(phase) * Math.exp(-t * 14) * gain;
    }
  };
  const addSnare = (startSec: number, gain: number): void => {
    const start = Math.round(startSec * sampleRate);
    const len = Math.min(Math.floor(0.14 * sampleRate), numSamples - start);
    for (let i = 0; i < len; i++) {
      if (start + i < 0) continue;
      const t = i / sampleRate;
      const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 32) * 0.55;
      const snap = Math.sin(2 * Math.PI * 1730 * t + 0.7) * Math.sin(2 * Math.PI * 4120 * t) * Math.exp(-t * 28) * 0.65;
      out[start + i] += (body + snap) * gain;
    }
  };
  const addHat = (startSec: number, gain: number): void => {
    const start = Math.round(startSec * sampleRate);
    const len = Math.min(Math.floor(0.05 * sampleRate), numSamples - start);
    for (let i = 0; i < len; i++) {
      if (start + i < 0) continue;
      const t = i / sampleRate;
      const shimmer =
        Math.sin(2 * Math.PI * 5230 * t) * 0.5 +
        Math.sin(2 * Math.PI * 7340 * t) * 0.5;
      out[start + i] += shimmer * Math.exp(-t * 70) * gain;
    }
  };

  for (let b = 0; ; b++) {
    const tBeat = b * beatSec;
    if (tBeat >= durationSec) break;
    const inBar = b % 4;
    if (inBar === 0 || inBar === 2) addKick(tBeat, 0.85);
    if (inBar === 1 || inBar === 3) addSnare(tBeat, 0.6);
    if (inBar === 2 && tBeat + beatSec * 0.5 < durationSec) addKick(tBeat + beatSec * 0.5, 0.5);
    addHat(tBeat, 0.16);
    if (tBeat + beatSec * 0.5 < durationSec) addHat(tBeat + beatSec * 0.5, 0.21);
  }
  return out;
}

describe('tempo MIR pipeline', () => {
  it('handles silence, short buffers, and NaN safely with zero confidence', () => {
    const silence = new Float32Array(ANALYSIS_SAMPLE_RATE * 10);
    const resSilence = estimateTempo(silence, ANALYSIS_SAMPLE_RATE);
    expect(resSilence.bpm).toBe(0);
    expect(resSilence.confidence).toBe(0);
    expect(resSilence.stability).toBe('unknown');
    expect(resSilence.candidates).toEqual([]);
    expect(Number.isNaN(resSilence.bpm)).toBe(false);
    expect(Number.isNaN(resSilence.confidence)).toBe(false);

    const shortBuf = makeClickTrack(120, 1.2);
    const resShort = estimateTempo(shortBuf, ANALYSIS_SAMPLE_RATE);
    expect(resShort.bpm).toBe(0);
    expect(resShort.confidence).toBe(0);

    const nanBuf = new Float32Array(ANALYSIS_SAMPLE_RATE * 8);
    nanBuf.fill(Number.NaN);
    const resNan = estimateTempo(nanBuf, ANALYSIS_SAMPLE_RATE);
    expect(resNan.bpm).toBe(0);
    expect(resNan.confidence).toBe(0);
    expect(resNan.nextBeatTimeMs).toBeNull();
  });

  const clickBpms = [75, 93.7, 120, 128.0, 140.5, 174];
  for (const targetBpm of clickBpms) {
    it(`detects exact click track at ${targetBpm} BPM within ±0.5 BPM`, () => {
      const audio = makeClickTrack(targetBpm, 24);
      const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });

      expect(Math.abs(res.bpm - targetBpm)).toBeLessThanOrEqual(0.5);
      expect(res.confidence).toBeGreaterThan(0.55);
      expect(res.stability).toBe('stable');
      expect(res.candidates.length).toBeGreaterThanOrEqual(1);
      expect(res.beatPeriodSec).toBeCloseTo(60 / res.bpm, 3);
      expect(res.nextBeatTimeMs).not.toBeNull();
      expect(res.nextBeatTimeMs!).toBeGreaterThanOrEqual(0);
      expect(res.altHalfBpm).toBeCloseTo(res.bpm / 2, 0);
      expect(res.altDoubleBpm).toBeCloseTo(res.bpm * 2, 0);
      expect(res.ibiCount).toBeGreaterThan(10);
    });
  }

  it('detects tempo of soft tonal/legato pulses via blended complex-domain ODF', () => {
    const audio = makeSoftTonalPulses(112, 20);
    const odf = computeOnsetEnvelope(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
    expect(odf.envelope.length).toBeGreaterThan(100);
    expect(odf.complexEnvelope.length).toBe(odf.envelope.length);

    const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
    expect(Math.abs(res.bpm - 112)).toBeLessThanOrEqual(1.0);
    expect(res.confidence).toBeGreaterThan(0.35);
  });

  it('detects a DJ tempo change (110 BPM -> 132 BPM) as variable stability', () => {
    const audio = makeTempoShiftTrack(110, 14, 132, 16);
    const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });

    expect(res.stability).toBe('variable');
    expect(res.windowBpms.length).toBeGreaterThanOrEqual(4);
    expect(Math.abs(res.windowBpms[0] - 110)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(res.windowBpms[res.windowBpms.length - 1] - 132)).toBeLessThanOrEqual(1.5);
    // Avoids averaging blindly into ~121 BPM; tracks the active ending tempo.
    expect(Math.abs(res.bpm - 132)).toBeLessThanOrEqual(2.0);
  });

  it('exposes consistent intermediate MIR stages (ACF, tempogram, IOI, Ellis tracker)', () => {
    const targetBpm = 124;
    const audio = makeClickTrack(targetBpm, 18);
    const odf = computeOnsetEnvelope(audio, ANALYSIS_SAMPLE_RATE, { useHpss: true });
    expect(odf.odfRateHz).toBeCloseTo(ANALYSIS_SAMPLE_RATE / 256, 2);

    const acf = computeTempoAutocorrelation(odf.envelope, odf.odfRateHz);
    expect(acf.bpmGrid.length).toBe(acf.scores.length);
    let acfPeak = 0;
    for (let i = 1; i < acf.scores.length; i++) {
      if (acf.scores[i] > acf.scores[acfPeak]) acfPeak = i;
    }
    expect(Math.abs(acf.bpmGrid[acfPeak] - targetBpm)).toBeLessThanOrEqual(1.0);

    const tempogram = computeFourierTempogram(odf.envelope, odf.odfRateHz, acf.bpmGrid);
    expect(tempogram.length).toBe(acf.bpmGrid.length);
    let tgPeak = 0;
    for (let i = 1; i < tempogram.length; i++) {
      if (tempogram[i] > tempogram[tgPeak]) tgPeak = i;
    }
    expect(Math.abs(tempogram[tgPeak] - 1)).toBeLessThanOrEqual(1e-5);
    expect(Math.abs(acf.bpmGrid[tgPeak] - targetBpm)).toBeLessThanOrEqual(1.5);

    const ioi = computeIoiTempoScores(odf.envelope, odf.odfRateHz, acf.bpmGrid);
    expect(ioi.length).toBe(acf.bpmGrid.length);
    let ioiPeak = 0;
    for (let i = 1; i < ioi.length; i++) {
      if (ioi[i] > ioi[ioiPeak]) ioiPeak = i;
    }
    expect(Math.abs(acf.bpmGrid[ioiPeak] - targetBpm)).toBeLessThanOrEqual(1.0);

    const tracked = trackBeatsEllis(odf.envelope, odf.odfRateHz, targetBpm);
    expect(tracked.beatTimesSec.length).toBeGreaterThan(25);
    expect(Math.abs(tracked.refinedBpm - targetBpm)).toBeLessThanOrEqual(0.5);
    expect(tracked.consistency).toBeGreaterThan(0.6);
  });

  it('avoids double-time errors on slow boom-bap grooves with busy 8th-note hats', () => {
    for (const bpm of [68, 76, 84]) {
      const audio = makeBoomBapGroove(bpm, 22);
      const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
      expect(Math.abs(res.bpm - bpm)).toBeLessThanOrEqual(1.0);
    }
  });

  it('returns accurate, NaN-free estimates on short 3.5s and 4s initial buffers', () => {
    for (const bpm of [90, 120, 128, 140]) {
      for (const durSec of [3.5, 4]) {
        const audio = makeClickTrack(bpm, durSec);
        const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
        expect(Number.isNaN(res.bpm)).toBe(false);
        expect(Number.isNaN(res.confidence)).toBe(false);
        expect(Math.abs(res.bpm - bpm)).toBeLessThanOrEqual(0.5);
        expect(res.confidence).toBeGreaterThan(0.5);
      }
    }
  });

  it('keeps pop/EDM verses with 2-beat basslines and sidechain pumping at true tempo (no 69 BPM halving)', () => {
    const makeVerseTrack = (
      bpm: number,
      durSec: number,
      sampleRate: number,
      fourOnFloor: boolean,
    ): Float32Array => {
      const n = Math.floor(durSec * sampleRate);
      const out = new Float32Array(n);
      const beatSec = 60 / bpm;
      const bassNotes = [65.41, 55.0, 49.0, 73.42];
      const chordRoots = [261.63, 220.0, 196.0, 293.66];
      for (let b = 0; ; b++) {
        const t0 = b * beatSec;
        if (t0 >= durSec) break;
        const inBar = b % 4;
        const chordIdx = Math.floor(b / 2) % 4;
        const hasKick = fourOnFloor || inBar === 0 || inBar === 2;
        if (hasKick) {
          const s = Math.round(t0 * sampleRate);
          const len = Math.min(Math.floor(0.22 * sampleRate), n - s);
          let ph = 0;
          for (let i = 0; i < len; i++) {
            const t = i / sampleRate;
            ph += (2 * Math.PI * (48 + 115 * Math.exp(-t * 28))) / sampleRate;
            out[s + i] += Math.sin(ph) * Math.exp(-t * 13) * 0.78;
          }
        }
        if (inBar === 1 || inBar === 3) {
          const s = Math.round(t0 * sampleRate);
          const len = Math.min(Math.floor(0.18 * sampleRate), n - s);
          for (let i = 0; i < len; i++) {
            const t = i / sampleRate;
            const body = Math.sin(2 * Math.PI * 195 * t) * Math.exp(-t * 28) * 0.45;
            const clap =
              Math.sin(2 * Math.PI * 1450 * t) *
              Math.sin(2 * Math.PI * 2900 * t) *
              Math.exp(-t * 20) *
              0.5;
            out[s + i] += (body + clap) * 0.55;
          }
        }
        for (let k = 0; k < 4; k++) {
          const s = Math.round((t0 + (k * beatSec) / 4) * sampleRate);
          if (s >= n) break;
          const len = Math.min(Math.floor(0.04 * sampleRate), n - s);
          const gain = k === 0 ? 0.08 : k === 2 ? 0.16 : 0.07;
          for (let i = 0; i < len; i++) {
            const t = i / sampleRate;
            out[s + i] +=
              Math.sin(2 * Math.PI * 6300 * t) *
              Math.sin(2 * Math.PI * 8700 * t) *
              Math.exp(-t * 75) *
              gain;
          }
        }
        if (b % 2 === 0) {
          const s = Math.round(t0 * sampleRate);
          const len = Math.min(Math.floor(beatSec * 2 * sampleRate), n - s);
          const bf = bassNotes[chordIdx];
          const rf = chordRoots[chordIdx];
          for (let i = 0; i < len; i++) {
            const t = i / sampleRate;
            const bt = (t % beatSec) / beatSec;
            const env = fourOnFloor
              ? 0.15 + 0.85 * Math.min(1, bt * 2.5)
              : (1 - Math.exp(-t * 18)) * Math.exp(-t * 1.4);
            const bass =
              Math.sin(2 * Math.PI * bf * t) * 0.72 + Math.sin(2 * Math.PI * bf * 2 * t) * 0.35;
            const pad =
              (Math.sin(2 * Math.PI * rf * t) +
                Math.sin(2 * Math.PI * rf * 1.25 * t) +
                Math.sin(2 * Math.PI * rf * 1.5 * t)) *
              0.16;
            out[s + i] += (bass + pad) * env * 0.75;
          }
        }
      }
      return out;
    };

    for (const bpm of [128, 130, 138]) {
      const verse = makeVerseTrack(bpm, 20, ANALYSIS_SAMPLE_RATE, false);
      const edm = makeVerseTrack(bpm, 20, ANALYSIS_SAMPLE_RATE, true);
      for (const durSec of [4, 10, 20]) {
        const vSlice = verse.subarray(0, Math.floor(durSec * ANALYSIS_SAMPLE_RATE));
        const eSlice = edm.subarray(0, Math.floor(durSec * ANALYSIS_SAMPLE_RATE));
        expect(Math.abs(estimateTempo(vSlice, ANALYSIS_SAMPLE_RATE).bpm - bpm)).toBeLessThanOrEqual(1.5);
        expect(Math.abs(estimateTempo(eSlice, ANALYSIS_SAMPLE_RATE).bpm - bpm)).toBeLessThanOrEqual(1.5);
      }
    }

    // Verify 48 kHz -> 22.05 kHz resampling preserves exact tempo.
    const audio48 = makeVerseTrack(128, 20, 48000, true);
    const resampled = new StreamingResampler(48000, ANALYSIS_SAMPLE_RATE).process(audio48);
    expect(Math.abs(estimateTempo(resampled, ANALYSIS_SAMPLE_RATE).bpm - 128)).toBeLessThanOrEqual(1.0);
  });

  it('meets low-power CPU budget comfortably on a 24s clip', () => {
    const audio = makeClickTrack(128, 24);
    const start = performance.now();
    const res = estimateTempo(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
    const elapsedMs = performance.now() - start;

    expect(Math.abs(res.bpm - 128)).toBeLessThanOrEqual(0.5);
    // Spec targets < 150ms per 24s analysis window in Node/V8.
    expect(elapsedMs).toBeLessThan(250);
  });
});
