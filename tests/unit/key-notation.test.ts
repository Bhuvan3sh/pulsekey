import { describe, expect, it } from 'vitest';
import {
  areKeysCompatible,
  formatCopyString,
  formatKey,
  formatKeyCode,
  getMixCompatibility,
  normalizePitchClass,
  toCamelot,
  toOpenKey,
} from '../../src/shared/key-notation';

const ALL_MAJOR_CAMELOT = [
  '8B',
  '3B',
  '10B',
  '5B',
  '12B',
  '7B',
  '2B',
  '9B',
  '4B',
  '11B',
  '6B',
  '1B',
];

const ALL_MINOR_CAMELOT = [
  '5A',
  '12A',
  '7A',
  '2A',
  '9A',
  '4A',
  '11A',
  '6A',
  '1A',
  '8A',
  '3A',
  '10A',
];

const ALL_MAJOR_OPEN_KEY = [
  '1d',
  '8d',
  '3d',
  '10d',
  '5d',
  '12d',
  '7d',
  '2d',
  '9d',
  '4d',
  '11d',
  '6d',
];

const ALL_MINOR_OPEN_KEY = [
  '10m',
  '5m',
  '12m',
  '7m',
  '2m',
  '9m',
  '4m',
  '11m',
  '6m',
  '1m',
  '8m',
  '3m',
];

