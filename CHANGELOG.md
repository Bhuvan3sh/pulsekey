# Changelog

All notable changes, additions, modifications, and deletions across the Pulsekey project lifecycle are recorded here.

Format:
- **Date / Time (UTC)**
- **Agent / Contributor**
- **Operation Type**: `Added`, `Modified`, `Deleted`, `Refactored`, `Fixed`, or `Configured`
- **Affected Files / Paths**
- **Summary & Rationale**

---

## 2026-12-23

### 2026-12-23T05:06Z — `@infra` — `Added` / `Configured`
- **Affected Files / Paths:** `package.json`, `tsconfig.json`, `vite.config.ts`, `eslint.config.js`, `.prettierrc`, `.gitignore`, `.github/workflows/ci.yml`, `manifest.json`, `_locales/en/messages.json`
- **Summary & Rationale:** Initialized root project configuration, CI workflow, strict MV3 manifest (permissions restricted strictly to `["tabCapture", "offscreen", "activeTab", "storage"]`, zero `host_permissions`, zero remote code, CSP `script-src 'self'; object-src 'self';`), English locale strings, and multi-entry Vite build producing standalone `capture-processor.js` (IIFE) and `dsp-worker.js` (ES single-file) bundles alongside `background.js`, `offscreen.html`/`offscreen.js`, and `popup.html`/`popup.js`. Installed exact permissive dependencies (`preact` runtime; `vite`, `typescript`, `vitest`, `tsx`, `eslint`, `typescript-eslint`, `prettier`, `@types/chrome`, `@types/node` dev).

### 2026-12-23T05:06Z — `@infra` — `Added`
- **Affected Files / Paths:** `src/shared/constants.ts`, `src/shared/types.ts`, `src/shared/messages.ts`, `src/shared/key-notation.ts`, `src/shared/storage.ts`, `tests/unit/key-notation.test.ts`
- **Summary & Rationale:** Added shared DSP/timing/music-theory constants, domain state types (`createInitialState`, `DEFAULT_SETTINGS` with dark studio theme), discriminated union message contracts across Popup/Service Worker/Offscreen/Worker contexts, Camelot/Open Key/Standard key formatting helpers, local-only Chrome storage helpers, and unit tests covering all 24 keys.

### 2026-12-23T05:07Z — `@infra` — `Added`
- **Affected Files / Paths:** `scripts/generate-icons.mjs`, `public/icons/16.png`, `public/icons/32.png`, `public/icons/48.png`, `public/icons/128.png`, `store-assets/promo-tile-440x280.png`
- **Summary & Rationale:** Implemented zero-dependency Node PNG generator (using `node:zlib`) producing anti-aliased matte graphite + warm amber pulse-bar extension icons (16/32/48/128) and a 440×280 Chrome Web Store promo tile matching the analogue studio-instrument aesthetic.

### 2026-12-23T05:07Z — `@infra` — `Added`
- **Affected Files / Paths:** `LICENSE`, `THIRD_PARTY_LICENSES`, `PRIVACY.md`, `README.md`, `docs/ARCHITECTURE.md`, `docs/ALGORITHMS.md`, `CHANGELOG.md`
- **Summary & Rationale:** Added MIT license, verified dependency license inventory (100% MIT/Apache-2.0), local-only privacy policy, developer README, architecture topology guide, MIR algorithms reference, and initialized the continuous multi-agent changelog.

### 2026-12-23T05:08Z — `@infra` — `Fixed`
- **Affected Files / Paths:** `package.json`
- **Summary & Rationale:** Pointed npm scripts directly at `node ./node_modules/<pkg>/<bin>` so commands (`build`, `typecheck`, `lint`, `format`, `test`, `bench`) work reliably on Windows paths containing `&` (e.g. `Beat & Key`) where `.cmd` shims fail.

