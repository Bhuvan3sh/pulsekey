import { highPassButterworth2, normalizeRms } from '../common/filters';
import { separateHpss } from '../common/hpss';
import { computeStft } from '../common/spectral';

export interface OnsetEnvelopeOptions {
  fftSize?: number;
  hopSize?: number;
  useHpss?: boolean;
  lowPowerMode?: boolean;
}

export interface OnsetEnvelopeResult {
  envelope: Float32Array;
  odfRateHz: number;
  complexEnvelope: Float32Array;
  /** Kick+snare percussive anchor flux (30-3500 Hz, excludes hi-hats) for octave disambiguation. */
  lowBandEnvelope: Float32Array;
}

interface BandRange {
  startBin: number;
  endBin: number;
  weight: number;
  invWidth: number;
}

const NUM_BANDS = 8;
const BAND_MIN_HZ = 30;
const BAND_MAX_HZ = 11000;
const DRUM_BODY_MAX_HZ = 280;
const SNARE_SNAP_MIN_HZ = 900;
const SNARE_SNAP_MAX_HZ = 3200;
const HPSS_MAX_HZ = 6000;
const HPSS_KERNEL_SIZE = 7;
const LOG_COMPRESSION_GAMMA = 10.0;
const DRUM_ANCHOR_GAMMA = 6.0;
const TWO_PI = Math.PI * 2;

/**
 * Perceptual transient weights across 8 log-spaced bands (30 Hz - 11 kHz).
 * Slightly emphasizes kick (bands 0-1), snare body/snap (bands 3-5), and attack (band 6).
 */
const BAND_WEIGHTS = new Float32Array([1.35, 1.25, 1.05, 1.2, 1.3, 1.25, 1.1, 0.9]);

function wrapPhase(angle: number): number {
  let wrapped = angle % TWO_PI;
  if (wrapped > Math.PI) wrapped -= TWO_PI;
  else if (wrapped < -Math.PI) wrapped += TWO_PI;
  return wrapped;
}

function buildLogBands(sampleRate: number, fftSize: number, numBins: number): BandRange[] {
  const binHz = sampleRate / fftSize;
  const maxFreq = Math.min(BAND_MAX_HZ, sampleRate * 0.49);
  const minFreq = Math.max(BAND_MIN_HZ, binHz);
  const safeMax = Math.max(maxFreq, minFreq * 1.5);
  const ratio = safeMax / minFreq;

  const bands: BandRange[] = [];
  for (let b = 0; b < NUM_BANDS; b++) {
    const fLow = minFreq * Math.pow(ratio, b / NUM_BANDS);
    const fHigh = minFreq * Math.pow(ratio, (b + 1) / NUM_BANDS);
    let startBin = Math.max(1, Math.floor(fLow / binHz));
    let endBin = Math.min(numBins - 1, Math.ceil(fHigh / binHz));
    if (endBin < startBin) endBin = startBin;
    if (startBin >= numBins) {
      startBin = numBins - 1;
      endBin = numBins - 1;
    }
    const width = Math.max(1, endBin - startBin + 1);
    bands.push({
      startBin,
      endBin,
      weight: BAND_WEIGHTS[b],
      invWidth: 1 / Math.sqrt(width),
    });
  }
  return bands;
}

/**
 * Subtract centered local mean using O(N) prefix sums, half-wave rectify,
 * and scale robustly to [0, 1].
 */
function adaptiveNormalize(src: Float32Array, odfRateHz: number, alpha = 1.0): Float32Array {
  const n = src.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  const halfWin = Math.max(2, Math.round(0.25 * odfRateHz));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(src[i]) && src[i] > 0 ? src[i] : 0;
    prefix[i + 1] = prefix[i] + v;
  }

  let globalSum = 0;
  let globalSq = 0;
  for (let i = 0; i < n; i++) {
    const v = prefix[i + 1] - prefix[i];
    globalSum += v;
    globalSq += v * v;
  }
  const globalMean = globalSum / n;
  const globalVar = Math.max(0, globalSq / n - globalMean * globalMean);
  const globalStd = Math.sqrt(globalVar);

  // Small relative floor suppresses quantization hiss in quiet segments.
  const floor = globalMean * 0.08 + globalStd * 0.04;
  let maxVal = 0;

  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - halfWin);
    const hi = Math.min(n - 1, i + halfWin);
    const localMean = (prefix[hi + 1] - prefix[lo]) / (hi - lo + 1);
    const raw = prefix[i + 1] - prefix[i];
    const rectified = raw - (alpha * localMean + floor);
    if (rectified > 0) {
      out[i] = rectified;
      if (rectified > maxVal) maxVal = rectified;
    }
  }

  if (maxVal <= 1e-9) {
    out.fill(0);
    return out;
  }

  // Soft cap against single-frame glitch spikes using mean + 6 * std of positive peaks.
  let posSum = 0;
  let posSq = 0;
  let posCount = 0;
  for (let i = 0; i < n; i++) {
    const v = out[i];
    if (v > 0) {
      posSum += v;
      posSq += v * v;
      posCount++;
    }
  }
  let scaleMax = maxVal;
  if (posCount > 8) {
    const pMean = posSum / posCount;
    const pStd = Math.sqrt(Math.max(0, posSq / posCount - pMean * pMean));
    const robustMax = pMean + 6 * pStd;
    if (robustMax > 1e-9 && robustMax < maxVal) {
      scaleMax = robustMax;
    }
  }

  const invMax = 1 / scaleMax;
  for (let i = 0; i < n; i++) {
    const scaled = out[i] * invMax;
    out[i] = scaled > 1 ? 1 : scaled;
  }
  return out;
}

