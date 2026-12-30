import { describe, expect, it } from 'vitest';
import { FFT, hannWindow, nextPow2 } from '../../src/dsp/common/fft';
import { highPassButterworth2, normalizeRms } from '../../src/dsp/common/filters';
import { StreamingResampler, resampleLinearAntiAliased } from '../../src/dsp/common/resampler';
import { FloatRingBuffer } from '../../src/dsp/common/ring-buffer';
import {
  computeFrameRms,
  computeStft,
  parabolicPeakInterp,
  spectralFlatness,
} from '../../src/dsp/common/spectral';
import { separateHpss } from '../../src/dsp/common/hpss';
import { applyCqt, applyCqtFrame, createCqtKernel } from '../../src/dsp/common/cqt';
import { estimateTuningCents } from '../../src/dsp/common/tuning';

function makeSine(
  freqHz: number,
  sampleRate: number,
  numSamples: number,
  amplitude = 0.5,
  phase = 0
): Float32Array {
  const out = new Float32Array(numSamples);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = 0; i < numSamples; i++) {
    out[i] = amplitude * Math.sin(w * i + phase);
  }
  return out;
}

function makeSeededNoise(numSamples: number, seed = 1337): Float32Array {
  const out = new Float32Array(numSamples);
  let state = seed >>> 0;
  for (let i = 0; i < numSamples; i++) {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  }
  return out;
}

describe('dsp/common/fft', () => {
  it('computes nextPow2 accurately including boundary values', () => {
    expect(nextPow2(0)).toBe(1);
    expect(nextPow2(1)).toBe(1);
    expect(nextPow2(2)).toBe(2);
    expect(nextPow2(3)).toBe(4);
    expect(nextPow2(1023)).toBe(1024);
    expect(nextPow2(1024)).toBe(1024);
    expect(nextPow2(1025)).toBe(2048);
  });

  it('builds a periodic Hann window with zero start and unit center peak', () => {
    const win = hannWindow(256);
    expect(win.length).toBe(256);
    expect(win[0]).toBeCloseTo(0, 6);
    expect(win[128]).toBeCloseTo(1, 6);
    expect(win[64]).toBeCloseTo(0.5, 5);
  });

  it('maps a unit impulse to flat unit magnitude spectrum', () => {
    const size = 64;
    const fft = new FFT(size);
    const real = new Float32Array(size);
    const imag = new Float32Array(size);
    real[0] = 1;
    fft.forward(real, imag);
    for (let k = 0; k < size; k++) {
      expect(real[k]).toBeCloseTo(1, 5);
      expect(imag[k]).toBeCloseTo(0, 5);
    }
  });

  it('locates a pure sine at the exact DFT bin and satisfies Parseval theorem', () => {
    const size = 256;
    const targetBin = 17;
    const input = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      input[i] = Math.cos((2 * Math.PI * targetBin * i) / size);
    }

    let timeEnergy = 0;
    for (let i = 0; i < size; i++) {
      timeEnergy += input[i] * input[i];
    }

    const fft = new FFT(size);
    const real = new Float32Array(size);
    const imag = new Float32Array(size);
    fft.forwardReal(input, real, imag);

    let freqEnergy = 0;
    let peakBin = 0;
    let peakMag = 0;
    for (let k = 0; k < size; k++) {
      const m2 = real[k] * real[k] + imag[k] * imag[k];
      freqEnergy += m2;
      if (k <= size / 2 && m2 > peakMag) {
        peakMag = m2;
        peakBin = k;
      }
    }

    expect(peakBin).toBe(targetBin);
    expect(freqEnergy / size).toBeCloseTo(timeEnergy, 3);
  });

  it('round-trips arbitrary signals via forward and inverse FFT', () => {
    const size = 512;
    const fft = new FFT(size);
    const original = makeSeededNoise(size, 42);
    const real = new Float32Array(original);
    const imag = new Float32Array(size);

    fft.forward(real, imag);
    fft.inverse(real, imag);

    for (let i = 0; i < size; i++) {
      expect(real[i]).toBeCloseTo(original[i], 4);
      expect(imag[i]).toBeCloseTo(0, 4);
    }
  });

  it('rejects non-power-of-two FFT sizes', () => {
    expect(() => new FFT(0)).toThrow(RangeError);
    expect(() => new FFT(100)).toThrow(RangeError);
  });
});

