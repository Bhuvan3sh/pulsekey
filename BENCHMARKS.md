# Pulsekey MIR Benchmarks

All numbers below are **measured directly** from `npx tsx bench/run.ts` against the live DSP estimators.

## Environment

- **Timestamp (UTC)**: 2026-12-30T14:09:02.419Z
- **Node.js**: v24.21.0
- **OS**: win32 10.0.26300
- **CPU**: Intel(R) Core(TM) Ultra 7 258V (8 logical cores)
- **Sample rate**: 22050 Hz mono (24s default window)
- **FFmpeg**: 9.1-full_build-www.gyan.dev
- **Profile**: full synthetic corpus + lossy codecs
- **Low-end CPU budget target**: 350 ms / window

## Tempo Estimation — Normal Mode

| Category | Scored | Acc1 (±4%) | Acc2 (octave-tol) | MAE (Acc1) | MedAE | Mean Latency | p95 Latency |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| drums | 14 | 100.0% (14/14) | 100.0% (14/14) | 0.04 BPM | 0.00 BPM | 228.2 ms | 273.9 ms |
| tonal_pulse | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.15 BPM | 0.10 BPM | 179.2 ms | 181.8 ms |
| swung | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.05 BPM | 0.00 BPM | 175.8 ms | 180.0 ms |
| edm_pop | 4 | 100.0% (4/4) | 100.0% (4/4) | 0.07 BPM | 0.10 BPM | 244.8 ms | 267.7 ms |
| verse_groove | 3 | 100.0% (3/3) | 100.0% (3/3) | 0.03 BPM | 0.00 BPM | 218.3 ms | 222.6 ms |
| resampled_48k | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.10 BPM | 0.10 BPM | 215.0 ms | 217.0 ms |
| breakbeat_dnb | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.25 BPM | 0.20 BPM | 218.0 ms | 222.2 ms |
| acoustic_rock | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.05 BPM | 0.00 BPM | 204.7 ms | 210.2 ms |
| tempo_change | 1 var | n/a | n/a | n/a | n/a | 210.8 ms | 210.8 ms |
| **Total (stable)** | **31** | **100.0% (31/31)** | **100.0% (31/31)** | **0.07 BPM** | **0.10 BPM** | **219.5 ms** | **267.7 ms** |

Tempo-change stability detection (`stability === 'variable'`): **1/1**

## Key Estimation — Normal Mode

| Category | Scored | Exact Match | MIREX Weighted | 5th or Better | Rel / Par / Other | Mean Latency | p95 Latency |
| --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: |
| chords | 24 | 100.0% (24/24) | 1.000 | 100.0% | 0 / 0 / 0 | 85.9 ms | 92.6 ms |
| detuned | 3 | 100.0% (3/3) | 1.000 | 100.0% | 0 / 0 / 0 | 81.3 ms | 81.7 ms |
| drum_backed | 4 | 100.0% (4/4) | 1.000 | 100.0% | 0 / 0 / 0 | 88.1 ms | 96.0 ms |
| modulation | 1 mod | n/a | n/a | n/a | n/a | 89.9 ms | 89.9 ms |
| **Total (static)** | **31** | **100.0% (31/31)** | **1.000** | **100.0%** | **0 / 0 / 0** | **85.9 ms** | **96.0 ms** |

Modulation detection (`timeline.length >= 2`): **1/1**

## Latency Comparison (Normal vs Low-Power Mode)

| Pipeline | Mode | Mean ms / window | p95 ms | Max ms | Within 350 ms Budget |
| --- | --- | ---: | ---: | ---: | :---: |
| Tempo | Normal | 219.5 | 267.7 | 273.9 | PASS |
| Tempo | Low-power | 141.8 | 159.1 | 160.8 | PASS |
| Key | Normal | 85.9 | 96.0 | 104.8 | PASS |
| Key | Low-power | 50.2 | 58.9 | 93.8 | PASS |

### Low-Power Accuracy

- **Tempo (low-power)**: Acc1 100.0% (31/31), Acc2 100.0%, MAE 0.05 BPM
- **Key (low-power)**: Exact 100.0% (31/31), MIREX 1.000

## Lossy Codec Robustness (FFmpeg Round-Trip)

| Codec | Bitrate | Tempo Acc1 | Tempo Acc2 | Key Exact | Key MIREX |
| --- | --- | ---: | ---: | ---: | ---: |
| AAC | 128k | 100.0% (4/4) | 100.0% | 100.0% (4/4) | 1.000 |
| MP3 | 128k | 100.0% (4/4) | 100.0% | 100.0% (4/4) | 1.000 |
| OPUS | 96k | 100.0% (4/4) | 100.0% | 100.0% (4/4) | 1.000 |

## Failure Analysis (Normal Mode)

No missed tracks in this run.
## Short-Window Real-World Tempo Check (EDM/Pop 4s & 8s Crops)

| Track | Window | GT BPM | Pred BPM | Relation | Acc1 | Conf | Latency |
| --- | ---: | ---: | ---: | :---: | :---: | ---: | ---: |
| `edm-pop-126` | 4s | 126 | 126.1 | `exact` | PASS | 0.88 | 45.4 ms |
| `edm-pop-126` | 8s | 126 | 126.0 | `exact` | PASS | 0.89 | 70.7 ms |
| `edm-pop-128` | 4s | 128 | 128.2 | `exact` | PASS | 0.87 | 34.0 ms |
| `edm-pop-128` | 8s | 128 | 128.1 | `exact` | PASS | 0.88 | 69.8 ms |
| `edm-pop-130` | 4s | 130 | 130.0 | `exact` | PASS | 0.89 | 39.5 ms |
| `edm-pop-130` | 8s | 130 | 129.9 | `exact` | PASS | 0.90 | 66.0 ms |
| `edm-pop-138` | 4s | 138 | 138.0 | `exact` | PASS | 0.84 | 36.0 ms |
| `edm-pop-138` | 8s | 138 | 138.0 | `exact` | PASS | 0.84 | 61.2 ms |

## External Datasets

| Dataset | Status | Details |
| --- | --- | --- |
| GiantSteps Tempo | not provided | not provided (pass --giantsteps-tempo <dir>) |
| Ballroom | not provided | not provided (pass --ballroom <dir>) |
| GTZAN | not provided | not provided (pass --gtzan <dir>) |
| GiantSteps Key | not provided | not provided (pass --giantsteps-key <dir>) |

Download external MIR evaluation corpora locally (never committed to this repository):
- GiantSteps Tempo: audio + `.bpm` / `.beats` annotation files -> `--giantsteps-tempo <dir>`
- GiantSteps Key: audio + `.key` annotation files -> `--giantsteps-key <dir>`
- Ballroom: audio + `.beats` / `.bpm` annotation files -> `--ballroom <dir>`
- GTZAN: audio + `.beats` / `.bpm` annotation files -> `--gtzan <dir>`
All external audio files are decoded on demand to 22050 Hz mono PCM via FFmpeg.

## Reproduce

```bash
npx tsx bench/run.ts --codecs --low-power --write
npx tsx bench/run.ts --quick --fail-on-regression
```
