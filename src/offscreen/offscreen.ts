/**
 * Offscreen audio capture and DSP host for Pulsekey (Chromium MV3).
 *
 * Keeps captured tab audio audible via a direct MediaStreamAudioSourceNode ->
 * AudioContext.destination connection while routing a separate tap to the
 * standalone AudioWorkletProcessor (never connected to destination).
 *
 * Heavy MIR analysis executes inside a dedicated module Web Worker with
 * bounded ring-buffer memory, adaptive low-end CPU throttling, and auto-pause
 * once tempo and key converge confidently.
 */

import { StreamingResampler } from '../dsp/common/resampler';
import { FloatRingBuffer } from '../dsp/common/ring-buffer';
import {
  AD_GAP_SECONDS,
  ANALYSIS_SAMPLE_RATE,
  DEFAULT_ANALYSIS_INTERVAL_MS,
  LOW_END_CPU_BUDGET_MS,
  LOW_POWER_ANALYSIS_INTERVAL_MS,
  MIN_ANALYSIS_SECONDS,
  RING_BUFFER_SECONDS,
  SILENCE_RMS_THRESHOLD,
} from '../shared/constants';
import type {
  OffscreenEventPayload,
  OffscreenToSwMessage,
  OffscreenToWorkerMessage,
  SwToOffscreenMessage,
  WorkerAnalysisResult,
  WorkerToOffscreenMessage,
} from '../shared/messages';
import {
  DEFAULT_SETTINGS,
  type AudioLevelTelemetry,
  type CaptureStatus,
  type KeyEstimate,
  type PulsekeySettings,
  type TempoEstimate,
} from '../shared/types';

const WORKLET_PROCESSOR_NAME = 'pulsekey-capture-processor';
const WORKLET_SCRIPT_FILE = 'capture-processor.js';
const WORKER_SCRIPT_FILE = 'dsp-worker.js';

const LEVEL_EMIT_INTERVAL_MS = 100; // ~10 Hz VU meter updates
const CONFIDENT_CHECK_INTERVAL_MS = 8000;
const CONFIDENT_CHECK_LOW_POWER_MS = 12000;
const CONFIDENT_CHECK_WINDOW_SECONDS = 10;
const TRACK_CHANGE_KEEP_SECONDS = 8;
const CLIP_PEAK_THRESHOLD = 0.995;
const DB_FLOOR = -60;
const RING_BUFFER_CAPACITY = RING_BUFFER_SECONDS * ANALYSIS_SAMPLE_RATE;

type TabCaptureAudioConstraints = MediaTrackConstraints & {
  mandatory: {
    chromeMediaSource: 'tab';
    chromeMediaSourceId: string;
  };
};

interface WorkletPcmMessage {
  type: 'pcm';
  samples: Float32Array;
  rms: number;
  peak: number;
}

let sessionGeneration = 0;
let activeTabId: number | null = null;
let activeTabTitle = '';
let settings: PulsekeySettings = { ...DEFAULT_SETTINGS };

let mediaStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let workletNode: AudioWorkletNode | null = null;
let resampler: StreamingResampler | null = null;
const ringBuffer = new FloatRingBuffer(RING_BUFFER_CAPACITY);

let dspWorker: Worker | null = null;
let nextRequestId = 1;
let isAnalyzing = false;
let analysisTimer: ReturnType<typeof setTimeout> | null = null;
let isRunning = false;
let forceNextAnalysis = false;
let firstAnalysisDispatched = false;

let silenceSeconds = 0;
let gapResetActive = false;
let elapsedActiveSeconds = 0;
let analyzedSeconds = 0;
let isConfident = false;
let isLowPowerThrottled = false;
let recommendedIntervalMs = DEFAULT_ANALYSIS_INTERVAL_MS;
let currentStatus: CaptureStatus = 'idle';
let lastTempo: TempoEstimate | null = null;
let lastKey: KeyEstimate | null = null;

// Throttled level-meter accumulators
let lastLevelEmitAt = 0;
let peakSinceEmit = 0;
let latestRms = 0;

