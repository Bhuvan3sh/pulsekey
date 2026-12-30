/** Shared DSP, timing, and music-theory constants for Pulsekey. */

/** Target mono analysis sample rate in Hz (good balance of accuracy and low-end CPU). */
export const ANALYSIS_SAMPLE_RATE = 22050;

/** Bounded rolling audio buffer duration in seconds (~7.9 MB Float32 at 22.05 kHz). */
export const RING_BUFFER_SECONDS = 90;

/** Minimum buffered audio required before attempting any estimation. */
export const MIN_ANALYSIS_SECONDS = 3;

/** Target seconds for the first preliminary key/tempo estimate. */
export const FIRST_ESTIMATE_SECONDS = 4;

/** Default window duration in seconds for confident convergence. */
export const CONFIDENT_WINDOW_SECONDS = 15;

/** RMS amplitude threshold below which input is treated as silence. */
export const SILENCE_RMS_THRESHOLD = 0.004;

/** Silence gap duration in seconds that indicates a track/ad boundary. */
export const AD_GAP_SECONDS = 1.5;

/** Single analysis pass wall-clock budget (ms) before enabling low-power throttling. */
export const LOW_END_CPU_BUDGET_MS = 350;

/** Default interval between DSP analysis passes (ms). */
export const DEFAULT_ANALYSIS_INTERVAL_MS = 1000;

/** Extended interval between DSP analysis passes in low-power mode (ms). */
export const LOW_POWER_ANALYSIS_INTERVAL_MS = 2500;

/** Minimum supported tempo in BPM. */
export const MIN_BPM = 45;

/** Maximum supported tempo in BPM. */
export const MAX_BPM = 220;

/** Chromatic pitch class labels using sharps. */
export const PITCH_CLASS_SHARPS = [
  'C',
  'C♯',
  'D',
  'D♯',
  'E',
  'F',
  'F♯',
  'G',
  'G♯',
  'A',
  'A♯',
  'B',
] as const;

/** Chromatic pitch class labels using flats. */
export const PITCH_CLASS_FLATS = [
  'C',
  'D♭',
  'D',
  'E♭',
  'E',
  'F',
  'G♭',
  'G',
  'A♭',
  'A',
  'B♭',
  'B',
] as const;
