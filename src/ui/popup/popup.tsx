import { render } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  CaptureStatus,
  ExtensionState,
  KeyEstimate,
  PulsekeySettings,
  ThemePref,
} from '../../shared/types';
import { createInitialState } from '../../shared/types';
import {
  formatCopyString,
  formatKey,
  formatKeyCode,
  getMixCompatibility,
} from '../../shared/key-notation';
import type { SwToUiMessage, UiToSwMessage } from '../../shared/messages';
import { DEFAULT_SETTINGS } from '../../shared/storage';
import {
  BrandMark,
  CheckIcon,
  CopyIcon,
  HistoryIcon,
  PlayIcon,
  RefreshIcon,
  SettingsIcon,
  StopIcon,
  TapIcon,
} from './components/Icons';
import { VuMeter } from './components/VuMeter';
import { SettingsDrawer } from './components/SettingsDrawer';
import { HistoryDrawer } from './components/HistoryDrawer';

type DrawerKind = 'none' | 'settings' | 'history';
type BpmMultiplier = 0.5 | 1 | 2;

const MAX_TAP_SAMPLES = 8;
const TAP_RESET_MS = 2600;

function resolveTheme(pref: ThemePref): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref;
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function isCapturingStatus(status: CaptureStatus): boolean {
  return (
    status === 'starting' ||
    status === 'waiting_audio' ||
    status === 'analyzing' ||
    status === 'confident' ||
    status === 'paused'
  );
}

function ledState(status: CaptureStatus): 'idle' | 'live' | 'confident' | 'error' {
  if (status === 'error') return 'error';
  if (status === 'confident' || status === 'paused') return 'confident';
  if (status === 'starting' || status === 'waiting_audio' || status === 'analyzing') return 'live';
  return 'idle';
}

function formatStatusLine(state: ExtensionState): string {
  if (state.status === 'error') {
    return state.error || state.message || 'Unable to capture this tab';
  }
  if (state.status === 'idle') {
    return 'Ready to measure active tab';
  }
  if (state.status === 'starting') {
    return 'Starting audio capture';
  }
  if (state.status === 'waiting_audio') {
    return 'Waiting for audio';
  }
  if (state.status === 'analyzing') {
    const cur = Math.floor(state.analyzedSeconds);
    const target = Math.max(1, Math.round(state.targetSeconds));
    if (state.isLowPowerThrottled || state.settings.lowPowerMode) {
      return `Low-power mode · Analyzing ${cur}s / ${target}s`;
    }
    return `Analyzing ${cur}s / ${target}s`;
  }
  if (state.status === 'confident' || state.status === 'paused') {
    if (state.isLowPowerThrottled || state.settings.lowPowerMode) {
      return 'Paused — confident (low-power mode)';
    }
    return 'Paused — confident';
  }
  return state.message || 'Ready';
}

function displayKeyCode(
  key: KeyEstimate | null,
  notation: PulsekeySettings['notation'],
  accidentals: PulsekeySettings['accidentals'],
): string {
  if (!key) return '—';
  return formatKeyCode(key.pitchClass, key.mode, notation, accidentals);
}

function formatTuning(cents: number): string | null {
  const rounded = Math.round(cents);
  if (Math.abs(rounded) <= 3) return null;
  return `${rounded > 0 ? '+' : ''}${rounded}¢`;
}

function sendRuntimeMessage(message: UiToSwMessage): Promise<unknown> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response);
    });
  });
}