function sendEventToServiceWorker(event: OffscreenEventPayload): void {
  const message: OffscreenToSwMessage = {
    type: 'OFFSCREEN_EVENT',
    event,
  };
  try {
    const result = chrome.runtime.sendMessage(message);
    if (result && typeof result.catch === 'function') {
      result.catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('Receiving end does not exist') && !msg.includes('Extension context invalidated')) {
          console.warn('Pulsekey offscreen: failed to send event to service worker.', err);
        }
      });
    }
  } catch (err) {
    console.warn('Pulsekey offscreen: runtime message dispatch failed.', err);
  }
}

function toDbFs(rms: number): number {
  if (!Number.isFinite(rms) || rms <= 1e-6) return DB_FLOOR;
  const db = 20 * Math.log10(rms);
  return Math.max(DB_FLOOR, Math.min(0, Number(db.toFixed(1))));
}

function buildTelemetry(rms: number, peak: number): AudioLevelTelemetry {
  return {
    rms: Number.isFinite(rms) ? rms : 0,
    peak: Number.isFinite(peak) ? peak : 0,
    dbFs: toDbFs(rms),
    clipping: peak >= CLIP_PEAK_THRESHOLD,
    silenceSeconds: Number(silenceSeconds.toFixed(1)),
    bufferedSeconds: Number((ringBuffer.length / ANALYSIS_SAMPLE_RATE).toFixed(1)),
    sampleRate: ANALYSIS_SAMPLE_RATE,
  };
}

function clearAnalysisTimer(): void {
  if (analysisTimer !== null) {
    clearTimeout(analysisTimer);
    analysisTimer = null;
  }
}

function postToWorker(message: OffscreenToWorkerMessage, transfer?: Transferable[]): void {
  if (!dspWorker) return;
  if (transfer && transfer.length > 0) {
    dspWorker.postMessage(message, transfer);
  } else {
    dspWorker.postMessage(message);
  }
}

function getNextAnalysisDelayMs(): number {
  const lowPower = settings.lowPowerMode || isLowPowerThrottled;
  if (isConfident) {
    return lowPower ? CONFIDENT_CHECK_LOW_POWER_MS : CONFIDENT_CHECK_INTERVAL_MS;
  }
  if (lowPower) {
    return Math.max(LOW_POWER_ANALYSIS_INTERVAL_MS, recommendedIntervalMs);
  }
  return DEFAULT_ANALYSIS_INTERVAL_MS;
}

function scheduleNextAnalysis(delayMs?: number): void {
  clearAnalysisTimer();
  if (!isRunning) return;
  const effectiveDelay = delayMs ?? getNextAnalysisDelayMs();
  analysisTimer = setTimeout(() => {
    analysisTimer = null;
    runAnalysisTick();
  }, effectiveDelay);
}

function resetAnalysisState(clearBuffer: boolean): void {
  if (clearBuffer) {
    ringBuffer.clear();
    resampler?.reset();
  }
  postToWorker({ type: 'WORKER_RESET' });
  elapsedActiveSeconds = clearBuffer ? 0 : ringBuffer.length / ANALYSIS_SAMPLE_RATE;
  analyzedSeconds = 0;
  isConfident = false;
  lastTempo = null;
  lastKey = null;
  forceNextAnalysis = false;
  firstAnalysisDispatched = false;
}

function trimBufferForTrackChange(): void {
  const keepSamples = Math.min(
    ringBuffer.length,
    Math.floor(TRACK_CHANGE_KEEP_SECONDS * ANALYSIS_SAMPLE_RATE),
  );
  if (keepSamples < ringBuffer.length) {
    const recent = ringBuffer.readLast(keepSamples);
    ringBuffer.clear();
    ringBuffer.push(recent);
    elapsedActiveSeconds = recent.length / ANALYSIS_SAMPLE_RATE;
  }
}

