export type TempoHitRelation = 'exact' | 'half' | 'double' | 'triple' | 'third' | 'miss';

export type KeyMatchRelation = 'exact' | 'fifth' | 'relative' | 'parallel' | 'other';

export interface TempoMetricCase {
  id: string;
  category: string;
  groundTruthBpm: number;
  predictedBpm: number;
  confidence: number;
  stability?: 'unknown' | 'stable' | 'variable';
  expectedStability?: 'stable' | 'variable';
  latencyMs: number;
  codec?: string;
}

export interface TempoHitResult {
  acc1: boolean;
  acc2: boolean;
  relation: TempoHitRelation;
  absErrorBpm: number;
  relErrorPct: number;
}

export interface TempoSummary {
  count: number;
  acc1Count: number;
  acc1: number;
  acc2Count: number;
  acc2: number;
  maeBpm: number;
  medianAbsErrBpm: number;
  meanLatencyMs: number;
  maxLatencyMs: number;
  p95LatencyMs: number;
  variableExpectedCount: number;
  variableDetectedCount: number;
}

export interface KeyMetricCase {
  id: string;
  category: string;
  groundTruthPitchClass: number;
  groundTruthMode: 'major' | 'minor';
  predictedPitchClass: number;
  predictedMode: 'major' | 'minor';
  confidence: number;
  tuningCents?: number;
  expectedTuningCents?: number;
  expectedModulation?: boolean;
  timelineLength?: number;
  latencyMs: number;
  codec?: string;
}

export interface KeySummary {
  count: number;
  exactCount: number;
  exactMatch: number;
  mirexWeighted: number;
  fifthOrBetter: number;
  relativeConfusionCount: number;
  parallelConfusionCount: number;
  otherErrorCount: number;
  meanLatencyMs: number;
  maxLatencyMs: number;
  p95LatencyMs: number;
  modulationExpectedCount: number;
  modulationDetectedCount: number;
}

function normalizePitchClass(pc: number): number {
  return ((Math.round(pc) % 12) + 12) % 12;
}

