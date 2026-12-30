import { MAX_BPM, MIN_BPM, SILENCE_RMS_THRESHOLD } from '../../shared/constants';
import type { TempoCandidate, TempoEstimate, TempoStability } from '../../shared/types';
import { parabolicPeakInterp } from '../common/spectral';
import { computeTempoAutocorrelation } from './autocorrelation';
import { trackBeatsEllis } from './beat-tracker';
import { computeIoiTempoScores } from './ioi';
import { computeOnsetEnvelope } from './onset';
import { computeFourierTempogram } from './tempogram';

export interface TempoEstimatorOptions {
  lowPowerMode?: boolean;
  useHpss?: boolean;
  minBpm?: number;
  maxBpm?: number;
  preferredCenterBpm?: number;
}

interface TempoFusionResult {
  bpmGrid: Float32Array;
  acfScores: Float32Array;
  rawScores: Float32Array;
  combinedScores: Float32Array;
  bestBpm: number;
  bestScore: number;
  bestIdx: number;
}

const DEFAULT_PRIOR_CENTER_BPM = 120;
const PRIOR_SIGMA_OCTAVES = 0.6;
const MIN_AUDIO_SECONDS = 2.0;

const WEIGHT_ACF = 0.42;
const WEIGHT_TEMPOGRAM = 0.33;
const WEIGHT_IOI = 0.25;

