/**
 * Multi-profile ensemble key classifier with bass-weighted chroma correlation,
 * relative major/minor disambiguation (bass tonic, triad presence, harmonic-minor
 * raised leading tone, and V->I / v->i cadence cues), and confidence scoring.
 */

import { formatKey, toCamelot, toOpenKey } from '../../shared/key-notation';
import type { AccidentalPref, KeyCandidate, KeyEstimate, KeyMode } from '../../shared/types';
import {
  DEFAULT_PROFILE_WEIGHTS,
  KEY_PROFILES,
  normalizeProfileZeroMean,
} from './profiles';

export interface KeyClassificationOptions {
  /** Per-frame chromas for dominant-to-tonic cadence cues. */
  frameChromas?: Float32Array[];
  /** Accidental display preference ('sharps' | 'flats'). */
  accidentals?: AccidentalPref;
  /** Tuning deviation in cents to attach to the returned KeyEstimate. */
  tuningCents?: number;
  /** Relative weights for [Krumhansl-Kessler, Temperley, Albrecht-Shanahan]. */
  profileWeights?: readonly [number, number, number];
  /** Weight of bass chroma (< 250 Hz) when blending with full chroma (default 0.35). */
  bassWeight?: number;
}

interface RawKeyScore {
  pitchClass: number;
  mode: KeyMode;
  score: number;
  baseScore: number;
}

const EPS = 1e-10;

function vectorEnergy(v: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < v.length; i++) {
    const val = v[i];
    if (Number.isFinite(val)) {
      sumSq += val * val;
    }
  }
  return Math.sqrt(sumSq);
}

/**
 * Blend full-range chroma with bass chroma (< ~250 Hz) and normalize for
 * Pearson correlation against zero-mean, unit-norm key profiles.
 */
function buildBlendedChroma(
  fullChroma: Float32Array,
  bassChroma: Float32Array,
  bassWeight: number,
): Float32Array {
  const blended = new Float32Array(12);
  const fullNorm = vectorEnergy(fullChroma);
  if (fullNorm <= EPS) {
    return blended;
  }

  const bassNorm = vectorEnergy(bassChroma);
  const effectiveBassWeight = bassNorm > EPS ? Math.max(0, Math.min(0.6, bassWeight)) : 0;
  const fullWeight = 1 - effectiveBassWeight;
  const invFull = 1 / fullNorm;
  const invBass = bassNorm > EPS ? 1 / bassNorm : 0;

  for (let i = 0; i < 12; i++) {
    const f = Number.isFinite(fullChroma[i]) && fullChroma[i] > 0 ? fullChroma[i] * invFull : 0;
    const b =
      bassNorm > EPS && Number.isFinite(bassChroma[i]) && bassChroma[i] > 0
        ? bassChroma[i] * invBass
        : 0;
    blended[i] = fullWeight * f + effectiveBassWeight * b;
  }
  return blended;
}

/**
 * Dot product of zero-mean, unit-norm chroma with a rotated pre-normalized profile.
 * Equivalent to Pearson correlation r in [-1, 1].
 */
function correlateRotated(chromaNorm: Float32Array, profileNorm: Float32Array, shift: number): number {
  let acc = 0;
  for (let i = 0; i < 12; i++) {
    acc += chromaNorm[(i + shift) % 12] * profileNorm[i];
  }
  return acc;
}

/**
 * Compute tonic triad presence score for a candidate key on a normalized chroma vector.
 */
function triadPresence(chroma: Float32Array, root: number, mode: KeyMode): number {
  const third = (root + (mode === 'major' ? 4 : 3)) % 12;
  const fifth = (root + 7) % 12;
  return 1.0 * chroma[root] + 0.72 * chroma[third] + 0.85 * chroma[fifth];
}

/**
 * Estimate relative dominance of V->I (major) vs V->i / v->i (minor) transitions
 * across frame chromas for a relative major/minor pair.
 * Positive return value favors major; negative favors minor.
 */
