/**
 * Fitzgerald (2010) median-filter Harmonic-Percussive Source Separation (HPSS).
 * Uses soft Wiener power masking (p = 2), reused scratch buffers, and fast
 * insertion-sort median for predictable performance on low-end CPUs.
 */

const MAX_KERNEL_SIZE = 31;
const MASK_EPS = 1e-24;

function normalizeOddKernel(size: number): number {
  if (!Number.isFinite(size) || size < 1) {
    return 1;
  }
  const clamped = Math.min(MAX_KERNEL_SIZE, Math.max(1, Math.round(size)));
  return (clamped & 1) === 1 ? clamped : Math.min(MAX_KERNEL_SIZE, clamped + 1);
}

/**
 * Computes the median of `buf[0..len-1]` in place using insertion sort.
 * Ideal for small odd kernel lengths (<= 31) with zero allocations.
 */
function medianInPlace(buf: Float32Array, len: number): number {
  if (len <= 0) {
    return 0;
  }
  if (len === 1) {
    return buf[0];
  }
  for (let i = 1; i < len; i++) {
    const key = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > key) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = key;
  }
  const mid = len >> 1;
  if ((len & 1) === 1) {
    return buf[mid];
  }
  return 0.5 * (buf[mid - 1] + buf[mid]);
}

/**
 * Separates a magnitude spectrogram into harmonic and percussive components.
 * The sum `harmonic[t][k] + percussive[t][k]` equals `mag[t][k]` for every bin.
 */
export function separateHpss(
  mag: Float32Array[],
  numBins: number,
  harmonicKernel = 11,
  percussiveKernel = 11
): { harmonic: Float32Array[]; percussive: Float32Array[] } {
  const numFrames = mag.length;
  if (numFrames === 0 || numBins <= 0) {
    return { harmonic: [], percussive: [] };
  }

  const kH = normalizeOddKernel(harmonicKernel);
  const kP = normalizeOddKernel(percussiveKernel);
  const halfH = (kH - 1) >> 1;
  const halfP = (kP - 1) >> 1;

  const harmonic = new Array<Float32Array>(numFrames);
  const percussive = new Array<Float32Array>(numFrames);
  for (let t = 0; t < numFrames; t++) {
    harmonic[t] = new Float32Array(numBins);
    percussive[t] = new Float32Array(numBins);
  }

  // Reused scratch arrays across all time-frequency cells (zero loop allocations)
  const scratchH = new Float32Array(kH);
  const scratchP = new Float32Array(kP);
  // Reusable single-bin column view avoids repeated frame-array indirection in inner loop
  const harmonicMed = new Float32Array(numBins);

  for (let t = 0; t < numFrames; t++) {
    const tLo = Math.max(0, t - halfH);
    const tHi = Math.min(numFrames - 1, t + halfH);
    const tLen = tHi - tLo + 1;

    // Horizontal median across time frames enhances sustained harmonic partials
    for (let k = 0; k < numBins; k++) {
      let idx = 0;
      for (let ti = tLo; ti <= tHi; ti++) {
        const v = mag[ti][k];
        scratchH[idx++] = Number.isFinite(v) && v > 0 ? v : 0;
      }
      harmonicMed[k] = medianInPlace(scratchH, tLen);
    }

    const frame = mag[t];
    const hOut = harmonic[t];
    const pOut = percussive[t];

    // Vertical median across frequency bins enhances broadband percussive transients
    for (let k = 0; k < numBins; k++) {
      const kLo = Math.max(0, k - halfP);
      const kHi = Math.min(numBins - 1, k + halfP);
      let idx = 0;
      for (let ki = kLo; ki <= kHi; ki++) {
        const v = frame[ki];
        scratchP[idx++] = Number.isFinite(v) && v > 0 ? v : 0;
      }
      const pVal = medianInPlace(scratchP, kHi - kLo + 1);
      const hVal = harmonicMed[k];
      const h2 = hVal * hVal;
      const p2 = pVal * pVal;
      const denom = h2 + p2;

      const raw = frame[k];
      const x = Number.isFinite(raw) && raw > 0 ? raw : 0;
      if (denom > MASK_EPS) {
        const mH = h2 / denom;
        const hSample = x * mH;
        hOut[k] = hSample;
        pOut[k] = x - hSample;
      } else {
        const halfX = 0.5 * x;
        hOut[k] = halfX;
        pOut[k] = halfX;
      }
    }
  }

  return { harmonic, percussive };
}