function App() {
  const [state, setState] = useState<ExtensionState>(() => createInitialState(DEFAULT_SETTINGS));
  const [activeTabTitle, setActiveTabTitle] = useState<string>('');
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<DrawerKind>('none');
  const [multiplier, setMultiplier] = useState<BpmMultiplier>(1);
  const [copied, setCopied] = useState(false);

  // Tap tempo state (local popup override)
  const tapTimesRef = useRef<number[]>([]);
  const [tapBpm, setTapBpm] = useState<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const userStoppedRef = useRef(false);
  const autoStartedRef = useRef(false);

  // Beat-phase jewel lamp ref (updated directly in rAF — zero React re-renders)
  const lampCoreRef = useRef<HTMLSpanElement>(null);
  const historyBtnRef = useRef<HTMLButtonElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const prevDrawerRef = useRef<DrawerKind>('none');

  // Restore focus to trigger button when a drawer closes
  useEffect(() => {
    const prev = prevDrawerRef.current;
    prevDrawerRef.current = drawer;
    if (drawer === 'none' && prev === 'settings') {
      settingsBtnRef.current?.focus();
    } else if (drawer === 'none' && prev === 'history') {
      historyBtnRef.current?.focus();
    }
  }, [drawer]);

  const isCapturing = isCapturingStatus(state.status);
  const effectiveTheme = resolveTheme(state.settings.theme);

  // Sync theme attribute onto document root synchronously before paint
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', effectiveTheme);
  }, [effectiveTheme]);

  // Listen to OS color-scheme changes when theme === 'system'
  useEffect(() => {
    if (state.settings.theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const handleChange = () => {
      document.documentElement.setAttribute('data-theme', mq.matches ? 'light' : 'dark');
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, [state.settings.theme]);

  // Query active tab metadata and current extension state on mount;
  // automatically start detection once if currently idle and not user-stopped.
  useEffect(() => {
    let mounted = true;

    const tabPromise = new Promise<number | null>((resolve) => {
      if (typeof chrome !== 'undefined' && chrome.tabs?.query) {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (!mounted) {
            resolve(null);
            return;
          }
          const tab = tabs?.[0];
          if (tab) {
            setActiveTabTitle(tab.title || tab.url || 'Active tab');
            const id = typeof tab.id === 'number' ? tab.id : null;
            if (id !== null) setActiveTabId(id);
            resolve(id);
            return;
          }
          resolve(null);
        });
      } else {
        resolve(null);
      }
    });

    const statePromise = sendRuntimeMessage({ type: 'GET_STATE' });

    void Promise.all([tabPromise, statePromise]).then(([resolvedTabId, resp]) => {
      if (!mounted) return;
      let maybeState: ExtensionState | null = null;
      if (resp && typeof resp === 'object') {
        maybeState =
          'state' in resp && resp.state && typeof resp.state === 'object'
            ? (resp.state as ExtensionState)
            : 'status' in resp
              ? (resp as ExtensionState)
              : null;
      }
      if (maybeState) {
        setState(maybeState);
      }
      if (
        maybeState !== null &&
        maybeState.status === 'idle' &&
        !autoStartedRef.current &&
        !userStoppedRef.current
      ) {
        autoStartedRef.current = true;
        void sendRuntimeMessage({
          type: 'START_CAPTURE',
          tabId: resolvedTabId ?? undefined,
        });
      }
    });

    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      const listener = (msg: unknown) => {
        if (!msg || typeof msg !== 'object') return;
        const message = msg as Partial<SwToUiMessage>;
        if (message.type === 'STATE_UPDATE' && message.state) {
          setState(message.state);
        }
      };
      chrome.runtime.onMessage.addListener(listener);
      return () => {
        mounted = false;
        chrome.runtime.onMessage.removeListener(listener);
      };
    }

    return () => {
      mounted = false;
    };
  }, []);

  // Cleanup copy confirmation timeout
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Reset manual multiplier when a fresh idle capture starts
  useEffect(() => {
    if (state.status === 'idle') {
      setMultiplier(1);
    }
  }, [state.status]);

  // Lightweight beat-phase jewel indicator driven by rAF ONLY when active & tempo valid
  useEffect(() => {
    const lamp = lampCoreRef.current;
    if (!lamp) return;

    const tempo = state.tempo;
    const shouldPulse =
      (state.status === 'analyzing' || state.status === 'confident' || state.status === 'paused') &&
      tempo !== null &&
      tempo.bpm > 0 &&
      tempo.beatPeriodSec > 0.15 &&
      !document.hidden;

    if (!shouldPulse || !tempo) {
      lamp.style.opacity = '0';
      return;
    }

    const periodMs =
      (tempo.beatPeriodSec / (multiplier === 0.5 ? 0.5 : multiplier === 2 ? 2 : 1)) * 1000;
    const anchorMs = tempo.nextBeatTimeMs ?? performance.timeOrigin + performance.now();
    let rafId = 0;

    const tick = () => {
      if (document.hidden) {
        lamp.style.opacity = '0';
        return;
      }
      const now = Date.now();
      const elapsed = (((now - anchorMs) % periodMs) + periodMs) % periodMs;
      const phase = elapsed / periodMs;
      // Crisp analogue bulb decay: instant attack on downbeat, smooth exponential falloff.
      const intensity = phase < 0.08 ? phase / 0.08 : Math.exp(-(phase - 0.08) * 6.5);
      lamp.style.opacity = intensity.toFixed(3);
      rafId = window.requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        window.cancelAnimationFrame(rafId);
        lamp.style.opacity = '0';
      } else {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', handleVisibility);
      lamp.style.opacity = '0';
    };
  }, [
    state.status,
    state.tempo?.bpm,
    state.tempo?.beatPeriodSec,
    state.tempo?.nextBeatTimeMs,
    multiplier,
  ]);

  const handleToggleCapture = useCallback(() => {
    if (isCapturing) {
      userStoppedRef.current = true;
      void sendRuntimeMessage({ type: 'STOP_CAPTURE' });
    } else {
      userStoppedRef.current = false;
      void sendRuntimeMessage({
        type: 'START_CAPTURE',
        tabId: activeTabId ?? undefined,
      });
    }
  }, [isCapturing, activeTabId]);

  const handleReanalyze = useCallback(() => {
    setTapBpm(null);
    tapTimesRef.current = [];
    void sendRuntimeMessage({ type: 'REANALYZE' });
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<PulsekeySettings>) => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
    void sendRuntimeMessage({
      type: 'UPDATE_SETTINGS',
      settings: patch,
    });
  }, []);

  const handleDeleteHistoryEntry = useCallback((id: string) => {
    setState((prev) => ({
      ...prev,
      history: prev.history.filter((entry) => entry.id !== id),
    }));
    void sendRuntimeMessage({ type: 'DELETE_HISTORY_ENTRY', id }).then((resp) => {
      if (!resp || typeof resp !== 'object') return;
      const maybeState =
        'state' in resp && resp.state && typeof resp.state === 'object'
          ? (resp.state as ExtensionState)
          : null;
      if (maybeState) {
        setState(maybeState);
      }
    });
  }, []);

  const handleClearHistory = useCallback(() => {
    setState((prev) => ({ ...prev, history: [] }));
    void sendRuntimeMessage({ type: 'CLEAR_HISTORY' });
  }, []);

  const handleTap = useCallback(() => {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length > 0 && now - taps[taps.length - 1] > TAP_RESET_MS) {
      tapTimesRef.current = [now];
      setTapBpm(null);
      return;
    }

    const next = [...taps, now].slice(-MAX_TAP_SAMPLES);
    tapTimesRef.current = next;

    if (next.length >= 2) {
      const intervals: number[] = [];
      for (let i = 1; i < next.length; i += 1) {
        const dt = next[i] - next[i - 1];
        if (dt > 180 && dt < 2000) intervals.push(dt);
      }
      if (intervals.length > 0) {
        const bpm = 60000 / median(intervals);
        setTapBpm(Math.max(40, Math.min(240, bpm)));
      }
    }
  }, []);

  const handleClearTap = useCallback(() => {
    tapTimesRef.current = [];
    setTapBpm(null);
  }, []);

  const displayedBpm = useMemo(() => {
    const base = tapBpm ?? state.tempo?.bpm ?? null;
    if (base === null || !Number.isFinite(base) || base <= 0) return null;
    return base * multiplier;
  }, [tapBpm, state.tempo?.bpm, multiplier]);

  const bpmText =
    displayedBpm !== null
      ? displayedBpm.toFixed(state.settings.bpmDecimals)
      : state.settings.bpmDecimals === 1
        ? '--.-'
        : '--';

  const keyLabel = state.key
    ? formatKey(state.key.pitchClass, state.key.mode, state.settings.accidentals)
    : '—';
  const codeStamp = displayKeyCode(state.key, state.settings.notation, state.settings.accidentals);
  const tuningText = state.key ? formatTuning(state.key.tuningCents) : null;
  const keyConfidencePct = state.key
    ? Math.round(Math.max(0, Math.min(1, state.key.confidence)) * 100)
    : 0;

  const currentCamelot = state.key?.camelot ?? null;
  const greenMatchCount = useMemo(() => {
    if (!currentCamelot || displayedBpm === null || displayedBpm <= 0) return 0;
    let count = 0;
    for (const entry of state.history) {
      if (
        getMixCompatibility(entry.camelot, entry.bpm, currentCamelot, displayedBpm).level ===
        'green'
      ) {
        count += 1;
      }
    }
    return count;
  }, [state.history, currentCamelot, displayedBpm]);

  const canCopy = displayedBpm !== null || state.key !== null;

  const handleCopy = useCallback(async () => {
    if (!canCopy) return;
    const text = formatCopyString(displayedBpm, state.key, state.settings);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
  }, [canCopy, displayedBpm, state.key, state.settings]);

  // Global keyboard shortcuts: Escape closes drawer, 't' taps tempo outside inputs
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drawer !== 'none') {
        e.preventDefault();
        setDrawer('none');
        return;
      }
      if (
        (e.key === 't' || e.key === 'T') &&
        drawer === 'none' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
          e.preventDefault();
          handleTap();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer, handleTap]);

  const tabDisplayTitle = state.tabTitle || activeTabTitle || 'No active tab';
  const statusLine = formatStatusLine(state);
  const showMeterActive = isCapturing && state.status !== 'starting';
  const timeline = state.key?.timeline ?? [];

  return (
    <main class="shell">
      {/* 1. Header */}
      <header class="header">
        <div class="brand">
          <BrandMark className="brand-mark" />
          <span class="brand-name">Pulsekey</span>
          <span class="status-led" data-state={ledState(state.status)} aria-hidden="true" />
        </div>
        <div class="header-actions">
          <div class="history-trigger">
            {greenMatchCount > 0 && (
              <span
                class="history-match-count"
                title={`${greenMatchCount} harmonic match${greenMatchCount === 1 ? '' : 'es'} in history`}
                aria-label={`${greenMatchCount} compatible matches in history`}
              >
                {greenMatchCount}
              </span>
            )}
            <button
              ref={historyBtnRef}
              type="button"
              class="icon-btn"
              aria-label={
                greenMatchCount > 0 ? `History (${greenMatchCount} compatible)` : 'History'
              }
              aria-expanded={drawer === 'history'}
              onClick={() => setDrawer(drawer === 'history' ? 'none' : 'history')}
            >
              <HistoryIcon />
            </button>
          </div>
          <button
            ref={settingsBtnRef}
            type="button"
            class="icon-btn"
            aria-label="Settings"
            aria-expanded={drawer === 'settings'}
            onClick={() => setDrawer(drawer === 'settings' ? 'none' : 'settings')}
          >
            <SettingsIcon />
          </button>
          <button
            type="button"
            class="icon-btn"
            aria-label="Re-analyze audio"
            disabled={!isCapturing}
            onClick={handleReanalyze}
          >
            <RefreshIcon />
          </button>
        </div>
      </header>

      {/* 2. Active Tab + Start/Stop */}
      <div class="source-row">
        <span class="source-tab" title={tabDisplayTitle}>
          {tabDisplayTitle}
        </span>
        <button
          type="button"
          class={`btn ${isCapturing ? '' : 'btn-primary'}`}
          onClick={handleToggleCapture}
        >
          {isCapturing ? <StopIcon /> : <PlayIcon />}
          <span>{isCapturing ? 'Stop' : 'Capture'}</span>
        </button>
      </div>

      {/* 3. Main Readout Faceplate */}
      <section class="faceplate" aria-label="Live tempo and key readout">
        <div class="readout-top">
          <div class="bpm-block">
            <div class="bpm-value-row">
              <span
                class="bpm-numeral"
                data-empty={displayedBpm === null ? 'true' : undefined}
                aria-label={displayedBpm !== null ? `${bpmText} BPM` : 'No BPM detected yet'}
              >
                {bpmText}
              </span>
            </div>
            <div class="bpm-meta">
              <span class="unit-label">BPM</span>
              <span class="beat-lamp" aria-hidden="true">
                <span ref={lampCoreRef} class="beat-lamp-core" />
              </span>
              {tapBpm !== null ? (
                <span class="tap-indicator">
                  <span>Tap</span>
                  <button type="button" class="tap-reset" onClick={handleClearTap}>
                    auto
                  </button>
                </span>
              ) : (
                state.tempo?.stability === 'variable' && <span class="stability-tag">variable</span>
              )}
            </div>
          </div>

          <div class="mult-group" role="group" aria-label="Tempo multiplier">
            <button
              type="button"
              class="mult-btn"
              aria-label="Half time"
              aria-pressed={multiplier === 0.5}
              disabled={displayedBpm === null}
              onClick={() => setMultiplier(multiplier === 0.5 ? 1 : 0.5)}
            >
              ½×
            </button>
            <button
              type="button"
              class="mult-btn"
              aria-label="Double time"
              aria-pressed={multiplier === 2}
              disabled={displayedBpm === null}
              onClick={() => setMultiplier(multiplier === 2 ? 1 : 2)}
            >
              2×
            </button>
          </div>
        </div>

        <div class="key-section">
          <div class="key-row">
            <div class="key-main">
              <span class="key-label" data-empty={state.key === null ? 'true' : undefined}>
                {keyLabel}
              </span>
              {tuningText && <span class="tuning-readout">{tuningText}</span>}
            </div>
            <span
              class="code-stamp"
              data-empty={state.key === null ? 'true' : undefined}
              aria-label={state.key ? `Key code ${codeStamp}` : 'No key code detected yet'}
            >
              {codeStamp}
            </span>
          </div>

          <div class="conf-row" aria-label={`Key confidence ${keyConfidencePct}%`}>
            <div class="conf-track">
              <div
                class="conf-fill"
                style={{ transform: `scaleX(${(keyConfidencePct / 100).toFixed(3)})` }}
              />
            </div>
            <span class="conf-value">{state.key ? `${keyConfidencePct}%` : '—'}</span>
          </div>

          {timeline.length > 1 && (
            <div class="modulation-strip" aria-label="Key changes detected">
              {timeline.slice(-4).map((ev, idx) => (
                <span key={`${ev.timeSec}-${idx}`}>
                  {idx > 0 && <span class="modulation-sep"> → </span>}
                  <span>
                    {state.settings.notation === 'standard'
                      ? formatKey(ev.pitchClass, ev.mode, state.settings.accidentals)
                      : formatKeyCode(
                          ev.pitchClass,
                          ev.mode,
                          state.settings.notation,
                          state.settings.accidentals,
                        )}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 4. Signal Meter & Status */}
      <section class="meter-section">
        <VuMeter dbFs={state.level.dbFs} clipping={state.level.clipping} active={showMeterActive} />
        <div
          class="status-row"
          data-error={state.status === 'error' ? 'true' : undefined}
          role="status"
          aria-live="polite"
        >
          <span class="status-text">{statusLine}</span>
          {state.status === 'error' && (
            <button
              type="button"
              class="btn btn-sm"
              onClick={() => {
                userStoppedRef.current = false;
                void sendRuntimeMessage({
                  type: 'START_CAPTURE',
                  tabId: activeTabId ?? undefined,
                });
              }}
            >
              Retry
            </button>
          )}
        </div>
      </section>

      {/* 5. Bottom Action Bar */}
      <div class="action-bar">
        <button type="button" class="btn" aria-label="Tap tempo (shortcut T)" onClick={handleTap}>
          <TapIcon />
          <span>Tap tempo</span>
        </button>
        <button type="button" class="btn" disabled={!canCopy} onClick={() => void handleCopy()}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>

      {/* 8. Footer */}
      <footer class="footer">
        <span>100% local · No audio leaves this device</span>
      </footer>

      {/* 6 & 7. Drawers */}
      {drawer === 'settings' && (
        <SettingsDrawer
          settings={state.settings}
          onChange={handleUpdateSettings}
          onClose={() => setDrawer('none')}
        />
      )}
      {drawer === 'history' && (
        <HistoryDrawer
          entries={state.history}
          notation={state.settings.notation}
          bpmDecimals={state.settings.bpmDecimals}
          currentBpm={displayedBpm}
          currentCamelot={currentCamelot}
          onDeleteEntry={handleDeleteHistoryEntry}
          onClear={handleClearHistory}
          onClose={() => setDrawer('none')}
        />
      )}
    </main>
  );
}

const rootEl = document.getElementById('app');
if (rootEl) {
  render(<App />, rootEl);
}
