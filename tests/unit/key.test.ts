import { describe, expect, it } from 'vitest';
import { ANALYSIS_SAMPLE_RATE } from '../../src/shared/constants';
import { DEFAULT_SETTINGS } from '../../src/shared/types';
import { KEY_PROFILES, rotateProfile } from '../../src/dsp/key/profiles';
import { estimateKey } from '../../src/dsp/key/estimator';
import { PulsekeyAnalyzer } from '../../src/dsp/analyzer';

function midiToFreq(midi: number, tuningCents = 0): number {
  return 440 * Math.pow(2, (midi - 69 + tuningCents / 100) / 12);
}

/**
 * Render a deterministic harmonic chord progression with bass root, rich
 * upper chord voicings, smooth envelopes, and optional tuning offset.
 */
function renderChordProgression(
  chords: Array<{ bassMidi: number; notes: number[]; durationSec: number }>,
  sampleRate = ANALYSIS_SAMPLE_RATE,
  tuningCents = 0,
): Float32Array {
  const totalDuration = chords.reduce((acc, c) => acc + c.durationSec, 0);
  const totalSamples = Math.floor(totalDuration * sampleRate);
  const out = new Float32Array(totalSamples);

  let offset = 0;
  for (const chord of chords) {
    const len = Math.floor(chord.durationSec * sampleRate);
    const attack = Math.floor(0.02 * sampleRate);
    const release = Math.floor(0.04 * sampleRate);

    const bassFreq = midiToFreq(chord.bassMidi, tuningCents);
    const noteFreqs = chord.notes.map((m) => midiToFreq(m, tuningCents));

    for (let i = 0; i < len && offset + i < totalSamples; i++) {
      const t = (offset + i) / sampleRate;
      let env = 1.0;
      if (i < attack) {
        env = i / attack;
      } else if (i > len - release) {
        env = Math.max(0, (len - i) / release);
      }

      // Strong warm bass fundamental + subtle 2nd harmonic
      let sample =
        0.48 * Math.sin(2 * Math.PI * bassFreq * t) +
        0.16 * Math.sin(2 * Math.PI * bassFreq * 2 * t);

      // Chord pad tones with gentle harmonic overtones
      const noteGain = 0.24 / Math.max(1, noteFreqs.length);
      for (let k = 0; k < noteFreqs.length; k++) {
        const f = noteFreqs[k];
        sample +=
          noteGain *
          (Math.sin(2 * Math.PI * f * t) +
            0.35 * Math.sin(2 * Math.PI * f * 2 * t) +
            0.12 * Math.sin(2 * Math.PI * f * 3 * t));
      }

      out[offset + i] += sample * env;
    }

    offset += len;
  }

  // Normalize peak safely below clipping
  let peak = 0;
  for (let i = 0; i < totalSamples; i++) {
    const a = Math.abs(out[i]);
    if (a > peak) peak = a;
  }
  if (peak > 1e-6) {
    const scale = 0.7 / peak;
    for (let i = 0; i < totalSamples; i++) {
      out[i] *= scale;
    }
  }
  return out;
}

/** Repeat a progression array enough times to reach `minSeconds`. */
function repeatProgression(
  pattern: Array<{ bassMidi: number; notes: number[]; durationSec: number }>,
  minSeconds: number,
): Array<{ bassMidi: number; notes: number[]; durationSec: number }> {
  const out: Array<{ bassMidi: number; notes: number[]; durationSec: number }> = [];
  let dur = 0;
  while (dur < minSeconds) {
    for (const c of pattern) {
      out.push(c);
      dur += c.durationSec;
      if (dur >= minSeconds) break;
    }
  }
  return out;
}

function buildMajorProgression(rootMidiBase: number) {
  // I - IV - V - I cadence strongly establishes tonic & major mode
  return [
    { bassMidi: rootMidiBase, notes: [rootMidiBase + 12, rootMidiBase + 16, rootMidiBase + 19], durationSec: 1.5 },
    { bassMidi: rootMidiBase + 5, notes: [rootMidiBase + 17, rootMidiBase + 21, rootMidiBase + 24], durationSec: 1.0 },
    { bassMidi: rootMidiBase + 7, notes: [rootMidiBase + 19, rootMidiBase + 23, rootMidiBase + 26], durationSec: 1.0 },
    { bassMidi: rootMidiBase, notes: [rootMidiBase + 12, rootMidiBase + 16, rootMidiBase + 19], durationSec: 1.5 },
  ];
}

