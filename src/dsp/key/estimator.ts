/**
 * End-to-end hybrid Musical Key estimator combining tuning estimation,
 * tuning-corrected CQT chroma extraction (with optional HPSS), multi-profile
 * ensemble classification, and sliding-window modulation detection.
 */

import { SILENCE_RMS_THRESHOLD } from '../../shared/constants';
import { formatKey, toCamelot, toOpenKey } from '../../shared/key-notation';
import type {
  AccidentalPref,
  KeyEstimate,
  KeyModulationEvent,
} from '../../shared/types';
import { computeFrameRms } from '../common/spectral';
import { extractChroma, normalizeChromaL2, type ChromaFeatures } from './chroma';
import { classifyKeyFromChroma } from './classifier';

export interface KeyEstimatorOptions {
  accidentals?: AccidentalPref;
  /** Low-power mode skips HPSS and increases hopSize to 2048 for constrained CPUs. */
  lowPowerMode?: boolean;
  /** Override HPSS usage explicitly (defaults to `!lowPowerMode`). */
  useHpss?: boolean;
  /** STFT FFT size (default 4096). */
  fftSize?: number;
  /** STFT hop size (default 1024, or 2048 in lowPowerMode). */
  hopSize?: number;
  /** Enable sliding-window modulation tracking when audio >= 30s (default true). */
  detectModulation?: boolean;
  /** Explicit profile weights for [K-K, Temperley, Albrecht-Shanahan]. */
  profileWeights?: readonly [number, number, number];
}

export interface KeyEstimateWithChroma {
  estimate: KeyEstimate;
  chroma: ChromaFeatures;
}

const MIN_MODULATION_SECONDS = 30;
const MODULATION_WINDOW_SECONDS = 20;
const MODULATION_HOP_SECONDS = 4;
const EPS = 1e-10;

function emptyKeyEstimate(accidentals: AccidentalPref): KeyEstimate {
  return {
    pitchClass: 0,
    mode: 'major',
    label: formatKey(0, 'major', accidentals),
    camelot: toCamelot(0, 'major'),
    openKey: toOpenKey(0, 'major'),
    confidence: 0,
    tuningCents: 0,
    runnerUp: null,
    topCandidates: [],
    timeline: [],
  };
}

/**
 * Aggregate a contiguous slice of pre-extracted per-frame chromas into a single
 * full + bass chroma pair and classify it with zero redundant STFT/CQT work.
 */
function aggregateChromaWindow(
  chroma: ChromaFeatures,
  startFrame: number,
  endFrame: number,
): { full: Float32Array; bass: Float32Array; frames: Float32Array[]; weight: number } {
  const full = new Float32Array(12);
  const bass = new Float32Array(12);
  const frames: Float32Array[] = [];
  let weight = 0;

  for (let t = startFrame; t < endFrame; t++) {
    const w = chroma.frameWeights[t];
    const fc = chroma.frameChromas[t];
    const fbc = chroma.frameBassChromas[t];
    if (w <= 0 || !fc || !fbc) continue;
    frames.push(fc);
    for (let pc = 0; pc < 12; pc++) {
      full[pc] += fc[pc] * w;
      bass[pc] += fbc[pc] * w;
    }
    weight += w;
  }

  normalizeChromaL2(full);
  normalizeChromaL2(bass);
  return { full, bass, frames, weight };
}

/**
 * Detect key modulations using a 20s sliding window with a 4s hop over
 * already-computed frame chromas (activated when duration >= 30s).
 */
