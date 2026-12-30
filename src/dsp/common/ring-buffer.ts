/**
 * Fixed-capacity circular buffer for contiguous mono Float32Array audio streams.
 * Uses typed-array block copies to avoid per-sample overhead and GC churn.
 */

export class FloatRingBuffer {
  readonly capacity: number;
  private readonly buffer: Float32Array;
  private writePos = 0;
  private count = 0;
  private total = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`FloatRingBuffer capacity must be a positive integer, received ${capacity}`);
    }
    this.capacity = capacity;
    this.buffer = new Float32Array(capacity);
  }

  get length(): number {
    return this.count;
  }

  get totalWritten(): number {
    return this.total;
  }

  /**
   * Appends samples to the ring buffer, overwriting the oldest samples when full.
   */
  push(samples: Float32Array): void {
    const n = samples.length;
    if (n === 0) {
      return;
    }

    const cap = this.capacity;
    if (n >= cap) {
      this.buffer.set(samples.subarray(n - cap, n), 0);
      this.writePos = 0;
      this.count = cap;
      this.total += n;
      return;
    }

    const firstChunk = Math.min(n, cap - this.writePos);
    this.buffer.set(samples.subarray(0, firstChunk), this.writePos);
    const remaining = n - firstChunk;
    if (remaining > 0) {
      this.buffer.set(samples.subarray(firstChunk, n), 0);
    }

    this.writePos = (this.writePos + n) % cap;
    this.count = Math.min(cap, this.count + n);
    this.total += n;
  }

  /**
   * Reads the most recent `min(count, length)` samples in oldest-to-newest order.
   * Reuses `out` when provided with sufficient length.
   */
  readLast(count: number, out?: Float32Array): Float32Array {
    const requested = Number.isFinite(count) ? Math.floor(count) : 0;
    const take = Math.max(0, Math.min(requested, this.count));
    const target = out && out.length >= take ? out.subarray(0, take) : new Float32Array(take);
    if (take === 0) {
      return target;
    }

    const cap = this.capacity;
    const start = (this.writePos - take + cap) % cap;
    const firstChunk = Math.min(take, cap - start);
    target.set(this.buffer.subarray(start, start + firstChunk), 0);
    const remaining = take - firstChunk;
    if (remaining > 0) {
      target.set(this.buffer.subarray(0, remaining), firstChunk);
    }
    return target;
  }

  /**
   * Clears logical contents in O(1) time.
   */
  clear(): void {
    this.writePos = 0;
    this.count = 0;
    this.total = 0;
  }
}