function handleWorkerResult(result: WorkerAnalysisResult, captureGen: number): void {
  if (!isRunning || captureGen !== sessionGeneration) return;
  isAnalyzing = false;

  if (result.analysisMs > LOW_END_CPU_BUDGET_MS || result.isLowPowerThrottled) {
    isLowPowerThrottled = true;
    recommendedIntervalMs = Math.max(
      LOW_POWER_ANALYSIS_INTERVAL_MS,
      Math.min(LOW_POWER_ANALYSIS_INTERVAL_MS * 2, Math.round(recommendedIntervalMs * 1.5)),
    );
  } else if (!settings.lowPowerMode) {
    isLowPowerThrottled = result.isLowPowerThrottled;
    if (!isLowPowerThrottled) {
      recommendedIntervalMs = DEFAULT_ANALYSIS_INTERVAL_MS;
    }
  }

  if (result.trackChanged) {
    trimBufferForTrackChange();
    isConfident = false;
  }

  lastTempo = result.tempo;
  lastKey = result.key;
  analyzedSeconds = result.analyzedSeconds;
  isConfident = result.isConfident;

  let nextStatus: CaptureStatus;
  let message: string;
  if (gapResetActive || silenceSeconds >= AD_GAP_SECONDS) {
    nextStatus = 'waiting_audio';
    message = 'Waiting for audio';
  } else if (isConfident) {
    nextStatus = 'confident';
    message = 'Paused — confident';
  } else if (settings.lowPowerMode || isLowPowerThrottled) {
    nextStatus = 'analyzing';
    message = `Low-power mode · ${Math.round(analyzedSeconds)}s / ${result.targetSeconds}s`;
  } else {
    nextStatus = 'analyzing';
    message = `Analyzing ${Math.round(analyzedSeconds)}s / ${result.targetSeconds}s`;
  }

  currentStatus = nextStatus;
  sendEventToServiceWorker({
    status: nextStatus,
    message,
    error: null,
    analyzedSeconds: result.analyzedSeconds,
    targetSeconds: result.targetSeconds,
    isLowPowerThrottled: settings.lowPowerMode || isLowPowerThrottled,
    tempo: lastTempo,
    key: lastKey,
    trackChanged: result.trackChanged,
    level: buildTelemetry(latestRms, peakSinceEmit),
  });

  scheduleNextAnalysis();
}

function handleWorkerError(errorText: string, captureGen: number): void {
  if (!isRunning || captureGen !== sessionGeneration) return;
  isAnalyzing = false;
  console.warn('Pulsekey offscreen: DSP worker reported error:', errorText);
  sendEventToServiceWorker({
    error: errorText,
    message: 'Analysis interrupted — retrying',
    isLowPowerThrottled: settings.lowPowerMode || isLowPowerThrottled,
  });
  scheduleNextAnalysis(LOW_POWER_ANALYSIS_INTERVAL_MS);
}

function spawnWorker(captureGen: number): void {
  if (dspWorker) {
    dspWorker.terminate();
    dspWorker = null;
  }

  const worker = new Worker(chrome.runtime.getURL(WORKER_SCRIPT_FILE), { type: 'module' });
  worker.onmessage = (event: MessageEvent<WorkerToOffscreenMessage>) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'WORKER_RESULT') {
      handleWorkerResult(msg.result, captureGen);
    } else if (msg.type === 'WORKER_ERROR') {
      handleWorkerError(msg.error, captureGen);
    }
  };
  worker.onerror = (event: ErrorEvent) => {
    handleWorkerError(event.message || 'DSP worker crashed', captureGen);
  };

  dspWorker = worker;
  postToWorker({
    type: 'WORKER_INIT',
    sampleRate: ANALYSIS_SAMPLE_RATE,
    settings,
  });
}

function runAnalysisTick(): void {
  if (!isRunning || !dspWorker) return;

  // Never queue overlapping jobs on the worker.
  if (isAnalyzing) {
    scheduleNextAnalysis(500);
    return;
  }

  const bufferedSeconds = ringBuffer.length / ANALYSIS_SAMPLE_RATE;
  if (gapResetActive || bufferedSeconds < MIN_ANALYSIS_SECONDS) {
    scheduleNextAnalysis(500);
    return;
  }

  const maxWindowSeconds = isConfident
    ? Math.min(settings.windowSeconds, CONFIDENT_CHECK_WINDOW_SECONDS)
    : settings.windowSeconds;
  const requestedSamples = Math.min(
    ringBuffer.length,
    Math.floor(maxWindowSeconds * ANALYSIS_SAMPLE_RATE),
  );
  if (requestedSamples <= 0) {
    scheduleNextAnalysis(500);
    return;
  }

  // Copy into a dedicated buffer so we can transfer zero-copy to the worker.
  const samples = ringBuffer.readLast(requestedSamples);
  const requestId = nextRequestId++;
  const force = forceNextAnalysis;
  forceNextAnalysis = false;
  firstAnalysisDispatched = true;
  isAnalyzing = true;

  postToWorker(
    {
      type: 'WORKER_ANALYZE',
      requestId,
      samples,
      sampleRate: ANALYSIS_SAMPLE_RATE,
      elapsedSeconds: elapsedActiveSeconds,
      settings,
      force,
    },
    [samples.buffer],
  );
}

