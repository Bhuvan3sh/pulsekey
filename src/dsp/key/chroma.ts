/**
 * Tuning-corrected Constant-Q chroma extraction with optional HPSS harmonic
 * isolation, spectral whitening, local peak emphasis, and energy/tonality
 * frame weighting.
 *
 * Produces both full-range (C2–C7) and bass-range (< ~250 Hz) 12-bin chromas
 * plus per-frame chromas for cadence/triad cues and modulation tracking.
 */

import { highPassButterworth2, normalizeRms } from '../common/filters';
import { computeStft, spectralFlatness, computeFrameRms } from '../common/spectral';
import { separateHpss } from '../common/hpss';
import { createCqtKernel, applyCqtFrame, type CqtKernel } from '../common/cqt';
import { estimateTuningCents } from '../common/tuning';

export interface ChromaExtractionOptions {
  /** Apply median-filter HPSS to isolate harmonic content (disabled in lowPowerMode). */
  useHpss?: boolean;
  /** STFT FFT size (default 4096 for crisp sub-250 Hz bass separation at 22050 Hz). */
  fftSize?: number;
  /** STFT hop size in samples (default 1024; callers pass 2048 in lowPowerMode). */
  hopSize?: number;
  /** Pre-computed tuning deviation in cents; skips re-estimation when provided. */
  tuningCents?: number;
  /** Upper cutoff for bass chroma in Hz (default 250 Hz). */
  bassMaxHz?: number;
  /** Minimum frequency for CQT in Hz (default 65.41 Hz = C2). */
  fMin?: number;
  /** Maximum frequency for CQT in Hz (default 4186.01 Hz = C8, safely below Nyquist). */
  fMax?: number;
  /** Bins per octave in the CQT (default 36 = 3 bins per semitone). */
  binsPerOctave?: number;
}

export interface ChromaFeatures {
  /** Normalized 12-bin full-range chroma (index 0 = C, ..., 11 = B). */
  fullChroma: Float32Array;
  /** Normalized 12-bin bass chroma strictly below ~250 Hz. */
  bassChroma: Float32Array;
  /** Per-frame L1/L2-normalized 12-bin chromas aligned to STFT frames. */
  frameChromas: Float32Array[];
  /** Per-frame bass 12-bin chromas aligned to STFT frames. */
  frameBassChromas: Float32Array[];
  /** Per-frame tonal+energy weights used during aggregation. */
  frameWeights: Float32Array;
  /** Estimated tuning offset in cents relative to A4 = 440 Hz. */
  tuningCents: number;
  /** Effective frame rate of `frameChromas` in Hz. */
  frameRateHz: number;
  /** Total frame weight; 0 indicates silence / insufficient harmonic energy. */
  totalWeight: number;
}

const DEFAULT_FFT_SIZE = 4096;
const DEFAULT_HOP_SIZE = 2048;
const DEFAULT_F_MIN = 65.40639; // C2
const DEFAULT_F_MAX = 4186.009; // C8
const DEFAULT_BINS_PER_OCTAVE = 36;
const DEFAULT_BASS_MAX_HZ = 250;
const EPS = 1e-10;

// Small bounded kernel cache keyed by rounded tuning (0.5 cent resolution) to avoid
// rebuilding the sparse CQT matrix on every streaming analysis tick.
interface KernelCacheEntry {
  key: string;
  kernel: CqtKernel;
}
const MAX_KERNEL_CACHE = 4;
const kernelCache: KernelCacheEntry[] = [];

function getCachedCqtKernel(
  sampleRate: number,
  fMin: number,
  fMax: number,
  binsPerOctave: number,
  tuningCents: number,
  fftSize: number,
): CqtKernel {
  const qTuning = Math.round(tuningCents * 2) / 2;
  const cacheKey = `${sampleRate}|${fftSize}|${fMin.toFixed(1)}|${fMax.toFixed(1)}|${binsPerOctave}|${qTuning}`;

  for (let i = 0; i < kernelCache.length; i++) {
    if (kernelCache[i].key === cacheKey) {
      return kernelCache[i].kernel;
    }
  }

  const kernel = createCqtKernel(sampleRate, fMin, fMax, binsPerOctave, qTuning, fftSize);
  if (kernelCache.length >= MAX_KERNEL_CACHE) {
    kernelCache.shift();
  }
  kernelCache.push({ key: cacheKey, kernel });
  return kernel;
}

