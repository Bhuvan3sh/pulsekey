# Pulsekey Architecture

## Runtime Topology (Chromium MV3)

Pulsekey isolates audio capture, signal processing, state management, and rendering across four execution contexts so that neither audio playback nor the browser UI ever stutters:

```text
Popup UI (Preact)
   │  chrome.runtime.sendMessage (UiToSwMessage)
   ▼
Service Worker (background.js)
   │  chrome.tabCapture.getMediaStreamId + chrome.offscreen
   ▼
Offscreen Document (offscreen.html + offscreen.js)
   ├── MediaStreamAudioSourceNode ──► AudioContext.destination   (tab stays audible!)
   ├── MediaStreamAudioSourceNode ──► AudioWorkletNode           (capture-processor.js)
   │                                    └── Float32 PCM chunks (2048 frames, transferable)
   ├── StreamingResampler (device rate ──► 22,050 Hz mono)
   ├── FloatRingBuffer (90 s bounded capacity ≈ 7.9 MB)
   └── Dedicated Web Worker (dsp-worker.js)
          └── PulsekeyAnalyzer (tempo + key + track-change + CPU timing)
```

## Key Engineering Guarantees

### 1. Audible Pass-Through
`tabCapture` mutes the captured tab by default. The offscreen document immediately wires `MediaStreamAudioSourceNode -> AudioContext.destination` while tapping the same source into `AudioWorkletNode`. The worklet is **never** connected to `destination`, preventing gain doubling or feedback.

### 2. Bounded Memory & Zero Leaks
- `capture-processor.ts` accumulates mono frames into reusable fixed 2048-sample chunks and transfers ownership (`[samples.buffer]`) to the offscreen host.
- `FloatRingBuffer` caps buffered audio at `RING_BUFFER_SECONDS * ANALYSIS_SAMPLE_RATE` (`90 * 22050 = 1,984,500` float32 samples, ~7.9 MB).
- Stopping capture disconnects audio nodes, stops every `MediaStreamTrack`, closes `AudioContext`, resets the ring buffer, and resets/terminates the worker.

### 3. Low-End Device Adaptation
- Default analysis cadence is `2000 ms` (`DEFAULT_ANALYSIS_INTERVAL_MS`).
- If `settings.lowPowerMode` is enabled **or** a single analysis pass exceeds `350 ms` (`LOW_END_CPU_BUDGET_MS`), the scheduler flips `isLowPowerThrottled = true` and widens the interval to `4500 ms` (`LOW_POWER_ANALYSIS_INTERVAL_MS`), skipping expensive HPSS passes while keeping multi-band spectral flux + tuning-corrected chroma active.
- An `isAnalyzing` mutex prevents overlapping worker jobs from piling up.
- Once tempo and key converge (`isConfident: true`), heavy recomputation pauses until silence/track-change cues wake it.

### 4. Resilient MV3 Lifecycle
- Service worker guards `chrome.offscreen.createDocument` with `chrome.runtime.getContexts` and an in-flight lock so double-clicks cannot throw duplicate-document errors.
- `chrome.tabs.onRemoved` cleans up capture when the target tab closes.
- `chrome.tabs.onUpdated` updates the displayed title and resets analysis on navigation.
- Active session state is mirrored to `chrome.storage.session`, while user preferences and optional history live in `chrome.storage.local`.

### 5. Standalone MV3 Build Bundles
`vite.config.ts` builds:
- `popup.html` + `popup.js`
- `offscreen.html` + `offscreen.js`
- `background.js` (ESM service worker)
- `capture-processor.js` (standalone IIFE bundle — zero imports for `audioWorklet.addModule`)
- `dsp-worker.js` (standalone single-file ES module worker — zero broken relative chunks)
- `manifest.json`, `_locales/en/messages.json`, and `icons/{16,32,48,128}.png`