function recycleWorkletBuffer(buffer: ArrayBuffer): void {
  if (!workletNode) return;
  try {
    workletNode.port.postMessage({ type: 'recycle', buffer }, [buffer]);
  } catch {
    // Port may already be closing during teardown.
  }
}

function handleWorkletPcm(data: WorkletPcmMessage, captureGen: number): void {
  if (!isRunning || captureGen !== sessionGeneration || !resampler || !audioContext) {
    return;
  }

  const { samples, rms, peak } = data;
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    return;
  }

  const safeRms = Number.isFinite(rms) ? rms : 0;
  const safePeak = Number.isFinite(peak) ? peak : 0;
  latestRms = safeRms;
  if (safePeak > peakSinceEmit) {
    peakSinceEmit = safePeak;
  }

  const resampled = resampler.process(samples);
  const chunkSeconds =
    resampled.length > 0
      ? resampled.length / ANALYSIS_SAMPLE_RATE
      : samples.length / audioContext.sampleRate;

  // Return the transferred chunk buffer immediately for reuse in the worklet.
  if (samples.buffer instanceof ArrayBuffer) {
    recycleWorkletBuffer(samples.buffer);
  }

  const isSilent = safeRms < SILENCE_RMS_THRESHOLD;
  if (isSilent) {
    silenceSeconds += chunkSeconds;
    if (silenceSeconds >= AD_GAP_SECONDS && !gapResetActive) {
      gapResetActive = true;
      const hadData = ringBuffer.length > 0 || lastTempo !== null || lastKey !== null;
      resetAnalysisState(true);
      if (hadData) {
        currentStatus = 'waiting_audio';
        sendEventToServiceWorker({
          status: 'waiting_audio',
          message: 'Waiting for audio',
          analyzedSeconds: 0,
          targetSeconds: settings.windowSeconds,
          tempo: null,
          key: null,
          trackChanged: true,
          level: buildTelemetry(safeRms, peakSinceEmit),
        });
        peakSinceEmit = 0;
        lastLevelEmitAt = performance.now();
      }
    }
  } else {
    silenceSeconds = 0;
    const recoveredFromGap = gapResetActive;
    gapResetActive = false;
    elapsedActiveSeconds += chunkSeconds;
    if (resampled.length > 0) {
      ringBuffer.push(resampled);
    }

    if (recoveredFromGap || currentStatus === 'waiting_audio') {
      currentStatus = 'analyzing';
      sendEventToServiceWorker({
        status: 'analyzing',
        message: settings.lowPowerMode || isLowPowerThrottled ? 'Low-power mode active' : 'Listening…',
        analyzedSeconds: Number(Math.min(settings.windowSeconds, ringBuffer.length / ANALYSIS_SAMPLE_RATE).toFixed(1)),
        targetSeconds: settings.windowSeconds,
        isLowPowerThrottled: settings.lowPowerMode || isLowPowerThrottled,
        level: buildTelemetry(safeRms, peakSinceEmit),
      });
      peakSinceEmit = 0;
      lastLevelEmitAt = performance.now();
      if (!isAnalyzing && analysisTimer === null) {
        scheduleNextAnalysis(DEFAULT_ANALYSIS_INTERVAL_MS);
      }
    }

    // Fire the initial estimate immediately once MIN_ANALYSIS_SECONDS is buffered.
    if (
      !firstAnalysisDispatched &&
      !isAnalyzing &&
      ringBuffer.length / ANALYSIS_SAMPLE_RATE >= MIN_ANALYSIS_SECONDS
    ) {
      clearAnalysisTimer();
      runAnalysisTick();
    }
  }

  // Throttle VU meter telemetry to ~10 Hz to avoid saturating MV3 IPC on low-end devices.
  const now = performance.now();
  if (now - lastLevelEmitAt >= LEVEL_EMIT_INTERVAL_MS) {
    sendEventToServiceWorker({
      level: buildTelemetry(safeRms, peakSinceEmit),
    });
    peakSinceEmit = 0;
    lastLevelEmitAt = now;
  }
}

