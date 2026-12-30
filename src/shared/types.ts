/** Core domain types and initial state factory shared across Pulsekey contexts. */

import { ANALYSIS_SAMPLE_RATE, CONFIDENT_WINDOW_SECONDS } from './constants';

export type CaptureStatus =
  | 'idle'
  | 'starting'
  | 'waiting_audio'
  | 'analyzing'
  | 'confident'
  | 'paused'
  | 'error';

export type TempoStability = 'unknown' | 'stable' | 'variable';

export type AccidentalPref = 'sharps' | 'flats';

export type NotationPref = 'camelot' | 'open_key' | 'standard';

export type ThemePref = 'dark' | 'light' | 'system';

export type KeyMode = 'major' | 'minor';

export type TempoRelation = 'primary' | 'half' | 'double' | 'three_half' | 'two_third' | 'other';

export interface TempoCandidate {
  bpm: number;
  probability: number;
  relation: TempoRelation;
}

export interface TempoEstimate {
  bpm: number;
  confidence: number;
  stability: TempoStability;
  candidates: TempoCandidate[];
  altHalfBpm: number;
  altDoubleBpm: number;
  beatPeriodSec: number;
  nextBeatTimeMs: number | null;
  ibiCount: number;
  windowBpms: number[];
}

export interface KeyCandidate {
  pitchClass: number;
  mode: KeyMode;
  label: string;
  camelot: string;
  openKey: string;
  score: number;
}

export interface KeyModulationEvent {
  timeSec: number;
  pitchClass: number;
  mode: KeyMode;
  label: string;
  camelot: string;
}

export interface KeyEstimate {
  pitchClass: number;
  mode: KeyMode;
  label: string;
  camelot: string;
  openKey: string;
  confidence: number;
  tuningCents: number;
  runnerUp: KeyCandidate | null;
  topCandidates: KeyCandidate[];
  timeline: KeyModulationEvent[];
}

export interface HistoryEntry {
  id: string;
  timestamp: number;
  title: string;
  bpm: number;
  keyLabel: string;
  camelot: string;
  openKey: string;
  bpmConfidence: number;
  keyConfidence: number;
}

export interface PulsekeySettings {
  notation: NotationPref;
  accidentals: AccidentalPref;
  bpmDecimals: 0 | 1;
  theme: ThemePref;
  windowSeconds: 12 | 15 | 24 | 30 | 45;
  showBadge: boolean;
  showFloatingOverlay: boolean;
  lowPowerMode: boolean;
  keepHistory: boolean;
  maxHistory: number;
}

export interface AudioLevelTelemetry {
  rms: number;
  peak: number;
  dbFs: number;
  clipping: boolean;
  silenceSeconds: number;
  bufferedSeconds: number;
  sampleRate: number;
}

export interface ExtensionState {
  status: CaptureStatus;
  tabId: number | null;
  tabTitle: string;
  message: string;
  error: string | null;
  analyzedSeconds: number;
  targetSeconds: number;
  isLowPowerThrottled: boolean;
  level: AudioLevelTelemetry;
  tempo: TempoEstimate | null;
  key: KeyEstimate | null;
  history: HistoryEntry[];
  settings: PulsekeySettings;
  updatedAt: number;
}

/** Default settings tuned for a low-light studio booth aesthetic. */
export const DEFAULT_SETTINGS: PulsekeySettings = {
  notation: 'camelot',
  accidentals: 'sharps',
  bpmDecimals: 1,
  theme: 'dark',
  windowSeconds: CONFIDENT_WINDOW_SECONDS as 15,
  showBadge: true,
  showFloatingOverlay: true,
  lowPowerMode: false,
  keepHistory: true,
  maxHistory: 100,
};

/** Create a clean initial audio telemetry snapshot. */
export function createInitialTelemetry(): AudioLevelTelemetry {
  return {
    rms: 0,
    peak: 0,
    dbFs: -60,
    clipping: false,
    silenceSeconds: 0,
    bufferedSeconds: 0,
    sampleRate: ANALYSIS_SAMPLE_RATE,
  };
}

/** Create a clean initial extension state snapshot. */
export function createInitialState(settings?: PulsekeySettings): ExtensionState {
  const resolvedSettings: PulsekeySettings = settings
    ? { ...settings }
    : { ...DEFAULT_SETTINGS };

  return {
    status: 'idle',
    tabId: null,
    tabTitle: '',
    message: 'Ready to listen',
    error: null,
    analyzedSeconds: 0,
    targetSeconds: resolvedSettings.windowSeconds,
    isLowPowerThrottled: false,
    level: createInitialTelemetry(),
    tempo: null,
    key: null,
    history: [],
    settings: resolvedSettings,
    updatedAt: Date.now(),
  };
}
