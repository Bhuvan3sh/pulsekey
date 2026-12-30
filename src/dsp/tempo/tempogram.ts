const TWO_PI = Math.PI * 2;

function computeMedian(values: Float32Array, scratch: Float32Array): number {
  const len = values.length;
  if (len === 0) return 0;
  if (len === 1) return values[0];
  scratch.set(values);
  scratch.sort();
  const mid = len >> 1;
  return len % 2 === 1 ? scratch[mid] : 0.5 * (scratch[mid - 1] + scratch[mid]);
}

/**
 * Windowed Fourier tempogram (Grosche & Müller, 2011) evaluated directly on `bpmGrid`
 * using a coupled-form complex oscillator recurrence for low-end CPU speed (no inner trig).
 * Returns robust window-aggregated magnitude normalized to [0, 1].
 */
export function computeFourierTempogram(
  envelope: Float32Array,
  odfRateHz: number,
  bpmGrid: Float32Array,
): Float32Array {
  const numBpm = bpmGrid.length;
  const scores = new Float32Array(numBpm);
  const n = envelope.length;

  if (n < 16 || numBpm === 0 || !Number.isFinite(odfRateHz) || odfRateHz <= 0) {
    return scores;
  }

  // 7s analysis window, 1.5s hop balances frequency resolution and robustness to tempo shifts.
  const winLen = Math.min(n, Math.max(16, Math.round(7.0 * odfRateHz)));
  const hopLen = Math.max(1, Math.round(1.5 * odfRateHz));

  const windowStarts: number[] = [];
  if (n <= winLen) {
    windowStarts.push(0);
  } else {
    for (let start = 0; start + winLen <= n; start += hopLen) {
      windowStarts.push(start);
    }
    const lastStart = n - winLen;
    if (windowStarts[windowStarts.length - 1] < lastStart) {
      windowStarts.push(lastStart);
    }
  }

  const numWindows = windowStarts.length;
  const hann = new Float32Array(winLen);
  let hannSum = 0;
  const denom = Math.max(1, winLen - 1);
  for (let i = 0; i < winLen; i++) {
    const w = 0.5 * (1 - Math.cos((TWO_PI * i) / denom));
    hann[i] = w;
    hannSum += w;
  }
  const invHannSum = hannSum > 0 ? 1 / hannSum : 1 / winLen;

  // Precompute windowed, mean-centered frames once across all BPM bins.
  const frames: Float32Array[] = new Array(numWindows);
  for (let w = 0; w < numWindows; w++) {
    const start = windowStarts[w];
    let mean = 0;
    for (let i = 0; i < winLen; i++) {
      const v = envelope[start + i];
      mean += Number.isFinite(v) ? v : 0;
    }
    mean /= winLen;

    const buf = new Float32Array(winLen);
    for (let i = 0; i < winLen; i++) {
      const v = envelope[start + i];
      buf[i] = ((Number.isFinite(v) ? v : 0) - mean) * hann[i];
    }
    frames[w] = buf;
  }

  const binMagnitudes = new Float32Array(numWindows);
  const scratch = new Float32Array(numWindows);
  let maxScore = 0;

  for (let b = 0; b < numBpm; b++) {
    const freqHz = bpmGrid[b] / 60;
    const omega = (TWO_PI * freqHz) / odfRateHz;
    const cosStep = Math.cos(omega);
    const sinStep = Math.sin(omega);

    let sumMag = 0;
    for (let w = 0; w < numWindows; w++) {
      const frame = frames[w];
      let re = 0;
      let im = 0;
      let c = 1;
      let s = 0;

      // Coupled-form recurrence avoids Math.cos/sin inside the inner sample loop.
      for (let i = 0; i < winLen; i++) {
        const x = frame[i];
        re += x * c;
        im -= x * s;
        const nextC = c * cosStep - s * sinStep;
        s = s * cosStep + c * sinStep;
        c = nextC;
      }

      const mag = Math.sqrt(re * re + im * im) * invHannSum;
      binMagnitudes[w] = mag;
      sumMag += mag;
    }

    const medianMag = computeMedian(binMagnitudes, scratch);
    const meanMag = sumMag / numWindows;
    const agg = 0.6 * medianMag + 0.4 * meanMag;
    scores[b] = agg;
    if (agg > maxScore) maxScore = agg;
  }

  if (maxScore > 1e-9) {
    const invMax = 1 / maxScore;
    for (let b = 0; b < numBpm; b++) {
      scores[b] *= invMax;
    }
  } else {
    scores.fill(0);
  }

  return scores;
}