function computeCadencePreference(
  frameChromas: Float32Array[],
  majPc: number,
  minPc: number,
): number {
  const n = frameChromas.length;
  if (n < 4) return 0;

  const majDom = (majPc + 7) % 12;
  const majLead = (majPc + 11) % 12;
  const majThird = (majPc + 4) % 12;

  const minDom = (minPc + 7) % 12;
  const minRaisedLead = (minPc + 11) % 12;
  const minThird = (minPc + 3) % 12;

  let majCadence = 0;
  let minCadence = 0;
  // Look across short frame transitions (~0.2–1.5s depending on hop)
  const stride = Math.max(1, Math.min(4, Math.floor(n / 16) || 1));

  for (let t = stride; t < n; t++) {
    const prev = frameChromas[t - stride];
    const curr = frameChromas[t];
    if (!prev || !curr || prev.length < 12 || curr.length < 12) continue;

    // Dominant chord strength at prev -> tonic arrival at curr
    const majDomStrength = prev[majDom] + 0.45 * prev[majLead];
    const majTonicGain = curr[majPc] - prev[majPc] + 0.4 * (curr[majThird] - prev[majThird]);
    if (majDomStrength > 0.45 && majTonicGain > 0.08 && curr[majPc] > curr[minPc]) {
      majCadence += majDomStrength * majTonicGain;
    }

    const minDomStrength = prev[minDom] + 0.65 * prev[minRaisedLead];
    const minTonicGain = curr[minPc] - prev[minPc] + 0.4 * (curr[minThird] - prev[minThird]);
    if (minDomStrength > 0.45 && minTonicGain > 0.08 && curr[minPc] > curr[majPc]) {
      minCadence += minDomStrength * minTonicGain;
    }
  }

  const total = majCadence + minCadence;
  if (total <= 1e-6) return 0;
  return (majCadence - minCadence) / total; // [-1, +1]
}

/**
 * Compute a bounded tie-break adjustment between a relative major (`majPc`)
 * and its relative minor (`minPc = (majPc + 9) % 12`).
 * Positive values boost major; negative values boost minor.
 */
function disambiguateRelativePair(
  fullChroma: Float32Array,
  bassChroma: Float32Array,
  majPc: number,
  minPc: number,
  frameChromas?: Float32Array[],
): number {
  const fullNorm = vectorEnergy(fullChroma);
  if (fullNorm <= EPS) return 0;
  const invFull = 1 / fullNorm;

  const f = new Float32Array(12);
  for (let i = 0; i < 12; i++) {
    f[i] = fullChroma[i] > 0 && Number.isFinite(fullChroma[i]) ? fullChroma[i] * invFull : 0;
  }

  const bassNorm = vectorEnergy(bassChroma);
  const b = new Float32Array(12);
  if (bassNorm > EPS) {
    const invBass = 1 / bassNorm;
    for (let i = 0; i < 12; i++) {
      b[i] = bassChroma[i] > 0 && Number.isFinite(bassChroma[i]) ? bassChroma[i] * invBass : 0;
    }
  }

  // 1. Bass tonic emphasis: relative keys share identical pitch classes, so bass root is huge
  let bassCue = 0;
  if (bassNorm > EPS) {
    const sumBass = b[majPc] + b[minPc];
    if (sumBass > 1e-4) {
      bassCue = (b[majPc] - b[minPc]) / sumBass; // [-1, 1]
    }
  }

  // 2. Triad presence (root + 3rd + 5th) across full and bass chromas
  const majTriad = triadPresence(f, majPc, 'major') + (bassNorm > EPS ? 0.5 * triadPresence(b, majPc, 'major') : 0);
  const minTriad = triadPresence(f, minPc, 'minor') + (bassNorm > EPS ? 0.5 * triadPresence(b, minPc, 'minor') : 0);
  const triadSum = majTriad + minTriad;
  const triadCue = triadSum > 1e-4 ? (majTriad - minTriad) / triadSum : 0;

  // 3. Harmonic minor raised leading tone (e.g. G# in A minor = minPc + 11)
  // This note is strictly outside the relative major diatonic scale!
  const raisedSeven = (minPc + 11) % 12;
  const majDom = (majPc + 7) % 12;
  const raisedRatio = f[raisedSeven] / Math.max(0.15, f[majDom] + f[minPc]);
  // Only triggers when raised 7th is genuinely prominent (above leakage floor)
  const harmonicMinorCue =
    f[raisedSeven] > 0.11 ? -Math.min(1, Math.max(0, (raisedRatio - 0.14) * 2.2)) : 0;

  // 4. V -> I vs V/v -> i cadence transitions across frames
  const cadenceCue =
    frameChromas && frameChromas.length >= 4
      ? computeCadencePreference(frameChromas, majPc, minPc)
      : 0;

  // Combine into a bounded adjustment (±0.12 max in correlation units)
  const combined =
    0.42 * bassCue +
    0.20 * triadCue +
    0.22 * harmonicMinorCue +
    0.16 * cadenceCue;

  return Math.max(-0.12, Math.min(0.12, combined * 0.16));
}

function makeEmptyKeyEstimate(accidentals: AccidentalPref, tuningCents: number): KeyEstimate {
  const safeTuning = Number.isFinite(tuningCents) ? tuningCents : 0;
  return {
    pitchClass: 0,
    mode: 'major',
    label: formatKey(0, 'major', accidentals),
    camelot: toCamelot(0, 'major'),
    openKey: toOpenKey(0, 'major'),
    confidence: 0,
    tuningCents: safeTuning,
    runnerUp: null,
    topCandidates: [],
    timeline: [],
  };
}