function buildMinorProgression(rootMidiBase: number) {
  // i - iv - V(harmonic minor raised leading tone!) - i
  return [
    { bassMidi: rootMidiBase, notes: [rootMidiBase + 12, rootMidiBase + 15, rootMidiBase + 19], durationSec: 1.5 },
    { bassMidi: rootMidiBase + 5, notes: [rootMidiBase + 17, rootMidiBase + 20, rootMidiBase + 24], durationSec: 1.0 },
    { bassMidi: rootMidiBase + 7, notes: [rootMidiBase + 19, rootMidiBase + 23, rootMidiBase + 26], durationSec: 1.0 },
    { bassMidi: rootMidiBase, notes: [rootMidiBase + 12, rootMidiBase + 15, rootMidiBase + 19], durationSec: 1.5 },
  ];
}

describe('key profiles', () => {
  it('contains all three published 12-bin profiles normalized to zero-mean unit-norm', () => {
    expect(KEY_PROFILES).toHaveLength(3);
    for (const p of KEY_PROFILES) {
      expect(p.major).toHaveLength(12);
      expect(p.minor).toHaveLength(12);
      for (const vec of [p.majorNormalized, p.minorNormalized]) {
        const mean = vec.reduce((a, b) => a + b, 0) / 12;
        const norm = Math.sqrt(vec.reduce((a, b) => a + b * b, 0));
        expect(Math.abs(mean)).toBeLessThan(1e-5);
        expect(Math.abs(norm - 1)).toBeLessThan(1e-5);
      }
    }
  });

  it('rotates profiles circularly for arbitrary positive and negative shifts', () => {
    const src = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const shifted = rotateProfile(src, 3);
    expect(shifted[3]).toBe(1);
    expect(shifted[0]).toBe(10);
    const wrapped = rotateProfile(src, -1);
    expect(wrapped[11]).toBe(1);
    expect(wrapped[0]).toBe(2);
  });
});