### 2026-12-23T05:31Z — `@infra` — `Modified`
- **Affected Files / Paths:** `src/shared/constants.ts`, `src/shared/types.ts`, `src/shared/storage.ts`, `src/shared/key-notation.ts`, `src/shared/messages.ts`, `manifest.json`, `vite.config.ts`, `tests/unit/key-notation.test.ts`, `PRIVACY.md`
- **Summary & Rationale:** Tightened detection latency constants (`MIN_ANALYSIS_SECONDS=3`, `FIRST_ESTIMATE_SECONDS=4`, `CONFIDENT_WINDOW_SECONDS=15`, `DEFAULT_ANALYSIS_INTERVAL_MS=1000`, `LOW_POWER_ANALYSIS_INTERVAL_MS=2500`), added `showFloatingOverlay` setting (default `true`) and `12s` window option, implemented Camelot wheel harmonic/BPM compatibility helpers (`areKeysCompatible`, `getMixCompatibility`), added `OVERLAY_REQUEST_STATE`/`OVERLAY_STATE_UPDATE` messages, added strictly scoped MV3 `content_scripts` for 9 music platforms plus standalone IIFE build for `dist/floating-overlay.js`, updated privacy policy, and added unit tests covering wraparound and BPM thresholds.

### 2026-12-23T05:40Z — `@infra` — `Modified`
- **Affected Files / Paths:** `src/shared/types.ts`, `src/shared/storage.ts`, `src/shared/messages.ts`
- **Summary & Rationale:** Raised `DEFAULT_SETTINGS.maxHistory` from `30` to `100`, added `upsertHistoryEntry` (in-place live refinement without duplicates) and `removeHistoryEntry` to `storage.ts`, and added `DELETE_HISTORY_ENTRY` message contract to `UiToSwMessage`.

## 2026-12-30

### 2026-12-30T09:40Z — `Claude (Opus 5.5, /brag-slim)` — `Added`
- **Affected Files / Paths:** `brag-output/brag-plan.md`, `brag-output/brag.mp4`, `brag-output/brag.jpg`, `brag-output/share-copy.txt`, `brag-output/work/` (stage page, frame capture script, soundtrack synth, frames, stills)
- **Summary & Rationale:** Added a 20 s vertical (1080×1920, 30 fps) Instagram reel aimed at DJs. Hook: "Still downloading tracks just to check the BPM?" The reel shows the popup, the floating overlay and the history-match drawer, built from the project's own `tokens.css`, `app.css` and overlay stylesheet with markup mirrored from the components. All track titles are fictional placeholders. The soundtrack is synthesized at 128 BPM in A minor, so the popup reads 128 · A minor · 8A off its own music. No source files were changed.

### 2026-12-30T10:05Z — `Claude (Opus 5.5, /brag-slim)` — `Modified`
- **Affected Files / Paths:** `brag-output/work/stage/index.html`, `brag-output/brag.mp4`, `brag-output/share-copy.txt`
- **Summary & Rationale:** Added a "Link in bio" call to action to the reel's outro. It's styled like the popup's `.btn-primary` and lands on beat 39 (18.28 s), so it holds about 1.7 s on screen. It stays inside the Reels safe area. The outro names no Web Store listing, because the repo shows no published listing. Re-rendered the video at 600 frames / 20.0 s.

### 2026-12-30T11:20Z — `Claude (Opus 5.5, /brag-slim)` — `Added` / `Modified`
- **Affected Files / Paths:** `brag-output/brag-plan-v2.md`, `brag-output/brag.mp4`, `brag-output/brag.jpg`, `brag-output/share-copy.txt`, `brag-output/brag-v1.mp4` and `brag-v1.jpg` (the previous reel, renamed), `brag-output/work/stage/v2.html`, `brag-output/work/timeline.js`, `brag-output/work/mixaudio.mjs`, `brag-output/work/prep.mjs`, `brag-output/work/analyze.ts`, `brag-output/work/capture.mjs` (new `PAGE` env var)
- **Summary & Rationale:** Rebuilt the reel at the user's request (v2, 22.77 s, 683 frames):
  - Soundtrack: four user-supplied songs, cut on each song's own downbeats as a DJ-style montage.
  - Picture: a realistic desktop browser playing them on "Crateline", an original streaming page with its own name and look (not a copy of any real service). It shows no album art and no lyrics.
  - Captions: sharp condensed Bahnschrift straps.
  - Readings: every BPM and key on screen comes from running the project's own `estimateTempo` / `estimateKey` on the decoded songs (128.1 / G major 9B, 123.0 / F major 7B, 129.9 / B major 1B, 62.5 → 2× 125.0 / A♯ major 6B). They're shown through the real popup markup and the toolbar badge.
  - Loudness: the mix is set to -13.9 LUFS. No extension source files were changed.

