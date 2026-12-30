import { parabolicPeakInterp } from '../common/spectral';

export interface BeatTrackResult {
  beatTimesSec: number[];
  refinedBpm: number;
  consistency: number;
  beatPeriodSec: number;
}

function buildLocalScore(envelope: Float32Array, periodFrames: number): Float32Array {
  const n = envelope.length;
  const sigma = Math.max(0.7, Math.min(2.5, periodFrames / 32));
  const half = Math.max(1, Math.ceil(sigma * 3));
  const kernelLen = 2 * half + 1;
  const kernel = new Float32Array(kernelLen);
  let kSum = 0;
  for (let i = -half; i <= half; i++) {
    const w = Math.exp((-0.5 * i * i) / (sigma * sigma));
    kernel[i + half] = w;
    kSum += w;
  }
  const invSum = kSum > 0 ? 1 / kSum : 1;
  for (let i = 0; i < kernelLen; i++) kernel[i] *= invSum;

  const localScore = new Float32Array(n);
  let maxVal = 0;
  for (let t = 0; t < n; t++) {
    let acc = 0;
    const kStart = Math.max(-half, -t);
    const kEnd = Math.min(half, n - 1 - t);
    for (let k = kStart; k <= kEnd; k++) {
      const v = envelope[t + k];
      if (Number.isFinite(v) && v > 0) acc += v * kernel[k + half];
    }
    localScore[t] = acc;
    if (acc > maxVal) maxVal = acc;
  }

  if (maxVal > 1e-9) {
    const invMax = 1 / maxVal;
    for (let t = 0; t < n; t++) localScore[t] *= invMax;
  }
  return localScore;
}

function refineBeatFrame(envelope: Float32Array, frame: number): number {
  const n = envelope.length;
  let best = frame;
  const lo = Math.max(1, frame - 1);
  const hi = Math.min(n - 2, frame + 1);
  for (let i = lo; i <= hi; i++) {
    if (envelope[i] > envelope[best]) best = i;
  }
  if (best >= 1 && best < n - 1) {
    const y0 = envelope[best - 1];
    const y1 = envelope[best];
    const y2 = envelope[best + 1];
    if (y1 >= y0 && y1 >= y2) {
      const interp = parabolicPeakInterp(y0, y1, y2);
      return best + Math.max(-0.5, Math.min(0.5, interp.delta));
    }
  }
  return best;
}

/**
 * Ellis (2007) dynamic-programming beat tracker seeded by `targetBpm`.
 * Uses median + trimmed-mean inter-beat interval for 0.1 BPM precision.
 */
