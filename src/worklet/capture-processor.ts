/**
 * Standalone AudioWorkletProcessor for Pulsekey tab audio capture.
 *
 * Designed to be bundled with zero external runtime dependencies so
 * `audioContext.audioWorklet.addModule(url)` loads reliably in MV3.
 *
 * - Downmixes arbitrary channel counts to mono.
 * - Guards against NaN, Infinity, and subnormal/denormal values.
 * - Batches samples into fixed chunks (2048 frames) to minimize message
 *   overhead and GC churn on low-end devices.
 * - Transfers chunk buffers zero-copy and optionally accepts recycled buffers
 *   back from the offscreen host.
 */

interface PulsekeyWorkletPort {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

declare abstract class AudioWorkletProcessor {
  readonly port: PulsekeyWorkletPort;
  constructor(options?: unknown);
  abstract process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new (options?: unknown) => AudioWorkletProcessor,
): void;

const PROCESSOR_NAME = 'pulsekey-capture-processor';
const CHUNK_SIZE = 2048;
const DENORMAL_THRESHOLD = 1e-12;
const MAX_SAMPLE_ABS = 1.0;
const MAX_POOL_SIZE = 4;

interface WorkletControlMessage {
  type?: string;
  buffer?: ArrayBuffer;
}

class PulsekeyCaptureProcessor extends AudioWorkletProcessor {
  private buffer: Float32Array;
  private writeIndex = 0;
  private sumSquares = 0;
  private peak = 0;
  private active = true;
  private readonly freeBuffers: ArrayBuffer[] = [];

  constructor() {
    super();
    this.buffer = new Float32Array(CHUNK_SIZE);
    this.port.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as WorkletControlMessage | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'recycle' && data.buffer instanceof ArrayBuffer) {
        if (
          data.buffer.byteLength === CHUNK_SIZE * Float32Array.BYTES_PER_ELEMENT &&
          this.freeBuffers.length < MAX_POOL_SIZE
        ) {
          this.freeBuffers.push(data.buffer);
        }
      } else if (data.type === 'stop') {
        this.active = false;
      } else if (data.type === 'reset') {
        this.writeIndex = 0;
        this.sumSquares = 0;
        this.peak = 0;
      }
    };
  }

  private acquireBuffer(): Float32Array {
    const recycled = this.freeBuffers.pop();
    if (recycled) {
      return new Float32Array(recycled);
    }
    return new Float32Array(CHUNK_SIZE);
  }

  private flushChunk(): void {
    const chunk = this.buffer;
    const rms = Math.sqrt(this.sumSquares / CHUNK_SIZE);
    const peak = this.peak;

    // Prepare the next buffer before transferring ownership of `chunk.buffer`.
    this.buffer = this.acquireBuffer();
    this.writeIndex = 0;
    this.sumSquares = 0;
    this.peak = 0;

    this.port.postMessage(
      {
        type: 'pcm',
        samples: chunk,
        rms: Number.isFinite(rms) ? rms : 0,
        peak: Number.isFinite(peak) ? peak : 0,
      },
      [chunk.buffer],
    );
  }

  override process(inputs: Float32Array[][]): boolean {
    if (!this.active) {
      return false;
    }

    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    const channelCount = input.length;
    const firstChannel = input[0];
    if (!firstChannel || firstChannel.length === 0) {
      return true;
    }

    const frameCount = firstChannel.length;
    const invChannels = 1 / channelCount;

    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let ch = 0; ch < channelCount; ch++) {
        const channelData = input[ch];
        if (!channelData || i >= channelData.length) continue;
        const raw = channelData[i];
        if (Number.isFinite(raw)) {
          sum += raw;
        }
      }

      let sample = sum * invChannels;
      const absSample = Math.abs(sample);
      if (absSample < DENORMAL_THRESHOLD) {
        sample = 0;
      } else if (absSample > MAX_SAMPLE_ABS) {
        sample = sample > 0 ? MAX_SAMPLE_ABS : -MAX_SAMPLE_ABS;
      }

      const clampedAbs = Math.abs(sample);
      this.buffer[this.writeIndex] = sample;
      this.writeIndex += 1;
      this.sumSquares += sample * sample;
      if (clampedAbs > this.peak) {
        this.peak = clampedAbs;
      }

      if (this.writeIndex >= CHUNK_SIZE) {
        this.flushChunk();
      }
    }

    return true;
  }
}

registerProcessor(PROCESSOR_NAME, PulsekeyCaptureProcessor);

export {};