describe('dsp/common/filters', () => {
  it('rejects DC offset while preserving mid-band audio', () => {
    const sr = 22050;
    const n = 22050;
    const input = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      input[i] = 0.75 + 0.25 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }

    const filtered = highPassButterworth2(input, sr, 30);
    // Measure steady-state tail after filter settles
    const tail = filtered.subarray(n >> 1);
    let mean = 0;
    let sumSq = 0;
    for (let i = 0; i < tail.length; i++) {
      mean += tail[i];
      sumSq += tail[i] * tail[i];
    }
    mean /= tail.length;
    const rms = Math.sqrt(sumSq / tail.length);

    expect(Math.abs(mean)).toBeLessThan(0.005);
    expect(rms).toBeCloseTo(0.25 / Math.SQRT2, 2);
  });

  it('sanitizes NaN and subnormal samples without exploding', () => {
    const input = new Float32Array([NaN, Infinity, -Infinity, 1e-35, 0.2, -0.2]);
    const out = highPassButterworth2(input, 22050, 30);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
  });

  it('normalizes RMS safely and leaves silence zeroed', () => {
    const sine = makeSine(440, 22050, 2205, 0.2);
    const normed = normalizeRms(sine, 0.1);
    expect(computeFrameRms(normed)).toBeCloseTo(0.1, 4);

    const silence = new Float32Array(512);
    const normedSilence = normalizeRms(silence, 0.1);
    expect(computeFrameRms(normedSilence)).toBe(0);
  });
});

describe('dsp/common/resampler', () => {
  it('preserves passband sine frequency when downsampling 48kHz -> 22.05kHz', () => {
    const srcRate = 48000;
    const dstRate = 22050;
    const input = makeSine(440, srcRate, srcRate);
    const output = resampleLinearAntiAliased(input, srcRate, dstRate);

    expect(Math.abs(output.length - dstRate)).toBeLessThanOrEqual(2);

    const stft = computeStft(output, 4096, 2048);
    const frame = stft.mag[Math.floor(stft.numFrames / 2)];
    let peakBin = 0;
    for (let k = 1; k < frame.length; k++) {
      if (frame[k] > frame[peakBin]) {
        peakBin = k;
      }
    }
    const peakHz = (peakBin * dstRate) / 4096;
    expect(Math.abs(peakHz - 440)).toBeLessThan(6);
  });

  it('attenuates high-frequency tones above target Nyquist to suppress aliasing', () => {
    const srcRate = 48000;
    const dstRate = 22050;
    const highTone = makeSine(16000, srcRate, srcRate, 0.8);
    const lowTone = makeSine(1000, srcRate, srcRate, 0.8);

    const highOut = resampleLinearAntiAliased(highTone, srcRate, dstRate);
    const lowOut = resampleLinearAntiAliased(lowTone, srcRate, dstRate);

    const highRms = computeFrameRms(highOut.subarray(2000));
    const lowRms = computeFrameRms(lowOut.subarray(2000));
    const attenuationDb = 20 * Math.log10((highRms + 1e-12) / lowRms);
    expect(attenuationDb).toBeLessThan(-24);
  });

  it('maintains continuous output across chunk boundaries and resets cleanly', () => {
    const srcRate = 44100;
    const dstRate = 22050;
    const full = makeSine(523.25, srcRate, 8820, 0.5);

    const single = resampleLinearAntiAliased(full, srcRate, dstRate);

    const resampler = new StreamingResampler(srcRate, dstRate);
    const chunks: Float32Array[] = [];
    const block = 513; // intentionally odd block size to stress fractional phase carry-over
    for (let i = 0; i < full.length; i += block) {
      chunks.push(resampler.process(full.subarray(i, Math.min(full.length, i + block))));
    }
    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
    const streamed = new Float32Array(totalLen);
    let pos = 0;
    for (const c of chunks) {
      streamed.set(c, pos);
      pos += c.length;
    }

    expect(streamed.length).toBe(single.length);
    for (let i = 0; i < single.length; i++) {
      expect(streamed[i]).toBeCloseTo(single[i], 5);
    }

    resampler.reset();
    const rerun = resampler.process(full);
    expect(rerun.length).toBe(single.length);
    expect(rerun[100]).toBeCloseTo(single[100], 6);
  });
});