async function cleanupCaptureResources(): Promise<void> {
  clearAnalysisTimer();
  isRunning = false;
  isAnalyzing = false;

  if (workletNode) {
    try {
      workletNode.port.postMessage({ type: 'stop' });
    } catch {
      // Ignore if port already closed.
    }
    workletNode.port.onmessage = null;
    try {
      workletNode.disconnect();
    } catch {
      // Ignore disconnect errors on already-detached nodes.
    }
    workletNode = null;
  }

  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // Ignore disconnect errors on already-detached nodes.
    }
    sourceNode = null;
  }

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.onended = null;
      try {
        track.stop();
      } catch {
        // Ignore already-stopped track errors.
      }
    }
    mediaStream = null;
  }

  if (audioContext) {
    const ctx = audioContext;
    audioContext = null;
    if (ctx.state !== 'closed') {
      try {
        await ctx.close();
      } catch (err) {
        console.warn('Pulsekey offscreen: AudioContext close failed.', err);
      }
    }
  }

  if (dspWorker) {
    dspWorker.terminate();
    dspWorker = null;
  }

  resampler = null;
  ringBuffer.clear();
  silenceSeconds = 0;
  gapResetActive = false;
  elapsedActiveSeconds = 0;
  analyzedSeconds = 0;
  isConfident = false;
  forceNextAnalysis = false;
  firstAnalysisDispatched = false;
  lastTempo = null;
  lastKey = null;
  peakSinceEmit = 0;
  latestRms = 0;
  currentStatus = 'idle';
  activeTabId = null;
  activeTabTitle = '';
}

function formatCaptureError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('Permission dismissed') || raw.includes('Permission denied')) {
    return 'Tab audio access was denied. Try clicking Listen again.';
  }
  if (raw.includes('Invalid stream') || raw.includes('Could not find stream')) {
    return 'Audio stream expired. Press Retry to capture this tab again.';
  }
  return raw || 'Unable to capture audio from this tab.';
}

async function startCapture(
  streamId: string,
  tabId: number,
  tabTitle: string,
  nextSettings: PulsekeySettings,
): Promise<void> {
  const captureGen = ++sessionGeneration;
  await cleanupCaptureResources();
  if (captureGen !== sessionGeneration) return;

  activeTabId = tabId;
  activeTabTitle = tabTitle;
  settings = { ...nextSettings };
  isLowPowerThrottled = settings.lowPowerMode;
  recommendedIntervalMs = settings.lowPowerMode
    ? LOW_POWER_ANALYSIS_INTERVAL_MS
    : DEFAULT_ANALYSIS_INTERVAL_MS;

  try {
    const audioConstraints: TabCaptureAudioConstraints = {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    };

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false,
    });

    if (captureGen !== sessionGeneration) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const ctx = new AudioContext({ latencyHint: 'playback' });
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (captureGen !== sessionGeneration) {
      for (const track of stream.getTracks()) track.stop();
      await ctx.close();
      return;
    }

    // CRITICAL: tabCapture mutes the tab for the user. Connect the source directly
    // to audioContext.destination immediately so playback remains audible.
    const source = ctx.createMediaStreamSource(stream);
    source.connect(ctx.destination);

    await ctx.audioWorklet.addModule(chrome.runtime.getURL(WORKLET_SCRIPT_FILE));

    if (captureGen !== sessionGeneration) {
      source.disconnect();
      for (const track of stream.getTracks()) track.stop();
      await ctx.close();
      return;
    }

    // Do NOT connect workletNode to audioContext.destination (avoids doubling audio/gain).
    const worklet = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
    });
    source.connect(worklet);

    mediaStream = stream;
    audioContext = ctx;
    sourceNode = source;
    workletNode = worklet;
    resampler = new StreamingResampler(ctx.sampleRate, ANALYSIS_SAMPLE_RATE);
    ringBuffer.clear();

    for (const track of stream.getTracks()) {
      track.onended = () => {
        if (captureGen !== sessionGeneration) return;
        void cleanupCaptureResources().then(() => {
          sendEventToServiceWorker({
            status: 'idle',
            message: 'Audio stream ended',
            error: null,
            ended: true,
            tempo: null,
            key: null,
            analyzedSeconds: 0,
            level: buildTelemetry(0, 0),
          });
        });
      };
    }

    worklet.port.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<WorkletPcmMessage> | null;
      if (data && data.type === 'pcm' && data.samples instanceof Float32Array) {
        handleWorkletPcm(data as WorkletPcmMessage, captureGen);
      }
    };

    spawnWorker(captureGen);
    isRunning = true;
    currentStatus = 'waiting_audio';
    lastLevelEmitAt = performance.now();

    sendEventToServiceWorker({
      status: 'waiting_audio',
      message: 'Waiting for audio',
      error: null,
      analyzedSeconds: 0,
      targetSeconds: settings.windowSeconds,
      isLowPowerThrottled: settings.lowPowerMode || isLowPowerThrottled,
      tempo: null,
      key: null,
      level: buildTelemetry(0, 0),
    });

    scheduleNextAnalysis(DEFAULT_ANALYSIS_INTERVAL_MS);
  } catch (err) {
    if (captureGen !== sessionGeneration) return;
    await cleanupCaptureResources();
    sendEventToServiceWorker({
      status: 'error',
      message: 'Capture failed',
      error: formatCaptureError(err),
      ended: true,
      tempo: null,
      key: null,
      analyzedSeconds: 0,
      level: buildTelemetry(0, 0),
    });
  }
}

