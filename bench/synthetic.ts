import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StreamingResampler } from '../src/dsp/common/resampler';
import { ANALYSIS_SAMPLE_RATE, PITCH_CLASS_SHARPS } from '../src/shared/constants';
import type { KeyMode } from '../src/shared/types';

export const BENCH_SAMPLE_RATE = ANALYSIS_SAMPLE_RATE;

export type LossyCodec = 'aac' | 'mp3' | 'opus';

export interface TempoTrack {
  id: string;
  label: string;
  category:
    | 'drums'
    | 'tonal_pulse'
    | 'swung'
    | 'tempo_change'
    | 'edm_pop'
    | 'verse_groove'
    | 'resampled_48k'
    | 'breakbeat_dnb'
    | 'acoustic_rock';
  groundTruthBpm: number;
  expectedStability: 'stable' | 'variable';
  durationSec: number;
  sampleRate: number;
  samples: Float32Array;
}

export interface KeyTrack {
  id: string;
  label: string;
  category: 'chords' | 'detuned' | 'drum_backed' | 'modulation';
  groundTruthPitchClass: number;
  groundTruthMode: KeyMode;
  tuningCents: number;
  expectedModulation: boolean;
  durationSec: number;
  sampleRate: number;
  samples: Float32Array;
}

export interface FfmpegInfo {
  available: boolean;
  binary: string;
  version: string | null;
  encoders: Set<string>;
}

let cachedFfmpegInfo: FfmpegInfo | null = null;

function listFfmpegCandidates(): string[] {
  const candidates: string[] = [];
  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  const finderArgs = process.platform === 'win32' ? ['ffmpeg'] : ['-a', 'ffmpeg'];
  const res = spawnSync(finder, finderArgs, { encoding: 'utf8' });
  if (!res.error && res.status === 0 && res.stdout) {
    for (const line of res.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed && !candidates.includes(trimmed)) {
        candidates.push(trimmed);
      }
    }
  }
  if (!candidates.includes('ffmpeg')) {
    candidates.push('ffmpeg');
  }
  return candidates;
}