describe('dsp/common/ring-buffer', () => {
  it('handles wraparound, oversized pushes, out-buffer reuse, and clear', () => {
    const rb = new FloatRingBuffer(5);
    rb.push(new Float32Array([1, 2, 3]));
    expect(rb.length).toBe(3);
    expect(rb.totalWritten).toBe(3);
    expect(Array.from(rb.readLast(10))).toEqual([1, 2, 3]);

    rb.push(new Float32Array([4, 5, 6, 7]));
    expect(rb.length).toBe(5);
    expect(rb.totalWritten).toBe(7);
    expect(Array.from(rb.readLast(5))).toEqual([3, 4, 5, 6, 7]);
    expect(Array.from(rb.readLast(2))).toEqual([6, 7]);

    const reusable = new Float32Array(4);
    const view = rb.readLast(3, reusable);
    expect(view.buffer).toBe(reusable.buffer);
    expect(Array.from(view)).toEqual([5, 6, 7]);

    rb.push(new Float32Array([10, 11, 12, 13, 14, 15, 16]));
    expect(rb.length).toBe(5);
    expect(rb.totalWritten).toBe(14);
    expect(Array.from(rb.readLast(5))).toEqual([12, 13, 14, 15, 16]);

    rb.clear();
    expect(rb.length).toBe(0);
    expect(rb.totalWritten).toBe(0);
    expect(rb.readLast(5).length).toBe(0);
  });
});

describe('dsp/common/spectral', () => {
  it('distinguishes tonal spectra from broadband noise via spectral flatness', () => {
    const tonal = new Float32Array(256);
    tonal[42] = 10;
    expect(spectralFlatness(tonal, 1, 255)).toBeLessThan(0.05);

    const flat = new Float32Array(256).fill(1);
    expect(spectralFlatness(flat, 0, 256)).toBeCloseTo(1, 5);

    const silence = new Float32Array(256);
    expect(spectralFlatness(silence)).toBe(1);
  });

  it('interpolates parabolic peak offset accurately', () => {
    // True parabola: y(x) = 10 - (x - 0.25)^2
    const y0 = 10 - (-1 - 0.25) ** 2;
    const y1 = 10 - (0 - 0.25) ** 2;
    const y2 = 10 - (1 - 0.25) ** 2;
    const { delta, value } = parabolicPeakInterp(y0, y1, y2);
    expect(delta).toBeCloseTo(0.25, 5);
    expect(value).toBeCloseTo(10, 5);
  });
});

