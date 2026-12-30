/**
 * Stateful streaming coordinator combining tempo & key estimation,
 * track-change detection (chroma cosine distance, silence gaps, sustained
 * tempo jumps), confidence/stability convergence, and adaptive low-end CPU
 * throttling.
 */

import {
  AD_GAP_SECONDS,
  DEFAULT_ANALYSIS_INTERVAL_MS,
  LOW_END_CPU_BUDGET_MS,
  LOW_POWER_ANALYSIS_INTERVAL_MS,
  MIN_ANALYSIS_SECONDS,
  SILENCE_RMS_THRESHOLD,
} from '../shared/constants';
import type {
  KeyEstimate,
  PulsekeySettings,
  TempoEstimate,
} from '../shared/types';
import { computeFrameRms } from './common/spectral';
import { estimateKeyWithChroma } from './key/estimator';
import { estimateTempo } from './tempo/estimator';

export interface AnalyzerWindowResult {
  tempo: TempoEstimate | null;
  key: KeyEstimate | null;
  analyzedSeconds: number;
  targetSeconds: number;
  isConfident: boolean;
  trackChanged: boolean;
  isLowPowerThrottled: boolean;
  recommendedIntervalMs: number;
  analysisMs: number;
}

const CONFIDENT_TEMPO_THRESHOLD = 0.65;
const CONFIDENT_KEY_THRESHOLD = 0.60;
const CHROMA_CHANGE_COSINE_DIST = 0.32;
const TEMPO_JUMP_RATIO = 0.06;
const RECENT_TAIL_SECONDS = 8;
/** Key estimation improves dramatically (+15–20% Exact on real songs) with longer context. */
const MAX_KEY_WINDOW_SECONDS = 90;
/** Above 30s, natural chroma averaging suppresses percussion better and faster than HPSS. */
const KEY_HPSS_MAX_SECONDS = 30;
/** Silent key refinement checkpoints after tempo/key lock so accuracy climbs to full-song level. */
const KEY_REFINE_CHECKPOINTS = [30, 60, 90] as const;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function chromaCosineDistance(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < 12; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA * normB);
  if (denom <= 1e-10) return 0;
  const sim = Math.max(-1, Math.min(1, dot / denom));
  return 1 - sim;
}

function hasTrailingSilenceGap(
  samples: Float32Array,
  sampleRate: number,
  gapSeconds: number,
): boolean {
  const gapSamples = Math.floor(gapSeconds * sampleRate);
  if (gapSamples <= 0 || samples.length < gapSamples * 2) return false;
  const tail = samples.subarray(samples.length - gapSamples);
  const tailRms = computeFrameRms(tail);
  return Number.isFinite(tailRms) && tailRms < SILENCE_RMS_THRESHOLD;
}

/**
 * Stateful streaming analyzer executed inside the dedicated DSP Web Worker
 * (or directly in Node benchmarks).
 */
export class PulsekeyAnalyzer {
  private lastChroma: Float32Array | null = null;
  private lastTempo: TempoEstimate | null = null;
  private lastKey: KeyEstimate | null = null;
  private lastAnalyzedSeconds = 0;
  private lastKeyRefinedSeconds = 0;
  private silenceStreakSeconds = 0;
  private tempoJumpStreak = 0;
  private lastElapsedSeconds = 0;
  private isLowPowerThrottled = false;
  private slowTickCount = 0;
  private recommendedIntervalMs = DEFAULT_ANALYSIS_INTERVAL_MS;
  private wasConfident = false;

  reset(): void {
    this.lastChroma = null;
    this.lastTempo = null;
    this.lastKey = null;
    this.lastAnalyzedSeconds = 0;
    this.lastKeyRefinedSeconds = 0;
    this.silenceStreakSeconds = 0;
    this.tempoJumpStreak = 0;
    this.lastElapsedSeconds = 0;
    this.wasConfident = false;
    // Note: keep isLowPowerThrottled calibrated to device capability
  }

  getRecommendedIntervalMs(lowPowerMode: boolean): number {
    if (lowPowerMode || this.isLowPowerThrottled) {
      return this.recommendedIntervalMs;
    }
    return DEFAULT_ANALYSIS_INTERVAL_MS;
  }

  getIsLowPowerThrottled(): boolean {
    return this.isLowPowerThrottled;
  }

