import { writeFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { estimateKey } from '../src/dsp/key/estimator';
import { estimateTempo } from '../src/dsp/tempo/estimator';
import { LOW_END_CPU_BUDGET_MS, PITCH_CLASS_SHARPS } from '../src/shared/constants';
import {
  EXTERNAL_DATASET_INSTRUCTIONS,
  loadBallroom,
  loadGiantStepsKey,
  loadGiantStepsTempo,
  loadGtzan,
} from './datasets';
import {
  classifyKeyRelation,
  classifyTempoHit,
  computeKeySummary,
  computeTempoSummary,
  type KeyMetricCase,
  type KeySummary,
  type TempoMetricCase,
  type TempoSummary,
} from './metrics';
import {
  BENCH_SAMPLE_RATE,
  detectFfmpeg,
  encodeDecodeWithFfmpeg,
  generateKeyCorpus,
  generateTempoCorpus,
  getCodecEncoderName,
  type KeyTrack,
  type LossyCodec,
  type TempoTrack,
} from './synthetic';

interface CliOptions {
  quick: boolean;
  codecs: boolean;
  write: boolean;
  failOnRegression: boolean;
  lowPower: boolean;
  maxDatasetTracks?: number;
  giantstepsTempo?: string;
  giantstepsKey?: string;
  ballroom?: string;
  gtzan?: string;
}

interface CodecResultRow {
  codec: LossyCodec;
  bitrate: string;
  tempoSummary: TempoSummary;
  keySummary: KeySummary;
}

interface ExternalTempoResult {
  name: string;
  status: string;
  message: string;
  summary: TempoSummary | null;
}

interface ExternalKeyResult {
  name: string;
  status: string;
  message: string;
  summary: KeySummary | null;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    quick: false,
    codecs: false,
    write: false,
    failOnRegression: false,
    lowPower: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--quick') opts.quick = true;
    else if (arg === '--codecs') opts.codecs = true;
    else if (arg === '--write') opts.write = true;
    else if (arg === '--fail-on-regression') opts.failOnRegression = true;
    else if (arg === '--low-power') opts.lowPower = true;
    else if (arg === '--giantsteps-tempo') opts.giantstepsTempo = argv[++i];
    else if (arg === '--giantsteps-key') opts.giantstepsKey = argv[++i];
    else if (arg === '--ballroom') opts.ballroom = argv[++i];
    else if (arg === '--gtzan') opts.gtzan = argv[++i];
    else if (arg === '--max-dataset-tracks') {
      const parsed = Number.parseInt(argv[++i] ?? '', 10);
      if (Number.isFinite(parsed) && parsed > 0) opts.maxDatasetTracks = parsed;
    }
  }
  return opts;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatKeyName(pc: number, mode: 'major' | 'minor'): string {
  return `${PITCH_CLASS_SHARPS[((pc % 12) + 12) % 12]} ${mode}`;
}

function evaluateTempoTracks(
  tracks: TempoTrack[],
  lowPowerMode: boolean,
  codec?: string,
): TempoMetricCase[] {
  const results: TempoMetricCase[] = [];
  for (const track of tracks) {
    const t0 = performance.now();
    const est = estimateTempo(track.samples, track.sampleRate, { lowPowerMode });
    const latencyMs = performance.now() - t0;
    results.push({
      id: track.id,
      category: track.category,
      groundTruthBpm: track.groundTruthBpm,
      predictedBpm: est.bpm,
      confidence: est.confidence,
      stability: est.stability,
      expectedStability: track.expectedStability,
      latencyMs,
      codec,
    });
  }
  return results;
}

function evaluateKeyTracks(
  tracks: KeyTrack[],
  lowPowerMode: boolean,
  codec?: string,
): KeyMetricCase[] {
  const results: KeyMetricCase[] = [];
  for (const track of tracks) {
    const t0 = performance.now();
    const est = estimateKey(track.samples, track.sampleRate, { lowPowerMode });
    const latencyMs = performance.now() - t0;
    results.push({
      id: track.id,
      category: track.category,
      groundTruthPitchClass: track.groundTruthPitchClass,
      groundTruthMode: track.groundTruthMode,
      predictedPitchClass: est.pitchClass,
      predictedMode: est.mode,
      confidence: est.confidence,
      tuningCents: est.tuningCents,
      expectedTuningCents: track.tuningCents,
      expectedModulation: track.expectedModulation,
      timelineLength: est.timeline.length,
      latencyMs,
      codec,
    });
  }
  return results;
}

function printTempoTable(title: string, summary: TempoSummary): void {
  console.log(`\n${title}`);
  console.log(
    `  Scored: ${summary.count} | Acc1 (±4%): ${pct(summary.acc1)} (${summary.acc1Count}/${summary.count}) | ` +
      `Acc2 (octave-tol): ${pct(summary.acc2)} (${summary.acc2Count}/${summary.count}) | ` +
      `MAE(Acc1): ${summary.maeBpm.toFixed(2)} BPM | MedAE: ${summary.medianAbsErrBpm.toFixed(2)} BPM`,
  );
  console.log(
    `  Latency: mean ${summary.meanLatencyMs.toFixed(1)} ms | p95 ${summary.p95LatencyMs.toFixed(1)} ms | max ${summary.maxLatencyMs.toFixed(1)} ms`,
  );
  if (summary.variableExpectedCount > 0) {
    console.log(
      `  Tempo-change stability='variable': ${summary.variableDetectedCount}/${summary.variableExpectedCount}`,
    );
  }
}

function printKeyTable(title: string, summary: KeySummary): void {
  console.log(`\n${title}`);
  console.log(
    `  Scored: ${summary.count} | Exact: ${pct(summary.exactMatch)} (${summary.exactCount}/${summary.count}) | ` +
      `MIREX weighted: ${summary.mirexWeighted.toFixed(3)} | Fifth-or-better: ${pct(summary.fifthOrBetter)}`,
  );
  console.log(
    `  Errors: relative=${summary.relativeConfusionCount}, parallel=${summary.parallelConfusionCount}, other=${summary.otherErrorCount}`,
  );
  console.log(
    `  Latency: mean ${summary.meanLatencyMs.toFixed(1)} ms | p95 ${summary.p95LatencyMs.toFixed(1)} ms | max ${summary.maxLatencyMs.toFixed(1)} ms`,
  );
  if (summary.modulationExpectedCount > 0) {
    console.log(
      `  Modulation timeline>=2: ${summary.modulationDetectedCount}/${summary.modulationExpectedCount}`,
    );
  }
}

function groupTempoByCategory(cases: TempoMetricCase[]): Array<[string, TempoSummary]> {
  const categories = [...new Set(cases.map((c) => c.category))];
  return categories.map((cat) => [cat, computeTempoSummary(cases.filter((c) => c.category === cat))]);
}

function groupKeyByCategory(cases: KeyMetricCase[]): Array<[string, KeySummary]> {
  const categories = [...new Set(cases.map((c) => c.category))];
  return categories.map((cat) => [cat, computeKeySummary(cases.filter((c) => c.category === cat))]);
}

interface ShortWindowRow {
  id: string;
  groundTruthBpm: number;
  windowSec: 4 | 8;
  predictedBpm: number;
  relation: string;
  acc1: boolean;
  confidence: number;
  latencyMs: number;
}

function evaluateShortWindows(tempoCorpus: TempoTrack[]): ShortWindowRow[] {
  const edmTracks = tempoCorpus.filter((t) => t.category === 'edm_pop');
  const rows: ShortWindowRow[] = [];
  for (const track of edmTracks) {
    for (const windowSec of [4, 8] as const) {
      const len = Math.min(track.samples.length, Math.floor(windowSec * track.sampleRate));
      const slice = track.samples.subarray(0, len);
      const t0 = performance.now();
      const est = estimateTempo(slice, track.sampleRate, { lowPowerMode: false });
      const latencyMs = performance.now() - t0;
      const hit = classifyTempoHit(est.bpm, track.groundTruthBpm);
      rows.push({
        id: track.id,
        groundTruthBpm: track.groundTruthBpm,
        windowSec,
        predictedBpm: est.bpm,
        relation: hit.relation,
        acc1: hit.acc1,
        confidence: est.confidence,
        latencyMs,
      });
    }
  }
  return rows;
}

function buildMarkdownReport(params: {
  timestamp: string;
  options: CliOptions;
  ffmpegVersion: string | null;
  tempoNormalCases: TempoMetricCase[];
  keyNormalCases: KeyMetricCase[];
  shortWindowRows: ShortWindowRow[];
  tempoLowPowerSummary: TempoSummary | null;
  keyLowPowerSummary: KeySummary | null;
  codecRows: CodecResultRow[];
  externalTempo: ExternalTempoResult[];
  externalKey: ExternalKeyResult[];
}): string {
  const cpuModel = cpus()[0]?.model ?? 'unknown CPU';
  const cpuCount = cpus().length;
  const tempoAll = computeTempoSummary(params.tempoNormalCases);
  const keyAll = computeKeySummary(params.keyNormalCases);
  const tempoCats = groupTempoByCategory(params.tempoNormalCases);
  const keyCats = groupKeyByCategory(params.keyNormalCases);

  const lines: string[] = [];
  lines.push('# Pulsekey MIR Benchmarks');
  lines.push('');
  lines.push('All numbers below are **measured directly** from `npx tsx bench/run.ts` against the live DSP estimators.');
  lines.push('');
  lines.push('## Environment');
  lines.push('');
  lines.push(`- **Timestamp (UTC)**: ${params.timestamp}`);
  lines.push(`- **Node.js**: ${process.version}`);
  lines.push(`- **OS**: ${platform()} ${release()}`);
  lines.push(`- **CPU**: ${cpuModel} (${cpuCount} logical cores)`);
  lines.push(`- **Sample rate**: ${BENCH_SAMPLE_RATE} Hz mono (24s default window)`);
  lines.push(`- **FFmpeg**: ${params.ffmpegVersion ?? 'not installed'}`);
  lines.push(`- **Profile**: ${params.options.quick ? 'quick CI subset' : 'full synthetic corpus'}${params.options.codecs ? ' + lossy codecs' : ''}`);
  lines.push(`- **Low-end CPU budget target**: ${LOW_END_CPU_BUDGET_MS} ms / window`);
  lines.push('');

  lines.push('## Tempo Estimation — Normal Mode');
  lines.push('');
  lines.push('| Category | Scored | Acc1 (±4%) | Acc2 (octave-tol) | MAE (Acc1) | MedAE | Mean Latency | p95 Latency |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const [cat, summary] of tempoCats) {
    if (cat === 'tempo_change') {
      lines.push(
        `| ${cat} | ${summary.variableExpectedCount} var | n/a | n/a | n/a | n/a | ${summary.meanLatencyMs.toFixed(1)} ms | ${summary.p95LatencyMs.toFixed(1)} ms |`,
      );
    } else {
      lines.push(
        `| ${cat} | ${summary.count} | ${pct(summary.acc1)} (${summary.acc1Count}/${summary.count}) | ${pct(summary.acc2)} (${summary.acc2Count}/${summary.count}) | ${summary.maeBpm.toFixed(2)} BPM | ${summary.medianAbsErrBpm.toFixed(2)} BPM | ${summary.meanLatencyMs.toFixed(1)} ms | ${summary.p95LatencyMs.toFixed(1)} ms |`,
      );
    }
  }
  lines.push(
    `| **Total (stable)** | **${tempoAll.count}** | **${pct(tempoAll.acc1)} (${tempoAll.acc1Count}/${tempoAll.count})** | **${pct(tempoAll.acc2)} (${tempoAll.acc2Count}/${tempoAll.count})** | **${tempoAll.maeBpm.toFixed(2)} BPM** | **${tempoAll.medianAbsErrBpm.toFixed(2)} BPM** | **${tempoAll.meanLatencyMs.toFixed(1)} ms** | **${tempoAll.p95LatencyMs.toFixed(1)} ms** |`,
  );
  lines.push('');
  lines.push(`Tempo-change stability detection (\`stability === 'variable'\`): **${tempoAll.variableDetectedCount}/${tempoAll.variableExpectedCount}**`);
  lines.push('');

  lines.push('## Key Estimation — Normal Mode');
  lines.push('');
  lines.push('| Category | Scored | Exact Match | MIREX Weighted | 5th or Better | Rel / Par / Other | Mean Latency | p95 Latency |');
  lines.push('| --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: |');
  for (const [cat, summary] of keyCats) {
    if (cat === 'modulation') {
      lines.push(
        `| ${cat} | ${summary.modulationExpectedCount} mod | n/a | n/a | n/a | n/a | ${summary.meanLatencyMs.toFixed(1)} ms | ${summary.p95LatencyMs.toFixed(1)} ms |`,
      );
    } else {
      lines.push(
        `| ${cat} | ${summary.count} | ${pct(summary.exactMatch)} (${summary.exactCount}/${summary.count}) | ${summary.mirexWeighted.toFixed(3)} | ${pct(summary.fifthOrBetter)} | ${summary.relativeConfusionCount} / ${summary.parallelConfusionCount} / ${summary.otherErrorCount} | ${summary.meanLatencyMs.toFixed(1)} ms | ${summary.p95LatencyMs.toFixed(1)} ms |`,
      );
    }
  }
  lines.push(
    `| **Total (static)** | **${keyAll.count}** | **${pct(keyAll.exactMatch)} (${keyAll.exactCount}/${keyAll.count})** | **${keyAll.mirexWeighted.toFixed(3)}** | **${pct(keyAll.fifthOrBetter)}** | **${keyAll.relativeConfusionCount} / ${keyAll.parallelConfusionCount} / ${keyAll.otherErrorCount}** | **${keyAll.meanLatencyMs.toFixed(1)} ms** | **${keyAll.p95LatencyMs.toFixed(1)} ms** |`,
  );
  lines.push('');
  lines.push(`Modulation detection (\`timeline.length >= 2\`): **${keyAll.modulationDetectedCount}/${keyAll.modulationExpectedCount}**`);
  lines.push('');

  lines.push('## Latency Comparison (Normal vs Low-Power Mode)');
  lines.push('');
  lines.push('| Pipeline | Mode | Mean ms / window | p95 ms | Max ms | Within 350 ms Budget |');
  lines.push('| --- | --- | ---: | ---: | ---: | :---: |');
  lines.push(
    `| Tempo | Normal | ${tempoAll.meanLatencyMs.toFixed(1)} | ${tempoAll.p95LatencyMs.toFixed(1)} | ${tempoAll.maxLatencyMs.toFixed(1)} | ${tempoAll.meanLatencyMs <= LOW_END_CPU_BUDGET_MS ? 'PASS' : 'MISS'} |`,
  );
  if (params.tempoLowPowerSummary) {
    const lp = params.tempoLowPowerSummary;
    lines.push(
      `| Tempo | Low-power | ${lp.meanLatencyMs.toFixed(1)} | ${lp.p95LatencyMs.toFixed(1)} | ${lp.maxLatencyMs.toFixed(1)} | ${lp.meanLatencyMs <= LOW_END_CPU_BUDGET_MS ? 'PASS' : 'MISS'} |`,
    );
  }
  lines.push(
    `| Key | Normal | ${keyAll.meanLatencyMs.toFixed(1)} | ${keyAll.p95LatencyMs.toFixed(1)} | ${keyAll.maxLatencyMs.toFixed(1)} | ${keyAll.meanLatencyMs <= LOW_END_CPU_BUDGET_MS ? 'PASS' : 'MISS'} |`,
  );
  if (params.keyLowPowerSummary) {
    const lp = params.keyLowPowerSummary;
    lines.push(
      `| Key | Low-power | ${lp.meanLatencyMs.toFixed(1)} | ${lp.p95LatencyMs.toFixed(1)} | ${lp.maxLatencyMs.toFixed(1)} | ${lp.meanLatencyMs <= LOW_END_CPU_BUDGET_MS ? 'PASS' : 'MISS'} |`,
    );
  }
  lines.push('');

  if (params.tempoLowPowerSummary || params.keyLowPowerSummary) {
    lines.push('### Low-Power Accuracy');
    lines.push('');
    if (params.tempoLowPowerSummary) {
      const lp = params.tempoLowPowerSummary;
      lines.push(`- **Tempo (low-power)**: Acc1 ${pct(lp.acc1)} (${lp.acc1Count}/${lp.count}), Acc2 ${pct(lp.acc2)}, MAE ${lp.maeBpm.toFixed(2)} BPM`);
    }
    if (params.keyLowPowerSummary) {
      const lp = params.keyLowPowerSummary;
      lines.push(`- **Key (low-power)**: Exact ${pct(lp.exactMatch)} (${lp.exactCount}/${lp.count}), MIREX ${lp.mirexWeighted.toFixed(3)}`);
    }
    lines.push('');
  }

  lines.push('## Lossy Codec Robustness (FFmpeg Round-Trip)');
  lines.push('');
  if (params.codecRows.length === 0) {
    lines.push('_Not run in this invocation (pass `--codecs` to enable AAC/MP3/Opus round-trip pass)._');
  } else {
    lines.push('| Codec | Bitrate | Tempo Acc1 | Tempo Acc2 | Key Exact | Key MIREX |');
    lines.push('| --- | --- | ---: | ---: | ---: | ---: |');
    for (const row of params.codecRows) {
      lines.push(
        `| ${row.codec.toUpperCase()} | ${row.bitrate} | ${pct(row.tempoSummary.acc1)} (${row.tempoSummary.acc1Count}/${row.tempoSummary.count}) | ${pct(row.tempoSummary.acc2)} | ${pct(row.keySummary.exactMatch)} (${row.keySummary.exactCount}/${row.keySummary.count}) | ${row.keySummary.mirexWeighted.toFixed(3)} |`,
      );
    }
  }
  lines.push('');

  lines.push('## Failure Analysis (Normal Mode)');
  lines.push('');
  const tempoMisses = params.tempoNormalCases.filter((c) => {
    if (c.expectedStability === 'variable') return c.stability !== 'variable';
    return !classifyTempoHit(c.predictedBpm, c.groundTruthBpm).acc1;
  });
  const keyMisses = params.keyNormalCases.filter((c) => {
    if (c.expectedModulation) return (c.timelineLength ?? 0) < 2;
    return (
      classifyKeyRelation(
        c.predictedPitchClass,
        c.predictedMode,
        c.groundTruthPitchClass,
        c.groundTruthMode,
      ) !== 'exact'
    );
  });

  if (tempoMisses.length === 0 && keyMisses.length === 0) {
    lines.push('No missed tracks in this run.');
  } else {
    if (tempoMisses.length > 0) {
      lines.push('### Tempo Misses');
      lines.push('');
      for (const m of tempoMisses) {
        if (m.expectedStability === 'variable') {
          lines.push(`- \`${m.id}\` (${m.category}): expected \`variable\`, got \`${m.stability}\` (bpm=${m.predictedBpm.toFixed(1)}, conf=${m.confidence.toFixed(2)})`);
        } else {
          const hit = classifyTempoHit(m.predictedBpm, m.groundTruthBpm);
          lines.push(`- \`${m.id}\` (${m.category}): gt=${m.groundTruthBpm} BPM, pred=${m.predictedBpm.toFixed(1)} BPM, relation=\`${hit.relation}\`, err=${hit.relErrorPct.toFixed(1)}%, conf=${m.confidence.toFixed(2)}`);
        }
      }
      lines.push('');
    }
    if (keyMisses.length > 0) {
      lines.push('### Key Misses');
      lines.push('');
      for (const m of keyMisses) {
        if (m.expectedModulation) {
          lines.push(`- \`${m.id}\` (${m.category}): expected modulation timeline >= 2, got ${m.timelineLength ?? 0}`);
        } else {
          const rel = classifyKeyRelation(
            m.predictedPitchClass,
            m.predictedMode,
            m.groundTruthPitchClass,
            m.groundTruthMode,
          );
          const tuningNote =
            m.expectedTuningCents && m.expectedTuningCents !== 0
              ? `, tuning gt=${m.expectedTuningCents}c est=${(m.tuningCents ?? 0).toFixed(1)}c`
              : '';
          lines.push(
            `- \`${m.id}\` (${m.category}): gt=${formatKeyName(m.groundTruthPitchClass, m.groundTruthMode)}, pred=${formatKeyName(m.predictedPitchClass, m.predictedMode)}, rel=\`${rel}\`, conf=${m.confidence.toFixed(2)}${tuningNote}`,
          );
        }
      }
      lines.push('');
    }
  }

  lines.push('## Short-Window Real-World Tempo Check (EDM/Pop 4s & 8s Crops)');
  lines.push('');
  lines.push('| Track | Window | GT BPM | Pred BPM | Relation | Acc1 | Conf | Latency |');
  lines.push('| --- | ---: | ---: | ---: | :---: | :---: | ---: | ---: |');
  for (const row of params.shortWindowRows) {
    lines.push(
      `| \`${row.id}\` | ${row.windowSec}s | ${row.groundTruthBpm} | ${row.predictedBpm.toFixed(1)} | \`${row.relation}\` | ${row.acc1 ? 'PASS' : 'MISS'} | ${row.confidence.toFixed(2)} | ${row.latencyMs.toFixed(1)} ms |`,
    );
  }
  lines.push('');

  lines.push('## External Datasets');
  lines.push('');
  lines.push('| Dataset | Status | Details |');
  lines.push('| --- | --- | --- |');
  for (const ext of params.externalTempo) {
    const details = ext.summary
      ? `${ext.message} — Acc1 ${pct(ext.summary.acc1)}, Acc2 ${pct(ext.summary.acc2)}, MAE ${ext.summary.maeBpm.toFixed(2)} BPM`
      : ext.message;
    lines.push(`| ${ext.name} | ${ext.status} | ${details} |`);
  }
  for (const ext of params.externalKey) {
    const details = ext.summary
      ? `${ext.message} — Exact ${pct(ext.summary.exactMatch)}, MIREX ${ext.summary.mirexWeighted.toFixed(3)}`
      : ext.message;
    lines.push(`| ${ext.name} | ${ext.status} | ${details} |`);
  }
  lines.push('');
  for (const line of EXTERNAL_DATASET_INSTRUCTIONS) {
    lines.push(line);
  }
  lines.push('');
  lines.push('## Reproduce');
  lines.push('');
  lines.push('```bash');
  lines.push('npx tsx bench/run.ts --codecs --low-power --write');
  lines.push('npx tsx bench/run.ts --quick --fail-on-regression');
  lines.push('```');
  lines.push('');

  return lines.join('\n');
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  const ffmpeg = detectFfmpeg();
  const timestamp = new Date().toISOString();

  console.log(`Pulsekey MIR Benchmark Runner (${timestamp})`);
  console.log(`Node ${process.version} | ${platform()} ${release()} | FFmpeg: ${ffmpeg.version ?? 'not installed'}`);
  console.log(`Mode: ${options.quick ? 'quick' : 'full'}${options.codecs ? ' + codecs' : ''}${options.lowPower ? ' + low-power' : ''}`);

  const tempoCorpus = generateTempoCorpus({ quick: options.quick });
  const keyCorpus = generateKeyCorpus({ quick: options.quick });

  // Single warmup call so V8 JIT compile time does not skew the first track latency.
  estimateTempo(tempoCorpus[0].samples, tempoCorpus[0].sampleRate, { lowPowerMode: false });
  estimateKey(keyCorpus[0].samples, keyCorpus[0].sampleRate, { lowPowerMode: false });

  const tempoNormalCases = evaluateTempoTracks(tempoCorpus, false);
  const keyNormalCases = evaluateKeyTracks(keyCorpus, false);
  const shortWindowRows = evaluateShortWindows(tempoCorpus);
  const tempoAll = computeTempoSummary(tempoNormalCases);
  const keyAll = computeKeySummary(keyNormalCases);

  printTempoTable('TEMPO (Normal mode)', tempoAll);
  for (const [cat, summary] of groupTempoByCategory(tempoNormalCases)) {
    if (cat === 'tempo_change') {
      console.log(`    - ${cat}: variable=${summary.variableDetectedCount}/${summary.variableExpectedCount}`);
    } else {
      console.log(`    - ${cat}: Acc1=${pct(summary.acc1)} (${summary.acc1Count}/${summary.count}) Acc2=${pct(summary.acc2)} MAE=${summary.maeBpm.toFixed(2)} BPM lat=${summary.meanLatencyMs.toFixed(1)}ms`);
    }
  }

  console.log('\nSHORT-WINDOW REAL-WORLD CHECK (EDM/Pop 4s & 8s crops)');
  for (const row of shortWindowRows) {
    console.log(
      `  ${row.id} (${row.windowSec}s): gt=${row.groundTruthBpm} pred=${row.predictedBpm.toFixed(1)} ` +
        `[${row.relation}] ${row.acc1 ? 'PASS' : 'MISS'} conf=${row.confidence.toFixed(2)} lat=${row.latencyMs.toFixed(1)}ms`,
    );
  }

  printKeyTable('KEY (Normal mode)', keyAll);
  for (const [cat, summary] of groupKeyByCategory(keyNormalCases)) {
    if (cat === 'modulation') {
      console.log(`    - ${cat}: detected=${summary.modulationDetectedCount}/${summary.modulationExpectedCount}`);
    } else {
      console.log(`    - ${cat}: Exact=${pct(summary.exactMatch)} (${summary.exactCount}/${summary.count}) MIREX=${summary.mirexWeighted.toFixed(3)} lat=${summary.meanLatencyMs.toFixed(1)}ms`);
    }
  }

  let tempoLowPowerSummary: TempoSummary | null = null;
  let keyLowPowerSummary: KeySummary | null = null;
  if (options.lowPower || options.write) {
    const tempoLpCases = evaluateTempoTracks(tempoCorpus, true);
    const keyLpCases = evaluateKeyTracks(keyCorpus, true);
    tempoLowPowerSummary = computeTempoSummary(tempoLpCases);
    keyLowPowerSummary = computeKeySummary(keyLpCases);
    printTempoTable('TEMPO (Low-Power mode)', tempoLowPowerSummary);
    printKeyTable('KEY (Low-Power mode)', keyLowPowerSummary);
  }

  const codecRows: CodecResultRow[] = [];
  if (options.codecs) {
    if (!ffmpeg.available) {
      console.log('\nFFmpeg not available — skipping lossy codec round-trip pass.');
    } else {
      const repTempo = tempoCorpus.filter((t) =>
        options.quick
          ? ['drum-120', 'drum-128'].includes(t.id)
          : ['drum-93.7', 'drum-120', 'drum-128', 'drum-174'].includes(t.id),
      );
      const repKey = keyCorpus.filter((t) =>
        options.quick
          ? ['key-C-major', 'backed-C-major-120bpm'].includes(t.id)
          : ['key-C-major', 'key-A-minor', 'backed-C-major-120bpm', 'backed-Fs-minor-124bpm'].includes(t.id),
      );

      const codecs: Array<{ codec: LossyCodec; bitrate: string }> = [
        { codec: 'aac', bitrate: '128k' },
        { codec: 'mp3', bitrate: '128k' },
        { codec: 'opus', bitrate: '96k' },
      ];

      console.log('\nLOSSY CODEC ROUND-TRIP (FFmpeg)');
      for (const { codec, bitrate } of codecs) {
        const encoderName = getCodecEncoderName(codec);
        if (ffmpeg.encoders.size > 0 && !ffmpeg.encoders.has(encoderName)) {
          console.log(`  ${codec.toUpperCase()} ${bitrate}: skipped (encoder '${encoderName}' unavailable in ${ffmpeg.binary})`);
          continue;
        }
        const transcodedTempo = repTempo.map((t) => ({
          ...t,
          samples: encodeDecodeWithFfmpeg(t.samples, t.sampleRate, codec),
        }));
        const transcodedKey = repKey.map((t) => ({
          ...t,
          samples: encodeDecodeWithFfmpeg(t.samples, t.sampleRate, codec),
        }));
        const tSummary = computeTempoSummary(evaluateTempoTracks(transcodedTempo, false, codec));
        const kSummary = computeKeySummary(evaluateKeyTracks(transcodedKey, false, codec));
        codecRows.push({ codec, bitrate, tempoSummary: tSummary, keySummary: kSummary });
        console.log(
          `  ${codec.toUpperCase()} ${bitrate}: Tempo Acc1=${pct(tSummary.acc1)} (${tSummary.acc1Count}/${tSummary.count}) Acc2=${pct(tSummary.acc2)} | ` +
            `Key Exact=${pct(kSummary.exactMatch)} (${kSummary.exactCount}/${kSummary.count}) MIREX=${kSummary.mirexWeighted.toFixed(3)}`,
        );
      }
    }
  }

  // External datasets (gracefully report "not provided" if omitted)
  const extTempoLoaders = [
    loadGiantStepsTempo(options.giantstepsTempo, options.maxDatasetTracks),
    loadBallroom(options.ballroom, options.maxDatasetTracks),
    loadGtzan(options.gtzan, options.maxDatasetTracks),
  ];
  const extKeyLoader = loadGiantStepsKey(options.giantstepsKey, options.maxDatasetTracks);

  const externalTempo: ExternalTempoResult[] = [];
  console.log('\nEXTERNAL DATASETS');
  for (const ds of extTempoLoaders) {
    if (ds.status === 'loaded' && ds.items.length > 0) {
      const cases: TempoMetricCase[] = ds.items.map((item) => {
        const t0 = performance.now();
        const est = estimateTempo(item.samples, BENCH_SAMPLE_RATE, { lowPowerMode: false });
        return {
          id: item.id,
          category: ds.name,
          groundTruthBpm: item.groundTruthBpm,
          predictedBpm: est.bpm,
          confidence: est.confidence,
          stability: est.stability,
          latencyMs: performance.now() - t0,
        };
      });
      const summary = computeTempoSummary(cases);
      externalTempo.push({ name: ds.name, status: ds.status, message: ds.message, summary });
      console.log(`  ${ds.name}: Acc1=${pct(summary.acc1)} Acc2=${pct(summary.acc2)} (${ds.items.length} tracks)`);
    } else {
      externalTempo.push({ name: ds.name, status: ds.status, message: ds.message, summary: null });
      console.log(`  ${ds.name}: ${ds.status} (${ds.message})`);
    }
  }

  const externalKey: ExternalKeyResult[] = [];
  if (extKeyLoader.status === 'loaded' && extKeyLoader.items.length > 0) {
    const cases: KeyMetricCase[] = extKeyLoader.items.map((item) => {
      const t0 = performance.now();
      const est = estimateKey(item.samples, BENCH_SAMPLE_RATE, { lowPowerMode: false });
      return {
        id: item.id,
        category: extKeyLoader.name,
        groundTruthPitchClass: item.groundTruthPitchClass,
        groundTruthMode: item.groundTruthMode,
        predictedPitchClass: est.pitchClass,
        predictedMode: est.mode,
        confidence: est.confidence,
        tuningCents: est.tuningCents,
        latencyMs: performance.now() - t0,
      };
    });
    const summary = computeKeySummary(cases);
    externalKey.push({ name: extKeyLoader.name, status: extKeyLoader.status, message: extKeyLoader.message, summary });
    console.log(`  ${extKeyLoader.name}: Exact=${pct(summary.exactMatch)} MIREX=${summary.mirexWeighted.toFixed(3)} (${extKeyLoader.items.length} tracks)`);
  } else {
    externalKey.push({
      name: extKeyLoader.name,
      status: extKeyLoader.status,
      message: extKeyLoader.message,
      summary: null,
    });
    console.log(`  ${extKeyLoader.name}: ${extKeyLoader.status} (${extKeyLoader.message})`);
  }

  // Print missed cases directly to stdout for quick tuning feedback
  const missedTempo = tempoNormalCases.filter((c) => {
    if (c.expectedStability === 'variable') return c.stability !== 'variable';
    return !classifyTempoHit(c.predictedBpm, c.groundTruthBpm).acc1;
  });
  const missedKey = keyNormalCases.filter((c) => {
    if (c.expectedModulation) return (c.timelineLength ?? 0) < 2;
    return (
      classifyKeyRelation(
        c.predictedPitchClass,
        c.predictedMode,
        c.groundTruthPitchClass,
        c.groundTruthMode,
      ) !== 'exact'
    );
  });

  if (missedTempo.length > 0 || missedKey.length > 0) {
    console.log('\nMISSED CASES (Normal mode)');
    for (const m of missedTempo) {
      if (m.expectedStability === 'variable') {
        console.log(`  [tempo] ${m.id}: expected variable, got ${m.stability}`);
      } else {
        const hit = classifyTempoHit(m.predictedBpm, m.groundTruthBpm);
        console.log(`  [tempo] ${m.id}: gt=${m.groundTruthBpm} pred=${m.predictedBpm.toFixed(1)} (${hit.relation}, ${hit.relErrorPct.toFixed(1)}%)`);
      }
    }
    for (const m of missedKey) {
      if (m.expectedModulation) {
        console.log(`  [key] ${m.id}: expected modulation timeline>=2, got ${m.timelineLength ?? 0}`);
      } else {
        const rel = classifyKeyRelation(
          m.predictedPitchClass,
          m.predictedMode,
          m.groundTruthPitchClass,
          m.groundTruthMode,
        );
        console.log(
          `  [key] ${m.id}: gt=${formatKeyName(m.groundTruthPitchClass, m.groundTruthMode)} pred=${formatKeyName(m.predictedPitchClass, m.predictedMode)} (${rel})`,
        );
      }
    }
  }

  if (options.write) {
    const md = buildMarkdownReport({
      timestamp,
      options,
      ffmpegVersion: ffmpeg.version,
      tempoNormalCases,
      keyNormalCases,
      shortWindowRows,
      tempoLowPowerSummary,
      keyLowPowerSummary,
      codecRows,
      externalTempo,
      externalKey,
    });
    const outPath = join(process.cwd(), 'BENCHMARKS.md');
    writeFileSync(outPath, md, 'utf8');
    console.log(`\nWrote measured report to ${outPath}`);
  }

  if (options.failOnRegression) {
    const failures: string[] = [];
    const drumsSummary = computeTempoSummary(tempoNormalCases.filter((c) => c.category === 'drums'));
    if (drumsSummary.acc1 < 0.85) {
      failures.push(`Tempo drums Acc1 ${pct(drumsSummary.acc1)} < 85.0%`);
    }
    if (tempoAll.acc2 < 0.9) {
      failures.push(`Tempo overall Acc2 ${pct(tempoAll.acc2)} < 90.0%`);
    }
    if (keyAll.exactMatch < 0.8) {
      failures.push(`Key exact match ${pct(keyAll.exactMatch)} < 80.0%`);
    }
    if (keyAll.mirexWeighted < 0.88) {
      failures.push(`Key MIREX weighted ${keyAll.mirexWeighted.toFixed(3)} < 0.880`);
    }
    if (tempoAll.meanLatencyMs > LOW_END_CPU_BUDGET_MS) {
      failures.push(`Tempo mean latency ${tempoAll.meanLatencyMs.toFixed(1)}ms > ${LOW_END_CPU_BUDGET_MS}ms`);
    }
    if (keyAll.meanLatencyMs > LOW_END_CPU_BUDGET_MS) {
      failures.push(`Key mean latency ${keyAll.meanLatencyMs.toFixed(1)}ms > ${LOW_END_CPU_BUDGET_MS}ms`);
    }
    if (failures.length > 0) {
      console.error('\nREGRESSION CHECK FAILED:');
      for (const f of failures) {
        console.error(`  - ${f}`);
      }
      process.exitCode = 1;
    } else {
      console.log('\nREGRESSION CHECK PASSED.');
    }
  }
}

main();