/**
 * Normalize a 12-bin chroma vector in place by its L2 norm.
 * Returns the original norm (0 if silent / NaN).
 */
export function normalizeChromaL2(chroma: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < chroma.length; i++) {
    const v = chroma[i];
    if (Number.isFinite(v) && v > 0) {
      sumSq += v * v;
    } else {
      chroma[i] = 0;
    }
  }
  const norm = Math.sqrt(sumSq);
  if (norm > EPS) {
    const inv = 1 / norm;
    for (let i = 0; i < chroma.length; i++) {
      chroma[i] *= inv;
    }
  }
  return norm;
}

/**
 * Map a CQT frequency (already tuning-corrected when the kernel was shifted)
 * to its nearest equal-temperament pitch class in [0..11] where 0 = C.
 */
function buildCqtPitchClassMap(frequencies: Float32Array, tuningCents: number): Int8Array {
  const n = frequencies.length;
  const map = new Int8Array(n);
  const tuningSemitones = tuningCents / 100;
  for (let i = 0; i < n; i++) {
    const freq = frequencies[i];
    if (freq <= 0) {
      map[i] = 0;
      continue;
    }
    const midi = 69 + 12 * Math.log2(freq / 440) - tuningSemitones;
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    map[i] = pc;
  }
  return map;
}

/**
 * Apply sub-band spectral whitening and local peak emphasis to a CQT magnitude vector.
 * Operates strictly on reusable scratch arrays to keep GC pressure low.
 */
function whitenAndEmphasizeCqt(
  cqtMag: Float32Array,
  logBuf: Float32Array,
  outBuf: Float32Array,
  gamma: number,
  smoothRadius: number,
): void {
  const n = cqtMag.length;

  // 1. Log-compression to tame dynamic range across octaves and loud partials
  for (let i = 0; i < n; i++) {
    const v = cqtMag[i];
    logBuf[i] = v > 0 && Number.isFinite(v) ? Math.log1p(gamma * v) : 0;
  }

  // 2. Local sub-band floor subtraction (whitening) using running window mean
  // Prefix sum makes this O(n) with zero allocations.
  let windowSum = 0;
  const initEnd = Math.min(n - 1, smoothRadius);
  for (let j = 0; j <= initEnd; j++) {
    windowSum += logBuf[j];
  }
  let left = 0;
  let right = initEnd;

  for (let i = 0; i < n; i++) {
    const targetLeft = Math.max(0, i - smoothRadius);
    const targetRight = Math.min(n - 1, i + smoothRadius);
    while (right < targetRight) {
      right++;
      windowSum += logBuf[right];
    }
    while (left < targetLeft) {
      windowSum -= logBuf[left];
      left++;
    }
    const count = right - left + 1;
    const localMean = windowSum / count;
    const whitened = logBuf[i] - localMean * 0.72;
    outBuf[i] = whitened > 0 ? whitened : 0;
  }

  // 3. Soft local peak emphasis (reward harmonic peaks over spectral leakage skirts)
  // Using logBuf as output scratch since whitening is finished.
  for (let i = 0; i < n; i++) {
    const c = outBuf[i];
    if (c <= 0) {
      logBuf[i] = 0;
      continue;
    }
    const prev = i > 0 ? outBuf[i - 1] : 0;
    const next = i < n - 1 ? outBuf[i + 1] : 0;
    if (c >= prev && c >= next) {
      logBuf[i] = c * 1.25;
    } else {
      logBuf[i] = c * 0.65;
    }
  }

  outBuf.set(logBuf);
}