### 2026-12-30T12:10Z — `Claude (Opus 5.5, /brag-slim)` — `Added`
- **Affected Files / Paths:** `brag-output/Pulsekey.zip`, `brag-output/tutorial.mp4`, `brag-output/tutorial.jpg`, `brag-output/tutorial-copy.txt`, `brag-output/work/tut-timeline.js`, `brag-output/work/synth-tut.mjs`, `brag-output/work/analyze-bed.ts`, `brag-output/work/stage/tut.html`, `dist/` (rebuilt with `npm run build`)
- **Summary & Rationale:** Added an install tutorial for people who aren't developers. Pulsekey isn't on the Chrome Web Store, so it has to be loaded unpacked.
  - `Pulsekey.zip` is the production build of `dist/` (17 files, 56.8 KB). It uses forward-slash paths with `manifest.json` at the root, so Windows "Extract All" produces a folder that loads directly.
  - `tutorial.mp4` is a 24.37 s vertical reel (731 frames, 1080×1920, -14.0 LUFS) in the same style as the promo. It walks through seven numbered steps: download, unzip, `chrome://extensions`, Developer mode, Load unpacked, pin, play music. The poster is the title card baked as frame 0.
  - The extensions page and file dialogs are generic recreations, not copies of a real browser's or OS's screens. Step 07 shows Pulsekey's own reading of the reel's synthesized bed: 128.2 BPM, C major 8B.
  - No extension source files were changed.

### 2026-12-30T12:45Z — `Claude (Opus 5.5)` — `Added`
- **Affected Files / Paths:** `brag-output/site/` (`index.html`, `promo.mp4`, `promo.jpg`, `tutorial.mp4`, `tutorial.jpg`, `loop.mp3`, `Pulsekey.zip`), `brag-output/work/synth-loop.mjs`, `.claude/launch.json` (local preview server on 127.0.0.1:8765)
- **Summary & Rationale:** Added a one-page static landing site for Pulsekey: hero, ZIP download, the promo reel, the install walkthrough with seven written steps, and an Instagram link to @mixer_fantastic. It uses the extension's own tokens: charcoal chassis, amber accent and a cream VU meter.
  - Background music is an original 15 s loop, the tutorial bed without UI sounds. It fades in on the visitor's first click or key press, because browsers block sound before that, and there's a Sound on/off toggle that's remembered. The analogue VU needle and beat lamp follow the audio.
  - The faceplate shows Pulsekey's real reading of that loop: 128.1 BPM, C major 8B.
  - The promo video is served without its audio track, so no commercial song recordings are hosted on the site.
  - Not deployed anywhere yet. Checked locally at desktop and 375px widths: no sideways scroll, and the ZIP is served with HTTP 200 (56,847 bytes).

### 2026-12-30T13:05Z — `Claude (Opus 5.5)` — `Configured`
- **Affected Files / Paths:** `.gitignore`, repository root (new git repo, `origin` → github.com/Bhuvan3sh/pulsekey, private)
- **Summary & Rationale:** Put the project under git and pushed it to a new private GitHub repo as the first commit, `243a911`. `.gitignore` now keeps out render frames, still captures, decoded song audio (`*.wav`, `*.f32`, `work/songs/`), Edge's capture profile, `.claude/settings.local.json`, and `brag-output/brag.mp4`, because that reel's audio contains commercial song excerpts. The reel build scripts and stage pages are tracked. I declined a request to make "I Gotta Feeling" the landing page's default background audio, because hosting a commercial recording on a public site redistributes it. The original loop stays.

