/** Discriminated union message contracts between Popup UI, Service Worker, Offscreen, and Worker. */

import type {
  AudioLevelTelemetry,
  CaptureStatus,
  ExtensionState,
  KeyEstimate,
  PulsekeySettings,
  TempoEstimate,
} from './types';

/* -------------------------------------------------------------------------- */
/* UI <-> Service Worker                                                      */
/* -------------------------------------------------------------------------- */

export interface StartCaptureMessage {
  type: 'START_CAPTURE';
  tabId?: number;
}

export interface StopCaptureMessage {
  type: 'STOP_CAPTURE';
}

export interface ReanalyzeMessage {
  type: 'REANALYZE';
}

export interface GetStateMessage {
  type: 'GET_STATE';
}

export interface UpdateSettingsMessage {
  type: 'UPDATE_SETTINGS';
  settings: Partial<PulsekeySettings>;
}

export interface ClearHistoryMessage {
  type: 'CLEAR_HISTORY';
}

export interface DeleteHistoryEntryMessage {
  type: 'DELETE_HISTORY_ENTRY';
  id: string;
}

export type UiToSwMessage =
  | StartCaptureMessage
  | StopCaptureMessage
  | ReanalyzeMessage
  | GetStateMessage
  | UpdateSettingsMessage
  | ClearHistoryMessage
  | DeleteHistoryEntryMessage;

export interface StateUpdateMessage {
  type: 'STATE_UPDATE';
  state: ExtensionState;
}

export type SwToUiMessage = StateUpdateMessage;

/* -------------------------------------------------------------------------- */
/* Service Worker <-> Offscreen Document                                      */
/* -------------------------------------------------------------------------- */

export interface OffscreenStartMessage {
  type: 'OFFSCREEN_START';
  streamId: string;
  tabId: number;
  tabTitle: string;
  settings: PulsekeySettings;
}

export interface OffscreenStopMessage {
  type: 'OFFSCREEN_STOP';
}

export interface OffscreenReanalyzeMessage {
  type: 'OFFSCREEN_REANALYZE';
  tabTitle?: string;
}

export interface OffscreenSettingsMessage {
  type: 'OFFSCREEN_SETTINGS';
  settings: PulsekeySettings;
}

export type SwToOffscreenMessage =
  | OffscreenStartMessage
  | OffscreenStopMessage
  | OffscreenReanalyzeMessage
  | OffscreenSettingsMessage;

export interface OffscreenEventPayload {
  status?: CaptureStatus;
  message?: string;
  error?: string | null;
  analyzedSeconds?: number;
  targetSeconds?: number;
  isLowPowerThrottled?: boolean;
  level?: AudioLevelTelemetry;
  tempo?: TempoEstimate | null;
  key?: KeyEstimate | null;
  trackChanged?: boolean;
  ended?: boolean;
}

export interface OffscreenEventMessage {
  type: 'OFFSCREEN_EVENT';
  event: OffscreenEventPayload;
}

export type OffscreenToSwMessage = OffscreenEventMessage;

/* -------------------------------------------------------------------------- */
/* Offscreen Document <-> DSP Web Worker                                      */
/* -------------------------------------------------------------------------- */

export interface WorkerInitMessage {
  type: 'WORKER_INIT';
  sampleRate: number;
  settings: PulsekeySettings;
}

export interface WorkerAnalyzeMessage {
  type: 'WORKER_ANALYZE';
  requestId: number;
  samples: Float32Array;
  sampleRate: number;
  elapsedSeconds: number;
  settings: PulsekeySettings;
  force?: boolean;
}

export interface WorkerResetMessage {
  type: 'WORKER_RESET';
}

export type OffscreenToWorkerMessage =
  | WorkerInitMessage
  | WorkerAnalyzeMessage
  | WorkerResetMessage;

export interface WorkerAnalysisResult {
  requestId: number;
  tempo: TempoEstimate | null;
  key: KeyEstimate | null;
  analyzedSeconds: number;
  targetSeconds: number;
  isConfident: boolean;
  trackChanged: boolean;
  analysisMs: number;
  isLowPowerThrottled: boolean;
}

export interface WorkerResultMessage {
  type: 'WORKER_RESULT';
  result: WorkerAnalysisResult;
}

export interface WorkerErrorMessage {
  type: 'WORKER_ERROR';
  requestId: number | null;
  error: string;
}

export type WorkerToOffscreenMessage = WorkerResultMessage | WorkerErrorMessage;

/* -------------------------------------------------------------------------- */
/* Content Script Floating Overlay <-> Service Worker                         */
/* -------------------------------------------------------------------------- */

export interface OverlayRequestStateMessage {
  type: 'OVERLAY_REQUEST_STATE';
}

export interface OverlayStateUpdateMessage {
  type: 'OVERLAY_STATE_UPDATE';
  isCapturingThisTab: boolean;
  status: CaptureStatus;
  tabTitle: string;
  message: string;
  tempo: TempoEstimate | null;
  key: KeyEstimate | null;
  settings: PulsekeySettings;
}

export type ContentToSwMessage = OverlayRequestStateMessage;
export type SwToContentMessage = OverlayStateUpdateMessage;

/** Union of all extension runtime messages (excluding dedicated Worker postMessage). */
export type ExtensionRuntimeMessage =
  | UiToSwMessage
  | SwToUiMessage
  | SwToOffscreenMessage
  | OffscreenToSwMessage
  | ContentToSwMessage
  | SwToContentMessage;