export function trackBeatsEllis(
  envelope: Float32Array,
  odfRateHz: number,
  targetBpm: number,
  tightness = 100,
): BeatTrackResult {
  const safeTarget = Number.isFinite(targetBpm) && targetBpm > 0 ? targetBpm : 120;
  const fallbackPeriodSec = 60 / safeTarget;
  const n = envelope.length;

  if (n < 8 || !Number.isFinite(odfRateHz) || odfRateHz <= 0) {
    return {
      beatTimesSec: [],
      refinedBpm: Math.round(safeTarget * 10) / 10,
      consistency: 0,
      beatPeriodSec: fallbackPeriodSec,
    };
  }

  const periodFrames = (60 / safeTarget) * odfRateHz;
  if (!Number.isFinite(periodFrames) || periodFrames < 2 || periodFrames * 1.5 >= n) {
    return {
      beatTimesSec: [],
      refinedBpm: Math.round(safeTarget * 10) / 10,
      consistency: 0,
      beatPeriodSec: fallbackPeriodSec,
    };
  }

  const localScore = buildLocalScore(envelope, periodFrames);
  const minD = Math.max(1, Math.round(periodFrames * 0.5));
  const maxD = Math.min(n - 1, Math.round(periodFrames * 2.0));

  const txwt = new Float32Array(maxD + 1);
  for (let d = minD; d <= maxD; d++) {
    const lr = Math.log(d / periodFrames);
    txwt[d] = -tightness * lr * lr;
  }

  const cumScore = new Float32Array(n);
  const backlink = new Int32Array(n);
  backlink.fill(-1);

  for (let t = 0; t < n; t++) {
    const maxOffset = Math.min(t, maxD);
    let bestPrev = -1;
    let bestScore = -Infinity;

    if (maxOffset >= minD) {
      for (let d = minD; d <= maxOffset; d++) {
        const candidate = cumScore[t - d] + txwt[d];
        if (candidate > bestScore) {
          bestScore = candidate;
          bestPrev = t - d;
        }
      }
    }

    if (bestPrev >= 0 && bestScore > 0) {
      cumScore[t] = localScore[t] + bestScore;
      backlink[t] = bestPrev;
    } else {
      cumScore[t] = localScore[t];
      backlink[t] = -1;
    }
  }

  // Pick ending beat in the last ~2 periods with strong cumulative score.
  const tailStart = Math.max(0, n - Math.round(periodFrames * 2));
  let tailMax = -Infinity;
  for (let t = tailStart; t < n; t++) {
    if (cumScore[t] > tailMax) tailMax = cumScore[t];
  }

  let endBeat = n - 1;
  let bestEndScore = -Infinity;
  for (let t = tailStart; t < n; t++) {
    if (cumScore[t] >= tailMax * 0.9 && cumScore[t] > bestEndScore) {
      bestEndScore = cumScore[t];
      endBeat = t;
    }
  }

  const beatFrames: number[] = [];
  let cursor = endBeat;
  const maxSteps = Math.ceil(n / Math.max(1, minD)) + 2;
  let steps = 0;
  while (cursor >= 0 && steps < maxSteps) {
    beatFrames.push(cursor);
    cursor = backlink[cursor];
    steps++;
  }
  beatFrames.reverse();

  const beatTimesSec: number[] = new Array(beatFrames.length);
  let onsetHitSum = 0;
  for (let i = 0; i < beatFrames.length; i++) {
    const rawIdx = beatFrames[i];
    const refinedFrame = refineBeatFrame(envelope, rawIdx);
    beatTimesSec[i] = refinedFrame / odfRateHz;
    onsetHitSum += localScore[rawIdx];
  }

  if (beatTimesSec.length < 3) {
    return {
      beatTimesSec,
      refinedBpm: Math.round(safeTarget * 10) / 10,
      consistency: 0,
      beatPeriodSec: fallbackPeriodSec,
    };
  }

  // Filter outlier IBIs caused by breaks or double/half-time slips.
  const ibis: number[] = [];
  for (let i = 1; i < beatTimesSec.length; i++) {
    const dt = beatTimesSec[i] - beatTimesSec[i - 1];
    if (dt >= fallbackPeriodSec * 0.65 && dt <= fallbackPeriodSec * 1.35) {
      ibis.push(dt);
    }
  }

  if (ibis.length < 2) {
    return {
      beatTimesSec,
      refinedBpm: Math.round(safeTarget * 10) / 10,
      consistency: 0.15,
      beatPeriodSec: fallbackPeriodSec,
    };
  }

  ibis.sort((a, b) => a - b);
  const mid = ibis.length >> 1;
  const medianIbi =
    ibis.length % 2 === 1 ? ibis[mid] : 0.5 * (ibis[mid - 1] + ibis[mid]);

  let trimmedSum = 0;
  const trimCount = ibis.length >= 6 ? Math.floor(ibis.length * 0.15) : 0;
  const start = trimCount;
  const end = ibis.length - trimCount;
  for (let i = start; i < end; i++) trimmedSum += ibis[i];
  const trimmedMeanIbi = trimmedSum / Math.max(1, end - start);

  const beatPeriodSec = 0.5 * medianIbi + 0.5 * trimmedMeanIbi;
  const refinedBpm = Math.round((60 / beatPeriodSec) * 10) / 10;

  // Consistency combines IBI regularity (low CV) with beat-aligned onset strength.
  let varSum = 0;
  for (let i = 0; i < ibis.length; i++) {
    const diff = ibis[i] - beatPeriodSec;
    varSum += diff * diff;
  }
  const cv = Math.sqrt(varSum / ibis.length) / Math.max(1e-6, beatPeriodSec);
  const regularity = Math.exp(-cv * 7.5);
  const avgOnsetScore = Math.min(1, (onsetHitSum / beatFrames.length) * 1.45);
  const coverage = Math.min(1, ibis.length / Math.max(1, beatTimesSec.length - 1));
  const consistency = Math.max(
    0,
    Math.min(1, (0.55 * regularity + 0.45 * avgOnsetScore) * (0.6 + 0.4 * coverage)),
  );

  return {
    beatTimesSec,
    refinedBpm,
    consistency,
    beatPeriodSec,
  };
}