describe('key-notation', () => {
  it('normalizes negative and out-of-range pitch classes into [0, 11]', () => {
    expect(normalizePitchClass(0)).toBe(0);
    expect(normalizePitchClass(12)).toBe(0);
    expect(normalizePitchClass(-1)).toBe(11);
    expect(normalizePitchClass(-15)).toBe(9);
    expect(normalizePitchClass(25)).toBe(1);
  });

  it('maps all 24 keys accurately to Camelot Wheel codes', () => {
    for (let pc = 0; pc < 12; pc += 1) {
      expect(toCamelot(pc, 'major')).toBe(ALL_MAJOR_CAMELOT[pc]);
      expect(toCamelot(pc, 'minor')).toBe(ALL_MINOR_CAMELOT[pc]);
    }
  });

  it('preserves relative major/minor Camelot pairing (-3 semitones)', () => {
    for (let majorPc = 0; majorPc < 12; majorPc += 1) {
      const relativeMinorPc = (majorPc + 9) % 12;
      const majorCode = toCamelot(majorPc, 'major');
      const minorCode = toCamelot(relativeMinorPc, 'minor');
      expect(minorCode.slice(0, -1)).toBe(majorCode.slice(0, -1));
      expect(majorCode.endsWith('B')).toBe(true);
      expect(minorCode.endsWith('A')).toBe(true);
    }
  });

  it('maps all 24 keys accurately to Open Key codes', () => {
    for (let pc = 0; pc < 12; pc += 1) {
      expect(toOpenKey(pc, 'major')).toBe(ALL_MAJOR_OPEN_KEY[pc]);
      expect(toOpenKey(pc, 'minor')).toBe(ALL_MINOR_OPEN_KEY[pc]);
    }
  });

  it('formats standard key labels with sharps and flats', () => {
    expect(formatKey(9, 'minor', 'sharps')).toBe('A minor');
    expect(formatKey(1, 'major', 'sharps')).toBe('C♯ major');
    expect(formatKey(1, 'major', 'flats')).toBe('D♭ major');
    expect(formatKey(3, 'minor', 'flats')).toBe('E♭ minor');
    expect(formatKey(6, 'minor', 'sharps')).toBe('F♯ minor');
    expect(formatKey(10, 'major', 'flats')).toBe('B♭ major');
  });

  it('formats compact key codes for each notation preference', () => {
    expect(formatKeyCode(9, 'minor', 'camelot')).toBe('8A');
    expect(formatKeyCode(9, 'minor', 'open_key')).toBe('1m');
    expect(formatKeyCode(9, 'minor', 'standard')).toBe('Am');
    expect(formatKeyCode(0, 'major', 'standard')).toBe('C');
    expect(formatKeyCode(1, 'major', 'standard', 'flats')).toBe('D♭');
    expect(formatKeyCode(6, 'minor', 'standard', 'sharps')).toBe('F♯m');
  });

  it('formats concise clipboard copy strings', () => {
    expect(
      formatCopyString(128.04, { pitchClass: 9, mode: 'minor' }, {
        bpmDecimals: 1,
        notation: 'camelot',
        accidentals: 'sharps',
      }),
    ).toBe('128.0 BPM · A minor · 8A');

    expect(
      formatCopyString(93.7, { pitchClass: 3, mode: 'major' }, {
        bpmDecimals: 0,
        notation: 'open_key',
        accidentals: 'flats',
      }),
    ).toBe('94 BPM · E♭ major · 10d');

    expect(
      formatCopyString(120, { pitchClass: 0, mode: 'major' }, {
        bpmDecimals: 0,
        notation: 'standard',
        accidentals: 'sharps',
      }),
    ).toBe('120 BPM · C major');

    expect(
      formatCopyString(null, null, {
        bpmDecimals: 1,
        notation: 'camelot',
        accidentals: 'sharps',
      }),
    ).toBe('—');
  });

  it('evaluates Camelot wheel harmonic compatibility including 12↔1 wraparound', () => {
    // Identical keys
    expect(areKeysCompatible('8A', '8A')).toEqual({ same: true, compatible: true });
    expect(areKeysCompatible('12b', '12B')).toEqual({ same: true, compatible: true });

    // Relative major / minor (same number, opposite letter)
    expect(areKeysCompatible('8A', '8B')).toEqual({ same: false, compatible: true });
    expect(areKeysCompatible('12B', '12A')).toEqual({ same: false, compatible: true });

    // Adjacent ±1 on wheel (same letter)
    expect(areKeysCompatible('8A', '7A')).toEqual({ same: false, compatible: true });
    expect(areKeysCompatible('8A', '9A')).toEqual({ same: false, compatible: true });

    // Wraparound 12 <-> 1
    expect(areKeysCompatible('12A', '1A')).toEqual({ same: false, compatible: true });
    expect(areKeysCompatible('1B', '12B')).toEqual({ same: false, compatible: true });
    expect(areKeysCompatible('12A', '1B')).toEqual({ same: false, compatible: false });

    // Unrelated / invalid
    expect(areKeysCompatible('8A', '5A')).toEqual({ same: false, compatible: false });
    expect(areKeysCompatible('13A', '1A')).toEqual({ same: false, compatible: false });
    expect(areKeysCompatible('', '8A')).toEqual({ same: false, compatible: false });
  });

  it('scores mix compatibility green, yellow, or none per exact BPM & key rules', () => {
    // Green: same key within ±6 BPM (including exact boundary and float noise)
    expect(getMixCompatibility('8A', 128, '8A', 128).level).toBe('green');
    expect(getMixCompatibility('8A', 134, '8A', 128).level).toBe('green');
    expect(getMixCompatibility('8A', 122, '8A', 128).level).toBe('green');
    expect(getMixCompatibility('8A', 134.1, '8A', 128.1).level).toBe('green');

    // Green: compatible key (relative & adjacent & 12↔1 wrap) within ±6 BPM
    expect(getMixCompatibility('8B', 126, '8A', 128).level).toBe('green');
    expect(getMixCompatibility('7A', 131.5, '8A', 128).level).toBe('green');
    expect(getMixCompatibility('1A', 125, '12A', 128).level).toBe('green');

    // Yellow: same key with > ±6 BPM difference
    const yellow = getMixCompatibility('8A', 134.1, '8A', 128);
    expect(yellow.level).toBe('yellow');
    expect(yellow.sameKey).toBe(true);
    expect(yellow.bpmDiff).toBeCloseTo(6.1, 4);

    // None: compatible key with > ±6 BPM difference (strictly per user rule)
    expect(getMixCompatibility('8B', 140, '8A', 128).level).toBe('none');
    expect(getMixCompatibility('9A', 118, '8A', 128).level).toBe('none');

    // None: unrelated key even at identical BPM
    expect(getMixCompatibility('3A', 128, '8A', 128).level).toBe('none');

    // None: invalid/missing BPM
    expect(getMixCompatibility('8A', 0, '8A', 128).level).toBe('none');
  });
});