function detectModulationTimeline(
  chroma: ChromaFeatures,
  durationSec: number,
  accidentals: AccidentalPref,
  profileWeights?: readonly [number, number, number],
): KeyModulationEvent[] {
  if (durationSec < MIN_MODULATION_SECONDS || chroma.frameRateHz <= EPS) {
    return [];
  }

  const numFrames = chroma.frameChromas.length;
  const winFrames = Math.max(8, Math.round(MODULATION_WINDOW_SECONDS * chroma.frameRateHz));
  const hopFrames = Math.max(2, Math.round(MODULATION_HOP_SECONDS * chroma.frameRateHz));
  if (numFrames < winFrames) {
    return [];
  }

  const windowEvents: Array<{
    timeSec: number;
    pitchClass: number;
    mode: 'major' | 'minor';
    confidence: number;
  }> = [];

  for (let start = 0; start <= numFrames - winFrames; start += hopFrames) {
    const end = Math.min(numFrames, start + winFrames);
    const agg = aggregateChromaWindow(chroma, start, end);
    if (agg.weight <= EPS) continue;

    const est = classifyKeyFromChroma(agg.full, agg.bass, {
      frameChromas: agg.frames,
      accidentals,
      tuningCents: chroma.tuningCents,
      profileWeights,
    });

    const centerTimeSec = (start + (end - start) * 0.5) / chroma.frameRateHz;
    windowEvents.push({
      timeSec: Number(centerTimeSec.toFixed(1)),
      pitchClass: est.pitchClass,
      mode: est.mode,
      confidence: est.confidence,
    });
  }

  // Ensure the trailing edge of the track is also covered even if not aligned to hop
  const lastStart = numFrames - winFrames;
  if (
    windowEvents.length > 0 &&
    lastStart > 0 &&
    Math.abs((lastStart + winFrames * 0.5) / chroma.frameRateHz - windowEvents[windowEvents.length - 1].timeSec) > 1.0
  ) {
    const agg = aggregateChromaWindow(chroma, lastStart, numFrames);
    if (agg.weight > EPS) {
      const est = classifyKeyFromChroma(agg.full, agg.bass, {
        frameChromas: agg.frames,
        accidentals,
        tuningCents: chroma.tuningCents,
        profileWeights,
      });
      windowEvents.push({
        timeSec: Number(((lastStart + winFrames * 0.5) / chroma.frameRateHz).toFixed(1)),
        pitchClass: est.pitchClass,
        mode: est.mode,
        confidence: est.confidence,
      });
    }
  }

  if (windowEvents.length < 2) {
    return [];
  }

  // Collapse consecutive identical keys, ignoring very low-confidence glitches
  const timeline: KeyModulationEvent[] = [];
  for (let i = 0; i < windowEvents.length; i++) {
    const ev = windowEvents[i];
    if (ev.confidence < 0.25) continue;

    const prev = timeline.length > 0 ? timeline[timeline.length - 1] : null;
    if (!prev || prev.pitchClass !== ev.pitchClass || prev.mode !== ev.mode) {
      timeline.push({
        timeSec: ev.timeSec,
        pitchClass: ev.pitchClass,
        mode: ev.mode,
        label: formatKey(ev.pitchClass, ev.mode, accidentals),
        camelot: toCamelot(ev.pitchClass, ev.mode),
      });
    }
  }

  // Only report a timeline when an actual modulation (key change) occurred
  return timeline.length >= 2 ? timeline : [];
}

/**
 * Estimate musical key and return both the KeyEstimate and extracted ChromaFeatures
 * (used by PulsekeyAnalyzer to avoid recomputing chroma for track-change detection).
 */
export function estimateKeyWithChroma(
  samples: Float32Array,
  sampleRate: number,
  options: KeyEstimatorOptions = {},
): KeyEstimateWithChroma {
  const accidentals = options.accidentals ?? 'sharps';
  const lowPowerMode = options.lowPowerMode ?? false;
  const fftSize = options.fftSize ?? 4096;
  const hopSize = options.hopSize ?? 2048;
  const durationSec = samples.length / sampleRate;
  // On long excerpts (>30s), natural chroma averaging outperforms median HPSS masking
  // while cutting CPU cost dramatically for low-end devices.
  const useHpss = options.useHpss ?? (!lowPowerMode && durationSec <= 30);
  const detectModulation = options.detectModulation ?? true;

  if (!samples || samples.length < fftSize || sampleRate <= 0) {
    return {
      estimate: emptyKeyEstimate(accidentals),
      chroma: {
        fullChroma: new Float32Array(12),
        bassChroma: new Float32Array(12),
        frameChromas: [],
        frameBassChromas: [],
        frameWeights: new Float32Array(0),
        tuningCents: 0,
        frameRateHz: hopSize > 0 ? sampleRate / hopSize : 0,
        totalWeight: 0,
      },
    };
  }

  const rms = computeFrameRms(samples);
  if (!Number.isFinite(rms) || rms < SILENCE_RMS_THRESHOLD * 0.25) {
    return {
      estimate: emptyKeyEstimate(accidentals),
      chroma: {
        fullChroma: new Float32Array(12),
        bassChroma: new Float32Array(12),
        frameChromas: [],
        frameBassChromas: [],
        frameWeights: new Float32Array(0),
        tuningCents: 0,
        frameRateHz: sampleRate / hopSize,
        totalWeight: 0,
      },
    };
  }

  const chroma = extractChroma(samples, sampleRate, {
    useHpss,
    fftSize,
    hopSize,
  });

  if (chroma.totalWeight <= EPS) {
    return {
      estimate: emptyKeyEstimate(accidentals),
      chroma,
    };
  }

  const estimate = classifyKeyFromChroma(chroma.fullChroma, chroma.bassChroma, {
    frameChromas: chroma.frameChromas,
    accidentals,
    tuningCents: chroma.tuningCents,
    profileWeights: options.profileWeights,
  });

  if (detectModulation) {
    const durationSec = samples.length / sampleRate;
    estimate.timeline = detectModulationTimeline(
      chroma,
      durationSec,
      accidentals,
      options.profileWeights,
    );
  }

  return { estimate, chroma };
}

/**
 * Estimate musical key from mono audio samples.
 */
export function estimateKey(
  samples: Float32Array,
  sampleRate: number,
  options: KeyEstimatorOptions = {},
): KeyEstimate {
  return estimateKeyWithChroma(samples, sampleRate, options).estimate;
}