describe('estimateKey', () => {
  it('distinguishes tricky relative major/minor pairs accurately', () => {
    const cases = [
      // C major (C2=36 -> C3=48) vs A minor (A2=45)
      { name: 'C major', pc: 0, mode: 'major' as const, prog: buildMajorProgression(48) },
      { name: 'A minor', pc: 9, mode: 'minor' as const, prog: buildMinorProgression(45) },
      // A major (A2=45) vs F# minor (F#2=42)
      { name: 'A major', pc: 9, mode: 'major' as const, prog: buildMajorProgression(45) },
      { name: 'F# minor', pc: 6, mode: 'minor' as const, prog: buildMinorProgression(42) },
      // Eb major (Eb2=39 -> Eb3=51) vs C minor (C3=48)
      { name: 'Eb major', pc: 3, mode: 'major' as const, prog: buildMajorProgression(51) },
      { name: 'C minor', pc: 0, mode: 'minor' as const, prog: buildMinorProgression(48) },
    ];

    for (const c of cases) {
      const audio = renderChordProgression(repeatProgression(c.prog, 10));
      const est = estimateKey(audio, ANALYSIS_SAMPLE_RATE, { useHpss: false });
      expect(est.pitchClass, `${c.name} pitchClass`).toBe(c.pc);
      expect(est.mode, `${c.name} mode`).toBe(c.mode);
      expect(est.confidence, `${c.name} confidence`).toBeGreaterThan(0.45);
      expect(Number.isFinite(est.confidence)).toBe(true);
    }
  });

  it('recovers the correct key when audio is detuned +30 cents (A=447.7 Hz) and -25 cents', () => {
    const audioSharp = renderChordProgression(
      repeatProgression(buildMajorProgression(48), 10),
      ANALYSIS_SAMPLE_RATE,
      30,
    );
    const estSharp = estimateKey(audioSharp, ANALYSIS_SAMPLE_RATE, { useHpss: true });
    expect(estSharp.pitchClass).toBe(0);
    expect(estSharp.mode).toBe('major');
    expect(estSharp.tuningCents).toBeGreaterThan(15);
    expect(estSharp.tuningCents).toBeLessThan(45);

    const audioFlat = renderChordProgression(
      repeatProgression(buildMinorProgression(45), 10),
      ANALYSIS_SAMPLE_RATE,
      -25,
    );
    const estFlat = estimateKey(audioFlat, ANALYSIS_SAMPLE_RATE, { useHpss: true });
    expect(estFlat.pitchClass).toBe(9);
    expect(estFlat.mode).toBe('minor');
    expect(estFlat.tuningCents).toBeGreaterThan(-40);
    expect(estFlat.tuningCents).toBeLessThan(-10);
  });

  it('detects modulation from C major to G major in a >= 30s track', () => {
    const firstHalf = repeatProgression(buildMajorProgression(48), 16); // C major
    const secondHalf = repeatProgression(buildMajorProgression(55), 16); // G major
    const audio = renderChordProgression([...firstHalf, ...secondHalf]);

    const est = estimateKey(audio, ANALYSIS_SAMPLE_RATE, {
      useHpss: false,
      detectModulation: true,
    });

    expect(est.timeline.length).toBeGreaterThanOrEqual(2);
    expect(est.timeline[0].pitchClass).toBe(0);
    expect(est.timeline[0].mode).toBe('major');
    const last = est.timeline[est.timeline.length - 1];
    expect(last.pitchClass).toBe(7);
    expect(last.mode).toBe('major');
  });

  it('returns safe zero-confidence result with no NaN on silence', () => {
    const silence = new Float32Array(ANALYSIS_SAMPLE_RATE * 8);
    const est = estimateKey(silence, ANALYSIS_SAMPLE_RATE);

    expect(est.confidence).toBe(0);
    expect(est.tuningCents).toBe(0);
    expect(Number.isNaN(est.confidence)).toBe(false);
    expect(Number.isNaN(est.tuningCents)).toBe(false);
    expect(est.topCandidates).toHaveLength(0);
    expect(est.timeline).toHaveLength(0);
  });

  it('works cleanly in lowPowerMode without HPSS', () => {
    const audio = renderChordProgression(repeatProgression(buildMajorProgression(50), 10)); // D major
    const est = estimateKey(audio, ANALYSIS_SAMPLE_RATE, { lowPowerMode: true });
    expect(est.pitchClass).toBe(2);
    expect(est.mode).toBe('major');
    expect(est.confidence).toBeGreaterThan(0.35);
  });
});

describe('PulsekeyAnalyzer', () => {
  it('handles short buffers and silence cleanly without NaN', () => {
    const analyzer = new PulsekeyAnalyzer();
    const shortBuf = new Float32Array(ANALYSIS_SAMPLE_RATE * 2);
    const r1 = analyzer.analyzeWindow(shortBuf, ANALYSIS_SAMPLE_RATE, DEFAULT_SETTINGS, 2);
    expect(r1.isConfident).toBe(false);
    expect(r1.trackChanged).toBe(false);
    expect(Number.isFinite(r1.analysisMs)).toBe(true);

    const silence = new Float32Array(ANALYSIS_SAMPLE_RATE * 10);
    const r2 = analyzer.analyzeWindow(silence, ANALYSIS_SAMPLE_RATE, DEFAULT_SETTINGS, 10);
    expect(r2.isConfident).toBe(false);
    expect(r2.key).toBeNull();
  });

  it('detects track change when harmony shifts sharply between C major and F# major', () => {
    const analyzer = new PulsekeyAnalyzer();
    const settings = { ...DEFAULT_SETTINGS, lowPowerMode: true, windowSeconds: 15 as const };

    const trackA = renderChordProgression(repeatProgression(buildMajorProgression(48), 10)); // C major
    const trackB = renderChordProgression(repeatProgression(buildMajorProgression(54), 10)); // F# major

    const r1 = analyzer.analyzeWindow(trackA, ANALYSIS_SAMPLE_RATE, settings, 10);
    expect(r1.key?.pitchClass).toBe(0);
    expect(r1.trackChanged).toBe(false);

    const r2 = analyzer.analyzeWindow(trackB, ANALYSIS_SAMPLE_RATE, settings, 20);
    expect(r2.trackChanged).toBe(true);
    expect(r2.key?.pitchClass).toBe(6);
  });
});
