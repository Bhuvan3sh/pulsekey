/** Musical key formatting utilities supporting Standard, Camelot, and Open Key notations. */

import { PITCH_CLASS_FLATS, PITCH_CLASS_SHARPS } from './constants';
import type { AccidentalPref, KeyEstimate, KeyMode, NotationPref, PulsekeySettings } from './types';

/** Camelot codes indexed by pitch class (0 = C .. 11 = B) for major keys. */
const CAMELOT_MAJOR = [
  '8B', // C
  '3B', // C# / Db
  '10B', // D
  '5B', // D# / Eb
  '12B', // E
  '7B', // F
  '2B', // F# / Gb
  '9B', // G
  '4B', // G# / Ab
  '11B', // A
  '6B', // A# / Bb
  '1B', // B
] as const;

/** Camelot codes indexed by pitch class (0 = C .. 11 = B) for minor keys. */
const CAMELOT_MINOR = [
  '5A', // Cm
  '12A', // C#m / Dbm
  '7A', // Dm
  '2A', // D#m / Ebm
  '9A', // Em
  '4A', // Fm
  '11A', // F#m / Gbm
  '6A', // Gm
  '1A', // G#m / Abm
  '8A', // Am
  '3A', // A#m / Bbm
  '10A', // Bm
] as const;

/** Open Key (Traktor) codes indexed by pitch class (0 = C .. 11 = B) for major keys. */
const OPEN_KEY_MAJOR = [
  '1d', // C
  '8d', // C# / Db
  '3d', // D
  '10d', // D# / Eb
  '5d', // E
  '12d', // F
  '7d', // F# / Gb
  '2d', // G
  '9d', // G# / Ab
  '4d', // A
  '11d', // A# / Bb
  '6d', // B
] as const;

/** Open Key (Traktor) codes indexed by pitch class (0 = C .. 11 = B) for minor keys. */
const OPEN_KEY_MINOR = [
  '10m', // Cm
  '5m', // C#m / Dbm
  '12m', // Dm
  '7m', // D#m / Ebm
  '2m', // Em
  '9m', // Fm
  '4m', // F#m / Gbm
  '11m', // Gm
  '6m', // G#m / Abm
  '1m', // Am
  '8m', // A#m / Bbm
  '3m', // Bm
] as const;

/** Normalize an arbitrary integer pitch class into [0, 11]. */
export function normalizePitchClass(pitchClass: number): number {
  const rounded = Math.round(pitchClass);
  return ((rounded % 12) + 12) % 12;
}

/** Format a key as standard musical label, e.g. "A minor" or "D♭ major". */
export function formatKey(
  pitchClass: number,
  mode: KeyMode,
  accidentals: AccidentalPref = 'sharps',
): string {
  const pc = normalizePitchClass(pitchClass);
  const scale = accidentals === 'flats' ? PITCH_CLASS_FLATS : PITCH_CLASS_SHARPS;
  return `${scale[pc]} ${mode}`;
}

/** Convert a pitch class and mode to its Camelot Wheel code (e.g. "8A"). */
export function toCamelot(pitchClass: number, mode: KeyMode): string {
  const pc = normalizePitchClass(pitchClass);
  return mode === 'minor' ? CAMELOT_MINOR[pc] : CAMELOT_MAJOR[pc];
}

/** Convert a pitch class and mode to its Open Key code (e.g. "1m"). */
export function toOpenKey(pitchClass: number, mode: KeyMode): string {
  const pc = normalizePitchClass(pitchClass);
  return mode === 'minor' ? OPEN_KEY_MINOR[pc] : OPEN_KEY_MAJOR[pc];
}

/** Format the primary key badge/code according to the user's notation preference. */
export function formatKeyCode(
  pitchClass: number,
  mode: KeyMode,
  notation: NotationPref,
  accidentals: AccidentalPref = 'sharps',
): string {
  if (notation === 'camelot') {
    return toCamelot(pitchClass, mode);
  }
  if (notation === 'open_key') {
    return toOpenKey(pitchClass, mode);
  }
  const pc = normalizePitchClass(pitchClass);
  const scale = accidentals === 'flats' ? PITCH_CLASS_FLATS : PITCH_CLASS_SHARPS;
  return mode === 'minor' ? `${scale[pc]}m` : scale[pc];
}

