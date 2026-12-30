import { useEffect, useRef } from 'preact/hooks';

interface VuMeterProps {
  dbFs: number;
  clipping: boolean;
  active: boolean;
}

const MIN_DB = -36;
const MAX_DB = 0;
const SCALE_MARKS = [-36, -24, -12, -6, 0] as const;
const PEAK_HOLD_MS = 1100;

function dbToNorm(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(1, (db - MIN_DB) / (MAX_DB - MIN_DB)));
}

/**
 * Calibrated hairline horizontal VU meter (-36 to 0 dBFS).
 * Uses ONLY GPU-composited `transform: scaleX(...)` and `translateX(...)`
 * with zero DOM layout reads so low-end devices stay smooth at 60fps.
 */
export function VuMeter({ dbFs, clipping, active }: VuMeterProps) {
  const peakNormRef = useRef(0);
  const peakTimestampRef = useRef(0);

  const levelNorm = active ? dbToNorm(dbFs) : 0;
  const isHot = active && dbFs >= -6;

  useEffect(() => {
    const now = performance.now();
    if (!active) {
      peakNormRef.current = 0;
      peakTimestampRef.current = now;
    } else if (levelNorm >= peakNormRef.current) {
      peakNormRef.current = levelNorm;
      peakTimestampRef.current = now;
    } else if (now - peakTimestampRef.current > PEAK_HOLD_MS) {
      peakNormRef.current = Math.max(levelNorm, peakNormRef.current - 0.08);
    }
  }, [levelNorm, active]);

  // Keep peak synchronously up-to-date on rising edges without extra re-render.
  const displayedPeak = active ? Math.max(levelNorm, peakNormRef.current) : 0;
  const peakTranslatePct = displayedPeak > 0.01 ? (displayedPeak - 1) * 100 : -102;

  const roundedDb =
    active && Number.isFinite(dbFs)
      ? `${Math.round(Math.max(MIN_DB, Math.min(MAX_DB, dbFs)))} dB`
      : 'Silent';

  return (
    <div
      class="vu"
      role="meter"
      aria-label="Input signal level"
      aria-valuemin={MIN_DB}
      aria-valuemax={MAX_DB}
      aria-valuenow={
        active && Number.isFinite(dbFs)
          ? Math.round(Math.max(MIN_DB, Math.min(MAX_DB, dbFs)))
          : MIN_DB
      }
      aria-valuetext={roundedDb}
    >
      <div class="vu-bar-row">
        <div class="vu-track">
          <div
            class="vu-fill"
            data-hot={isHot ? 'true' : undefined}
            data-clip={active && clipping ? 'true' : undefined}
            style={{ transform: `scaleX(${levelNorm.toFixed(4)})` }}
          />
          <div
            class="vu-peak"
            style={{ transform: `translateX(${peakTranslatePct.toFixed(2)}%)` }}
          />
        </div>
        <span
          class="vu-clip-dot"
          data-clip={active && clipping ? 'true' : undefined}
          title={active && clipping ? 'Signal clipping' : 'Clip indicator'}
        />
      </div>
      <div class="vu-scale" aria-hidden="true">
        {SCALE_MARKS.map((mark) => {
          const pct = dbToNorm(mark) * 100;
          return (
            <span key={mark} class="vu-tick" style={{ left: `${pct}%` }}>
              <span class="vu-tick-mark" />
              <span>{mark === 0 ? '0 dB' : `${mark}`}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