function handleReanalyze(tabTitle?: string): void {
  if (!isRunning) return;
  if (typeof tabTitle === 'string') {
    activeTabTitle = tabTitle;
  }
  silenceSeconds = 0;
  gapResetActive = false;
  resetAnalysisState(true);
  forceNextAnalysis = true;
  currentStatus = 'waiting_audio';

  sendEventToServiceWorker({
    status: 'waiting_audio',
    message: activeTabTitle ? 'Re-analyzing…' : 'Waiting for audio',
    error: null,
    analyzedSeconds: 0,
    targetSeconds: settings.windowSeconds,
    tempo: null,
    key: null,
    trackChanged: true,
    level: buildTelemetry(latestRms, peakSinceEmit),
  });

  scheduleNextAnalysis(500);
}

function handleSettingsUpdate(nextSettings: PulsekeySettings): void {
  const prevWindow = settings.windowSeconds;
  const prevLowPower = settings.lowPowerMode;
  settings = { ...nextSettings };

  if (settings.lowPowerMode) {
    isLowPowerThrottled = true;
    recommendedIntervalMs = LOW_POWER_ANALYSIS_INTERVAL_MS;
  } else if (prevLowPower) {
    isLowPowerThrottled = false;
    recommendedIntervalMs = DEFAULT_ANALYSIS_INTERVAL_MS;
  }

  if (settings.windowSeconds > prevWindow && isConfident) {
    isConfident = false;
  }

  if (isRunning && !isAnalyzing) {
    scheduleNextAnalysis();
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: SwToOffscreenMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: { ok: boolean }) => void,
  ) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }

    switch (message.type) {
      case 'OFFSCREEN_START': {
        void startCapture(message.streamId, message.tabId, message.tabTitle, message.settings).then(
          () => sendResponse({ ok: true }),
          () => sendResponse({ ok: false }),
        );
        return true;
      }
      case 'OFFSCREEN_STOP': {
        sessionGeneration += 1;
        void cleanupCaptureResources().then(
          () => sendResponse({ ok: true }),
          () => sendResponse({ ok: false }),
        );
        return true;
      }
      case 'OFFSCREEN_REANALYZE': {
        handleReanalyze(message.tabTitle);
        sendResponse({ ok: true });
        return false;
      }
      case 'OFFSCREEN_SETTINGS': {
        handleSettingsUpdate(message.settings);
        sendResponse({ ok: true });
        return false;
      }
      default:
        return false;
    }
  },
);

// Guard debug visibility without leaking unused globals
void activeTabId;