/**
 * Classify a key from pre-extracted 12-bin full-range and bass chromas.
 */
export function classifyKeyFromChroma(
  fullChroma: Float32Array,
  bassChroma: Float32Array,
  options: KeyClassificationOptions = {},
): KeyEstimate {
  const accidentals = options.accidentals ?? 'sharps';
  const tuningCents =
    options.tuningCents !== undefined && Number.isFinite(options.tuningCents)
      ? options.tuningCents
      : 0;
  const bassWeight = options.bassWeight ?? 0.35;
  const rawWeights = options.profileWeights ?? DEFAULT_PROFILE_WEIGHTS;
  const weightSum = rawWeights[0] + rawWeights[1] + rawWeights[2];
  const weights: readonly [number, number, number] =
    weightSum > EPS
      ? [rawWeights[0] / weightSum, rawWeights[1] / weightSum, rawWeights[2] / weightSum]
      : DEFAULT_PROFILE_WEIGHTS;

  const blended = buildBlendedChroma(fullChroma, bassChroma, bassWeight);
  const blendedEnergy = vectorEnergy(blended);
  if (blendedEnergy <= EPS) {
    return makeEmptyKeyEstimate(accidentals, tuningCents);
  }

  const chromaNorm = normalizeProfileZeroMean(blended);
  const normEnergy = vectorEnergy(chromaNorm);
  if (normEnergy <= EPS) {
    return makeEmptyKeyEstimate(accidentals, tuningCents);
  }

  // Score all 24 keys (0..11 major, 12..23 minor) using all 3 published profiles
  const scores: RawKeyScore[] = new Array(24);
  for (let pc = 0; pc < 12; pc++) {
    let majScore = 0;
    let minScore = 0;
    for (let p = 0; p < KEY_PROFILES.length; p++) {
      const profile = KEY_PROFILES[p];
      const w = weights[p];
      majScore += w * correlateRotated(chromaNorm, profile.majorNormalized, pc);
      minScore += w * correlateRotated(chromaNorm, profile.minorNormalized, pc);
    }
    scores[pc] = { pitchClass: pc, mode: 'major', score: majScore, baseScore: majScore };
    scores[pc + 12] = { pitchClass: pc, mode: 'minor', score: minScore, baseScore: minScore };
  }

  // Apply relative major/minor disambiguation across all 12 relative pairs
  for (let majPc = 0; majPc < 12; majPc++) {
    const minPc = (majPc + 9) % 12;
    const majEntry = scores[majPc];
    const minEntry = scores[minPc + 12];
    const gap = Math.abs(majEntry.baseScore - minEntry.baseScore);

    if (gap <= 0.28) {
      const delta = disambiguateRelativePair(
        fullChroma,
        bassChroma,
        majPc,
        minPc,
        options.frameChromas,
      );
      // Scale adjustment smoothly so closer pairs get full tie-breaking strength
      const proximity = 1 - Math.min(1, gap / 0.35);
      const applied = delta * (0.55 + 0.45 * proximity);
      majEntry.score += applied * 0.5;
      minEntry.score -= applied * 0.5;
    }
  }

  scores.sort((a, b) => b.score - a.score);

  const top = scores[0];
  const second = scores[1];

  // Convert raw correlation strength + top1-vs-top2 margin into [0, 1] confidence
  const strength = Math.max(0, Math.min(1, (top.score - 0.22) / 0.68));
  const margin = Math.max(0, Math.min(1, (top.score - second.score) / 0.22));
  const confidence = Math.max(
    0,
    Math.min(1, Number.isFinite(top.score) ? 0.58 * strength + 0.42 * margin : 0),
  );

  const toCandidate = (entry: RawKeyScore): KeyCandidate => ({
    pitchClass: entry.pitchClass,
    mode: entry.mode,
    label: formatKey(entry.pitchClass, entry.mode, accidentals),
    camelot: toCamelot(entry.pitchClass, entry.mode),
    openKey: toOpenKey(entry.pitchClass, entry.mode),
    score: Number(entry.score.toFixed(4)),
  });

  const topCandidates = scores.slice(0, 5).map(toCandidate);
  const best = topCandidates[0];
  const runnerUp = topCandidates.length > 1 ? topCandidates[1] : null;

  return {
    pitchClass: best.pitchClass,
    mode: best.mode,
    label: best.label,
    camelot: best.camelot,
    openKey: best.openKey,
    confidence: Number(confidence.toFixed(3)),
    tuningCents: Number(tuningCents.toFixed(1)),
    runnerUp,
    topCandidates,
    timeline: [],
  };
}