function hasUsableSignal(samples: Float32Array): boolean {
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (Number.isFinite(s)) sumSq += s * s;
  }
  return samples.length > 0 && Math.sqrt(sumSq / samples.length) > 1e-6;
}

/**
 * Compute hybrid onset detection function (ODF) combining:
 * 1. 8-band log-compressed, half-wave rectified spectral flux (weighted for kick/snare/hat).
 * 2. Rectified complex-domain / phase-deviation ODF (Bello et al., 2004) for tonal attacks.
 */
export function computeOnsetEnvelope(
  samples: Float32Array,
  sampleRate: number,
  options?: OnsetEnvelopeOptions,
): OnsetEnvelopeResult {
  const fftSize = options?.fftSize ?? 1024;
  const hopSize = options?.hopSize ?? 256;
  const safeRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 22050;
  const odfRateHz = safeRate / hopSize;

  if (!samples || samples.length < fftSize || !hasUsableSignal(samples)) {
    return {
      envelope: new Float32Array(0),
      odfRateHz,
      complexEnvelope: new Float32Array(0),
      lowBandEnvelope: new Float32Array(0),
    };
  }

  const useHpss = Boolean(options?.useHpss) && !options?.lowPowerMode;

  const filtered = highPassButterworth2(samples, safeRate, 30);
  const normalized = normalizeRms(filtered, 0.1);
  const stft = computeStft(normalized, fftSize, hopSize);

  const { mag, phase, numFrames, numBins } = stft;
  if (numFrames < 3 || numBins < 4) {
    return {
      envelope: new Float32Array(numFrames),
      odfRateHz,
      complexEnvelope: new Float32Array(numFrames),
      lowBandEnvelope: new Float32Array(numFrames),
    };
  }

  const binHz = safeRate / fftSize;

  // Run HPSS only on active rhythmic bins (<= 6 kHz) with a compact odd kernel for ~3x lower CPU.
  // Bins above 6 kHz are primarily percussive shimmer/hats and pass through directly.
  const hpssBins = Math.min(numBins, Math.max(8, Math.ceil(HPSS_MAX_HZ / binHz)));
  const percussiveLow = useHpss
    ? separateHpss(mag, hpssBins, HPSS_KERNEL_SIZE, HPSS_KERNEL_SIZE).percussive
    : null;
  const bands = buildLogBands(safeRate, fftSize, numBins);
  const rawFlux = new Float32Array(numFrames);
  const rawComplex = new Float32Array(numFrames);
  const rawLowBand = new Float32Array(numFrames);

  // Reusable log-magnitude buffers to avoid per-frame allocations.
  let prevLogMag = new Float32Array(numBins);
  let currLogMag = new Float32Array(numBins);

  const drumBodyMaxBin = Math.min(numBins - 1, Math.max(2, Math.ceil(DRUM_BODY_MAX_HZ / binHz)));
  const snareMinBin = Math.min(numBins - 1, Math.max(drumBodyMaxBin + 1, Math.floor(SNARE_SNAP_MIN_HZ / binHz)));
  const snareMaxBin = Math.min(numBins - 1, Math.max(snareMinBin, Math.ceil(SNARE_SNAP_MAX_HZ / binHz)));
  const firstMag = mag[0];
  const firstPerc = percussiveLow ? percussiveLow[0] : firstMag;
  for (let k = 0; k < numBins; k++) {
    const m = k < hpssBins ? firstPerc[k] : firstMag[k];
    prevLogMag[k] = Math.log1p(LOG_COMPRESSION_GAMMA * m);
  }

  const complexMaxBin = Math.min(numBins - 1, Math.ceil(Math.min(8000, safeRate * 0.48) / binHz));

  for (let t = 1; t < numFrames; t++) {
    const rawFrameMag = mag[t];
    const percFrameMag = percussiveLow ? percussiveLow[t] : rawFrameMag;
    const prevAnchorMag = percussiveLow ? percussiveLow[t - 1] : mag[t - 1];
    for (let k = 0; k < numBins; k++) {
      const m = k < hpssBins ? percFrameMag[k] : rawFrameMag[k];
      currLogMag[k] = Math.log1p(LOG_COMPRESSION_GAMMA * m);
    }

    // 1. Multi-band log-compressed positive spectral flux.
    let fluxSum = 0;
    for (let b = 0; b < bands.length; b++) {
      const band = bands[b];
      let bandPos = 0;
      for (let k = band.startBin; k <= band.endBin; k++) {
        const diff = currLogMag[k] - prevLogMag[k];
        if (diff > 0) bandPos += diff;
      }
      fluxSum += bandPos * band.invWidth * band.weight;
    }
    rawFlux[t] = fluxSum;

    // Kick+snare percussive anchor (30-280 Hz body + 900-3200 Hz snare/clap snap, zero hi-hat shimmer).
    // Uses percussive HPSS magnitudes when enabled so sustained 2-beat basslines do not trigger false halving.
    let kickBodySum = 0;
    for (let k = 1; k <= drumBodyMaxBin; k++) {
      const cM = k < hpssBins ? percFrameMag[k] : rawFrameMag[k];
      const pM = k < hpssBins ? prevAnchorMag[k] : mag[t - 1][k];
      const diff = Math.log1p(DRUM_ANCHOR_GAMMA * cM) - Math.log1p(DRUM_ANCHOR_GAMMA * pM);
      if (diff > 0) kickBodySum += diff;
    }
    let snareSnapSum = 0;
    for (let k = snareMinBin; k <= snareMaxBin; k++) {
      const cM = k < hpssBins ? percFrameMag[k] : rawFrameMag[k];
      const pM = k < hpssBins ? prevAnchorMag[k] : mag[t - 1][k];
      const diff = Math.log1p(DRUM_ANCHOR_GAMMA * cM) - Math.log1p(DRUM_ANCHOR_GAMMA * pM);
      if (diff > 0) snareSnapSum += diff;
    }
    const kickNorm = kickBodySum / Math.sqrt(Math.max(1, drumBodyMaxBin));
    const snareNorm = snareSnapSum / Math.sqrt(Math.max(1, snareMaxBin - snareMinBin + 1));
    rawLowBand[t] = 0.55 * kickNorm + 0.45 * snareNorm;

    // 2. Rectified complex-domain ODF (Bello et al., 2004) on raw STFT for tonal/legato onsets.
    if (t >= 2) {
      const mCurr = mag[t];
      const mPrev = mag[t - 1];
      const pCurr = phase[t];
      const pPrev1 = phase[t - 1];
      const pPrev2 = phase[t - 2];

      let cdSum = 0;
      for (let k = 1; k <= complexMaxBin; k++) {
        const curM = mCurr[k];
        const preM = mPrev[k];
        // Rectification keeps attacks and steady-energy pitch shifts while suppressing decays.
        if (curM < preM * 0.9 || curM < 1e-6) continue;

        const cCur = Math.log1p(LOG_COMPRESSION_GAMMA * curM);
        const cPre = Math.log1p(LOG_COMPRESSION_GAMMA * preM);
        const predPhase = 2 * pPrev1[k] - pPrev2[k];
        const dPhase = wrapPhase(pCurr[k] - predPhase);
        const distSq = cCur * cCur + cPre * cPre - 2 * cCur * cPre * Math.cos(dPhase);
        if (distSq > 0) cdSum += Math.sqrt(distSq);
      }
      rawComplex[t] = cdSum;
    }

    const tmp = prevLogMag;
    prevLogMag = currLogMag;
    currLogMag = tmp;
  }

  const fluxNorm = adaptiveNormalize(rawFlux, odfRateHz, 1.0);
  const complexEnvelope = adaptiveNormalize(rawComplex, odfRateHz, 0.95);
  const lowBandEnvelope = adaptiveNormalize(rawLowBand, odfRateHz, 0.65);

  const blended = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    blended[i] = 0.68 * fluxNorm[i] + 0.32 * complexEnvelope[i];
  }

  const envelope = adaptiveNormalize(blended, odfRateHz, 0.65);

  return {
    envelope,
    odfRateHz,
    complexEnvelope,
    lowBandEnvelope,
  };
}
