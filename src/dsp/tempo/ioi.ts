import { parabolicPeakInterp } from '../common/spectral';

interface OnsetPeak {
  timeSec: number;
  strength: number;
}

function pickOnsetPeaks(envelope: Float32Array, odfRateHz: number): OnsetPeak[] {
  const n = envelope.length;
  if (n < 5) return [];

  let sum = 0;
  let sqSum = 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(envelope[i]) && envelope[i] > 0 ? envelope[i] : 0;
    sum += v;
    sqSum += v * v;
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sqSum / n - mean * mean));
  if (std <= 1e-6 && mean <= 1e-6) return [];

  const minGlobal = Math.max(0.08, mean + 0.35 * std);
  const halfWin = Math.max(2, Math.round(0.16 * odfRateHz));
  const minSepFrames = Math.max(2, Math.round(0.085 * odfRateHz));

  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(envelope[i]) && envelope[i] > 0 ? envelope[i] : 0;
    prefix[i + 1] = prefix[i] + v;
  }

  const peaks: OnsetPeak[] = [];
  let lastFrame = -minSepFrames;

  for (let i = 1; i < n - 1; i++) {
    const curr = envelope[i];
    if (!Number.isFinite(curr) || curr < minGlobal) continue;
    if (curr < envelope[i - 1] || curr <= envelope[i + 1]) continue;

    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    const localMean = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    if (curr < localMean + 0.25 * std) continue;

    if (i - lastFrame < minSepFrames) {
      if (peaks.length > 0 && curr > peaks[peaks.length - 1].strength) {
        const refined = parabolicPeakInterp(envelope[i - 1], curr, envelope[i + 1]);
        peaks[peaks.length - 1] = {
          timeSec: (i + refined.delta) / odfRateHz,
          strength: curr,
        };
        lastFrame = i;
      }
      continue;
    }

    const refined = parabolicPeakInterp(envelope[i - 1], curr, envelope[i + 1]);
    peaks.push({
      timeSec: (i + refined.delta) / odfRateHz,
      strength: curr,
    });
    lastFrame = i;
  }

  return peaks;
}

function accumulateGaussian(
  hist: Float32Array,
  bpmGrid: Float32Array,
  minBpm: number,
  maxBpm: number,
  step: number,
  candidateBpm: number,
  weight: number,
): void {
  if (candidateBpm < minBpm - 3 || candidateBpm > maxBpm + 3 || weight <= 0) return;
  const sigma = Math.max(0.75, 0.015 * candidateBpm);
  const invTwoSigmaSq = 1 / (2 * sigma * sigma);
  const radius = Math.ceil((3 * sigma) / step);
  const centerIdx = Math.round((candidateBpm - minBpm) / step);
  const lo = Math.max(0, centerIdx - radius);
  const hi = Math.min(bpmGrid.length - 1, centerIdx + radius);

  for (let i = lo; i <= hi; i++) {
    const diff = bpmGrid[i] - candidateBpm;
    hist[i] += weight * Math.exp(-diff * diff * invTwoSigmaSq);
  }
}

/**
 * Adaptive peak-picking inter-onset interval (IOI) histogram covering direct, 2-beat,
 * and 3-beat intervals with soft Gaussian smoothing, blended with a phase-invariant
 * onset-peak comb resonator evaluated on `bpmGrid`.
 */
export function computeIoiTempoScores(
  envelope: Float32Array,
  odfRateHz: number,
  bpmGrid: Float32Array,
): Float32Array {
  const numBpm = bpmGrid.length;
  const out = new Float32Array(numBpm);
  if (envelope.length < 16 || numBpm < 2 || !Number.isFinite(odfRateHz) || odfRateHz <= 0) {
    return out;
  }

  const peaks = pickOnsetPeaks(envelope, odfRateHz);
  if (peaks.length < 3) return out;

  const minBpm = bpmGrid[0];
  const maxBpm = bpmGrid[numBpm - 1];
  const step = Math.max(1e-4, bpmGrid[1] - bpmGrid[0]);

  const ioiHist = new Float32Array(numBpm);
  const maxLookahead = 6;
  const maxIoiSec = 4.2;
  const minIoiSec = 60 / (maxBpm + 10);

  for (let i = 0; i < peaks.length; i++) {
    const p1 = peaks[i];
    const limit = Math.min(peaks.length, i + 1 + maxLookahead);
    for (let j = i + 1; j < limit; j++) {
      const p2 = peaks[j];
      const dt = p2.timeSec - p1.timeSec;
      if (dt < minIoiSec) continue;
      if (dt > maxIoiSec) break;

      const pairWeight = Math.sqrt(p1.strength * p2.strength) / (1 + 0.25 * (j - i - 1));

      // Direct inter-onset interval (1-beat / primary tempo).
      accumulateGaussian(ioiHist, bpmGrid, minBpm, maxBpm, step, 60 / dt, pairWeight);

      // 2-beat and 3-beat intervals contribute gently when dt represents a slower span.
      if (dt >= 0.72) {
        accumulateGaussian(ioiHist, bpmGrid, minBpm, maxBpm, step, 120 / dt, pairWeight * 0.35);
      }
      if (dt >= 1.15) {
        accumulateGaussian(ioiHist, bpmGrid, minBpm, maxBpm, step, 180 / dt, pairWeight * 0.16);
      }
    }
  }

  // Lightweight phase-invariant comb resonator directly on sub-frame peak timestamps.
  const comb = new Float32Array(numBpm);
  const numPeaks = peaks.length;
  const twoPi = Math.PI * 2;
  let maxIoi = 0;
  let maxComb = 0;

  for (let b = 0; b < numBpm; b++) {
    if (ioiHist[b] > maxIoi) maxIoi = ioiHist[b];

    const freqHz = bpmGrid[b] / 60;
    const ang = twoPi * freqHz;
    let re = 0;
    let im = 0;
    let totalW = 0;
    for (let i = 0; i < numPeaks; i++) {
      const p = peaks[i];
      const theta = ang * p.timeSec;
      re += p.strength * Math.cos(theta);
      im -= p.strength * Math.sin(theta);
      totalW += p.strength;
    }
    const cVal = totalW > 0 ? Math.sqrt(re * re + im * im) / totalW : 0;
    comb[b] = cVal;
    if (cVal > maxComb) maxComb = cVal;
  }

  const invIoi = maxIoi > 1e-9 ? 1 / maxIoi : 0;
  const invComb = maxComb > 1e-9 ? 1 / maxComb : 0;

  let maxOut = 0;
  for (let b = 0; b < numBpm; b++) {
    const score = 0.58 * ioiHist[b] * invIoi + 0.42 * comb[b] * invComb;
    out[b] = score;
    if (score > maxOut) maxOut = score;
  }

  if (maxOut > 1e-9) {
    const invOut = 1 / maxOut;
    for (let b = 0; b < numBpm; b++) {
      out[b] *= invOut;
    }
  }

  return out;
}
