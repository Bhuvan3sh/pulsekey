/**
 * Time-domain preconditioning filters and loudness normalization.
 * Uses Direct Form II Transposed biquads with NaN and denormal protection.
 */

const DENORMAL_THRESHOLD = 1e-24;
const SILENCE_RMS_EPS = 1e-8;
const TWO_PI = Math.PI * 2;

function sanitizeSample(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) < DENORMAL_THRESHOLD) {
    return 0;
  }
  return value;
}

/**
 * Applies a 2nd-order Butterworth high-pass biquad filter (Direct Form II Transposed)
 * to remove DC offset and sub-bass rumble (~30 Hz). Returns a new Float32Array.
 */
export function highPassButterworth2(
  samples: Float32Array,
  sampleRate: number,
  cutoffHz: number
): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0) {
    return out;
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate must be positive, received ${sampleRate}`);
  }
  if (!Number.isFinite(cutoffHz) || cutoffHz <= 0) {
    for (let i = 0; i < n; i++) {
      out[i] = sanitizeSample(samples[i]);
    }
    return out;
  }

  const nyquistSafe = sampleRate * 0.49;
  const fc = Math.min(cutoffHz, nyquistSafe);
  const w0 = (TWO_PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.SQRT1_2);

  const a0Inv = 1 / (1 + alpha);
  const b0 = ((1 + cosW0) * 0.5) * a0Inv;
  const b1 = -(1 + cosW0) * a0Inv;
  const b2 = b0;
  const a1 = -2 * cosW0 * a0Inv;
  const a2 = (1 - alpha) * a0Inv;

  let z1 = 0;
  let z2 = 0;

  for (let i = 0; i < n; i++) {
    const x = sanitizeSample(samples[i]);
    const y = b0 * x + z1;
    let nextZ1 = b1 * x - a1 * y + z2;
    let nextZ2 = b2 * x - a2 * y;
    if (Math.abs(nextZ1) < DENORMAL_THRESHOLD || !Number.isFinite(nextZ1)) {
      nextZ1 = 0;
    }
    if (Math.abs(nextZ2) < DENORMAL_THRESHOLD || !Number.isFinite(nextZ2)) {
      nextZ2 = 0;
    }
    z1 = nextZ1;
    z2 = nextZ2;
    out[i] = Math.abs(y) < DENORMAL_THRESHOLD || !Number.isFinite(y) ? 0 : y;
  }

  return out;
}

/**
 * Scales a buffer to the requested RMS level (default 0.1).
 * Safely returns a zeroed/sanitized copy when input is silent or near-silent.
 */
export function normalizeRms(samples: Float32Array, targetRms = 0.1): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0 || !Number.isFinite(targetRms) || targetRms <= 0) {
    return out;
  }

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(samples[i]) ? samples[i] : 0;
    sumSq += v * v;
  }
  const rms = Math.sqrt(sumSq / n);
  if (!Number.isFinite(rms) || rms <= SILENCE_RMS_EPS) {
    return out;
  }

  const gain = targetRms / rms;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(samples[i]) ? samples[i] : 0;
    out[i] = sanitizeSample(v * gain);
  }
  return out;
}
