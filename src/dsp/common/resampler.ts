/**
 * Streaming anti-aliased linear resampler with cascaded Butterworth low-pass
 * prefiltering when downsampling. Zero per-sample object allocations.
 */

const TWO_PI = Math.PI * 2;
const DENORMAL_THRESHOLD = 1e-24;
// 6th-order Butterworth stage Q factors for steep anti-aliasing rolloff
const BUTTERWORTH_6_Q = new Float64Array([0.5176380902050415, Math.SQRT1_2, 1.9318516525781366]);

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function createLowPassBiquad(sampleRate: number, cutoffHz: number, q: number): BiquadCoeffs {
  const fc = Math.min(Math.max(1, cutoffHz), sampleRate * 0.49);
  const w0 = (TWO_PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);

  const a0Inv = 1 / (1 + alpha);
  const oneMinusCos = 1 - cosW0;
  return {
    b0: oneMinusCos * 0.5 * a0Inv,
    b1: oneMinusCos * a0Inv,
    b2: oneMinusCos * 0.5 * a0Inv,
    a1: -2 * cosW0 * a0Inv,
    a2: (1 - alpha) * a0Inv,
  };
}

/**
 * Stateful streaming resampler preserving filter and phase continuity across chunks.
 */
export class StreamingResampler {
  private readonly sourceRate: number;
  private readonly targetRate: number;
  private readonly ratio: number;
  private readonly isDownsampling: boolean;
  private readonly stages: readonly BiquadCoeffs[];
  private readonly z1: Float64Array;
  private readonly z2: Float64Array;
  private filterScratch: Float32Array = new Float32Array(0);
  private phase = 0;
  private prevSample = 0;
  private hasPrev = false;

  constructor(sourceRate: number, targetRate: number) {
    if (!Number.isFinite(sourceRate) || sourceRate <= 0) {
      throw new RangeError(`sourceRate must be positive, received ${sourceRate}`);
    }
    if (!Number.isFinite(targetRate) || targetRate <= 0) {
      throw new RangeError(`targetRate must be positive, received ${targetRate}`);
    }
    this.sourceRate = sourceRate;
    this.targetRate = targetRate;
    this.ratio = sourceRate / targetRate;
    this.isDownsampling = targetRate < sourceRate;

    if (this.isDownsampling) {
      const cutoffHz = targetRate * 0.42;
      const stages: BiquadCoeffs[] = [];
      for (let i = 0; i < BUTTERWORTH_6_Q.length; i++) {
        stages.push(createLowPassBiquad(sourceRate, cutoffHz, BUTTERWORTH_6_Q[i]));
      }
      this.stages = stages;
      this.z1 = new Float64Array(stages.length);
      this.z2 = new Float64Array(stages.length);
    } else {
      this.stages = [];
      this.z1 = new Float64Array(0);
      this.z2 = new Float64Array(0);
    }
  }

  /**
   * Resets internal anti-aliasing filter states and interpolation phase.
   */
  reset(): void {
    this.z1.fill(0);
    this.z2.fill(0);
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;
  }

  /**
   * Resamples the next contiguous block of mono PCM samples.
   */
  process(input: Float32Array): Float32Array {
    const n = input.length;
    if (n === 0) {
      return new Float32Array(0);
    }

    if (this.sourceRate === this.targetRate) {
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const v = input[i];
        out[i] = Number.isFinite(v) ? v : 0;
      }
      this.prevSample = out[n - 1];
      this.hasPrev = true;
      return out;
    }

    const src = this.isDownsampling ? this.applyAntiAlias(input) : input;

    let phase = this.phase;
    if (!this.hasPrev && phase < 0) {
      phase = 0;
    }

    const ratio = this.ratio;
    const maxOut = Math.max(0, Math.ceil((n - 1 - phase) / ratio) + 1);
    const out = new Float32Array(maxOut);
    let outIdx = 0;
    const prev = this.prevSample;

    while (phase < n - 1 && outIdx < maxOut) {
      let sample: number;
      if (phase < 0) {
        const frac = phase + 1;
        const nextV = Number.isFinite(src[0]) ? src[0] : 0;
        sample = prev + (nextV - prev) * frac;
      } else {
        const idx = Math.floor(phase);
        const frac = phase - idx;
        const s0 = Number.isFinite(src[idx]) ? src[idx] : 0;
        const s1 = Number.isFinite(src[idx + 1]) ? src[idx + 1] : 0;
        sample = s0 + (s1 - s0) * frac;
      }
      out[outIdx++] = Math.abs(sample) < DENORMAL_THRESHOLD ? 0 : sample;
      phase += ratio;
    }

    const lastV = src[n - 1];
    this.prevSample = Number.isFinite(lastV) ? lastV : 0;
    this.hasPrev = true;
    this.phase = phase - n;

    return outIdx === out.length ? out : out.slice(0, outIdx);
  }

  private applyAntiAlias(input: Float32Array): Float32Array {
    const n = input.length;
    if (this.filterScratch.length < n) {
      this.filterScratch = new Float32Array(n);
    }
    const buf = this.filterScratch;
    const stages = this.stages;
    const numStages = stages.length;
    const z1Arr = this.z1;
    const z2Arr = this.z2;

    for (let i = 0; i < n; i++) {
      let x = input[i];
      if (!Number.isFinite(x) || Math.abs(x) < DENORMAL_THRESHOLD) {
        x = 0;
      }
      for (let s = 0; s < numStages; s++) {
        const c = stages[s];
        const y = c.b0 * x + z1Arr[s];
        let nextZ1 = c.b1 * x - c.a1 * y + z2Arr[s];
        let nextZ2 = c.b2 * x - c.a2 * y;
        if (!Number.isFinite(nextZ1) || Math.abs(nextZ1) < DENORMAL_THRESHOLD) {
          nextZ1 = 0;
        }
        if (!Number.isFinite(nextZ2) || Math.abs(nextZ2) < DENORMAL_THRESHOLD) {
          nextZ2 = 0;
        }
        z1Arr[s] = nextZ1;
        z2Arr[s] = nextZ2;
        x = y;
      }
      buf[i] = Math.abs(x) < DENORMAL_THRESHOLD || !Number.isFinite(x) ? 0 : x;
    }
    return buf;
  }
}

/**
 * Convenience wrapper for single-shot offline anti-aliased resampling.
 */
export function resampleLinearAntiAliased(
  input: Float32Array,
  sourceRate: number,
  targetRate: number
): Float32Array {
  const resampler = new StreamingResampler(sourceRate, targetRate);
  return resampler.process(input);
}