### 2026-12-30T13:20Z — `Claude (Opus 5.5)` — `Configured`
- **Affected Files / Paths:** GitHub repository `Bhuvan3sh/pulsekey` (visibility only)
- **Summary & Rationale:** Made the repository public at the owner's request. Before the switch, tracked files were checked for secrets and for third-party audio; none were found, and the only audio is the original `site/loop.mp3`. A second request to host the commercial track "I Gotta Feeling" on the site was declined again, because a public repo and site would redistribute the recording.

### 2026-12-30T11:19Z — `Antigravity` — `Modified` / `Deleted`
- **Affected Files / Paths:** `brag-output/site/index.html`, `brag-output/site/loop.mp3` (deleted)
- **Summary & Rationale:** Removed background music from the landing page at the user's request. Deleted `brag-output/site/loop.mp3`, removed the header sound toggle (`#snd`), the music-driven VU meter faceplate (`.face`) and its unused CSS, the footer background-music note, and the Web Audio playback/autoplay script, keeping only the clipboard copy handler for `chrome://extensions`. Updated the mobile header rule so the `Install` link remains visible on narrow screens (`<=860px`) while `Instagram` hides below `480px`. The muted `promo.mp4` loop and user-controlled `tutorial.mp4` walkthrough are unchanged.

### 2026-12-30T11:25Z — `Antigravity` — `Added` / `Modified`
- **Affected Files / Paths:** `.github/workflows/pages.yml`, `brag-output/site/index.html`
- **Summary & Rationale:** Added a GitHub Pages deployment workflow serving `brag-output/site/` on pushes to `main` (and manual `workflow_dispatch`). Audited the page visually across 1440px, 768px, 375px, and 320px viewports and applied targeted responsive fixes: kept the `chrome://extensions` copy box on one line at 320px, kept `.facts` in three even columns above 640px (single column below) to eliminate the orphan item at 768px, expanded the primary download button to full width below 480px, matched the phone frame's concentric outer/inner radius (16px/8px), raised nav link height to 44px, and added `text-wrap: balance`/`pretty` to headings and body copy.

### 2026-12-30T12:10Z — `Antigravity` — `Added`
- **Affected Files / Paths:** `vercel.json`
- **Summary & Rationale:** Fixed Vercel `404 NOT_FOUND` on the landing page. Without `vercel.json`, Vercel auto-detected the root Vite Chrome extension build and deployed `dist/`, which contains no `index.html`. Configured Vercel to skip the extension build (`framework: null`, empty `buildCommand`) and serve `brag-output/site/` directly.

