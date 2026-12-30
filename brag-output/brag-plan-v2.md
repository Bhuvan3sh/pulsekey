# Pulsekey reel v2: real songs, real browser, sharp straps

**Format:** vertical 1080×1920, 30 fps, about 22.8 s. **Tone:** chaotic-leaning DJ montage with hard cuts on downbeats, wipe-in straps and a screen-recording camera that zooms.

## What changed from v1
- The soundtrack is the user's four songs, cut on each song's own downbeats, so every scene cut is a track skip.
- A realistic desktop browser (tab strip, omnibox, extension icons, window controls) plays the songs on **Crateline**, an original streaming page with its own name, layout and colors. It is not a copy of Spotify's interface, and it shows no album art and no lyrics.
- Captions are sharp straps: Bahnschrift SemiBold Condensed, uppercase, slammed in per beat. Readings sit on amber straps.
- Every reading on screen comes from Pulsekey's own estimators (`estimateTempo` / `estimateKey`, run on the decoded songs), shown with the extension's default 1-decimal BPM and Camelot notation:

| Song | BPM | Key | Badge |
|---|---|---|---|
| I Gotta Feeling (The Black Eyed Peas) | 128.1 | G major · 9B | 128 |
| Fireball (Pitbull) | 123.0 | F major · 7B | 123 |
| Timber (Pitbull, Kesha) | 129.9 | B major · 1B | 130 |
| Temperature (Sean Paul) | 62.5 → 2× = 125.0 | A♯ major · 6B | 63 |

The popup and badge work on any tab (tabCapture + activeTab), so the flow is real. The floating pill only injects on 9 listed sites, so it isn't shown on the fictional page. Analysis time is compressed for the edit.

## Audio edit (source cue → reel time, cut on the song's beat grid)
| Seg | Song | Source in | Beats | Reel time |
|---|---|---|---|---|
| A | I Gotta Feeling | 130.94 s | 16 @128.1 | 0 – 7.49 |
| B | Fireball | 93.72 s | 8 @123.0 | 7.49 – 11.40 |
| C | Timber | 35.86 s | 8 @129.9 | 11.40 – 15.09 |
| D+E | Temperature | 77.12 s | 16 @125.0 | 15.09 – 22.77 (fade at end) |

## Storyboard
| Seg | Beats | Picture | Strap |
|---|---|---|---|
| A | 0–4 | Browser on Crateline, I Gotta Feeling playing, slow push-in | WHAT BPM / IS THIS? (one word per beat) |
| A | 4–8 | Camera swoops to the toolbar; cursor clicks the Pulsekey icon (b6); popup drops | ONE CLICK. |
| A | 8–16 | Zoom on popup: 128.1 lands (b8), G major + 9B (b10), confidence fills, badge 128 | **128.1 BPM** / G MAJOR · 9B |
| B | 0–8 | Click Next → Fireball; badge flips to 123 (b2); icon click (b3) → popup 123.0 · F major · 7B | SKIP. IT KEEPS UP. → **123.0 BPM** / F MAJOR · 7B |
| C | 0–8 | Next → Timber; badge 130; popup 129.9 · B major · 1B | NEXT. STILL ON IT. → **129.9 BPM** / B MAJOR · 1B |
| D | 0–8 | Next → Temperature; badge 63; popup 62.5 (b3); cursor taps 2× (b5) → 125.0 | HALF-TIME? → ONE TAP. **125.0 BPM** |
| E | 0–8 | Pull back to outro: mark, PULSEKEY, "BPM + key from any tab.", "100% local. Nothing uploaded.", Link in bio | |

Safe area: readable text in y 250–1536, nothing readable in the right 140 px of the lower half.