function emptyChromaFeatures(sampleRate: number, hopSize: number): ChromaFeatures {
  return {
    fullChroma: new Float32Array(12),
    bassChroma: new Float32Array(12),
    frameChromas: [],
    frameBassChromas: [],
    frameWeights: new Float32Array(0),
    tuningCents: 0,
    frameRateHz: hopSize > 0 ? sampleRate / hopSize : 0,
    totalWeight: 0,
  };
}

/**
 * Extract tuning-corrected full-range and bass chroma features from mono audio.
 */
export function extractChroma(
  samples: Float32Array,
  sampleRate: number,
  options: ChromaExtractionOptions = {},
): ChromaFeatures {
  const fftSize = options.fftSize ?? DEFAULT_FFT_SIZE;
  const hopSize = options.hopSize ?? DEFAULT_HOP_SIZE;
  const useHpss = options.useHpss ?? true;
  const bassMaxHz = options.bassMaxHz ?? DEFAULT_BASS_MAX_HZ;
  const fMin = options.fMin ?? DEFAULT_F_MIN;
  const fMax = Math.min(options.fMax ?? DEFAULT_F_MAX, sampleRate * 0.45);
  const binsPerOctave = options.binsPerOctave ?? DEFAULT_BINS_PER_OCTAVE;

  if (!samples || samples.length < fftSize || sampleRate <= 0) {
    return emptyChromaFeatures(sampleRate, hopSize);
  }

  // Check energy before allocating STFT buffers
  const rawRms = computeFrameRms(samples);
  if (!Number.isFinite(rawRms) || rawRms < 1e-6) {
    return emptyChromaFeatures(sampleRate, hopSize);
  }

  // 1. Remove sub-bass DC rumble and normalize loudness for consistent whitening gamma
  const hpf = highPassButterworth2(samples, sampleRate, 40);
  const normalized = normalizeRms(hpf, 0.1);

  // 2. STFT analysis
  const stft = computeStft(normalized, fftSize, hopSize);
  if (stft.numFrames === 0) {
    return emptyChromaFeatures(sampleRate, hopSize);
  }

  // Compute frequency band for spectral flatness (roughly 80 Hz – 3500 Hz)
  const binHz = sampleRate / fftSize;

  // 3. Optional HPSS harmonic isolation (skipped in lowPowerMode).
  // Only filter DFT bins that feed CQT, tuning, and spectral flatness (< ~1.1 * fMax),
  // avoiding wasted median-filter work on unused upper-treble bins.
  let harmonicMags: Float32Array[];
  if (useHpss && stft.numFrames >= 5) {
    const maxUsefulHz = Math.max(fMax * 1.1, 3600);
    const hpssBins = Math.min(stft.numBins, Math.ceil(maxUsefulHz / binHz) + 6);
    const hpss = separateHpss(stft.mag, hpssBins, 9, 9);
    harmonicMags = hpss.harmonic;
  } else {
    harmonicMags = stft.mag;
  }

  // 4. Estimate tuning offset on harmonic frames (unless explicitly provided)
  const rawTuning =
    options.tuningCents !== undefined && Number.isFinite(options.tuningCents)
      ? options.tuningCents
      : estimateTuningCents(harmonicMags, sampleRate, fftSize);
  const tuningCents = Math.max(-50, Math.min(50, rawTuning));

  // 5. Build or retrieve cached tuning-shifted sparse CQT kernel
  const kernel = getCachedCqtKernel(
    sampleRate,
    fMin,
    fMax,
    binsPerOctave,
    tuningCents,
    fftSize,
  );
  const pitchClassMap = buildCqtPitchClassMap(kernel.frequencies, tuningCents);

  // Pre-compute octave-balanced weights so neither sub-bass nor shrill overtones dominate
  const numCqtBins = kernel.numBins;
  const binWeights = new Float32Array(numCqtBins);
  let bassEndBin = 0;
  for (let b = 0; b < numCqtBins; b++) {
    const f = kernel.frequencies[b];
    if (f <= bassMaxHz) {
      bassEndBin = b + 1;
    }
    // Gentle mid-range emphasis peaking around 150–1500 Hz
    if (f < 110) {
      binWeights[b] = 0.72;
    } else if (f <= 1600) {
      binWeights[b] = 1.0;
    } else if (f <= 2800) {
      binWeights[b] = 0.78;
    } else {
      binWeights[b] = 0.55;
    }
  }

  const flatStart = Math.max(1, Math.floor(80 / binHz));
  const flatEnd = Math.min(harmonicMags[0].length - 1, Math.ceil(3500 / binHz));

  // 6. Reusable scratch buffers
  const cqtBuf = new Float32Array(numCqtBins);
  const logBuf = new Float32Array(numCqtBins);
  const whitenedBuf = new Float32Array(numCqtBins);
  const fullChroma = new Float32Array(12);
  const bassChroma = new Float32Array(12);
  const frameWeights = new Float32Array(stft.numFrames);
  const frameChromas: Float32Array[] = new Array(stft.numFrames);
  const frameBassChromas: Float32Array[] = new Array(stft.numFrames);

  // Roughly 1 octave (36 bins) smoothing window -> radius 18 (~half octave each side)
  const smoothRadius = Math.max(6, Math.floor(binsPerOctave * 0.5));
  const whiteningGamma = 24.0;

  let totalWeight = 0;
  const frameSlice = new Float32Array(fftSize);

  for (let t = 0; t < stft.numFrames; t++) {
    const startSample = t * hopSize;
    const endSample = Math.min(startSample + fftSize, normalized.length);
    const frameLen = endSample - startSample;
    if (frameLen > 0) {
      frameSlice.fill(0);
      frameSlice.set(normalized.subarray(startSample, endSample), 0);
    }
    const frameRms = frameLen > 0 ? computeFrameRms(frameSlice) : 0;

    const mag = harmonicMags[t];
    const flatness = spectralFlatness(mag, flatStart, flatEnd);
    const tonality = Math.max(0, Math.min(1, 1 - flatness));
    // Suppress silence & broadband noise bursts
    const weight = frameRms > 0.005 ? frameRms * (0.15 + 0.85 * tonality * tonality) : 0;
    frameWeights[t] = weight;

    const fc = new Float32Array(12);
    const fbc = new Float32Array(12);
    frameChromas[t] = fc;
    frameBassChromas[t] = fbc;

    if (weight <= 0) continue;

    applyCqtFrame(mag, kernel, cqtBuf);
    whitenAndEmphasizeCqt(cqtBuf, logBuf, whitenedBuf, whiteningGamma, smoothRadius);

    // Fold whitened CQT into full and bass 12-bin chromas.
    // For bass chroma, emphasize raw fundamental peaks before high whitening flattens them.
    for (let b = 0; b < numCqtBins; b++) {
      const pc = pitchClassMap[b];
      const val = whitenedBuf[b] * binWeights[b];
      if (val > 0) {
        fc[pc] += val;
      }
      if (b < bassEndBin) {
        const bassLog = Math.log1p(12.0 * Math.max(0, cqtBuf[b]));
        const bassVal = 0.55 * bassLog + 0.45 * whitenedBuf[b];
        if (bassVal > 0) {
          fbc[pc] += bassVal;
        }
      }
    }

    // Normalize per-frame chromas softly before accumulating so sudden loud hits don't skew key
    const frameNorm = normalizeChromaL2(fc);
    normalizeChromaL2(fbc);

    if (frameNorm > EPS) {
      for (let pc = 0; pc < 12; pc++) {
        fullChroma[pc] += fc[pc] * weight;
        bassChroma[pc] += fbc[pc] * weight;
      }
      totalWeight += weight;
    }
  }

  normalizeChromaL2(fullChroma);
  normalizeChromaL2(bassChroma);

  return {
    fullChroma,
    bassChroma,
    frameChromas,
    frameBassChromas,
    frameWeights,
    tuningCents,
    frameRateHz: sampleRate / hopSize,
    totalWeight,
  };
}