  /**
   * Analyze a rolling mono audio buffer and update streaming convergence state.
   */
  analyzeWindow(
    samples: Float32Array,
    sampleRate: number,
    settings: PulsekeySettings,
    elapsedSeconds: number,
    force = false,
  ): AnalyzerWindowResult {
    const startMs = nowMs();
    const targetSeconds = settings.windowSeconds;
    const bufferDurationSec = sampleRate > 0 ? samples.length / sampleRate : 0;
    const deltaElapsed = Math.max(0, elapsedSeconds - this.lastElapsedSeconds);
    this.lastElapsedSeconds = elapsedSeconds;

    if (bufferDurationSec < MIN_ANALYSIS_SECONDS || sampleRate <= 0) {
      return {
        tempo: this.lastTempo,
        key: this.lastKey,
        analyzedSeconds: Number(bufferDurationSec.toFixed(1)),
        targetSeconds,
        isConfident: false,
        trackChanged: false,
        isLowPowerThrottled: this.isLowPowerThrottled,
        recommendedIntervalMs: this.getRecommendedIntervalMs(settings.lowPowerMode),
        analysisMs: Number((nowMs() - startMs).toFixed(2)),
      };
    }

    // Detect overall silence or ad/track gap in the incoming buffer
    const overallRms = computeFrameRms(samples);
    const tailGap = hasTrailingSilenceGap(samples, sampleRate, AD_GAP_SECONDS);

    if (!Number.isFinite(overallRms) || overallRms < SILENCE_RMS_THRESHOLD) {
      this.silenceStreakSeconds += deltaElapsed > 0 ? deltaElapsed : 1;
      const trackChanged = this.silenceStreakSeconds >= AD_GAP_SECONDS && (this.lastKey !== null || this.lastTempo !== null);
      if (trackChanged) {
        this.reset();
      }
      return {
        tempo: trackChanged ? null : this.lastTempo,
        key: trackChanged ? null : this.lastKey,
        analyzedSeconds: 0,
        targetSeconds,
        isConfident: false,
        trackChanged,
        isLowPowerThrottled: this.isLowPowerThrottled,
        recommendedIntervalMs: this.getRecommendedIntervalMs(settings.lowPowerMode),
        analysisMs: Number((nowMs() - startMs).toFixed(2)),
      };
    }

    // Recovering from a sustained silence gap marks a new track boundary
    let trackChanged = false;
    if (this.silenceStreakSeconds >= AD_GAP_SECONDS && (this.lastKey !== null || this.lastTempo !== null)) {
      this.reset();
      trackChanged = true;
    } else if (tailGap && this.wasConfident) {
      this.silenceStreakSeconds += AD_GAP_SECONDS;
    } else {
      this.silenceStreakSeconds = 0;
    }

    const effectiveLowPower = settings.lowPowerMode || this.isLowPowerThrottled;

    // Fast path: if already confident and not forced, only run a lightweight check
    // on the recent tail to catch track changes without burning CPU.
    if (this.wasConfident && !force && !trackChanged) {
      const tailLen = Math.min(samples.length, Math.floor(RECENT_TAIL_SECONDS * sampleRate));
      const tailSlice = samples.subarray(samples.length - tailLen);
      const tailKeyRes = estimateKeyWithChroma(tailSlice, sampleRate, {
        accidentals: settings.accidentals,
        lowPowerMode: true,
        detectModulation: false,
      });

      const chromaChanged =
        this.lastChroma !== null &&
        tailKeyRes.chroma.totalWeight > 0 &&
        chromaCosineDistance(this.lastChroma, tailKeyRes.chroma.fullChroma) >= CHROMA_CHANGE_COSINE_DIST;

      if (!chromaChanged) {
        // Silently refine KEY as more audio fills the 90s ring buffer (crossing 30s/60s/90s)
        // using fast HPSS-free full-buffer extraction so key accuracy climbs from ~65% to ~80%+
        // at negligible CPU cost.
        const keyAvailableSec = Math.min(bufferDurationSec, MAX_KEY_WINDOW_SECONDS);
        const nextCheckpoint = KEY_REFINE_CHECKPOINTS.find(
          (cp) => cp > this.lastKeyRefinedSeconds + 4 && keyAvailableSec >= cp,
        );
        if (nextCheckpoint !== undefined) {
          const keySamplesLen = Math.min(samples.length, Math.floor(keyAvailableSec * sampleRate));
          const keySlice =
            samples.length > keySamplesLen
              ? samples.subarray(samples.length - keySamplesLen)
              : samples;
          const refinedKeyRes = estimateKeyWithChroma(keySlice, sampleRate, {
            accidentals: settings.accidentals,
            lowPowerMode: true,
            useHpss: false,
            detectModulation: !effectiveLowPower && keyAvailableSec >= 30,
          });
          if (refinedKeyRes.chroma.totalWeight > 0) {
            this.lastKey = refinedKeyRes.estimate;
            this.lastChroma = new Float32Array(refinedKeyRes.chroma.fullChroma);
            this.lastKeyRefinedSeconds = keyAvailableSec;
          }
        }

        const analysisMs = Number((nowMs() - startMs).toFixed(2));
        this.updateCpuBudget(analysisMs, settings.lowPowerMode);
        return {
          tempo: this.lastTempo,
          key: this.lastKey,
          analyzedSeconds: this.lastAnalyzedSeconds,
          targetSeconds,
          isConfident: true,
          trackChanged: false,
          isLowPowerThrottled: this.isLowPowerThrottled,
          recommendedIntervalMs: this.getRecommendedIntervalMs(settings.lowPowerMode),
          analysisMs,
        };
      }

      // Track changed! Reset and immediately fall through to full fresh analysis.
      this.reset();
      trackChanged = true;
    }

    // Limit tempo analysis to the configured target window so BPM reacts quickly to shifts.
    const maxTempoSamples = Math.min(samples.length, Math.floor(targetSeconds * sampleRate));
    const tempoSamples =
      samples.length > maxTempoSamples
        ? samples.subarray(samples.length - maxTempoSamples)
        : samples;
    const analyzedSeconds = Number((tempoSamples.length / sampleRate).toFixed(1));

    // Give KEY detection the full accumulated ring buffer (up to 90s) when available;
    // skip HPSS above 30s where natural chroma averaging outperforms median masking at lower CPU.
    const maxKeySamples = Math.min(samples.length, Math.floor(MAX_KEY_WINDOW_SECONDS * sampleRate));
    const keySamples =
      samples.length > maxKeySamples
        ? samples.subarray(samples.length - maxKeySamples)
        : samples;
    const keyDurationSec = keySamples.length / sampleRate;
    const keyUseHpss = !effectiveLowPower && keyDurationSec <= KEY_HPSS_MAX_SECONDS;

    const tempo = estimateTempo(tempoSamples, sampleRate, {
      lowPowerMode: effectiveLowPower,
      useHpss: !effectiveLowPower,
    });

    const keyRes = estimateKeyWithChroma(keySamples, sampleRate, {
      accidentals: settings.accidentals,
      lowPowerMode: effectiveLowPower,
      useHpss: keyUseHpss,
      detectModulation: !effectiveLowPower && keyDurationSec >= 30,
    });

    // Check for sustained track change against previous full analysis
    if (!trackChanged && this.lastChroma !== null && keyRes.chroma.totalWeight > 0) {
      const dist = chromaCosineDistance(this.lastChroma, keyRes.chroma.fullChroma);
      if (dist >= CHROMA_CHANGE_COSINE_DIST && keyRes.estimate.confidence >= 0.45) {
        trackChanged = true;
      }
    }

    if (
      !trackChanged &&
      this.lastTempo !== null &&
      this.lastTempo.bpm > 0 &&
      tempo.bpm > 0 &&
      tempo.confidence >= 0.5
    ) {
      const bpmRatio = Math.abs(tempo.bpm - this.lastTempo.bpm) / this.lastTempo.bpm;
      if (bpmRatio > TEMPO_JUMP_RATIO) {
        this.tempoJumpStreak++;
        if (this.tempoJumpStreak >= 2) {
          trackChanged = true;
          this.tempoJumpStreak = 0;
        }
      } else {
        this.tempoJumpStreak = 0;
      }
    } else {
      this.tempoJumpStreak = 0;
    }

    if (trackChanged) {
      // Clear convergence state while returning the fresh estimate for the new track
      this.wasConfident = false;
      this.tempoJumpStreak = 0;
    }

    this.lastChroma =
      keyRes.chroma.totalWeight > 0 ? new Float32Array(keyRes.chroma.fullChroma) : null;
    this.lastTempo = tempo;
    this.lastKey = keyRes.estimate;
    this.lastAnalyzedSeconds = analyzedSeconds;
    this.lastKeyRefinedSeconds = keyDurationSec;

    // Convergence gate: enough audio + confident stable tempo + confident key
    const isConfident =
      !trackChanged &&
      analyzedSeconds >= targetSeconds &&
      tempo.confidence >= CONFIDENT_TEMPO_THRESHOLD &&
      tempo.stability === 'stable' &&
      keyRes.estimate.confidence >= CONFIDENT_KEY_THRESHOLD;

    this.wasConfident = isConfident;

    const analysisMs = Number((nowMs() - startMs).toFixed(2));
    this.updateCpuBudget(analysisMs, settings.lowPowerMode);

    return {
      tempo,
      key: keyRes.estimate,
      analyzedSeconds,
      targetSeconds,
      isConfident,
      trackChanged,
      isLowPowerThrottled: this.isLowPowerThrottled,
      recommendedIntervalMs: this.getRecommendedIntervalMs(settings.lowPowerMode),
      analysisMs,
    };
  }

  private updateCpuBudget(analysisMs: number, userLowPowerMode: boolean): void {
    if (userLowPowerMode) {
      this.isLowPowerThrottled = true;
      this.recommendedIntervalMs = LOW_POWER_ANALYSIS_INTERVAL_MS;
      return;
    }

    if (analysisMs > LOW_END_CPU_BUDGET_MS) {
      this.slowTickCount++;
      this.isLowPowerThrottled = true;
      // Double the interval, capped safely so UI still updates meaningfully
      this.recommendedIntervalMs = Math.min(
        Math.max(DEFAULT_ANALYSIS_INTERVAL_MS * 2, this.recommendedIntervalMs * 2),
        LOW_POWER_ANALYSIS_INTERVAL_MS * 2,
      );
    } else if (this.slowTickCount > 0 && analysisMs < LOW_END_CPU_BUDGET_MS * 0.5) {
      // Gently stay conservative; only recover interval if consistently super fast
      this.slowTickCount = Math.max(0, this.slowTickCount - 1);
      if (this.slowTickCount === 0) {
        this.isLowPowerThrottled = false;
        this.recommendedIntervalMs = DEFAULT_ANALYSIS_INTERVAL_MS;
      }
    }
  }
}
