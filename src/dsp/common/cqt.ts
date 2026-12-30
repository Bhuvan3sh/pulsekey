/**
 * Sparse CSR Constant-Q Transform (CQT) kernel built over an STFT magnitude spectrum.
 * Uses L1-normalized Gaussian frequency weights with a small minimum bin bandwidth
 * so bass frequencies (< 250 Hz) retain smooth, accurate peak localization at low cost.
 */

export interface CqtKernel {
  sampleRate: number;
  fftSize: number;
  fMin: number;
  fMax: number;
  binsPerOctave: number;
  numBins: number;
  tuningCents: number;
  offsets: Int32Array;
  binIndices: Int32Array;
  weights: Float32Array;
  frequencies: Float32Array;
}

const DEFAULT_F_MIN = 65.41; // C2
const DEFAULT_F_MAX = 4186.01; // C8
const DEFAULT_BINS_PER_OCTAVE = 36;
const DEFAULT_FFT_SIZE = 4096;
const MIN_SIGMA_BINS = 0.6;
const MIN_WEIGHT_CUTOFF = 1e-4;

/**
 * Constructs a sparse DFT-bin-to-CQT projection kernel in CSR format.
 * Pass the returned `kernel.fftSize` to `computeStft` so bin spacings align exactly.
 */
export function createCqtKernel(
  sampleRate: number,
  fMin = DEFAULT_F_MIN,
  fMax = DEFAULT_F_MAX,
  binsPerOctave = DEFAULT_BINS_PER_OCTAVE,
  tuningCents = 0,
  fftSize = DEFAULT_FFT_SIZE
): CqtKernel {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError(`sampleRate must be positive, received ${sampleRate}`);
  }
  if (!Number.isFinite(fMin) || fMin <= 0) {
    throw new RangeError(`fMin must be positive, received ${fMin}`);
  }
  if (!Number.isFinite(binsPerOctave) || binsPerOctave < 1) {
    throw new RangeError(`binsPerOctave must be >= 1, received ${binsPerOctave}`);
  }
  if (!Number.isInteger(fftSize) || fftSize < 2 || (fftSize & (fftSize - 1)) !== 0) {
    throw new RangeError(`fftSize must be a power of 2 >= 2, received ${fftSize}`);
  }

  const nyquist = sampleRate * 0.5;
  const clampedFMax = Math.min(Math.max(fMin, fMax), nyquist * 0.98);
  const tuning = Number.isFinite(tuningCents) ? tuningCents : 0;
  const numBins = Math.max(1, Math.floor(binsPerOctave * Math.log2(clampedFMax / fMin)) + 1);

  const numFftBins = (fftSize >> 1) + 1;
  const df = sampleRate / fftSize;
  const q = 1 / (Math.pow(2, 1 / binsPerOctave) - 1);

  const offsets = new Int32Array(numBins + 1);
  const frequencies = new Float32Array(numBins);
  const indexChunks: number[] = [];
  const weightChunks: number[] = [];

  for (let k = 0; k < numBins; k++) {
    const fk = fMin * Math.pow(2, k / binsPerOctave + tuning / 1200);
    frequencies[k] = fk;
    offsets[k] = indexChunks.length;

    if (fk <= 0 || fk >= nyquist) {
      continue;
    }

    const centerBin = fk / df;
    const naturalSigmaBins = (fk / q / df) * 0.5;
    const sigmaBins = Math.max(MIN_SIGMA_BINS, naturalSigmaBins);
    const invTwoSigmaSq = 1 / (2 * sigmaBins * sigmaBins);
    const radius = Math.ceil(sigmaBins * 3);

    // Exclude DC bin (0) to prevent sub-bass/offset leakage into low notes
    const lo = Math.max(1, Math.floor(centerBin - radius));
    const hi = Math.min(numFftBins - 1, Math.ceil(centerBin + radius));

    let weightSum = 0;
    const rowStart = weightChunks.length;

    for (let m = lo; m <= hi; m++) {
      const dist = m - centerBin;
      const w = Math.exp(-dist * dist * invTwoSigmaSq);
      if (w >= MIN_WEIGHT_CUTOFF) {
        indexChunks.push(m);
        weightChunks.push(w);
        weightSum += w;
      }
    }

    // Fallback to nearest DFT bin if frequency sits between pruned tails
    if (weightSum <= 0) {
      const nearest = Math.min(numFftBins - 1, Math.max(1, Math.round(centerBin)));
      indexChunks.push(nearest);
      weightChunks.push(1);
    } else {
      const invSum = 1 / weightSum;
      for (let i = rowStart; i < weightChunks.length; i++) {
        weightChunks[i] *= invSum;
      }
    }
  }

  offsets[numBins] = indexChunks.length;

  return {
    sampleRate,
    fftSize,
    fMin,
    fMax: clampedFMax,
    binsPerOctave,
    numBins,
    tuningCents: tuning,
    offsets,
    binIndices: Int32Array.from(indexChunks),
    weights: Float32Array.from(weightChunks),
    frequencies,
  };
}

/**
 * Projects a single STFT magnitude frame onto the CQT bins in `out` with zero allocations.
 */
export function applyCqtFrame(
  magFrame: Float32Array,
  kernel: CqtKernel,
  out: Float32Array
): void {
  const { numBins, offsets, binIndices, weights } = kernel;
  const maxSrc = magFrame.length;
  const limit = Math.min(numBins, out.length);

  for (let k = 0; k < limit; k++) {
    const start = offsets[k];
    const end = offsets[k + 1];
    let acc = 0;
    for (let i = start; i < end; i++) {
      const idx = binIndices[i];
      if (idx < maxSrc) {
        const v = magFrame[idx];
        if (Number.isFinite(v) && v > 0) {
          acc += v * weights[i];
        }
      }
    }
    out[k] = acc;
  }
}

/**
 * Projects an entire magnitude spectrogram onto CQT frames.
 */
export function applyCqt(magFrames: Float32Array[], kernel: CqtKernel): Float32Array[] {
  const numFrames = magFrames.length;
  const out = new Array<Float32Array>(numFrames);
  for (let t = 0; t < numFrames; t++) {
    const cqtFrame = new Float32Array(kernel.numBins);
    applyCqtFrame(magFrames[t], kernel, cqtFrame);
    out[t] = cqtFrame;
  }
  return out;
}