describe('dsp/common/hpss', () => {
  it('separates a sustained harmonic partial from a broadband percussive impulse', () => {
    const numFrames = 25;
    const numBins = 64;
    const mag = Array.from({ length: numFrames }, () => new Float32Array(numBins));

    // Sustained harmonic line at bin 20
    for (let t = 0; t < numFrames; t++) {
      mag[t][20] = 1.0;
    }
    // Broadband vertical impulse at frame 12
    for (let k = 0; k < numBins; k++) {
      mag[12][k] = Math.max(mag[12][k], 1.0);
    }

    const { harmonic, percussive } = separateHpss(mag, numBins, 11, 11);

    // Exact partition invariant
    for (let t = 0; t < numFrames; t++) {
      for (let k = 0; k < numBins; k++) {
        expect(harmonic[t][k] + percussive[t][k]).toBeCloseTo(mag[t][k], 5);
      }
    }

    // Harmonic line dominates harmonic component
    expect(harmonic[5][20]).toBeGreaterThan(0.9);
    expect(percussive[5][20]).toBeLessThan(0.1);

    // Broadband impulse dominates percussive component away from harmonic bin
    expect(percussive[12][45]).toBeGreaterThan(0.9);
    expect(harmonic[12][45]).toBeLessThan(0.1);
  });

  it('handles empty spectrograms safely', () => {
    const res = separateHpss([], 64);
    expect(res.harmonic).toEqual([]);
    expect(res.percussive).toEqual([]);
  });
});

describe('dsp/common/cqt', () => {
  it('maps bass, mid, and high pure tones to their exact CQT center frequencies', () => {
    const sr = 22050;
    const kernel = createCqtKernel(sr, 65.41, 4186.01, 36, 0, 4096);
    const outFrame = new Float32Array(kernel.numBins);

    for (const freqHz of [110, 440, 1760]) {
      const tone = makeSine(freqHz, sr, kernel.fftSize, 0.8);
      const stft = computeStft(tone, kernel.fftSize, kernel.fftSize);
      applyCqtFrame(stft.mag[0], kernel, outFrame);

      let peakIdx = 0;
      for (let i = 1; i < outFrame.length; i++) {
        if (outFrame[i] > outFrame[peakIdx]) {
          peakIdx = i;
        }
      }
      const detectedHz = kernel.frequencies[peakIdx];
      const centsError = Math.abs(1200 * Math.log2(detectedHz / freqHz));
      expect(centsError).toBeLessThan(20);
    }

    const tone = makeSine(440, sr, kernel.fftSize, 0.8);
    const stft = computeStft(tone, kernel.fftSize, kernel.fftSize);
    const frames = applyCqt(stft.mag, kernel);
    expect(frames.length).toBe(1);
    expect(frames[0].length).toBe(kernel.numBins);
  });
});

describe('dsp/common/tuning', () => {
  it('detects +25 cents, -18 cents, and standard A440 tuning accurately', () => {
    const sr = 22050;
    const fftSize = 4096;
    const durationSamples = 22050;

    const synthesizeDetunedChord = (centsOffset: number): Float32Array => {
      const ratio = Math.pow(2, centsOffset / 1200);
      const freqs = [220, 277.18, 329.63, 440, 659.25];
      const sig = new Float32Array(durationSamples);
      for (const baseFreq of freqs) {
        const w = (2 * Math.PI * baseFreq * ratio) / sr;
        for (let i = 0; i < durationSamples; i++) {
          sig[i] += 0.18 * Math.sin(w * i);
        }
      }
      return sig;
    };

    const stftPlus = computeStft(synthesizeDetunedChord(25), fftSize, 1024);
    expect(estimateTuningCents(stftPlus.mag, sr, fftSize)).toBeCloseTo(25, 0);

    const stftMinus = computeStft(synthesizeDetunedChord(-18), fftSize, 1024);
    expect(estimateTuningCents(stftMinus.mag, sr, fftSize)).toBeCloseTo(-18, 0);

    const stftZero = computeStft(synthesizeDetunedChord(0), fftSize, 1024);
    expect(Math.abs(estimateTuningCents(stftZero.mag, sr, fftSize))).toBeLessThan(2);
  });

  it('returns 0 on silence', () => {
    const silence = new Float32Array(4096);
    const stft = computeStft(silence, 4096, 1024);
    expect(estimateTuningCents(stft.mag, 22050, 4096)).toBe(0);
    expect(estimateTuningCents([], 22050, 4096)).toBe(0);
  });
});
