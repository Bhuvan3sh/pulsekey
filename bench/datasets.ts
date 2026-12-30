import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { KeyMode } from '../src/shared/types';
import { BENCH_SAMPLE_RATE, decodeAudioFileWithFfmpeg } from './synthetic';

export interface ExternalTempoItem {
  id: string;
  audioPath: string;
  groundTruthBpm: number;
  samples: Float32Array;
}

export interface ExternalKeyItem {
  id: string;
  audioPath: string;
  groundTruthPitchClass: number;
  groundTruthMode: KeyMode;
  samples: Float32Array;
}

export interface DatasetLoadResult<T> {
  name: string;
  flag: string;
  provided: boolean;
  directory: string | null;
  status: 'not provided' | 'loaded' | 'error';
  message: string;
  items: T[];
}

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.flac', '.m4a', '.ogg', '.opus', '.aiff', '.au']);

const NOTE_TO_PC: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  'E#': 5,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
  CB: 11,
};

const CAMELOT_MINOR_TO_PC: Record<number, number> = {
  1: 8, // Abm
  2: 3, // Ebm
  3: 10, // Bbm
  4: 5, // Fm
  5: 0, // Cm
  6: 7, // Gm
  7: 2, // Dm
  8: 9, // Am
  9: 4, // Em
  10: 11, // Bm
  11: 6, // F#m
  12: 1, // C#m
};

const CAMELOT_MAJOR_TO_PC: Record<number, number> = {
  1: 11, // B
  2: 6, // F#
  3: 1, // Db
  4: 8, // Ab
  5: 3, // Eb
  6: 10, // Bb
  7: 5, // F
  8: 0, // C
  9: 7, // G
  10: 2, // D
  11: 9, // A
  12: 4, // E
};

export function parseKeyString(raw: string): { pitchClass: number; mode: KeyMode } | null {
  const cleaned = raw.trim().replace(/♯/g, '#').replace(/♭/g, 'b');
  if (!cleaned) return null;

  // Camelot format (e.g. 8A, 11B)
  const camelot = cleaned.match(/^(1[0-2]|[1-9])([AB])$/i);
  if (camelot) {
    const num = Number.parseInt(camelot[1], 10);
    const letter = camelot[2].toUpperCase();
    const pc = letter === 'A' ? CAMELOT_MINOR_TO_PC[num] : CAMELOT_MAJOR_TO_PC[num];
    return pc === undefined ? null : { pitchClass: pc, mode: letter === 'A' ? 'minor' : 'major' };
  }

  // Standard format (e.g. "C major", "F# minor", "Bb min", "Eb maj", "Am")
  const match = cleaned.match(/^([A-Ga-g][#b]?)\s*(major|maj|minor|min|m)?$/i);
  if (!match) return null;
  const noteKey = match[1].toUpperCase();
  const pitchClass = NOTE_TO_PC[noteKey];
  if (pitchClass === undefined) return null;
  const modeToken = (match[2] ?? 'major').toLowerCase();
  const mode: KeyMode = modeToken === 'm' || modeToken.startsWith('min') ? 'minor' : 'major';
  return { pitchClass, mode };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, out);
    } else if (st.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function indexAudioFiles(files: string[]): Map<string, string> {
  const byStem = new Map<string, string>();
  for (const file of files) {
    const ext = extname(file).toLowerCase();
    if (!AUDIO_EXTENSIONS.has(ext)) continue;
    const stem = basename(file, extname(file)).toLowerCase();
    byStem.set(stem, file);
  }
  return byStem;
}

function loadTempoAnnotations(
  name: string,
  flag: string,
  directory: string | undefined,
  maxTracks?: number,
): DatasetLoadResult<ExternalTempoItem> {
  if (!directory) {
    return {
      name,
      flag,
      provided: false,
      directory: null,
      status: 'not provided',
      message: `not provided (pass ${flag} <dir>)`,
      items: [],
    };
  }
  if (!existsSync(directory)) {
    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'error',
      message: `directory not found: ${directory}`,
      items: [],
    };
  }

  try {
    const files = walkFiles(directory);
    const audioByStem = indexAudioFiles(files);
    const items: ExternalTempoItem[] = [];

    for (const file of files) {
      if (maxTracks && items.length >= maxTracks) break;
      const ext = extname(file).toLowerCase();
      if (ext !== '.bpm' && ext !== '.beats' && ext !== '.txt') continue;

      const stem = basename(file, extname(file)).toLowerCase().replace(/\.lo\d+$/i, '');
      const audioPath = audioByStem.get(stem) ?? audioByStem.get(basename(file, extname(file)).toLowerCase());
      if (!audioPath) continue;

      const text = readFileSync(file, 'utf8').trim();
      let bpm = Number.NaN;
      if (ext === '.beats') {
        const times = text
          .split(/\r?\n/)
          .map((line) => Number.parseFloat(line.trim().split(/\s+/)[0] ?? ''))
          .filter((v) => Number.isFinite(v));
        if (times.length >= 4) {
          const diffs: number[] = [];
          for (let i = 1; i < times.length; i++) {
            const d = times[i] - times[i - 1];
            if (d > 0.2 && d < 2.0) diffs.push(d);
          }
          diffs.sort((a, b) => a - b);
          if (diffs.length > 0) {
            const median = diffs[Math.floor(diffs.length / 2)];
            bpm = 60 / median;
          }
        }
      } else {
        bpm = Number.parseFloat(text.split(/\s+/)[0] ?? '');
      }

      if (!Number.isFinite(bpm) || bpm < 35 || bpm > 260) continue;
      const samples = decodeAudioFileWithFfmpeg(audioPath, BENCH_SAMPLE_RATE, 45);
      items.push({ id: basename(audioPath), audioPath, groundTruthBpm: bpm, samples });
    }

    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'loaded',
      message: `loaded ${items.length} annotated audio tracks`,
      items,
    };
  } catch (error) {
    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
      items: [],
    };
  }
}