function probeFfmpegBinary(binary: string): FfmpegInfo | null {
  const versionRes = spawnSync(binary, ['-version'], { encoding: 'utf8' });
  if (versionRes.error || versionRes.status !== 0) {
    return null;
  }
  const firstLine = (versionRes.stdout || '').split(/\r?\n/)[0] ?? '';
  const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
  const version = match ? match[1] : firstLine.trim() || 'unknown';

  const encoders = new Set<string>();
  const encRes = spawnSync(binary, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
  if (!encRes.error && encRes.status === 0 && encRes.stdout) {
    for (const line of encRes.stdout.split(/\r?\n/)) {
      const m = line.match(/^\s*A[A-Z.]{5}\s+(\S+)/);
      if (m) encoders.add(m[1]);
    }
  }

  return { available: true, binary, version, encoders };
}

export function detectFfmpeg(): FfmpegInfo {
  if (cachedFfmpegInfo) return cachedFfmpegInfo;

  let fallback: FfmpegInfo | null = null;
  let bestScore = -1;
  for (const candidate of listFfmpegCandidates()) {
    const info = probeFfmpegBinary(candidate);
    if (!info) continue;
    let score = 0;
    if (info.encoders.has('aac')) score += 1;
    if (info.encoders.has('libmp3lame')) score += 1;
    if (info.encoders.has('libopus')) score += 1;
    if (score > bestScore) {
      bestScore = score;
      fallback = info;
    }
    if (score === 3) break;
  }

  cachedFfmpegInfo = fallback ?? {
    available: false,
    binary: 'ffmpeg',
    version: null,
    encoders: new Set<string>(),
  };
  return cachedFfmpegInfo;
}

export function getCodecEncoderName(codec: LossyCodec): string {
  return codec === 'aac' ? 'aac' : codec === 'mp3' ? 'libmp3lame' : 'libopus';
}

/** Write mono 16-bit PCM WAV file for FFmpeg encoding. */
export function writePcmWav(filePath: string, samples: Float32Array, sampleRate: number): void {
  const numBytes = samples.length * 2;
  const headerSize = 44;
  const buffer = Buffer.allocUnsafe(headerSize + numBytes);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + numBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buffer.writeUInt16LE(2, 32); // block align
  buffer.writeUInt16LE(16, 34); // bits per sample
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(numBytes, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    buffer.writeInt16LE(int16, headerSize + i * 2);
  }

  writeFileSync(filePath, buffer);
}

/** Deterministic mulberry32 PRNG returning values in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midiToHz(midi: number, tuningCents = 0): number {
  return 440 * Math.pow(2, (midi - 69 + tuningCents / 100) / 12);
}

function softLimitBuffer(samples: Float32Array, peakTarget = 0.88): Float32Array {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-6) return samples;
  const scale = maxAbs > peakTarget ? peakTarget / maxAbs : 1;
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.tanh(samples[i] * scale * 1.15) * 0.92;
  }
  return samples;
}

function addKick(buf: Float32Array, startIdx: number, sampleRate: number, gain: number): void {
  const len = Math.floor(sampleRate * 0.22);
  let phase = 0;
  for (let i = 0; i < len && startIdx + i < buf.length; i++) {
    if (startIdx + i < 0) continue;
    const t = i / sampleRate;
    const freq = 48 + 125 * Math.exp(-t * 28);
    phase += (2 * Math.PI * freq) / sampleRate;
    const env = Math.exp(-t * 14) * (1 - Math.exp(-t * 400));
    const click = t < 0.008 ? Math.sin(2 * Math.PI * 1900 * t) * Math.exp(-t * 420) * 0.22 : 0;
    buf[startIdx + i] += (Math.sin(phase) * env + click) * gain;
  }
}

function addSnare(
  buf: Float32Array,
  startIdx: number,
  sampleRate: number,
  gain: number,
  rng: () => number,
): void {
  const len = Math.floor(sampleRate * 0.17);
  let prevNoise = 0;
  for (let i = 0; i < len && startIdx + i < buf.length; i++) {
    if (startIdx + i < 0) continue;
    const t = i / sampleRate;
    const white = rng() * 2 - 1;
    const hpNoise = white - 0.72 * prevNoise;
    prevNoise = white;
    const body = Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 32) * 0.55;
    const snap = hpNoise * Math.exp(-t * 24) * 0.75;
    buf[startIdx + i] += (body + snap) * gain;
  }
}

function addHiHat(
  buf: Float32Array,
  startIdx: number,
  sampleRate: number,
  gain: number,
  rng: () => number,
  open = false,
): void {
  const dur = open ? 0.18 : 0.055;
  const decay = open ? 18 : 65;
  const len = Math.floor(sampleRate * dur);
  let prev = 0;
  for (let i = 0; i < len && startIdx + i < buf.length; i++) {
    if (startIdx + i < 0) continue;
    const t = i / sampleRate;
    const white = rng() * 2 - 1;
    const hp = white - 0.88 * prev;
    prev = white;
    buf[startIdx + i] += hp * Math.exp(-t * decay) * gain;
  }
}

function addDrumGroove(
  buf: Float32Array,
  bpm: number,
  sampleRate: number,
  rng: () => number,
  startSec: number,
  endSec: number,
  options?: { swing?: number; gain?: number },
): void {
  const swing = options?.swing ?? 0;
  const gain = options?.gain ?? 1.0;
  const beatSec = 60 / bpm;
  const totalBeats = Math.ceil((endSec - startSec) / beatSec);

  for (let b = 0; b < totalBeats; b++) {
    const tBeat = startSec + b * beatSec;
    if (tBeat >= endSec) break;
    const beatInBar = b % 4;
    const jitter = (rng() - 0.5) * 0.002;
    const kickIdx = Math.round((tBeat + jitter) * sampleRate);

    if (bpm < 100) {
      // Boom-bap / hip-hop groove
      if (beatInBar === 0 || beatInBar === 2) {
        addKick(buf, kickIdx, sampleRate, 0.85 * gain);
      }
      if (beatInBar === 1 || beatInBar === 3) {
        addSnare(buf, kickIdx, sampleRate, 0.58 * gain, rng);
      }
      const offTime = tBeat + beatSec * (0.5 + swing);
      if (beatInBar === 2 && offTime < endSec) {
        addKick(buf, Math.round(offTime * sampleRate), sampleRate, 0.52 * gain);
      }
    } else if (bpm >= 155) {
      // Fast break / DnB groove
      if (beatInBar === 0) {
        addKick(buf, kickIdx, sampleRate, 0.85 * gain);
      }
      if (beatInBar === 1 || beatInBar === 3) {
        addSnare(buf, kickIdx, sampleRate, 0.62 * gain, rng);
      }
      const syncopatedKick = tBeat + beatSec * 0.5;
      if (beatInBar === 2 && syncopatedKick < endSec) {
        addKick(buf, Math.round(syncopatedKick * sampleRate), sampleRate, 0.72 * gain);
      }
    } else {
      // Four-on-the-floor electronic / pop groove
      addKick(buf, kickIdx, sampleRate, 0.86 * gain);
      if (beatInBar === 1 || beatInBar === 3) {
        addSnare(buf, kickIdx, sampleRate, 0.48 * gain, rng);
      }
    }

    // 8th-note hi-hats with optional swing on off-beats
    addHiHat(buf, Math.round(tBeat * sampleRate), sampleRate, 0.16 * gain, rng, false);
    const offBeatTime = tBeat + beatSec * (0.5 + swing);
    if (offBeatTime < endSec) {
      addHiHat(
        buf,
        Math.round(offBeatTime * sampleRate),
        sampleRate,
        (beatInBar === 3 ? 0.22 : 0.19) * gain,
        rng,
        beatInBar === 3 && bpm >= 100 && bpm < 155,
      );
    }
  }
}

function addSoftTonalPulseTrack(
  buf: Float32Array,
  bpm: number,
  sampleRate: number,
  rootMidi: number,
  durationSec: number,
): void {
  const beatSec = 60 / bpm;
  const chordOffsets = [0, 7, 5, 3];
  const totalBeats = Math.ceil(durationSec / beatSec);

  for (let b = 0; b < totalBeats; b++) {
    const startSec = b * beatSec;
    if (startSec >= durationSec) break;
    const barIdx = Math.floor(b / 4) % chordOffsets.length;
    const baseMidi = rootMidi + chordOffsets[barIdx];
    const startIdx = Math.round(startSec * sampleRate);
    const pulseDur = beatSec * 0.9;
    const len = Math.floor(pulseDur * sampleRate);
    const freqs = [
      midiToHz(baseMidi),
      midiToHz(baseMidi + 7),
      midiToHz(baseMidi + 12),
    ];

    for (let i = 0; i < len && startIdx + i < buf.length; i++) {
      const t = i / sampleRate;
      const u = t / pulseDur;
      // Smooth non-percussive swell envelope (zero sharp click transient)
      const env = Math.pow(Math.sin(Math.PI * Math.min(1, u)), 1.6);
      let s = 0;
      for (let f = 0; f < freqs.length; f++) {
        const hz = freqs[f];
        s += (Math.sin(2 * Math.PI * hz * t) + 0.28 * Math.sin(4 * Math.PI * hz * t)) / (f + 1.4);
      }
      buf[startIdx + i] += s * env * 0.32;
    }
  }
}

function addHarmonicNote(
  buf: Float32Array,
  startIdx: number,
  durSec: number,
  hz: number,
  sampleRate: number,
  gain: number,
  harmonics: number[],
): void {
  const len = Math.floor(durSec * sampleRate);
  const attackSec = Math.min(0.035, durSec * 0.15);
  const releaseSec = Math.min(0.08, durSec * 0.25);
  const nyquist = sampleRate * 0.45;

  for (let i = 0; i < len && startIdx + i < buf.length; i++) {
    if (startIdx + i < 0) continue;
    const t = i / sampleRate;
    let env = 1;
    if (t < attackSec) {
      env = 0.5 * (1 - Math.cos((Math.PI * t) / attackSec));
    } else if (t > durSec - releaseSec) {
      const rem = Math.max(0, durSec - t);
      env = 0.5 * (1 - Math.cos((Math.PI * rem) / releaseSec));
    }
    // Natural piano/synth-like slight decay over sustain
    env *= Math.exp(-t * 0.85);

    let sample = 0;
    for (let h = 0; h < harmonics.length; h++) {
      const freq = hz * (h + 1);
      if (freq >= nyquist) break;
      sample += Math.sin(2 * Math.PI * freq * t) * harmonics[h];
    }
    buf[startIdx + i] += sample * env * gain;
  }
}

interface ChordSpec {
  rootSemitone: number;
  intervals: number[];
}

function getProgression(mode: KeyMode, variant: number): ChordSpec[] {
  if (mode === 'major') {
    if (variant % 2 === 0) {
      // I - V - vi - IV
      return [
        { rootSemitone: 0, intervals: [0, 4, 7] },
        { rootSemitone: 7, intervals: [0, 4, 7] },
        { rootSemitone: 9, intervals: [0, 3, 7] },
        { rootSemitone: 5, intervals: [0, 4, 7] },
      ];
    }
    // I - IV - V - I
    return [
      { rootSemitone: 0, intervals: [0, 4, 7] },
      { rootSemitone: 5, intervals: [0, 4, 7] },
      { rootSemitone: 7, intervals: [0, 4, 7] },
      { rootSemitone: 0, intervals: [0, 4, 7] },
    ];
  }

  if (variant % 2 === 0) {
    // i - iv - V - i (harmonic minor dominant with raised leading tone)
    return [
      { rootSemitone: 0, intervals: [0, 3, 7] },
      { rootSemitone: 5, intervals: [0, 3, 7] },
      { rootSemitone: 7, intervals: [0, 4, 7] },
      { rootSemitone: 0, intervals: [0, 3, 7] },
    ];
  }
  // i - VII - VI - V (Andalusian minor cadence)
  return [
    { rootSemitone: 0, intervals: [0, 3, 7] },
    { rootSemitone: 10, intervals: [0, 4, 7] },
    { rootSemitone: 8, intervals: [0, 4, 7] },
    { rootSemitone: 7, intervals: [0, 4, 7] },
  ];
}

function renderKeySection(
  buf: Float32Array,
  sampleRate: number,
  pitchClass: number,
  mode: KeyMode,
  tuningCents: number,
  startSec: number,
  endSec: number,
  chordDurSec: number,
  variant: number,
  rng: () => number,
): void {
  const progression = getProgression(mode, variant);
  // Keep bass root strictly below 250 Hz (C2=36 .. B2=47, ~65..123 Hz)
  const bassBaseMidi = 36 + pitchClass;
  const upperBaseMidi = 60 + pitchClass;
  const bassHarmonics = [1.0, 0.45, 0.18];
  const padHarmonics = [1.0, 0.42, 0.22, 0.11, 0.06];

  let tSec = startSec;
  let step = 0;
  while (tSec < endSec) {
    const chord = progression[step % progression.length];
    const remaining = endSec - tSec;
    const dur = Math.min(chordDurSec, remaining);
    const startIdx = Math.round(tSec * sampleRate);

    // Emphasize tonic bass slightly for realistic tonal grounding
    const bassMidi = bassBaseMidi + (chord.rootSemitone >= 8 ? chord.rootSemitone - 12 : chord.rootSemitone);
    const bassGain = chord.rootSemitone === 0 ? 0.36 : 0.26;
    const bassHz = midiToHz(Math.max(33, Math.min(54, bassMidi)), tuningCents);
    addHarmonicNote(buf, startIdx, dur * 0.96, bassHz, sampleRate, bassGain, bassHarmonics);

    // Upper chord voicing with gentle humanization
    for (const iv of chord.intervals) {
      const noteMidi = upperBaseMidi + chord.rootSemitone + iv;
      const noteHz = midiToHz(noteMidi, tuningCents);
      const jitterSamples = Math.round((rng() - 0.5) * sampleRate * 0.01);
      addHarmonicNote(buf, startIdx + jitterSamples, dur * 0.94, noteHz, sampleRate, 0.14, padHarmonics);
    }

    // Subtle arpeggiated top voice
    const arpInterval = chord.intervals[step % chord.intervals.length];
    const arpHz = midiToHz(upperBaseMidi + 12 + chord.rootSemitone + arpInterval, tuningCents);
    addHarmonicNote(
      buf,
      startIdx + Math.round(dur * 0.5 * sampleRate),
      dur * 0.42,
      arpHz,
      sampleRate,
      0.08,
      [1.0, 0.25, 0.08],
    );

    tSec += chordDurSec;
    step += 1;
  }
}

function addSubtleReverbTail(buf: Float32Array, sampleRate: number, wet = 0.16): void {
  const tapDelaysSec = [0.067, 0.143, 0.229];
  const tapGains = [0.45, 0.28, 0.17];
  const copy = new Float32Array(buf);
  for (let t = 0; t < tapDelaysSec.length; t++) {
    const delay = Math.floor(tapDelaysSec[t] * sampleRate);
    const g = tapGains[t] * wet;
    for (let i = delay; i < buf.length; i++) {
      buf[i] += copy[i - delay] * g;
    }
  }
}

function addRealWorldEdmPop(
  buf: Float32Array,
  bpm: number,
  sampleRate: number,
  durationSec: number,
  rng: () => number,
  options?: { verseHalfBass?: boolean; rootPc?: number },
): void {
  const verseHalfBass = options?.verseHalfBass ?? false;
  const rootPc = options?.rootPc ?? 1; // Db/C# minor feel
  const beatSec = 60 / bpm;
  const totalBeats = Math.ceil(durationSec / beatSec);
  const bassRoots = [0, 8, 3, 10]; // changing every 2 beats (prominent low-band 2-beat periodicity!)
  const chordSemis = [
    [0, 3, 7],
    [8, 12, 15],
    [3, 7, 10],
    [10, 14, 17],
  ];

  // 1) Render bassline + chords with strong 2-beat harmonic changes + sidechain ducking on every kick
  const synth = new Float32Array(buf.length);
  for (let b = 0; b < totalBeats; b += 2) {
    const startSec = b * beatSec;
    if (startSec >= durationSec) break;
    const step = Math.floor(b / 2) % bassRoots.length;
    const durSec = Math.min(beatSec * 2, durationSec - startSec);
    const startIdx = Math.round(startSec * sampleRate);

    const bassMidi = 36 + rootPc + bassRoots[step];
    const bassHz = midiToHz(bassMidi);
    addHarmonicNote(synth, startIdx, durSec * 0.98, bassHz, sampleRate, verseHalfBass ? 0.52 : 0.42, [
      1.0, 0.65, 0.3, 0.12,
    ]);

    for (const s of chordSemis[step]) {
      const hz = midiToHz(60 + rootPc + s);
      addHarmonicNote(synth, startIdx, durSec * 0.96, hz, sampleRate, 0.11, [1.0, 0.45, 0.22, 0.1]);
    }
  }

  // Apply beat-synced sidechain pumping envelope
  for (let i = 0; i < synth.length; i++) {
    const t = i / sampleRate;
    const phase = (t % beatSec) / beatSec;
    const sidechain = verseHalfBass
      ? 1 - 0.38 * Math.exp(-phase * 7)
      : 0.22 + 0.78 * (1 - Math.exp(-phase * 9));
    buf[i] += synth[i] * sidechain;
  }

  // 2) Add drums
  for (let b = 0; b < totalBeats; b++) {
    const tBeat = b * beatSec;
    if (tBeat >= durationSec) break;
    const beatInBar = b % 4;
    const beatIdx = Math.round((tBeat + (rng() - 0.5) * 0.002) * sampleRate);

    if (verseHalfBass) {
      // Kick on 1 & 3, snare on 2 & 4 (typical pop/EDM verse)
      if (beatInBar === 0 || beatInBar === 2) {
        addKick(buf, beatIdx, sampleRate, 0.78);
      }
      if (beatInBar === 1 || beatInBar === 3) {
        addSnare(buf, beatIdx, sampleRate, 0.58, rng);
      }
      // 8th-note hats
      addHiHat(buf, beatIdx, sampleRate, 0.15, rng, false);
      const halfIdx = Math.round((tBeat + beatSec * 0.5) * sampleRate);
      if (halfIdx < buf.length) addHiHat(buf, halfIdx, sampleRate, 0.19, rng, beatInBar === 3);
    } else {
      // 4-on-the-floor kick + snare/clap on 2 & 4 + 16th-note hats
      addKick(buf, beatIdx, sampleRate, 0.82);
      if (beatInBar === 1 || beatInBar === 3) {
        addSnare(buf, beatIdx, sampleRate, 0.5, rng);
      }
      for (let sub = 0; sub < 4; sub++) {
        const hatIdx = Math.round((tBeat + beatSec * (sub / 4)) * sampleRate);
        if (hatIdx < buf.length) {
          addHiHat(buf, hatIdx, sampleRate, sub === 2 ? 0.2 : 0.11, rng, sub === 2 && beatInBar === 3);
        }
      }
    }
  }

  addSubtleReverbTail(buf, sampleRate, 0.18);
}

function addBreakbeatDnbWithBass(
  buf: Float32Array,
  bpm: number,
  sampleRate: number,
  durationSec: number,
  rng: () => number,
): void {
  const beatSec = 60 / bpm;
  const totalBeats = Math.ceil(durationSec / beatSec);
  const bassNotes = [38, 41, 45, 43];
  for (let b = 0; b < totalBeats; b += 4) {
    const startSec = b * beatSec;
    if (startSec >= durationSec) break;
    const durSec = Math.min(beatSec * 4, durationSec - startSec);
    const hz = midiToHz(bassNotes[Math.floor(b / 4) % bassNotes.length]);
    addHarmonicNote(buf, Math.round(startSec * sampleRate), durSec * 0.96, hz, sampleRate, 0.42, [
      1.0, 0.55, 0.22,
    ]);
  }
  for (let b = 0; b < totalBeats; b++) {
    const tBeat = b * beatSec;
    if (tBeat >= durationSec) break;
    const beatInBar = b % 4;
    const idx = Math.round((tBeat + (rng() - 0.5) * 0.002) * sampleRate);
    if (beatInBar === 0) addKick(buf, idx, sampleRate, 0.88);
    if (beatInBar === 1 || beatInBar === 3) addSnare(buf, idx, sampleRate, 0.66, rng);
    if (beatInBar === 2) {
      addKick(buf, Math.round((tBeat + beatSec * 0.5) * sampleRate), sampleRate, 0.78);
    }
    for (let sub = 0; sub < 4; sub++) {
      const hatIdx = Math.round((tBeat + beatSec * (sub / 4)) * sampleRate);
      if (hatIdx < buf.length) addHiHat(buf, hatIdx, sampleRate, sub % 2 === 0 ? 0.16 : 0.09, rng, false);
    }
  }
  addSubtleReverbTail(buf, sampleRate, 0.12);
}

function addAcousticRockJitter(
  buf: Float32Array,
  bpm: number,
  sampleRate: number,
  durationSec: number,
  rng: () => number,
): void {
  const beatSec = 60 / bpm;
  const totalBeats = Math.ceil(durationSec / beatSec);
  const chordMidi = [52, 57, 55, 59];
  for (let b = 0; b < totalBeats; b++) {
    const tBeat = b * beatSec;
    if (tBeat >= durationSec) break;
    const beatInBar = b % 4;
    const jitter = (rng() - 0.5) * 0.024; // ±12 ms human timing jitter
    const idx = Math.max(0, Math.round((tBeat + jitter) * sampleRate));

    if (beatInBar === 0 || beatInBar === 2) addKick(buf, idx, sampleRate, 0.62);
    if (beatInBar === 1 || beatInBar === 3) addSnare(buf, idx, sampleRate, 0.44, rng);
    addHiHat(buf, idx, sampleRate, 0.14, rng, false);

    // Softer strummed guitar-like chord on each beat
    const baseMidi = chordMidi[Math.floor(b / 4) % chordMidi.length];
    const strumDur = Math.min(beatSec * 0.9, durationSec - tBeat);
    for (let s = 0; s < 3; s++) {
      const semis = s === 0 ? 0 : s === 1 ? 4 : 7;
      addHarmonicNote(
        buf,
        Math.max(0, idx + Math.round(s * 0.009 * sampleRate)),
        strumDur,
        midiToHz(baseMidi + semis),
        sampleRate,
        0.13,
        [1.0, 0.5, 0.25, 0.12],
      );
    }
  }
}

function resampleChunks(
  samples: Float32Array,
  sourceRate: number,
  targetRate: number,
  chunkSize = 2048,
): Float32Array {
  const resampler = new StreamingResampler(sourceRate, targetRate);
  const chunks: Float32Array[] = [];
  let total = 0;
  for (let i = 0; i < samples.length; i += chunkSize) {
    const out = resampler.process(samples.subarray(i, Math.min(samples.length, i + chunkSize)));
    chunks.push(out);
    total += out.length;
  }
  const merged = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export function generateTempoCorpus(options?: {
  durationSec?: number;
  quick?: boolean;
  sampleRate?: number;
}): TempoTrack[] {
  const sampleRate = options?.sampleRate ?? BENCH_SAMPLE_RATE;
  const durationSec = options?.durationSec ?? 24;
  const quick = options?.quick ?? false;
  const bpms = quick
    ? [76, 93.7, 120, 128.0, 145, 174]
    : [68, 76, 84, 93.7, 102, 114, 120, 124.5, 128.0, 132, 138, 145, 160, 174];

  const tracks: TempoTrack[] = [];

  for (let i = 0; i < bpms.length; i++) {
    const bpm = bpms[i];
    const rng = mulberry32(1000 + i * 37);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addDrumGroove(buf, bpm, sampleRate, rng, 0, durationSec, { gain: 0.95 });
    // Subtle light noise floor (-60 dBFS) for realism
    for (let n = 0; n < buf.length; n++) {
      buf[n] += (rng() - 0.5) * 0.0015;
    }
    softLimitBuffer(buf);
    tracks.push({
      id: `drum-${bpm}`,
      label: `Drums ${bpm} BPM`,
      category: 'drums',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // 2 soft / non-percussive tonal pulse tracks
  const pulseBpms = quick ? [118] : [92, 118];
  for (let i = 0; i < pulseBpms.length; i++) {
    const bpm = pulseBpms[i];
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addSoftTonalPulseTrack(buf, bpm, sampleRate, i === 0 ? 48 : 55, durationSec);
    softLimitBuffer(buf);
    tracks.push({
      id: `pulse-${bpm}`,
      label: `Soft tonal pulse ${bpm} BPM`,
      category: 'tonal_pulse',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // 2 swung drum loop tracks
  const swungConfigs = quick
    ? [{ bpm: 96, swing: 0.11 }]
    : [
        { bpm: 96, swing: 0.11 },
        { bpm: 122, swing: 0.09 },
      ];
  for (let i = 0; i < swungConfigs.length; i++) {
    const { bpm, swing } = swungConfigs[i];
    const rng = mulberry32(3000 + i * 53);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addDrumGroove(buf, bpm, sampleRate, rng, 0, durationSec, { swing, gain: 0.92 });
    softLimitBuffer(buf);
    tracks.push({
      id: `swing-${bpm}`,
      label: `Swung drums ${bpm} BPM`,
      category: 'swung',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // Realistic real-world music tracks (EDM/pop 2-beat bass + sidechain, verse half-bass, 48kHz resampled, DnB, rock)
  const edmBpms = quick ? [128, 138] : [126, 128, 130, 138];
  for (let i = 0; i < edmBpms.length; i++) {
    const bpm = edmBpms[i];
    const rng = mulberry32(11000 + i * 71);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addRealWorldEdmPop(buf, bpm, sampleRate, durationSec, rng, { rootPc: (i * 3 + 1) % 12 });
    softLimitBuffer(buf);
    tracks.push({
      id: `edm-pop-${bpm}`,
      label: `EDM/Pop sidechain ${bpm} BPM`,
      category: 'edm_pop',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  const verseBpms = quick ? [128, 136] : [120, 128, 136];
  for (let i = 0; i < verseBpms.length; i++) {
    const bpm = verseBpms[i];
    const rng = mulberry32(12000 + i * 83);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addRealWorldEdmPop(buf, bpm, sampleRate, durationSec, rng, {
      verseHalfBass: true,
      rootPc: (i * 5 + 4) % 12,
    });
    softLimitBuffer(buf);
    tracks.push({
      id: `verse-${bpm}`,
      label: `Verse kick 1&3 + 2-beat bass ${bpm} BPM`,
      category: 'verse_groove',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  const resampledBpms = quick ? [128] : [128, 130];
  for (let i = 0; i < resampledBpms.length; i++) {
    const bpm = resampledBpms[i];
    const rng = mulberry32(13000 + i * 97);
    const hiBuf = new Float32Array(Math.floor(durationSec * 48000));
    addRealWorldEdmPop(hiBuf, bpm, 48000, durationSec, rng, { rootPc: (i * 4 + 2) % 12 });
    softLimitBuffer(hiBuf);
    const resampled = resampleChunks(hiBuf, 48000, sampleRate);
    tracks.push({
      id: `resample48k-${bpm}`,
      label: `48kHz->22.05kHz EDM/Pop ${bpm} BPM`,
      category: 'resampled_48k',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: resampled,
    });
  }

  const dnbBpms = quick ? [174] : [170, 174];
  for (let i = 0; i < dnbBpms.length; i++) {
    const bpm = dnbBpms[i];
    const rng = mulberry32(14000 + i * 101);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addBreakbeatDnbWithBass(buf, bpm, sampleRate, durationSec, rng);
    softLimitBuffer(buf);
    tracks.push({
      id: `dnb-bass-${bpm}`,
      label: `Breakbeat/DnB + bass ${bpm} BPM`,
      category: 'breakbeat_dnb',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  const rockBpms = quick ? [134] : [112, 134];
  for (let i = 0; i < rockBpms.length; i++) {
    const bpm = rockBpms[i];
    const rng = mulberry32(15000 + i * 109);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    addAcousticRockJitter(buf, bpm, sampleRate, durationSec, rng);
    softLimitBuffer(buf);
    tracks.push({
      id: `rock-jitter-${bpm}`,
      label: `Acoustic/rock ±12ms jitter ${bpm} BPM`,
      category: 'acoustic_rock',
      groundTruthBpm: bpm,
      expectedStability: 'stable',
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // 1 tempo-change track (110 -> 132 BPM) to verify stability === 'variable'
  const changeDur = Math.max(durationSec, 28);
  const changeBuf = new Float32Array(Math.floor(changeDur * sampleRate));
  const changeRng = mulberry32(4242);
  const splitSec = changeDur * 0.5;
  addDrumGroove(changeBuf, 110, sampleRate, changeRng, 0, splitSec, { gain: 0.95 });
  addDrumGroove(changeBuf, 132, sampleRate, changeRng, splitSec, changeDur, { gain: 0.95 });
  softLimitBuffer(changeBuf);
  tracks.push({
    id: 'tempo-change-110-132',
    label: 'Tempo shift 110 -> 132 BPM',
    category: 'tempo_change',
    groundTruthBpm: 132,
    expectedStability: 'variable',
    durationSec: changeDur,
    sampleRate,
    samples: changeBuf,
  });

  return tracks;
}

export function generateKeyCorpus(options?: {
  durationSec?: number;
  quick?: boolean;
  sampleRate?: number;
}): KeyTrack[] {
  const sampleRate = options?.sampleRate ?? BENCH_SAMPLE_RATE;
  const durationSec = options?.durationSec ?? 24;
  const quick = options?.quick ?? false;
  const tracks: KeyTrack[] = [];

  // All 24 major and minor keys (or representative 6-key subset in --quick)
  const keyConfigs: Array<{ pc: number; mode: KeyMode }> = quick
    ? [
        { pc: 0, mode: 'major' },
        { pc: 9, mode: 'minor' },
        { pc: 3, mode: 'major' },
        { pc: 6, mode: 'minor' },
        { pc: 7, mode: 'major' },
        { pc: 2, mode: 'minor' },
      ]
    : Array.from({ length: 24 }, (_, idx) => ({
        pc: idx % 12,
        mode: (idx < 12 ? 'major' : 'minor') as KeyMode,
      }));

  for (let i = 0; i < keyConfigs.length; i++) {
    const { pc, mode } = keyConfigs[i];
    const rng = mulberry32(5000 + i * 41);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    renderKeySection(buf, sampleRate, pc, mode, 0, 0, durationSec, 2.0, i, rng);
    softLimitBuffer(buf);
    const name = `${PITCH_CLASS_SHARPS[pc]} ${mode}`;
    tracks.push({
      id: `key-${PITCH_CLASS_SHARPS[pc].replace('♯', 's')}-${mode}`,
      label: name,
      category: 'chords',
      groundTruthPitchClass: pc,
      groundTruthMode: mode,
      tuningCents: 0,
      expectedModulation: false,
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // Detuned variants (+25, -30, +18 cents)
  const detunedSpecs: Array<{ pc: number; mode: KeyMode; cents: number }> = quick
    ? [{ pc: 9, mode: 'major', cents: 25 }]
    : [
        { pc: 9, mode: 'major', cents: 25 },
        { pc: 2, mode: 'minor', cents: -30 },
        { pc: 5, mode: 'major', cents: 18 },
      ];
  for (let i = 0; i < detunedSpecs.length; i++) {
    const { pc, mode, cents } = detunedSpecs[i];
    const rng = mulberry32(7000 + i * 29);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    renderKeySection(buf, sampleRate, pc, mode, cents, 0, durationSec, 2.0, i, rng);
    softLimitBuffer(buf);
    const sign = cents > 0 ? '+' : '';
    tracks.push({
      id: `detuned-${PITCH_CLASS_SHARPS[pc].replace('♯', 's')}-${mode}-${cents}c`,
      label: `${PITCH_CLASS_SHARPS[pc]} ${mode} (${sign}${cents}c)`,
      category: 'detuned',
      groundTruthPitchClass: pc,
      groundTruthMode: mode,
      tuningCents: cents,
      expectedModulation: false,
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // Drum-backed musical tracks (chords + drums combined)
  const backedSpecs: Array<{ pc: number; mode: KeyMode; bpm: number }> = quick
    ? [{ pc: 0, mode: 'major', bpm: 120 }]
    : [
        { pc: 0, mode: 'major', bpm: 120 },
        { pc: 9, mode: 'minor', bpm: 128 },
        { pc: 6, mode: 'minor', bpm: 124 },
        { pc: 3, mode: 'major', bpm: 96 },
      ];
  for (let i = 0; i < backedSpecs.length; i++) {
    const { pc, mode, bpm } = backedSpecs[i];
    const rng = mulberry32(8200 + i * 67);
    const buf = new Float32Array(Math.floor(durationSec * sampleRate));
    const chordDurSec = (60 / bpm) * 4;
    renderKeySection(buf, sampleRate, pc, mode, 0, 0, durationSec, chordDurSec, i, rng);
    addDrumGroove(buf, bpm, sampleRate, rng, 0, durationSec, { gain: 0.48 });
    softLimitBuffer(buf);
    tracks.push({
      id: `backed-${PITCH_CLASS_SHARPS[pc].replace('♯', 's')}-${mode}-${bpm}bpm`,
      label: `${PITCH_CLASS_SHARPS[pc]} ${mode} + drums (${bpm} BPM)`,
      category: 'drum_backed',
      groundTruthPitchClass: pc,
      groundTruthMode: mode,
      tuningCents: 0,
      expectedModulation: false,
      durationSec,
      sampleRate,
      samples: buf,
    });
  }

  // 1 modulation track (C major -> G major)
  const modDur = Math.max(durationSec, 44);
  const modBuf = new Float32Array(Math.floor(modDur * sampleRate));
  const modRng = mulberry32(9191);
  renderKeySection(modBuf, sampleRate, 0, 'major', 0, 0, modDur * 0.5, 2.0, 0, modRng);
  renderKeySection(modBuf, sampleRate, 7, 'major', 0, modDur * 0.5, modDur, 2.0, 1, modRng);
  softLimitBuffer(modBuf);
  tracks.push({
    id: 'modulation-C-to-G',
    label: 'Modulation C major -> G major',
    category: 'modulation',
    groundTruthPitchClass: 7,
    groundTruthMode: 'major',
    tuningCents: 0,
    expectedModulation: true,
    durationSec: modDur,
    sampleRate,
    samples: modBuf,
  });

  return tracks;
}

/** Decode any audio file supported by FFmpeg to mono Float32Array at targetSampleRate. */
export function decodeAudioFileWithFfmpeg(
  filePath: string,
  targetSampleRate = BENCH_SAMPLE_RATE,
  maxSeconds?: number,
): Float32Array {
  const ffmpeg = detectFfmpeg();
  const dir = mkdtempSync(join(tmpdir(), 'pulsekey-decode-'));
  const rawOut = join(dir, 'decoded.f32');
  try {
    const args = ['-y', '-v', 'error', '-i', filePath];
    if (maxSeconds && maxSeconds > 0) {
      args.push('-t', String(maxSeconds));
    }
    args.push('-ac', '1', '-ar', String(targetSampleRate), '-f', 'f32le', '-acodec', 'pcm_f32le', rawOut);
    const res = spawnSync(ffmpeg.binary, args, { encoding: 'utf8' });
    if (res.error || res.status !== 0) {
      throw new Error(`ffmpeg decode failed for ${filePath}: ${res.stderr || res.error?.message}`);
    }
    const raw = readFileSync(rawOut);
    const aligned = new Uint8Array(raw.byteLength);
    aligned.set(raw);
    return new Float32Array(aligned.buffer);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Encode mono Float32Array via FFmpeg to AAC 128k / MP3 128k / Opus 96k and decode back to PCM. */
export function encodeDecodeWithFfmpeg(
  samples: Float32Array,
  sampleRate: number,
  codec: LossyCodec,
): Float32Array {
  const ffmpeg = detectFfmpeg();
  const dir = mkdtempSync(join(tmpdir(), 'pulsekey-codec-'));
  const wavIn = join(dir, 'input.wav');
  const rawOut = join(dir, 'decoded.f32');
  const ext = codec === 'aac' ? 'm4a' : codec === 'mp3' ? 'mp3' : 'ogg';
  const encodedPath = join(dir, `encoded.${ext}`);

  try {
    writePcmWav(wavIn, samples, sampleRate);

    let encArgs: string[];
    if (codec === 'aac') {
      encArgs = ['-y', '-v', 'error', '-i', wavIn, '-c:a', 'aac', '-b:a', '128k', encodedPath];
    } else if (codec === 'mp3') {
      encArgs = ['-y', '-v', 'error', '-i', wavIn, '-c:a', 'libmp3lame', '-b:a', '128k', encodedPath];
    } else {
      encArgs = ['-y', '-v', 'error', '-i', wavIn, '-c:a', 'libopus', '-b:a', '96k', encodedPath];
    }

    const encRes = spawnSync(ffmpeg.binary, encArgs, { encoding: 'utf8' });
    if (encRes.error || encRes.status !== 0) {
      throw new Error(`ffmpeg ${codec} encode failed: ${encRes.stderr || encRes.error?.message}`);
    }

    const decRes = spawnSync(
      ffmpeg.binary,
      [
        '-y',
        '-v',
        'error',
        '-i',
        encodedPath,
        '-ac',
        '1',
        '-ar',
        String(sampleRate),
        '-f',
        'f32le',
        '-acodec',
        'pcm_f32le',
        rawOut,
      ],
      { encoding: 'utf8' },
    );
    if (decRes.error || decRes.status !== 0) {
      throw new Error(`ffmpeg ${codec} decode failed: ${decRes.stderr || decRes.error?.message}`);
    }

    const raw = readFileSync(rawOut);
    const aligned = new Uint8Array(raw.byteLength);
    aligned.set(raw);
    return new Float32Array(aligned.buffer);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
