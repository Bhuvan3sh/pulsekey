/**
 * Reference-pitch tuning deviation estimator relative to A440 equal temperament.
 * Uses log-magnitude parabolic peak interpolation (110 Hz – 2200 Hz) and a
 * smoothed circular histogram + mode-centered circular mean in [-50, +50] cents.
 */

import { parabolicPeakInterp } from './spectral';

const MIN_FREQ_HZ = 110;
const MAX_FREQ_HZ = 2200;
const HIST_BINS = 100; // 1 cent resolution covering [-50, +50)
const MIN_FRAME_PEAK = 1e-5;
const RELATIVE_PEAK_THRESHOLD = 0.12;
const LOG_EPS = 1e-12;
const MIN_WEIGHT_SUM = 1e-8;
const CENTS_TO_RAD = (Math.PI * 2) / 100;
const MODE_WINDOW_CENTS = 25;

/**
 * Estimates global tuning offset in cents within `[-50, +50]` relative to A4 = 440 Hz.
 * Returns `0` on silence or insufficient tonal peaks.
 */
export function estimateTuningCents(
  magFrames: Float32Array[],
  sampleRate: number,
  fftSize: number
): number {
  if (
    magFrames.length === 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0 ||
    !Number.isInteger(fftSize) ||
    fftSize < 4
  ) {
    return 0;
  }

  const df = sampleRate / fftSize;
  const numBins = (fftSize >> 1) + 1;
  const minBin = Math.max(1, Math.floor(MIN_FREQ_HZ / df));
  const maxBin = Math.min(numBins - 2, Math.ceil(MAX_FREQ_HZ / df));
  if (minBin >= maxBin) {
    return 0;
  }

  const histogram = new Float64Array(HIST_BINS);
  const peakDevs: number[] = [];
  const peakWeights: number[] = [];

  for (let t = 0; t < magFrames.length; t++) {
    const frame = magFrames[t];
    const limit = Math.min(maxBin, frame.length - 2);
    if (minBin >= limit) {
      continue;
    }

    let frameMax = 0;
    for (let k = minBin; k <= limit; k++) {
      const v = frame[k];
      if (Number.isFinite(v) && v > frameMax) {
        frameMax = v;
      }
    }
    if (frameMax < MIN_FRAME_PEAK) {
      continue;
    }

    const absThresh = Math.max(MIN_FRAME_PEAK, frameMax * RELATIVE_PEAK_THRESHOLD);

    for (let k = minBin; k <= limit; k++) {
      const y1 = frame[k];
      if (!Number.isFinite(y1) || y1 < absThresh) {
        continue;
      }
      const y0 = frame[k - 1];
      const y2 = frame[k + 1];
      if (!Number.isFinite(y0) || !Number.isFinite(y2)) {
        continue;
      }
      if (y1 <= y0 || y1 < y2) {
        continue;
      }

      // Log-magnitude parabola matches Hann main lobe far better than linear magnitude
      const ly0 = Math.log(Math.max(y0, LOG_EPS));
      const ly1 = Math.log(Math.max(y1, LOG_EPS));
      const ly2 = Math.log(Math.max(y2, LOG_EPS));
      const { delta } = parabolicPeakInterp(ly0, ly1, ly2);
      const freq = (k + delta) * df;
      if (freq < MIN_FREQ_HZ || freq > MAX_FREQ_HZ) {
        continue;
      }

      const midi = 69 + 12 * Math.log2(freq / 440);
      let devCents = (midi - Math.round(midi)) * 100;
      if (devCents >= 50) {
        devCents -= 100;
      } else if (devCents < -50) {
        devCents += 100;
      }

      const weight = y1;
      peakDevs.push(devCents);
      peakWeights.push(weight);

      const centerIdx = Math.floor(devCents + 50) % HIST_BINS;
      const prevIdx = (centerIdx - 1 + HIST_BINS) % HIST_BINS;
      const nextIdx = (centerIdx + 1) % HIST_BINS;
      histogram[prevIdx] += 0.25 * weight;
      histogram[centerIdx] += 0.5 * weight;
      histogram[nextIdx] += 0.25 * weight;
    }
  }

  let modeIdx = 0;
  let modeWeight = 0;
  for (let i = 0; i < HIST_BINS; i++) {
    if (histogram[i] > modeWeight) {
      modeWeight = histogram[i];
      modeIdx = i;
    }
  }
  if (modeWeight <= MIN_WEIGHT_SUM) {
    return 0;
  }

  const modeCents = modeIdx - 49.5;
  let sinSum = 0;
  let cosSum = 0;
  let totalW = 0;

  for (let i = 0; i < peakDevs.length; i++) {
    const dev = peakDevs[i];
    let diff = dev - modeCents;
    if (diff > 50) {
      diff -= 100;
    } else if (diff < -50) {
      diff += 100;
    }
    if (Math.abs(diff) <= MODE_WINDOW_CENTS) {
      const w = peakWeights[i];
      const angle = dev * CENTS_TO_RAD;
      sinSum += w * Math.sin(angle);
      cosSum += w * Math.cos(angle);
      totalW += w;
    }
  }

  if (totalW <= MIN_WEIGHT_SUM) {
    return 0;
  }

  const result = Math.atan2(sinSum, cosSum) / CENTS_TO_RAD;
  if (!Number.isFinite(result)) {
    return 0;
  }
  if (result < -50) {
    return -50;
  }
  return result > 50 ? 50 : result;
}
