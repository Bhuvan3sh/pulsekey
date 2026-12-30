/**
 * Fast radix-2 Cooley-Tukey FFT and windowing utilities.
 * Zero external dependencies; precomputes bit-reversal and twiddle tables
 * to avoid per-frame allocations on low-end devices.
 */

const TWO_PI = Math.PI * 2;
const MAX_POW2 = 1 << 30;

/**
 * Returns the smallest power of 2 greater than or equal to `n`.
 */
export function nextPow2(n: number): number {
  if (!Number.isFinite(n) || n <= 1) {
    return 1;
  }
  const target = Math.ceil(n);
  if (target >= MAX_POW2) {
    return MAX_POW2;
  }
  let p = 1;
  while (p < target) {
    p <<= 1;
  }
  return p;
}

/**
 * Generates a periodic Hann analysis window of length `size`.
 */
export function hannWindow(size: number): Float32Array {
  const n = Math.max(0, Math.floor(size));
  const win = new Float32Array(n);
  if (n === 0) {
    return win;
  }
  if (n === 1) {
    win[0] = 1;
    return win;
  }
  const scale = TWO_PI / n;
  for (let i = 0; i < n; i++) {
    win[i] = 0.5 * (1 - Math.cos(scale * i));
  }
  return win;
}

/**
 * In-place radix-2 iterative Cooley-Tukey FFT with precomputed tables.
 */
export class FFT {
  readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly twiddleCos: Float32Array;
  private readonly twiddleSin: Float32Array;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 1 || (size & (size - 1)) !== 0) {
      throw new RangeError(`FFT size must be a positive power of 2, received ${size}`);
    }
    this.size = size;

    const bits = Math.round(Math.log2(size));
    this.bitRev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this.bitRev[i] = r;
    }

    const half = size >> 1;
    this.twiddleCos = new Float32Array(half);
    this.twiddleSin = new Float32Array(half);
    const angleStep = -TWO_PI / size;
    for (let k = 0; k < half; k++) {
      const angle = angleStep * k;
      this.twiddleCos[k] = Math.cos(angle);
      this.twiddleSin[k] = Math.sin(angle);
    }
  }

  /**
   * Computes the in-place forward complex FFT.
   */
  forward(real: Float32Array, imag: Float32Array): void {
    this.transform(real, imag, false);
  }

  /**
   * Computes the in-place normalized inverse complex FFT.
   */
  inverse(real: Float32Array, imag: Float32Array): void {
    this.transform(real, imag, true);
    const n = this.size;
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      real[i] *= invN;
      imag[i] *= invN;
    }
  }

  /**
   * Computes the forward FFT of a real-valued input buffer, zero-padding if shorter
   * than `this.size` and truncating if longer.
   */
  forwardReal(input: Float32Array, outReal: Float32Array, outImag: Float32Array): void {
    const n = this.size;
    if (outReal.length < n || outImag.length < n) {
      throw new RangeError(`Output buffers must have length >= ${n}`);
    }
    const copyLen = Math.min(input.length, n);
    for (let i = 0; i < copyLen; i++) {
      const v = input[i];
      outReal[i] = Number.isFinite(v) ? v : 0;
      outImag[i] = 0;
    }
    for (let i = copyLen; i < n; i++) {
      outReal[i] = 0;
      outImag[i] = 0;
    }
    this.transform(outReal, outImag, false);
  }

  private transform(real: Float32Array, imag: Float32Array, isInverse: boolean): void {
    const n = this.size;
    if (real.length < n || imag.length < n) {
      throw new RangeError(`FFT buffers must have length >= ${n}`);
    }
    if (n <= 1) {
      return;
    }

    const bitRev = this.bitRev;
    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tmpR = real[i];
        real[i] = real[j];
        real[j] = tmpR;
        const tmpI = imag[i];
        imag[i] = imag[j];
        imag[j] = tmpI;
      }
    }

    const twCos = this.twiddleCos;
    const twSin = this.twiddleSin;
    const sinSign = isInverse ? -1 : 1;

    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let start = 0; start < n; start += len) {
        let twIdx = 0;
        for (let k = 0; k < half; k++) {
          const i0 = start + k;
          const i1 = i0 + half;
          const wr = twCos[twIdx];
          const wi = twSin[twIdx] * sinSign;
          const r1 = real[i1];
          const im1 = imag[i1];
          const tr = wr * r1 - wi * im1;
          const ti = wr * im1 + wi * r1;
          real[i1] = real[i0] - tr;
          imag[i1] = imag[i0] - ti;
          real[i0] += tr;
          imag[i0] += ti;
          twIdx += step;
        }
      }
    }
  }
}
