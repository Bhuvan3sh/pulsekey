import { MAX_BPM, MIN_BPM } from '../../shared/constants';
import { FFT, nextPow2 } from '../common/fft';
import { parabolicPeakInterp } from '../common/spectral';

export interface TempoAutocorrelationResult {
  bpmGrid: Float32Array;
  scores: Float32Array;
}

const BPM_STEP = 0.5;

export function createBpmGrid(minBpm = MIN_BPM, maxBpm = MAX_BPM, step = BPM_STEP): Float32Array {
  const safeMin = Math.max(20, minBpm);
  const safeMax = Math.max(safeMin + step, maxBpm);
  const count = Math.floor((safeMax - safeMin) / step + 1e-9) + 1;
  const grid = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    grid[i] = safeMin + i * step;
  }
  return grid;
}

function interpolateLag(acf: Float32Array, lag: number, maxLag: number): number {
  if (lag <= 0 || lag >= maxLag) return 0;
  const lo = Math.floor(lag);
  const hi = Math.min(maxLag, lo + 1);
  const frac = lag - lo;
  const linearVal = acf[lo] * (1 - frac) + acf[hi] * frac;

  // Use parabolic interpolation near integer local maxima for sub-frame peak accuracy.
  const k = Math.round(lag);
  if (k >= 1 && k < maxLag && acf[k] >= acf[k - 1] && acf[k] >= acf[k + 1]) {
    const peak = parabolicPeakInterp(acf[k - 1], acf[k], acf[k + 1]);
    const peakPos = k + peak.delta;
    const dist = Math.abs(lag - peakPos);
    if (dist < 1.0 && peak.value > linearVal) {
      const a = 0.5 * (acf[k - 1] + acf[k + 1]) - acf[k];
      const b = 0.5 * (acf[k + 1] - acf[k - 1]);
      const d = lag - k;
      const quadVal = acf[k] + b * d + a * d * d;
      if (Number.isFinite(quadVal) && quadVal > 0) {
        return Math.min(peak.value, Math.max(linearVal, quadVal));
      }
    }
  }

  return linearVal;
}

/**
 * FFT-accelerated unbiased/tapered autocorrelation of the onset envelope mapped onto a
 * uniform 0.5 BPM grid in [minBpm, maxBpm].
 */
export function computeTempoAutocorrelation(
  envelope: Float32Array,
  odfRateHz: number,
  minBpm = MIN_BPM,
  maxBpm = MAX_BPM,
): TempoAutocorrelationResult {
  const bpmGrid = createBpmGrid(minBpm, maxBpm, BPM_STEP);
  const scores = new Float32Array(bpmGrid.length);
  const n = envelope.length;

  if (n < 16 || !Number.isFinite(odfRateHz) || odfRateHz <= 0) {
    return { bpmGrid, scores };
  }

  let mean = 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(envelope[i]) ? envelope[i] : 0;
    mean += v;
  }
  mean /= n;

  // Mild edge taper reduces spectral leakage without shortening short analysis windows.
  const taperLen = Math.min(Math.floor(n * 0.08), Math.round(0.25 * odfRateHz));
  const fftLen = nextPow2(2 * n);
  const real = new Float32Array(fftLen);
  const imag = new Float32Array(fftLen);

  let energy = 0;
  for (let i = 0; i < n; i++) {
    let v = (Number.isFinite(envelope[i]) ? envelope[i] : 0) - mean;
    if (taperLen > 1) {
      if (i < taperLen) {
        v *= 0.5 * (1 - Math.cos((Math.PI * i) / (taperLen - 1)));
      } else if (i >= n - taperLen) {
        const edge = n - 1 - i;
        v *= 0.5 * (1 - Math.cos((Math.PI * edge) / (taperLen - 1)));
      }
    }
    real[i] = v;
    energy += v * v;
  }

  if (energy <= 1e-10) {
    return { bpmGrid, scores };
  }

  const fft = new FFT(fftLen);
  fft.forward(real, imag);

  for (let i = 0; i < fftLen; i++) {
    real[i] = real[i] * real[i] + imag[i] * imag[i];
    imag[i] = 0;
  }

  fft.inverse(real, imag);

  const acf0 = real[0];
  if (!Number.isFinite(acf0) || acf0 <= 1e-10) {
    return { bpmGrid, scores };
  }

  const maxUsefulLag = Math.min(
    n - 2,
    Math.ceil((60 * odfRateHz) / Math.max(20, minBpm)) + 2,
  );
  const acf = new Float32Array(maxUsefulLag + 1);
  acf[0] = 1;

  for (let lag = 1; lag <= maxUsefulLag; lag++) {
    const overlap = Math.max(1, n - lag);
    // Unbiased normalization normalized by zero-lag mean power, damped only if overlap is tiny.
    const ratio = overlap / n;
    const unbiased = (real[lag] / overlap) / (acf0 / n);
    const weight = ratio < 0.35 ? ratio / 0.35 : 1.0;
    acf[lag] = unbiased * weight;
  }

  let maxScore = 0;
  for (let i = 0; i < bpmGrid.length; i++) {
    const lag = (60 * odfRateHz) / bpmGrid[i];
    const val = interpolateLag(acf, lag, maxUsefulLag);
    if (val > 0) {
      scores[i] = val;
      if (val > maxScore) maxScore = val;
    }
  }

  if (maxScore > 1e-9) {
    const invMax = 1 / maxScore;
    for (let i = 0; i < scores.length; i++) {
      scores[i] *= invMax;
    }
  }

  return { bpmGrid, scores };
}