function withinRelativeTolerance(predicted: number, target: number, tolerance: number): boolean {
  if (!Number.isFinite(predicted) || !Number.isFinite(target) || target <= 0) {
    return false;
  }
  return Math.abs(predicted - target) / target <= tolerance;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

export function classifyTempoHit(
  predictedBpm: number,
  groundTruthBpm: number,
  tolerance = 0.04,
): TempoHitResult {
  const absErrorBpm =
    Number.isFinite(predictedBpm) && Number.isFinite(groundTruthBpm)
      ? Math.abs(predictedBpm - groundTruthBpm)
      : Number.POSITIVE_INFINITY;
  const relErrorPct =
    Number.isFinite(absErrorBpm) && groundTruthBpm > 0
      ? (absErrorBpm / groundTruthBpm) * 100
      : Number.POSITIVE_INFINITY;

  if (withinRelativeTolerance(predictedBpm, groundTruthBpm, tolerance)) {
    return { acc1: true, acc2: true, relation: 'exact', absErrorBpm, relErrorPct };
  }
  if (withinRelativeTolerance(predictedBpm, groundTruthBpm * 0.5, tolerance)) {
    return { acc1: false, acc2: true, relation: 'half', absErrorBpm, relErrorPct };
  }
  if (withinRelativeTolerance(predictedBpm, groundTruthBpm * 2, tolerance)) {
    return { acc1: false, acc2: true, relation: 'double', absErrorBpm, relErrorPct };
  }
  if (withinRelativeTolerance(predictedBpm, groundTruthBpm * 3, tolerance)) {
    return { acc1: false, acc2: true, relation: 'triple', absErrorBpm, relErrorPct };
  }
  if (withinRelativeTolerance(predictedBpm, groundTruthBpm / 3, tolerance)) {
    return { acc1: false, acc2: true, relation: 'third', absErrorBpm, relErrorPct };
  }

  return { acc1: false, acc2: false, relation: 'miss', absErrorBpm, relErrorPct };
}

export function computeTempoSummary(cases: TempoMetricCase[], tolerance = 0.04): TempoSummary {
  if (cases.length === 0) {
    return {
      count: 0,
      acc1Count: 0,
      acc1: 0,
      acc2Count: 0,
      acc2: 0,
      maeBpm: 0,
      medianAbsErrBpm: 0,
      meanLatencyMs: 0,
      maxLatencyMs: 0,
      p95LatencyMs: 0,
      variableExpectedCount: 0,
      variableDetectedCount: 0,
    };
  }

  let acc1Count = 0;
  let acc2Count = 0;
  let variableExpectedCount = 0;
  let variableDetectedCount = 0;
  const acc1Errors: number[] = [];
  const latencies: number[] = [];

  for (const item of cases) {
    latencies.push(item.latencyMs);
    if (item.expectedStability === 'variable') {
      variableExpectedCount += 1;
      if (item.stability === 'variable') {
        variableDetectedCount += 1;
      }
      continue;
    }

    const hit = classifyTempoHit(item.predictedBpm, item.groundTruthBpm, tolerance);
    if (hit.acc1) {
      acc1Count += 1;
      acc1Errors.push(hit.absErrorBpm);
    }
    if (hit.acc2) {
      acc2Count += 1;
    }
  }

  const scoredCount = cases.length - variableExpectedCount;
  const maeBpm =
    acc1Errors.length > 0 ? acc1Errors.reduce((sum, e) => sum + e, 0) / acc1Errors.length : 0;
  const medianAbsErrBpm = percentile(acc1Errors, 50);
  const meanLatencyMs = latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length;
  const maxLatencyMs = Math.max(...latencies);
  const p95LatencyMs = percentile(latencies, 95);

  return {
    count: scoredCount,
    acc1Count,
    acc1: scoredCount > 0 ? acc1Count / scoredCount : 0,
    acc2Count,
    acc2: scoredCount > 0 ? acc2Count / scoredCount : 0,
    maeBpm,
    medianAbsErrBpm,
    meanLatencyMs,
    maxLatencyMs,
    p95LatencyMs,
    variableExpectedCount,
    variableDetectedCount,
  };
}

export function classifyKeyRelation(
  predictedPitchClass: number,
  predictedMode: 'major' | 'minor',
  groundTruthPitchClass: number,
  groundTruthMode: 'major' | 'minor',
): KeyMatchRelation {
  const predPc = normalizePitchClass(predictedPitchClass);
  const gtPc = normalizePitchClass(groundTruthPitchClass);

  if (predPc === gtPc && predictedMode === groundTruthMode) {
    return 'exact';
  }

  const diff = (predPc - gtPc + 12) % 12;
  if (predictedMode === groundTruthMode && (diff === 7 || diff === 5)) {
    return 'fifth';
  }

  if (predictedMode !== groundTruthMode) {
    const isRelative =
      (groundTruthMode === 'major' && predPc === (gtPc + 9) % 12) ||
      (groundTruthMode === 'minor' && predPc === (gtPc + 3) % 12);
    if (isRelative) {
      return 'relative';
    }
    if (predPc === gtPc) {
      return 'parallel';
    }
  }

  return 'other';
}

export function mirexKeyScore(
  predictedPitchClass: number,
  predictedMode: 'major' | 'minor',
  groundTruthPitchClass: number,
  groundTruthMode: 'major' | 'minor',
): number {
  const relation = classifyKeyRelation(
    predictedPitchClass,
    predictedMode,
    groundTruthPitchClass,
    groundTruthMode,
  );
  switch (relation) {
    case 'exact':
      return 1.0;
    case 'fifth':
      return 0.5;
    case 'relative':
      return 0.3;
    case 'parallel':
      return 0.2;
    case 'other':
      return 0.0;
  }
}

export function computeKeySummary(cases: KeyMetricCase[]): KeySummary {
  if (cases.length === 0) {
    return {
      count: 0,
      exactCount: 0,
      exactMatch: 0,
      mirexWeighted: 0,
      fifthOrBetter: 0,
      relativeConfusionCount: 0,
      parallelConfusionCount: 0,
      otherErrorCount: 0,
      meanLatencyMs: 0,
      maxLatencyMs: 0,
      p95LatencyMs: 0,
      modulationExpectedCount: 0,
      modulationDetectedCount: 0,
    };
  }

  let exactCount = 0;
  let fifthOrBetterCount = 0;
  let relativeConfusionCount = 0;
  let parallelConfusionCount = 0;
  let otherErrorCount = 0;
  let mirexSum = 0;
  let modulationExpectedCount = 0;
  let modulationDetectedCount = 0;
  const latencies: number[] = [];

  for (const item of cases) {
    latencies.push(item.latencyMs);
    if (item.expectedModulation) {
      modulationExpectedCount += 1;
      if ((item.timelineLength ?? 0) >= 2) {
        modulationDetectedCount += 1;
      }
      continue;
    }

    const relation = classifyKeyRelation(
      item.predictedPitchClass,
      item.predictedMode,
      item.groundTruthPitchClass,
      item.groundTruthMode,
    );
    mirexSum += mirexKeyScore(
      item.predictedPitchClass,
      item.predictedMode,
      item.groundTruthPitchClass,
      item.groundTruthMode,
    );

    if (relation === 'exact') {
      exactCount += 1;
      fifthOrBetterCount += 1;
    } else if (relation === 'fifth') {
      fifthOrBetterCount += 1;
    } else if (relation === 'relative') {
      relativeConfusionCount += 1;
    } else if (relation === 'parallel') {
      parallelConfusionCount += 1;
    } else {
      otherErrorCount += 1;
    }
  }

  const scoredCount = cases.length - modulationExpectedCount;
  const meanLatencyMs = latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length;
  const maxLatencyMs = Math.max(...latencies);
  const p95LatencyMs = percentile(latencies, 95);

  return {
    count: scoredCount,
    exactCount,
    exactMatch: scoredCount > 0 ? exactCount / scoredCount : 0,
    mirexWeighted: scoredCount > 0 ? mirexSum / scoredCount : 0,
    fifthOrBetter: scoredCount > 0 ? fifthOrBetterCount / scoredCount : 0,
    relativeConfusionCount,
    parallelConfusionCount,
    otherErrorCount,
    meanLatencyMs,
    maxLatencyMs,
    p95LatencyMs,
    modulationExpectedCount,
    modulationDetectedCount,
  };
}