function emptyEstimate(): TempoEstimate {
  return {
    bpm: 0,
    confidence: 0,
    stability: 'unknown',
    candidates: [],
    altHalfBpm: 0,
    altDoubleBpm: 0,
    beatPeriodSec: 0,
    nextBeatTimeMs: null,
    ibiCount: 0,
    windowBpms: [],
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function computeRms(samples: Float32Array): number {
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (Number.isFinite(s)) {
      sumSq += s * s;
      count++;
    }
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function perceptualPrior(bpm: number, centerBpm: number): number {
  const oct = Math.log2(bpm / centerBpm);
  return Math.exp((-0.5 * oct * oct) / (PRIOR_SIGMA_OCTAVES * PRIOR_SIGMA_OCTAVES));
}

function refinePeakBpm(bpmGrid: Float32Array, scores: Float32Array, idx: number): number {
  if (idx <= 0 || idx >= scores.length - 1) return bpmGrid[idx];
  const step = bpmGrid[1] - bpmGrid[0];
  const interp = parabolicPeakInterp(scores[idx - 1], scores[idx], scores[idx + 1]);
  const delta = Math.max(-0.5, Math.min(0.5, interp.delta));
  return bpmGrid[idx] + delta * step;
}

function sampleScoreAtBpm(bpmGrid: Float32Array, scores: Float32Array, bpm: number): number {
  const minBpm = bpmGrid[0];
  const maxBpm = bpmGrid[bpmGrid.length - 1];
  if (bpm < minBpm || bpm > maxBpm) return 0;
  const step = bpmGrid[1] - bpmGrid[0];
  const exactIdx = (bpm - minBpm) / step;
  const lo = Math.floor(exactIdx);
  const hi = Math.min(bpmGrid.length - 1, lo + 1);
  const frac = exactIdx - lo;
  return scores[lo] * (1 - frac) + scores[hi] * frac;
}

function fuseTempoEvidence(
  envelope: Float32Array,
  odfRateHz: number,
  minBpm: number,
  maxBpm: number,
  priorCenterBpm: number,
): TempoFusionResult {
  const acf = computeTempoAutocorrelation(envelope, odfRateHz, minBpm, maxBpm);
  const { bpmGrid } = acf;
  const tempogram = computeFourierTempogram(envelope, odfRateHz, bpmGrid);
  const ioi = computeIoiTempoScores(envelope, odfRateHz, bpmGrid);

  const n = bpmGrid.length;
  const rawScores = new Float32Array(n);
  const combinedScores = new Float32Array(n);

  let bestIdx = 0;
  let bestScore = 0;

  for (let i = 0; i < n; i++) {
    const raw = WEIGHT_ACF * acf.scores[i] + WEIGHT_TEMPOGRAM * tempogram[i] + WEIGHT_IOI * ioi[i];
    const prior = perceptualPrior(bpmGrid[i], priorCenterBpm);
    const combined = raw * prior;
    rawScores[i] = raw;
    combinedScores[i] = combined;
    if (combined > bestScore) {
      bestScore = combined;
      bestIdx = i;
    }
  }

  const bestBpm = bestScore > 1e-8 ? refinePeakBpm(bpmGrid, combinedScores, bestIdx) : 0;
  return { bpmGrid, acfScores: acf.scores, rawScores, combinedScores, bestBpm, bestScore, bestIdx };
}

function localMaxAroundBpm(
  bpmGrid: Float32Array,
  scores: Float32Array,
  targetBpm: number,
  toleranceRatio = 0.02,
): { bpm: number; score: number; idx: number } {
  const minTarget = targetBpm * (1 - toleranceRatio);
  const maxTarget = targetBpm * (1 + toleranceRatio);
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < bpmGrid.length; i++) {
    const b = bpmGrid[i];
    if (b < minTarget || b > maxTarget) continue;
    if (scores[i] > bestScore) {
      bestScore = scores[i];
      bestIdx = i;
    }
  }
  if (bestIdx < 0) return { bpm: targetBpm, score: 0, idx: -1 };
  return {
    bpm: refinePeakBpm(bpmGrid, scores, bestIdx),
    score: bestScore,
    idx: bestIdx,
  };
}

/**
 * Measures the odd-beat vs even-beat strength ratio of the kick+snare percussive anchor
 * envelope at `bpm`. On true tempos (including pop/EDM verses with kick on 1&3 and snare
 * on 2&4, and fast DnB breaks), both beat parities carry strong drum accents (~0.72-0.99).
 * On false double-time picks driven by busy 8th-note hi-hats over a slow groove, one parity
 * holds the kicks/snares while the other holds mostly hats (~0.35-0.55).
 */
function drumBeatParityRatio(envelope: Float32Array, odfRateHz: number, bpm: number): number {
  const n = envelope.length;
  const periodFrames = (60 / bpm) * odfRateHz;
  const twoPeriod = 2 * periodFrames;
  if (n < twoPeriod * 2 || periodFrames < 2) {
    return 1;
  }

  // Search phase in [0, 2T) to align the stronger beat parity as "even".
  const steps = Math.max(8, Math.round(twoPeriod));
  const halfTol = Math.max(1, Math.min(3, Math.round(0.025 * odfRateHz)));
  let bestPhase = 0;
  let bestSum = -1;

  for (let s = 0; s < steps; s++) {
    const phi = (s / steps) * twoPeriod;
    let sum = 0;
    for (let k = 0; ; k++) {
      const center = Math.round(phi + k * twoPeriod);
      if (center >= n) break;
      let localMax = 0;
      const lo = Math.max(0, center - halfTol);
      const hi = Math.min(n - 1, center + halfTol);
      for (let j = lo; j <= hi; j++) {
        if (envelope[j] > localMax) localMax = envelope[j];
      }
      sum += localMax;
    }
    if (sum > bestSum) {
      bestSum = sum;
      bestPhase = phi;
    }
  }

  let evenSum = 0;
  let oddSum = 0;
  let pairs = 0;
  for (let k = 0; ; k++) {
    const evenCenter = Math.round(bestPhase + k * twoPeriod);
    const oddCenter = Math.round(bestPhase + k * twoPeriod + periodFrames);
    if (oddCenter >= n) break;
    let evenMax = 0;
    let oddMax = 0;
    for (let d = -halfTol; d <= halfTol; d++) {
      const eIdx = evenCenter + d;
      if (eIdx >= 0 && eIdx < n && envelope[eIdx] > evenMax) evenMax = envelope[eIdx];
      const oIdx = oddCenter + d;
      if (oIdx >= 0 && oIdx < n && envelope[oIdx] > oddMax) oddMax = envelope[oIdx];
    }
    evenSum += evenMax;
    oddSum += oddMax;
    pairs++;
  }

  if (pairs < 2 || evenSum <= 1e-6) {
    return 1;
  }
  return oddSum / evenSum;
}

/**
 * Resolves false double-time picks caused by busy 8th-note hi-hats on slow grooves
 * (e.g., boom-bap at 68/76/84 BPM) using beat-phase parity of the percussive kick+snare
 * anchor envelope (30-280 Hz body + 900-3200 Hz snare/clap snap).
 * Immune to sustained 2-beat basslines and kick(1,3)/snare(2,4) pop/EDM verses.
 */
function resolveLowBandOctave(
  fusion: TempoFusionResult,
  lowBandEnvelope: Float32Array,
  odfRateHz: number,
  minBpm: number,
  maxBpm: number,
): { bpm: number; score: number; idx: number } {
  const primary = {
    bpm: fusion.bestBpm,
    score: fusion.bestScore,
    idx: fusion.bestIdx,
  };
  const halfBpm = primary.bpm * 0.5;
  if (halfBpm < minBpm || lowBandEnvelope.length < 16) {
    return primary;
  }

  // Only inspect half-time when full-band ACF itself confirms strong periodicity at 0.5x.
  const fullHalf = localMaxAroundBpm(fusion.bpmGrid, fusion.acfScores, halfBpm, 0.025);
  if (fullHalf.score < 0.55) {
    return primary;
  }

  const drumAcf = computeTempoAutocorrelation(lowBandEnvelope, odfRateHz, minBpm, maxBpm);
  const drumAtHalf = localMaxAroundBpm(drumAcf.bpmGrid, drumAcf.scores, halfBpm, 0.025);
  if (drumAtHalf.score < 0.7) {
    return primary;
  }

  const parity = drumBeatParityRatio(lowBandEnvelope, odfRateHz, primary.bpm);
  // Real 120–134 BPM house/pop/reggaeton/Bollywood grooves often have asymmetric kick vs clap
  // loudness (parity 0.27–0.62) — never falsely halve them into 60–67 BPM unless the odd beats
  // are almost completely devoid of kick/snare energy (parity <= 0.18).
  const parityThreshold = halfBpm >= 67.5 ? 0.6 : 0.18;
  if (parity <= parityThreshold) {
    const refinedHalf = localMaxAroundBpm(fusion.bpmGrid, fusion.acfScores, halfBpm, 0.025);
    if (refinedHalf.idx >= 0) {
      return {
        bpm: refinedHalf.bpm,
        score: fusion.combinedScores[refinedHalf.idx],
        idx: refinedHalf.idx,
      };
    }
  }

  return primary;
}

function classifyRelation(
  bpm: number,
  primaryBpm: number,
): TempoCandidate['relation'] {
  const ratio = bpm / primaryBpm;
  if (Math.abs(ratio - 1) <= 0.04) return 'primary';
  if (Math.abs(ratio - 0.5) <= 0.05) return 'half';
  if (Math.abs(ratio - 2.0) <= 0.05) return 'double';
  if (Math.abs(ratio - 1.5) <= 0.05) return 'three_half';
  if (Math.abs(ratio - 2 / 3) <= 0.05) return 'two_third';
  return 'other';
}

function buildTopCandidates(
  fusion: TempoFusionResult,
  primaryBpm: number,
  minBpm: number,
  maxBpm: number,
): TempoCandidate[] {
  const { bpmGrid, combinedScores } = fusion;
  const scored: Array<{ bpm: number; score: number; relation: TempoCandidate['relation'] }> = [];

  const pushUnique = (
    bpm: number,
    score: number,
    relation: TempoCandidate['relation'],
  ): void => {
    if (bpm < minBpm || bpm > maxBpm || score <= 1e-6) return;
    const existing = scored.find((c) => Math.abs(c.bpm - bpm) / Math.max(1, bpm) < 0.035);
    if (existing) {
      if (score > existing.score) {
        existing.bpm = bpm;
        existing.score = score;
        existing.relation = relation;
      }
      return;
    }
    scored.push({ bpm, score, relation });
  };

  // Primary plus explicit harmonic family candidates (0.5x, 2x, 3/2x, 2/3x).
  const primaryScore = Math.max(
    fusion.bestScore,
    sampleScoreAtBpm(bpmGrid, combinedScores, primaryBpm),
  );
  pushUnique(primaryBpm, primaryScore, 'primary');

  const harmonics: Array<{ mult: number; relation: TempoCandidate['relation'] }> = [
    { mult: 0.5, relation: 'half' },
    { mult: 2.0, relation: 'double' },
    { mult: 1.5, relation: 'three_half' },
    { mult: 2 / 3, relation: 'two_third' },
  ];

  for (const h of harmonics) {
    const hBpm = primaryBpm * h.mult;
    if (hBpm >= minBpm && hBpm <= maxBpm) {
      const hScore = sampleScoreAtBpm(bpmGrid, combinedScores, hBpm);
      pushUnique(hBpm, hScore, h.relation);
    }
  }

  // Also include the strongest non-harmonic local peaks.
  for (let i = 1; i < combinedScores.length - 1; i++) {
    const s = combinedScores[i];
    if (s <= 0.15 * primaryScore) continue;
    if (s >= combinedScores[i - 1] && s > combinedScores[i + 1]) {
      const peakBpm = refinePeakBpm(bpmGrid, combinedScores, i);
      pushUnique(peakBpm, s, classifyRelation(peakBpm, primaryBpm));
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top3 = scored.slice(0, 3);
  const total = top3.reduce((acc, c) => acc + c.score, 0);
  if (total <= 1e-9) return [];

  return top3.map((c, idx) => ({
    bpm: round1(c.bpm),
    probability: Math.round((c.score / total) * 1000) / 1000,
    relation: idx === 0 ? 'primary' : classifyRelation(c.bpm, top3[0].bpm),
  }));
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function foldToOctave(bpm: number, referenceBpm: number): number {
  if (bpm <= 0 || referenceBpm <= 0) return bpm;
  if (Math.abs(bpm * 2 - referenceBpm) / referenceBpm <= 0.06) return round1(bpm * 2);
  if (Math.abs(bpm * 0.5 - referenceBpm) / referenceBpm <= 0.06) return round1(bpm * 0.5);
  return bpm;
}

function analyzeSlidingWindows(
  envelope: Float32Array,
  lowBandEnvelope: Float32Array,
  odfRateHz: number,
  minBpm: number,
  maxBpm: number,
  priorCenterBpm: number,
  referenceBpm: number,
): { windowBpms: number[]; stability: TempoStability; recentBpm: number | null } {
  const durationSec = envelope.length / odfRateHz;
  if (durationSec < 16) {
    return { windowBpms: [], stability: 'unknown', recentBpm: null };
  }

  const winFrames = Math.round(12 * odfRateHz);
  const hopFrames = Math.round(2 * odfRateHz);
  if (winFrames >= envelope.length || hopFrames < 1) {
    return { windowBpms: [], stability: 'unknown', recentBpm: null };
  }

  const rawWindowBpms: number[] = [];
  for (let start = 0; start + winFrames <= envelope.length; start += hopFrames) {
    const slice = envelope.subarray(start, start + winFrames);
    const lowSlice =
      lowBandEnvelope.length === envelope.length
        ? lowBandEnvelope.subarray(start, start + winFrames)
        : lowBandEnvelope;
    const fusion = fuseTempoEvidence(slice, odfRateHz, minBpm, maxBpm, priorCenterBpm);
    if (fusion.bestBpm > 0 && fusion.bestScore > 0.08) {
      const resolved = resolveLowBandOctave(fusion, lowSlice, odfRateHz, minBpm, maxBpm);
      rawWindowBpms.push(round1(resolved.bpm));
    }
  }

  if (rawWindowBpms.length < 2) {
    return { windowBpms: rawWindowBpms, stability: 'unknown', recentBpm: null };
  }

  // Fold octave-only window flips (e.g., 68 <-> 136) onto the primary octave so they never
  // get averaged into an invalid 3/4 hybrid tempo like 102 BPM.
  const windowBpms = rawWindowBpms.map((b) => foldToOctave(b, referenceBpm));

  // Cluster window estimates within ±3.5% to find the consensus (mode) tempo so a single
  // outlier window (e.g. 4/3x glitch) never poisons the estimate or triggers false variability.
  let bestClusterCenter = medianOf(windowBpms);
  let bestClusterCount = 0;
  for (const candidate of windowBpms) {
    let count = 0;
    let sum = 0;
    for (const b of windowBpms) {
      if (Math.abs(b - candidate) / Math.max(1, candidate) <= 0.035) {
        count++;
        sum += b;
      }
    }
    if (count > bestClusterCount) {
      bestClusterCount = count;
      bestClusterCenter = sum / count;
    }
  }

  let deviantCount = 0;
  for (const b of windowBpms) {
    if (Math.abs(b - bestClusterCenter) / Math.max(1, bestClusterCenter) > 0.035) {
      deviantCount++;
    }
  }

  // Require at least 2 consecutive trailing windows to agree on a new tempo before
  // declaring a sustained shift (prevents a single 97 -> 129 glitch averaging into 113 BPM).
  const trailingCount = Math.min(2, windowBpms.length);
  const trailingSlice = windowBpms.slice(windowBpms.length - trailingCount);
  const trailingSpread =
    trailingSlice.length === 2
      ? Math.abs(trailingSlice[1] - trailingSlice[0]) /
        Math.max(1, Math.min(trailingSlice[0], trailingSlice[1]))
      : 0;
  const trailingAgrees = trailingSlice.length === 2 && trailingSpread <= 0.04;
  const trailingMed = medianOf(trailingSlice);
  const trailingShiftedFromMode =
    Math.abs(trailingMed - bestClusterCenter) / Math.max(1, bestClusterCenter) > 0.045;

  const half = Math.max(1, Math.floor(windowBpms.length / 2));
  const firstHalfMed = medianOf(windowBpms.slice(0, half));
  const secondHalfMed = medianOf(windowBpms.slice(windowBpms.length - half));
  const halvesConsistent =
    Math.abs(windowBpms[windowBpms.length - 1] - secondHalfMed) / Math.max(1, secondHalfMed) <= 0.04;
  const stepChangeRatio =
    halvesConsistent
      ? Math.abs(secondHalfMed - firstHalfMed) / Math.max(1, Math.min(firstHalfMed, secondHalfMed))
      : 0;

  const isVariable =
    (trailingAgrees && trailingShiftedFromMode) ||
    stepChangeRatio > 0.045 ||
    (deviantCount / windowBpms.length > 0.35 && trailingAgrees);

  const recentBpm =
    isVariable && trailingAgrees ? round1(trailingMed) : round1(bestClusterCenter);

  return {
    windowBpms,
    stability: isVariable ? 'variable' : 'stable',
    recentBpm,
  };
}

function estimateNextBeatMs(
  beatTimesSec: number[],
  beatPeriodSec: number,
  durationSec: number,
): number | null {
  if (beatTimesSec.length === 0 || beatPeriodSec <= 0 || !Number.isFinite(beatPeriodSec)) {
    return null;
  }
  let projected = beatTimesSec[beatTimesSec.length - 1];
  if (!Number.isFinite(projected)) return null;
  while (projected < durationSec) {
    projected += beatPeriodSec;
  }
  const offsetMs = Math.round((projected - durationSec) * 1000);
  return Math.max(0, offsetMs);
}

/**
 * Hybrid BPM and tempo estimator combining multi-band spectral flux + complex-domain ODF,
 * FFT autocorrelation, windowed Fourier tempogram, IOI/comb scoring, perceptual log-Gaussian
 * prior, harmonic candidate disambiguation, and Ellis (2007) DP beat tracking.
 */
export function estimateTempo(
  samples: Float32Array,
  sampleRate: number,
  options?: TempoEstimatorOptions,
): TempoEstimate {
  if (!samples || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return emptyEstimate();
  }

  const durationSec = samples.length / sampleRate;
  if (durationSec < MIN_AUDIO_SECONDS) {
    return emptyEstimate();
  }

  const rms = computeRms(samples);
  if (!Number.isFinite(rms) || rms < SILENCE_RMS_THRESHOLD) {
    return emptyEstimate();
  }

  const minBpm = options?.minBpm ?? MIN_BPM;
  const maxBpm = options?.maxBpm ?? MAX_BPM;
  const priorCenterBpm = options?.preferredCenterBpm ?? DEFAULT_PRIOR_CENTER_BPM;
  const lowPowerMode = Boolean(options?.lowPowerMode);
  const useHpss = options?.useHpss ?? !lowPowerMode;

  const odf = computeOnsetEnvelope(samples, sampleRate, {
    fftSize: 1024,
    hopSize: 256,
    useHpss,
    lowPowerMode,
  });

  if (odf.envelope.length < 16) {
    return emptyEstimate();
  }

  // Verify onset envelope actually contains energy before running estimators.
  let envEnergy = 0;
  for (let i = 0; i < odf.envelope.length; i++) {
    envEnergy += odf.envelope[i] * odf.envelope[i];
  }
  if (envEnergy <= 1e-8) {
    return emptyEstimate();
  }

  const fusion = fuseTempoEvidence(odf.envelope, odf.odfRateHz, minBpm, maxBpm, priorCenterBpm);
  if (fusion.bestBpm <= 0 || fusion.bestScore <= 1e-6) {
    return emptyEstimate();
  }

  // Disambiguate slow grooves with busy 8th-note hi-hats vs true fast tempos.
  const primary = resolveLowBandOctave(
    fusion,
    odf.lowBandEnvelope,
    odf.odfRateHz,
    minBpm,
    maxBpm,
  );

  // Sliding-window analysis on the precomputed envelope detects DJ tempo shifts cheaply.
  const winAnalysis = analyzeSlidingWindows(
    odf.envelope,
    odf.lowBandEnvelope,
    odf.odfRateHz,
    minBpm,
    maxBpm,
    priorCenterBpm,
    primary.bpm,
  );

  // Avoid averaging blindly when a sharp tempo shift occurs; otherwise use the mode-consensus
  // window tempo when available so a single full-window octave error cannot override agreeing windows.
  const seedBpm =
    winAnalysis.recentBpm !== null && winAnalysis.stability === 'variable'
      ? winAnalysis.recentBpm
      : primary.bpm;

  const beats = trackBeatsEllis(odf.envelope, odf.odfRateHz, seedBpm, 100);
  const driftRatio = Math.abs(beats.refinedBpm - seedBpm) / Math.max(1, seedBpm);
  const useRefined = beats.consistency >= 0.42 && driftRatio <= 0.025 && beats.refinedBpm > 0;

  const finalBpm = round1(useRefined ? beats.refinedBpm : seedBpm);
  const beatPeriodSec = finalBpm > 0 ? 60 / finalBpm : 0;

  const candidates = buildTopCandidates(fusion, finalBpm, minBpm, maxBpm);
  const primaryProb = candidates[0]?.probability ?? 0.5;

  // Combine raw peak strength, prior-weighted margin over runner-up, and beat consistency.
  const rawPeak = Math.min(1, fusion.rawScores[primary.idx]);
  const runnerScore = candidates[1]
    ? sampleScoreAtBpm(fusion.bpmGrid, fusion.combinedScores, candidates[1].bpm)
    : 0;
  const margin =
    primary.score > 1e-9
      ? Math.max(0, Math.min(1, (primary.score - runnerScore) / primary.score))
      : 0;

  let confidence =
    0.4 * rawPeak + 0.3 * beats.consistency + 0.15 * margin + 0.15 * primaryProb;
  if (winAnalysis.stability === 'variable') {
    confidence *= 0.85;
  }
  confidence = Math.max(0, Math.min(1, Math.round(confidence * 1000) / 1000));

  const altHalfBpm = finalBpm * 0.5 >= 22 ? round1(finalBpm * 0.5) : 0;
  const altDoubleBpm = round1(finalBpm * 2.0);
  const nextBeatTimeMs = estimateNextBeatMs(beats.beatTimesSec, beatPeriodSec, durationSec);
  const ibiCount = Math.max(0, beats.beatTimesSec.length - 1);

  return {
    bpm: finalBpm,
    confidence,
    stability: winAnalysis.stability,
    candidates,
    altHalfBpm,
    altDoubleBpm,
    beatPeriodSec,
    nextBeatTimeMs,
    ibiCount,
    windowBpms: winAnalysis.windowBpms,
  };
}
