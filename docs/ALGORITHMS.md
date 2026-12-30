# Pulsekey MIR Algorithms

All analysis operates locally on mono float32 audio resampled to **22,050 Hz** (`ANALYSIS_SAMPLE_RATE`).

## 1. Preprocessing (`src/dsp/common/`)

- **Anti-aliased Resampling:** Low-pass prefilter + linear interpolation from the host `AudioContext` rate (typically 44.1 kHz or 48 kHz) to 22,050 Hz.
- **High-Pass Filtering:** 2nd-order Butterworth biquad (Direct Form II Transposed) removes DC offset and sub-30 Hz rumble with NaN/denormal guards.
- **STFT & Spectral Features:** Power-of-two Cooley–Tukey radix-2 FFT with precomputed twiddle/bit-reversal tables, Hann windowing, parabolic peak interpolation, and spectral flatness.
- **HPSS (Harmonic–Percussive Source Separation):** Soft-mask median-filter separation (Fitzgerald, 2010) with reused scratch buffers. Automatically skipped when `lowPowerMode` is active.
- **Tuning Estimation:** Parabolic peak interpolation across prominent tonal peaks (110 Hz–2,200 Hz) to estimate deviation from A=440 Hz equal temperament in `[-50, +50]` cents via a weighted circular histogram.
- **Sparse CQT Projection:** Tuning-corrected sparse Gaussian/Blackman-Harris DFT-to-CQT matrix (36 bins/octave, `fftSize = 4096`) stored in CSR format for fast low-end CPU execution.

## 2. Hybrid BPM / Tempo Pipeline (`src/dsp/tempo/`)

1. **Onset Detection Function (`onset.ts`):**
   - 8 log-spaced frequency bands (30 Hz–11 kHz), log-compressed (`log(1 + gamma * |X|)`), half-wave rectified spectral flux weighted toward transient bands.
   - Blended with complex-domain / phase-deviation onset cues (Bello et al., 2004) to catch softer tonal and legato attacks.
   - Adaptive local-mean subtraction and normalization.
2. **Autocorrelation (`autocorrelation.ts`):** FFT-accelerated autocorrelation of the onset envelope mapped onto `[45, 220]` BPM with parabolic peak interpolation.
3. **Fourier Tempogram (`tempogram.ts`):** Windowed Fourier tempogram (Grosche & Müller, 2011) aggregated robustly across tempo windows.
4. **IOI / Comb Histogram (`ioi.ts`):** Adaptive peak picking with soft-Gaussian inter-onset interval voting (direct, 2-beat, and 3-beat intervals) plus lightweight comb scoring.
5. **Hybrid Fusion & Octave Resolution (`estimator.ts`):**
   - Weighted fusion across ACF, Fourier tempogram, and IOI/comb scores.
   - Log-Gaussian perceptual prior centered near 120 BPM resolves half-time / double-time ambiguity while surfacing `½×` and `2×` alternates explicitly.
   - Sliding sub-windows detect DJ tempo shifts and report `stability: 'variable'` instead of blindly averaging.
6. **Beat Tracking (`beat-tracker.ts`):** Ellis (2007) dynamic-programming beat tracker refines BPM to 0.1 BPM precision via median/trimmed-mean inter-beat interval and predicts `nextBeatTimeMs` for the live pulse jewel indicator.

## 3. Hybrid Musical Key Pipeline (`src/dsp/key/`)

1. **Chroma Extraction (`chroma.ts`):**
   - Projects harmonic spectral frames through the tuning-corrected sparse CQT kernel.
   - Applies spectral whitening, energy weighting, and tonality weighting (`1 - spectralFlatness`).
   - Outputs both `fullChroma` (12 bins) and `bassChroma` (strictly below ~250 Hz), plus per-frame chromas for cadence and modulation tracking.
2. **Multi-Profile Classification (`profiles.ts`, `classifier.ts`):**
   - Computes Pearson correlation across all 24 major and minor keys against three published profiles on bass-weighted chroma (default 75% full / 25% bass):
     - Krumhansl–Kessler (1990)
     - Temperley (2005) revised CBMS profiles
     - Albrecht–Shanahan (2013)
   - Weighted ensemble score combines all three profile correlations.
   - Explicit relative major/minor disambiguation inspects bass tonic energy, tonic triad balance, and dominant/leading-tone cadence cues (including harmonic-minor raised 7th transitions).
3. **Modulation Timeline (`estimator.ts`):**
   - Sliding 20–24 s windows (4 s hop when audio >= 30 s) detect sustained key changes and emit `KeyModulationEvent[]`.
4. **Track-Change & Convergence (`analyzer.ts`):**
   - Monitors silence gaps (`> 1.5 s`), chroma cosine distance, and sustained BPM jumps (`> 6%`) to reset cleanly between tracks or ads.

## References

- Bello, J. P. et al. (2004). *Phase-based note onset detection for music signals.* ICASSP.
- Ellis, D. P. W. (2007). *Beat tracking by dynamic programming.* Journal of New Music Research.
- Fitzgerald, D. (2010). *Harmonic/percussive separation using median filtering.* DAFx.
- Grosche, P. & Müller, M. (2011). *Extracting predominant local pulse information from music recordings.* IEEE TASLP.
- Krumhansl, C. L. (1990). *Cognitive Foundations of Musical Pitch.* Oxford University Press.
- Temperley, D. (2005). *Music and Probability.* MIT Press.
- Albrecht, J. & Shanahan, D. (2013). *The use of large corpora to train a new type of key-finding algorithm.* Music Perception.
