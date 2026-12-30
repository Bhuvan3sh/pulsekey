# Pulsekey

Local-only Chromium Manifest V3 extension that detects musical **key** and **BPM** from the active browser tab.

## Design Goals

- **100% Local Processing:** Zero network requests, zero uploads, zero remote code. Audio stays inside a bounded ~90-second in-memory ring buffer (~7.9 MB) and is discarded on stop.
- **Stable & Non-Blocking:** Capture runs in an MV3 offscreen document via `AudioWorklet`, and all DSP runs in a dedicated Web Worker. Tab playback stays audible and uninterrupted.
- **Smooth on Low-End Devices:** Preallocated typed-array DSP buffers, sparse CQT kernels, automatic CPU budget throttling (`LOW_END_CPU_BUDGET_MS = 350 ms`), GPU-friendly VU bar transforms, and optional Low-Power Mode.
- **Analogue Studio Aesthetic:** Warm matte charcoal-graphite chassis, ivory tabular numerals, hairline calibrated VU scale, stamped Camelot / Open Key badge, and tungsten-amber readout accents. Dark, Light, and System themes are supported.

## Permissions

Pulsekey requests only the minimum required MV3 permissions:

- `tabCapture` — capture audio from the active tab when you click **Start**.
- `offscreen` — host the `AudioWorklet` and DSP `Web Worker` safely off the popup lifecycle.
- `activeTab` — identify the active tab you clicked on.
- `storage` — persist user preferences and optional local detection history.

No `host_permissions`, no content scripts, no `scripting` API, and strict CSP (`script-src 'self'; object-src 'self';`).

## Development

```bash
npm install
npm run icons       # Regenerate PNG icons (public/icons/) and store tile (store-assets/)
npm run typecheck   # TypeScript strict check
npm run lint        # ESLint check
npm test            # Vitest unit tests
npm run build       # Build unpacked MV3 extension into dist/
npm run bench       # Offline MIR benchmark suite
npm run bench:quick # Fast CI benchmark subset
```

## Load Unpacked in Chrome / Edge / Brave

1. Run `npm run build`.
2. Open `chrome://extensions`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the `dist/` directory.
5. Open a tab playing audio, click the **Pulsekey** toolbar icon, and click **Start**.

## Project Layout

```text
manifest.json                 MV3 extension manifest
_locales/en/messages.json     Localized extension metadata
scripts/generate-icons.mjs    Zero-dependency PNG icon & promo tile generator
src/shared/                   Constants, types, messages, notation, storage helpers
src/dsp/common/               FFT, filters, resampler, ring buffer, STFT, HPSS, CQT, tuning
src/dsp/tempo/                Onset flux, ACF, Fourier tempogram, IOI, Ellis DP beat tracker
src/dsp/key/                  Key profiles, tuning-corrected chroma, relative pair classifier
src/dsp/analyzer.ts           Streaming coordinator, track-change detector, CPU throttle
src/dsp/worker.ts             Dedicated DSP Web Worker entrypoint
src/worklet/                  Standalone AudioWorklet PCM capture processor
src/offscreen/                Offscreen audio host & adaptive scheduler
src/background/               MV3 service worker, tab lifecycle, badge updates
src/ui/popup/                 Preact analogue studio-instrument popup UI
bench/                        Deterministic synthetic benchmark harness & codec tests
tests/unit/                   Vitest unit tests
```

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Runtime topology, lifecycle, and low-end design
- [docs/ALGORITHMS.md](docs/ALGORITHMS.md) — Hybrid BPM and musical key MIR pipelines
- [PRIVACY.md](PRIVACY.md) — Local-only data handling policy
- [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES) — Dependency license inventory
- [CHANGELOG.md](CHANGELOG.md) — End-to-end project audit trail

## License

MIT — see [LICENSE](LICENSE).
