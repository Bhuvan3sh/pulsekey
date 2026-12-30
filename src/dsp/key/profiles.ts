/**
 * Published 12-bin tonal pitch-class key profiles (index 0 = tonic,
 * proceeding chromatically through semitone 11 = leading tone).
 *
 * All raw profiles are stored exactly as published, alongside pre-computed
 * zero-mean, unit-norm versions for fast Pearson correlation in the classifier.
 */

export interface KeyProfilePair {
  readonly id: 'krumhansl_kessler' | 'temperley' | 'albrecht_shanahan';
  readonly name: string;
  readonly major: Float32Array;
  readonly minor: Float32Array;
  /** Zero-mean, L2-normalized major profile (dot product = Pearson r). */
  readonly majorNormalized: Float32Array;
  /** Zero-mean, L2-normalized minor profile (dot product = Pearson r). */
  readonly minorNormalized: Float32Array;
}

/**
 * Subtract the arithmetic mean and divide by the L2 norm so that the dot
 * product with any zero-mean, L2-normalized 12-bin chroma equals Pearson's r.
 */
export function normalizeProfileZeroMean(profile: Float32Array): Float32Array {
  const n = profile.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  let mean = 0;
  for (let i = 0; i < n; i++) {
    mean += profile[i];
  }
  mean /= n;

  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const centered = profile[i] - mean;
    out[i] = centered;
    sumSq += centered * centered;
  }

  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i++) {
      out[i] *= inv;
    }
  }
  return out;
}

/**
 * Circularly rotate a 12-bin profile so tonic index 0 lands on pitch class `shift`.
 * Positive `shift` shifts C-major/C-minor profile up by `shift` semitones
 * (i.e. `out[(i + shift) % n] = profile[i]`).
 */
export function rotateProfile(profile: Float32Array, shift: number): Float32Array {
  const n = profile.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  const s = ((shift % n) + n) % n;
  for (let i = 0; i < n; i++) {
    out[(i + s) % n] = profile[i];
  }
  return out;
}

function buildProfilePair(
  id: KeyProfilePair['id'],
  name: string,
  rawMajor: readonly number[],
  rawMinor: readonly number[],
): KeyProfilePair {
  const major = Float32Array.from(rawMajor);
  const minor = Float32Array.from(rawMinor);
  return {
    id,
    name,
    major,
    minor,
    majorNormalized: normalizeProfileZeroMean(major),
    minorNormalized: normalizeProfileZeroMean(minor),
  };
}

/**
 * Krumhansl-Kessler (1990) probe-tone ratings.
 * Temperley (2005) revised Kostka-Payne corpus-derived profiles.
 * Albrecht-Shanahan (2013) large-corpus profiles with improved minor treatment.
 */
export const KEY_PROFILES: readonly KeyProfilePair[] = [
  buildProfilePair(
    'krumhansl_kessler',
    'Krumhansl-Kessler (1990)',
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
  ),
  buildProfilePair(
    'temperley',
    'Temperley (2005)',
    [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400],
    [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330],
  ),
  buildProfilePair(
    'albrecht_shanahan',
    'Albrecht-Shanahan (2013)',
    [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.080, 0.008, 0.081],
    [0.220, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052],
  ),
];

/**
 * Empirical ensemble weights for [Krumhansl-Kessler, Temperley, Albrecht-Shanahan].
 * Validated via ablation on 54 commercial English/International/Indian tracks:
 * Krumhansl-Kessler (1990) probe-tone weights elevate chromatic non-diatonic bins
 * (2.23–2.88) and hurt real pop/EDM accuracy by ~10–15% relative to Albrecht-Shanahan
 * (2013) + Temperley (2005), which retain crisp diatonic contrast.
 */
export const DEFAULT_PROFILE_WEIGHTS: readonly [number, number, number] = [0.0, 0.2, 0.8];