export function loadGiantStepsTempo(
  directory?: string,
  maxTracks?: number,
): DatasetLoadResult<ExternalTempoItem> {
  return loadTempoAnnotations('GiantSteps Tempo', '--giantsteps-tempo', directory, maxTracks);
}

export function loadBallroom(
  directory?: string,
  maxTracks?: number,
): DatasetLoadResult<ExternalTempoItem> {
  return loadTempoAnnotations('Ballroom', '--ballroom', directory, maxTracks);
}

export function loadGtzan(
  directory?: string,
  maxTracks?: number,
): DatasetLoadResult<ExternalTempoItem> {
  return loadTempoAnnotations('GTZAN', '--gtzan', directory, maxTracks);
}

export function loadGiantStepsKey(
  directory?: string,
  maxTracks?: number,
): DatasetLoadResult<ExternalKeyItem> {
  const name = 'GiantSteps Key';
  const flag = '--giantsteps-key';
  if (!directory) {
    return {
      name,
      flag,
      provided: false,
      directory: null,
      status: 'not provided',
      message: `not provided (pass ${flag} <dir>)`,
      items: [],
    };
  }
  if (!existsSync(directory)) {
    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'error',
      message: `directory not found: ${directory}`,
      items: [],
    };
  }

  try {
    const files = walkFiles(directory);
    const audioByStem = indexAudioFiles(files);
    const items: ExternalKeyItem[] = [];

    for (const file of files) {
      if (maxTracks && items.length >= maxTracks) break;
      const ext = extname(file).toLowerCase();
      if (ext !== '.key' && ext !== '.txt') continue;

      const rawStem = basename(file, extname(file)).toLowerCase();
      const audioPath = audioByStem.get(rawStem) ?? audioByStem.get(rawStem.replace(/\.lo\d+$/i, ''));
      if (!audioPath) continue;

      const parsed = parseKeyString(readFileSync(file, 'utf8'));
      if (!parsed) continue;

      const samples = decodeAudioFileWithFfmpeg(audioPath, BENCH_SAMPLE_RATE, 45);
      items.push({
        id: basename(audioPath),
        audioPath,
        groundTruthPitchClass: parsed.pitchClass,
        groundTruthMode: parsed.mode,
        samples,
      });
    }

    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'loaded',
      message: `loaded ${items.length} annotated audio tracks`,
      items,
    };
  } catch (error) {
    return {
      name,
      flag,
      provided: true,
      directory,
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
      items: [],
    };
  }
}

export const EXTERNAL_DATASET_INSTRUCTIONS = [
  'Download external MIR evaluation corpora locally (never committed to this repository):',
  '- GiantSteps Tempo: audio + `.bpm` / `.beats` annotation files -> `--giantsteps-tempo <dir>`',
  '- GiantSteps Key: audio + `.key` annotation files -> `--giantsteps-key <dir>`',
  '- Ballroom: audio + `.beats` / `.bpm` annotation files -> `--ballroom <dir>`',
  '- GTZAN: audio + `.beats` / `.bpm` annotation files -> `--gtzan <dir>`',
  'All external audio files are decoded on demand to 22050 Hz mono PCM via FFmpeg.',
];
