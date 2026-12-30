/**
 * Dedicated Web Worker entrypoint hosting PulsekeyAnalyzer off the audio and UI threads.
 * Zero DOM dependencies; strict error boundaries guarantee the worker never dies silently.
 */

import type {
  OffscreenToWorkerMessage,
  WorkerToOffscreenMessage,
} from '../shared/messages';
import { PulsekeyAnalyzer } from './analyzer';

const analyzer = new PulsekeyAnalyzer();

function postToHost(message: WorkerToOffscreenMessage): void {
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(message);
}

function formatError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err);
}

self.addEventListener('message', (event: MessageEvent<OffscreenToWorkerMessage>) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object' || !('type' in msg)) {
    return;
  }

  let requestId: number | null = null;

  try {
    switch (msg.type) {
      case 'WORKER_INIT': {
        analyzer.reset();
        break;
      }
      case 'WORKER_RESET': {
        analyzer.reset();
        break;
      }
      case 'WORKER_ANALYZE': {
        requestId = msg.requestId;
        if (!(msg.samples instanceof Float32Array) || msg.sampleRate <= 0) {
          postToHost({
            type: 'WORKER_ERROR',
            requestId,
            error: 'Invalid audio buffer received by DSP worker.',
          });
          return;
        }

        const result = analyzer.analyzeWindow(
          msg.samples,
          msg.sampleRate,
          msg.settings,
          msg.elapsedSeconds,
          msg.force ?? false,
        );

        postToHost({
          type: 'WORKER_RESULT',
          result: {
            requestId,
            tempo: result.tempo,
            key: result.key,
            analyzedSeconds: result.analyzedSeconds,
            targetSeconds: result.targetSeconds,
            isConfident: result.isConfident,
            trackChanged: result.trackChanged,
            analysisMs: result.analysisMs,
            isLowPowerThrottled: result.isLowPowerThrottled,
          },
        });
        break;
      }
    }
  } catch (err) {
    postToHost({
      type: 'WORKER_ERROR',
      requestId,
      error: formatError(err),
    });
  }
});

// Guard against any stray uncaught worker errors so the host receives structured feedback.
self.addEventListener('error', (event: ErrorEvent) => {
  postToHost({
    type: 'WORKER_ERROR',
    requestId: null,
    error: event.message || 'Unhandled DSP worker error.',
  });
});
