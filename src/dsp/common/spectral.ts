/**
 * STFT computation, frame energy, spectral flatness, and parabolic peak interpolation.
 * Reuses internal FFT and scratch buffers to minimize GC pressure.
 */

import { FFT, hannWindow } from './fft';

export interface StftResult {
  mag: Float32Array[];
  phase: Float32Array[];
  numFrames: number;
  numBins: number;
  fftSize: number;
  hopSize: number;
}

const LOG_EPS = 1e-12;
const ENERGY_EPS = 1e-24;
const PARABOLIC_DENOM_EPS = 1e-12;

/**
 * Computes the Short-Time Fourier Transform (magnitude and phase spectrograms).
 * Frames use a periodic Hann window unless a custom window is supplied.
 */
export function computeStft(
  samples: Float32Array,
  fftSize: number,
  hopSize: number,
  window?: Float32Array
): StftResult {
  if (!Number.isInteger(fftSize) || fftSize < 2 || (fftSize & (fftSize - 1)) !== 0) {
    throw new RangeError(`fftSize must be a power of 2 >= 2, received ${fftSize}`);
  }
  if (!Number.isInteger(hopSize) || hopSize < 1) {
    throw new RangeError(`hopSize must be a positive integer, received ${hopSize}`);
  }

  const numBins = (fftSize >> 1) + 1;
  if (samples.length < fftSize) {
    return {
      mag: [],
      phase: [],
      numFrames: 0,
      numBins,
      fftSize,
      hopSize,
    };
  }

  const win = window && window.length >= fftSize ? window : hannWindow(fftSize);
  const numFrames = Math.floor((samples.length - fftSize) / hopSize) + 1;
  const fft = new FFT(fftSize);
  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);

  const mag = new Array<Float32Array>(numFrames);
  const phase = new Array<Float32Array>(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const offset = f * hopSize;
    for (let i = 0; i < fftSize; i++) {
      const s = samples[offset + i];
      real[i] = Number.isFinite(s) ? s * win[i] : 0;
      imag[i] = 0;
    }

    fft.forward(real, imag);

    const frameMag = new Float32Array(numBins);
    const framePhase = new Float32Array(numBins);
    for (let k = 0; k < numBins; k++) {
      const re = real[k];
      const im = imag[k];
      frameMag[k] = Math.sqrt(re * re + im * im);
      framePhase[k] = Math.atan2(im, re);
    }
    mag[f] = frameMag;
    phase[f] = framePhase;
  }

  return {
    mag,
    phase,
    numFrames,
    numBins,
    fftSize,
    hopSize,
  };
}

/**
 * Computes root-mean-square energy of a time-domain frame.
 */
export function computeFrameRms(frame: Float32Array): number {
  const n = frame.length;
  if (n === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = frame[i];
    if (Number.isFinite(v)) {
      sumSq += v * v;
    }
  }
  return Math.sqrt(sumSq / n);
}

/**
 * Computes Wiener entropy (spectral flatness) over `[startBin, endBin)`.
 * Returns values in `[0, 1]` where `0` is strongly tonal and `1` is flat/noise-like.
 */
export function spectralFlatness(
  mag: Float32Array,
  startBin = 0,
  endBin = mag.length
): number {
  const lo = Math.max(0, Math.floor(startBin));
  const hi = Math.min(mag.length, Math.floor(endBin));
  const n = hi - lo;
  if (n <= 0) {
    return 1;
  }

  let logSum = 0;
  let arithSum = 0;
  for (let i = lo; i < hi; i++) {
    const raw = mag[i];
    const v = Number.isFinite(raw) && raw > 0 ? raw : 0;
    arithSum += v;
    logSum += Math.log(v > LOG_EPS ? v : LOG_EPS);
  }

  const arithMean = arithSum / n;
  if (arithMean <= LOG_EPS) {
    return 1;
  }
  const geomMean = Math.exp(logSum / n);
  const ratio = geomMean / arithMean;
  if (!Number.isFinite(ratio)) {
    return 1;
  }
  if (ratio < 0) {
    return 0;
  }
  return ratio > 1 ? 1 : ratio;
}

/**
 * Fits a parabola through three equally spaced points `(y0, y1, y2)` centered at `0`.
 * Returns the sub-bin offset `delta` clamped to `[-0.5, 0.5]` and interpolated peak `value`.
 */
export function parabolicPeakInterp(
  y0: number,
  y1: number,
  y2: number
): { delta: number; value: number } {
  if (!Number.isFinite(y0) || !Number.isFinite(y1) || !Number.isFinite(y2)) {
    return { delta: 0, value: Number.isFinite(y1) ? y1 : 0 };
  }
  const denom = y0 - 2 * y1 + y2;
  if (!Number.isFinite(denom) || Math.abs(denom) < PARABOLIC_DENOM_EPS) {
    return { delta: 0, value: y1 };
  }
  let delta = (0.5 * (y0 - y2)) / denom;
  if (!Number.isFinite(delta)) {
    return { delta: 0, value: y1 };
  }
  if (delta < -0.5) {
    delta = -0.5;
  } else if (delta > 0.5) {
    delta = 0.5;
  }
  const value = y1 - 0.25 * (y0 - y2) * delta;
  return {
    delta,
    value: Number.isFinite(value) && value >= -ENERGY_EPS ? value : y1,
  };
}