/** Format a concise clipboard string such as "128.0 BPM · A minor · 8A". */
export function formatCopyString(
  bpm: number | null,
  key: Pick<KeyEstimate, 'pitchClass' | 'mode'> | null,
  settings: Pick<PulsekeySettings, 'bpmDecimals' | 'notation' | 'accidentals'>,
): string {
  const parts: string[] = [];

  if (bpm !== null && Number.isFinite(bpm) && bpm > 0) {
    parts.push(`${bpm.toFixed(settings.bpmDecimals)} BPM`);
  }

  if (key !== null) {
    const standard = formatKey(key.pitchClass, key.mode, settings.accidentals);
    parts.push(standard);
    if (settings.notation !== 'standard') {
      parts.push(formatKeyCode(key.pitchClass, key.mode, settings.notation, settings.accidentals));
    }
  }

  return parts.length > 0 ? parts.join(' · ') : '—';
}

/* -------------------------------------------------------------------------- */
/* Harmonic & BPM Mix Compatibility (Camelot Wheel)                           */
/* -------------------------------------------------------------------------- */

export type MixCompatibility = 'green' | 'yellow' | 'none';

export interface MixMatchInfo {
  level: MixCompatibility;
  reason: string;
  bpmDiff: number;
  sameKey: boolean;
  compatibleKey: boolean;
}

const CAMELOT_PATTERN = /^(\d{1,2})([AB])$/i;

function parseCamelot(code: string): { num: number; letter: 'A' | 'B' } | null {
  const match = CAMELOT_PATTERN.exec(code.trim());
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  if (num < 1 || num > 12) return null;
  return { num, letter: match[2].toUpperCase() as 'A' | 'B' };
}

/**
 * Determine whether two Camelot codes are identical or harmonically compatible:
 * - Same code (e.g. 8A == 8A)
 * - Relative major/minor (same number, opposite letter: 8A <-> 8B)
 * - Adjacent on the Camelot Wheel (±1 wrapping 12 <-> 1, same letter: 8A <-> 7A/9A)
 */
export function areKeysCompatible(
  camelotA: string,
  camelotB: string,
): { same: boolean; compatible: boolean } {
  const a = parseCamelot(camelotA);
  const b = parseCamelot(camelotB);
  if (!a || !b) {
    return { same: false, compatible: false };
  }

  const same = a.num === b.num && a.letter === b.letter;
  if (same) {
    return { same: true, compatible: true };
  }

  const isRelative = a.num === b.num && a.letter !== b.letter;
  const numDiff = Math.abs(a.num - b.num);
  const isAdjacent = a.letter === b.letter && (numDiff === 1 || numDiff === 11);

  return { same: false, compatible: isRelative || isAdjacent };
}

/**
 * Evaluate mix compatibility of a history entry relative to the currently playing track:
 * - `green`: same or harmonically compatible key AND `|entryBpm - currentBpm| <= 6`
 * - `yellow`: same key AND `|entryBpm - currentBpm| > 6`
 * - `none`: otherwise
 */
export function getMixCompatibility(
  entryCamelot: string,
  entryBpm: number,
  currentCamelot: string,
  currentBpm: number,
): MixMatchInfo {
  if (
    !Number.isFinite(entryBpm) ||
    !Number.isFinite(currentBpm) ||
    entryBpm <= 0 ||
    currentBpm <= 0
  ) {
    return { level: 'none', reason: 'No tempo', bpmDiff: 0, sameKey: false, compatibleKey: false };
  }

  const { same, compatible } = areKeysCompatible(entryCamelot, currentCamelot);
  const bpmDiff = Math.abs(entryBpm - currentBpm);
  const withinSixBpm = bpmDiff <= 6 + 1e-6;

  if ((same || compatible) && withinSixBpm) {
    return {
      level: 'green',
      reason: same ? 'Same key · ±6 BPM' : 'Compatible key · ±6 BPM',
      bpmDiff,
      sameKey: same,
      compatibleKey: compatible,
    };
  }

  if (same && !withinSixBpm) {
    return {
      level: 'yellow',
      reason: 'Same key · tempo gap',
      bpmDiff,
      sameKey: true,
      compatibleKey: true,
    };
  }

  return {
    level: 'none',
    reason: compatible ? 'Compatible key · tempo gap' : 'Unrelated key',
    bpmDiff,
    sameKey: false,
    compatibleKey: compatible,
  };
}

