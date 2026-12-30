# Pulsekey — Instagram reel plan

**Format:** vertical 1080×1920, 30 fps, 20.0 s (600 frames)
**Tone:** `default` leaning DJ-booth: punchy, dry, made by someone who digs for tracks.
**Audience:** DJs who find music on YouTube, SoundCloud and Bandcamp and need BPM + key before it goes in a crate.

## Rubric
- **What:** A Chrome/Edge/Brave extension that reads the BPM and musical key (Camelot / Open Key) of whatever is playing in the current tab.
- **For whom / what it does:** DJs digging online. No more downloading a track and loading it into rekordbox just to see whether it fits the set.
- **Sets it apart:** 100% local (no uploads, no network requests), Camelot stamp, a floating readout right on the music page, and history that marks green "mixes with this" matches (compatible key within ±6 BPM).
- **Most impressive claim:** It reads tempo and key live from the tab. Its own footer says "100% local · No audio leaves this device".
- **Visual hook:** The pain point in big type, with a fake download crawling along underneath.
- **Real UI shown:** The popup faceplate (BPM numeral, beat lamp, key label, Camelot stamp, confidence gauge, VU meter), the floating overlay pill, and the history drawer with green/yellow match stamps. Built from `src/ui/popup/tokens.css` + `app.css` and the overlay's own stylesheet, with markup mirrored from the components.
- **Signature:** The soundtrack is 128 BPM in A minor, so the popup reads **128 · A minor · 8A** off its own soundtrack, and the beat lamp flashes on the real kick.
- **Share line:** "Stop downloading tracks just to check the BPM."

## Placeholder data
Every track title is fictional ("Late Night Dub (Original Mix)", "Copper Roof (Extended)", …). The generic browser and video page carry no platform branding. No real history rows or user data are shown.

## Music
128 BPM (beat 0.469 s, bar 1.875 s), A minor, synthesized house: kick, hats, clap, offbeat bass, Am7 stabs, pad. UI sounds (click, stamp blips, row ticks) are pitched to A-minor notes and sit under the mix on the beat grid.

| Bars | Time | Music |
|---|---|---|
| 1–2 | 0–3.75 | Filtered intro: kick, hats, muffled stabs |
| 3–8 | 3.75–15.0 | Groove: bass in, clap, open hats, stabs open up |
| 9 | 15.0–16.875 | Breakdown: kick out, pad (swell from 14.53) |
| 10 | 16.875–18.75 | Back in, full |
| tail | 18.75–20.0 | Final Am hit rings out |

## Storyboard (cuts on beats)
| # | Time | Scene | On screen |
|---|---|---|---|
| 1 Hook | 0–3.75 | Pain | One word group per beat: "Still downloading tracks / just to check the BPM?" A file chip below crawls "Downloading 12% → 61%", then gets struck at 3.28. |
| 2 Reveal | 3.75–7.5 | Popup | Headline "Pulsekey reads it from the tab." Generic browser toolbar; cursor clicks the Pulsekey icon (4.22); popup opens: "Analyzing 1s / 15s…" → **128** lands on bar 4 (5.625), beat lamp pulses → "A minor" + **8A** stamp (6.09) → confidence fills, LED goes green, "Paused — confident". |
| 3 Overlay | 7.5–11.25 | Floating pill | Headline "It sits on the page while you dig." Generic video page with waveform; the pill shows 128 BPM · A minor 8A. The track changes at 9.375 → "Analyzing…" → "124 · E minor 9A" (10.31). Platform line: YouTube · SoundCloud · Bandcamp · Spotify · Apple Music · Tidal · Deezer · Twitch. |
| 4 Matches | 11.25–14.53 | History drawer | Headline "Green means it mixes." Legend "vs 128 · 8A"; five rows land one per beat (9A green, 8A green, 8B green, 8A yellow tempo gap, 3B none). Subline "Compatible key · ±6 BPM". |
| 5 Local | 14.53–16.875 | Privacy | "100% local." then "No audio leaves this device." Quiet breakdown. |
| 6 Outro | 16.875–20 | Brand | Brand mark (bars pulse on the beat), "Pulsekey", "BPM & key for any browser tab", "Chrome · Edge · Brave". Held until the end. |

Safe area: all readable text sits in y 250–1536, and nothing readable is in the right 140 px of the lower half.