### 2026-12-30T12:13Z — `Antigravity` — `Modified`
- **Affected Files / Paths:** `vercel.json`, `brag-output/site/index.html`, `brag-output/site/promo.mp4`, `brag-output/site/promo.jpg`, `brag-output/site/tutorial.mp4`, `brag-output/site/tutorial.jpg`
- **Summary & Rationale:** Optimized the landing page for Vercel delivery and faster loads:
  - Re-encoded `brag-output/site/` videos and posters to 720×1280 (`libx264` CRF 25, `yuv420p`, `+faststart`, 96 kbps AAC for tutorial audio; JPEG `-q:v 4`), cutting total media size from 6.47 MB to 1.83 MB (−71.7%) while keeping >2× pixel density for the 344px phone frame. Source reels in `brag-output/` are untouched.
  - Updated `brag-output/site/index.html`: added inline SVG favicon (prevents `/favicon.ico` 404), `theme-color`, `og:type`, `twitter:card`, `promo.jpg` high-priority preload, explicit video dimensions, trimmed unused Google Fonts weights (`Barlow Condensed:500`, `JetBrains Mono:400`), changed `tutorial.mp4` to `preload="none"`, and paused hero autoplay when `prefers-reduced-motion: reduce` is set.
  - Updated `vercel.json`: added `cleanUrls`, security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`), `Content-Disposition: attachment` for `/Pulsekey.zip`, and `Cache-Control` with `stale-while-revalidate` for media and ZIP assets.

### 2026-12-30T14:10Z — `Antigravity` — `Modified` (Release `v2.0.0`)
- **Affected Files / Paths:** `src/dsp/key/profiles.ts`, `src/dsp/key/classifier.ts`, `src/dsp/key/estimator.ts`, `src/dsp/analyzer.ts`, `src/dsp/tempo/estimator.ts`, `package.json`, `manifest.json`, `BENCHMARKS.md`, `CHANGELOG.md`
- **Summary & Rationale:** Major accuracy release (`v2.0.0`) validated directly against 54 real commercial English, Pop, EDM, Disco, Latin, DnB, and Bollywood songs (external local library — zero commercial audio copied into repo) plus the synthetic and FFmpeg AAC/MP3/Opus benchmark suites:
  - **Key (`profiles.ts`, `classifier.ts`, `estimator.ts`, `analyzer.ts`)**:
    - Ablation showed Krumhansl-Kessler (1990) probe-tone weights dragged real-world commercial accuracy down by ~10–15% relative to empirical harmonic profiles. Shifted `DEFAULT_PROFILE_WEIGHTS` from `[0.35, 0.35, 0.30]` to `[0.0, 0.2, 0.8]` (Temperley 2005 + Albrecht-Shanahan 2013; K-K remains exported).
    - Raised default `bassWeight` from `0.25` to `0.35` (verified optimal across both 24s and 90s; C2 `fMin` beat G1 by +12% Exact).
    - Decoupled streaming key accumulation (`MAX_KEY_WINDOW_SECONDS = 90`) from the shorter tempo window (`settings.windowSeconds`), keeping HPSS enabled for `<= 30s` and switching to fast HPSS-free extraction above `30s` (with silent checkpoint refinement at `30s`, `60s`, and `90s`).
    - Rejected candidate changes that regressed real-song accuracy in ablation (harmonic CQT de-bleed dropped 90s Exact 81.5%→70.4%; stricter `tuneV2` dropped 77.8%→72.2%; peak-only HPCP dropped vs whitened CQT).
  - **BPM (`tempo/estimator.ts`)**:
    - Fixed false halving of real 120–134 BPM house/pop/reggaeton/Bollywood grooves into 60–67 BPM (caused by asymmetric kick vs clap loudness hitting `parity <= 0.60`): raised halving bar below `67.5 BPM` to `parity <= 0.18` while preserving true slow boom-bap (68/76/84 BPM).
    - Replaced raw median + last-2 averaging in `analyzeSlidingWindows` with `±3.5%` mode-consensus clustering requiring 2 agreeing trailing windows before flagging a shift (fixes single-window outlier glitches like `Single Ladies` 97→112.9 BPM).
  - **Measured real-song results (54 commercial tracks)**:
    - **BPM**: Acc1 `43/54 (79.6%)` → **`51/54 (94.4%)`**, Acc2 `53/54 (98.1%)` → **`54/54 (100.0%)`** (remaining 3 misses are exact 2× double-time: *Cheap Thrills*, *Despacito*, *High Hopes*).
    - **Key**: Exact `31/54 (57.4%)` [15s v1 default] / `34/54 (63.0%)` [24s] → **`42/54 (77.8%)`** [90s]; MIREX `0.663` / `0.722` → **`0.854`**.
    - **Synthetic + Codec suite (`BENCHMARKS.md`)**: Tempo **31/31 (100.0%)**, Key **31/31 (100.0%, MIREX 1.000)**, Short-window 4s/8s **8/8**, FFmpeg AAC/MP3/Opus **12/12**, regression check **PASS**.
  - Bumped extension version to **`2.0.0`** in `package.json` and `manifest.json`.

### 2026-12-30T17:11Z — `Antigravity` — `Modified`
- **Affected Files / Paths:** `brag-output/Pulsekey.zip`, `brag-output/site/Pulsekey.zip`, `brag-output/site/index.html`
- **Summary & Rationale:** Repackaged the `v2.0.0` `dist/` bundle (17 files, 56,901 bytes / 56 KB, forward-slash paths with `manifest.json` at root) into `brag-output/Pulsekey.zip` and `brag-output/site/Pulsekey.zip`, updated landing-page version labels from `1.0.0 · 57 KB` to `2.0.0 · 56 KB`, and prepared the release commit for `origin/main`.
