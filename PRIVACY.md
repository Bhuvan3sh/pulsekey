# Privacy Policy — Pulsekey

**Effective date:** 2026-12-23

Pulsekey performs **100% local audio analysis** inside your Chromium browser.

## What Pulsekey Accesses

- **Active Tab Audio (`tabCapture` + `activeTab`):** Used solely to read audio samples from the tab you explicitly click **Start** on, in real time, inside an extension offscreen document. The audio is routed directly back to your speakers so playback is never muted.
- **Offscreen Document (`offscreen`):** Used to run the Web Audio `AudioWorklet` and dedicated DSP `Web Worker` off the main thread.
- **Local Storage (`storage`):** Used to save your preferences (notation, theme, window length, low-power toggle, floating overlay toggle) and optional local detection history (page title, detected BPM, detected key, timestamp).
- **Scoped Floating Music Overlay (Content Script):** Runs locally inside an isolated Shadow DOM on supported music sites (`youtube.com`, `music.youtube.com`, `open.spotify.com`, `music.apple.com`, `soundcloud.com`, `bandcamp.com`, `deezer.com`, `listen.tidal.com`, `twitch.tv`) solely to display the current track title and Pulsekey's locally detected BPM/key. It never sends page data anywhere and can be turned off via the **Floating overlay** setting.

## What Pulsekey Does Not Do

- **No audio recording or upload.** Raw PCM samples live strictly in a bounded rolling memory buffer (~90 seconds, ~7.9 MB) inside your browser and are discarded on stop, tab close, or track reset.
- **No network requests.** Pulsekey contains zero analytics, zero telemetry, zero remote scripts, and zero third-party API calls.
- **No broad host permissions.** Pulsekey requests zero `host_permissions` and zero `<all_urls>` access; its overlay content script is strictly scoped to the nine music platforms listed above.

## Your Controls

- Click **Stop** at any time to terminate audio capture and release all memory buffers.
- Disable **Keep history** in Settings to prevent local history entries from being stored.
- Click **Clear history** in the History drawer to wipe all saved entries immediately.
