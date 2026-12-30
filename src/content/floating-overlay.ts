/**
 * Pulsekey floating now-playing overlay content script.
 * Standalone, zero-framework, Shadow DOM overlay for supported music platforms.
 */

import { formatKey, formatKeyCode } from '../shared/key-notation';
import type { OverlayRequestStateMessage, OverlayStateUpdateMessage } from '../shared/messages';
import type { PulsekeySettings } from '../shared/types';
import { DEFAULT_SETTINGS } from '../shared/types';

type OverlayState = Omit<OverlayStateUpdateMessage, 'type'>;

const HOST_ID = 'pulsekey-floating-overlay-host';
const META_CHECK_INTERVAL_MS = 2500;
const REQUEST_THROTTLE_MS = 1200;
const VIEWPORT_MARGIN_PX = 8;

const PLATFORM_SUFFIX_RE =
  /\s+(?:[-|—–•·]\s+)?(?:YouTube\s+Music|YouTube|Spotify|SoundCloud|Apple\s+Music|Bandcamp|Deezer|TIDAL|Twitch)\s*$/i;
const BARE_PLATFORM_RE =
  /^(?:YouTube\s+Music|YouTube|Spotify|SoundCloud|Apple\s+Music|Bandcamp|Deezer|TIDAL|Twitch)$/i;
const LEADING_COUNT_RE = /^\(\d+\+?\)\s+/;

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483647;
  pointer-events: none;
  font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif;
  line-height: 1.25;
  -webkit-font-smoothing: antialiased;
}

.pk-pill {
  --pk-bg: #161513;
  --pk-surface: #1d1b18;
  --pk-stamp: #171512;
  --pk-ink: #efe9df;
  --pk-muted: #9a9286;
  --pk-accent: #e2a452;
  --pk-ready: #9db08c;
  --pk-error: #df6b57;
  --pk-border: rgba(241, 234, 225, 0.12);
  --pk-border-strong: rgba(241, 234, 225, 0.18);
  --pk-hover: #25221e;

  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(440px, calc(100vw - 24px));
  padding: 6px 8px 6px 10px;
  background-color: var(--pk-bg);
  color: var(--pk-ink);
  border: 1px solid var(--pk-border);
  border-radius: 4px;
  font-size: 12px;
  font-weight: 400;
  pointer-events: auto;
  cursor: grab;
  user-select: none;
  touch-action: none;
  transform: translate3d(0, 0, 0);
  will-change: transform;
}

.pk-pill[data-theme='light'] {
  --pk-bg: #f7f5f1;
  --pk-surface: #ece9e4;
  --pk-stamp: #edeae4;
  --pk-ink: #1d1a16;
  --pk-muted: #615a50;
  --pk-accent: #7b4c0d;
  --pk-ready: #3d6338;
  --pk-error: #a63a2a;
  --pk-border: rgba(29, 26, 22, 0.14);
  --pk-border-strong: rgba(29, 26, 22, 0.24);
  --pk-hover: #e2ded7;
}

.pk-pill[data-dragging='true'] {
  cursor: grabbing;
  border-color: var(--pk-border-strong);
}

.pk-pill[hidden] {
  display: none;
}

.pk-dot {
  flex: 0 0 6px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--pk-muted);
}

.pk-dot[data-state='live'] {
  background-color: var(--pk-accent);
}

.pk-dot[data-state='ready'] {
  background-color: var(--pk-ready);
}

.pk-dot[data-state='error'] {
  background-color: var(--pk-error);
}

.pk-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.pk-metrics {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pk-metrics[hidden] {
  display: none;
}

.pk-bpm {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.pk-bpm-val {
  color: var(--pk-ink);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.pk-bpm-unit {
  color: var(--pk-muted);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.04em;
}

.pk-key-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
}

.pk-key-group[hidden] {
  display: none;
}

.pk-key-label {
  color: var(--pk-ink);
  font-size: 12px;
  font-weight: 500;
}

.pk-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 18px;
  padding: 0 5px;
  background-color: var(--pk-stamp);
  color: var(--pk-accent);
  border: 1px solid var(--pk-border-strong);
  border-radius: 2px;
  font-family: 'JetBrains Mono', 'Cascadia Mono', ui-monospace, 'SFMono-Regular', Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
}

.pk-sep {
  width: 1px;
  height: 12px;
  background-color: var(--pk-border-strong);
  flex: 0 0 1px;
}

.pk-sep[hidden] {
  display: none;
}

.pk-track {
  color: var(--pk-ink);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 240px;
}

.pk-track[data-secondary='true'] {
  color: var(--pk-muted);
  font-size: 11px;
  font-weight: 400;
}

.pk-track[hidden] {
  display: none;
}

.pk-caption {
  color: var(--pk-muted);
  font-size: 11px;
  font-weight: 400;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pk-caption[hidden] {
  display: none;
}

.pk-close {
  all: unset;
  box-sizing: border-box;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 2px;
  border-radius: 2px;
  color: var(--pk-muted);
  cursor: pointer;
}

.pk-close:hover {
  background-color: var(--pk-hover);
  color: var(--pk-ink);
}

.pk-close:focus-visible {
  outline: 1px solid var(--pk-accent);
  outline-offset: 1px;
  color: var(--pk-ink);
}
`;

function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function cleanDocumentTitle(raw: string): string {
  let cleaned = raw.trim().replace(LEADING_COUNT_RE, '');
  let previous = '';
  while (cleaned !== previous) {
    previous = cleaned;
    cleaned = cleaned.replace(PLATFORM_SUFFIX_RE, '').trim();
  }
  if (!cleaned || BARE_PLATFORM_RE.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function readTrackTitle(): string {
  try {
    const metadata = navigator.mediaSession?.metadata;
    if (metadata) {
      const title = metadata.title?.trim() ?? '';
      const artist = metadata.artist?.trim() ?? '';
      if (title && artist) {
        return `${title} — ${artist}`;
      }
      if (title) {
        return title;
      }
    }
  } catch {
    // Ignore restricted mediaSession access.
  }

  return cleanDocumentTitle(document.title || '');
}

function isMediaElementPlaying(el: Element): boolean {
  if (!(el instanceof HTMLMediaElement)) {
    return false;
  }
  if (el.paused || el.ended) {
    return false;
  }
  if (el.tagName === 'VIDEO' && el.muted) {
    return false;
  }
  return el.readyState >= 1 || el.currentTime > 0 || el.tagName === 'AUDIO';
}

function detectMediaPlaying(): boolean {
  try {
    if (navigator.mediaSession?.playbackState === 'playing') {
      return true;
    }
  } catch {
    // Ignore restricted mediaSession access.
  }

  const elements = document.querySelectorAll('video, audio');
  for (let i = 0; i < elements.length; i += 1) {
    if (isMediaElementPlaying(elements[i])) {
      return true;
    }
  }
  return false;
}

function resolveTheme(pref: PulsekeySettings['theme']): 'dark' | 'light' {
  if (pref === 'light') {
    return 'light';
  }
  if (pref === 'system') {
    try {
      return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  }
  return 'dark';
}

function isOverlayStateUpdate(msg: unknown): msg is OverlayStateUpdateMessage {
  return (
    typeof msg === 'object' &&
    msg !== null &&
    (msg as { type?: unknown }).type === 'OVERLAY_STATE_UPDATE'
  );
}

function isExtensionContextAlive(): boolean {
  try {
    return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}

function createCloseIcon(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('viewBox', '0 0 10 10');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  const lineA = document.createElementNS(ns, 'line');
  lineA.setAttribute('x1', '2');
  lineA.setAttribute('y1', '2');
  lineA.setAttribute('x2', '8');
  lineA.setAttribute('y2', '8');
  lineA.setAttribute('stroke', 'currentColor');
  lineA.setAttribute('stroke-width', '1.4');
  lineA.setAttribute('stroke-linecap', 'round');

  const lineB = document.createElementNS(ns, 'line');
  lineB.setAttribute('x1', '8');
  lineB.setAttribute('y1', '2');
  lineB.setAttribute('x2', '2');
  lineB.setAttribute('y2', '8');
  lineB.setAttribute('stroke', 'currentColor');
  lineB.setAttribute('stroke-width', '1.4');
  lineB.setAttribute('stroke-linecap', 'round');

  svg.appendChild(lineA);
  svg.appendChild(lineB);
  return svg;
}

function initOverlay(): void {
  if (!isExtensionContextAlive() || document.getElementById(HOST_ID)) {
    return;
  }

  let destroyed = false;
  let isMediaPlaying = detectMediaPlaying();
  let currentTrackTitle = readTrackTitle();
  let dismissedForTitle: string | null = null;
  let lastRequestAt = 0;

  let offsetX = 0;
  let offsetY = 0;
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginOffsetX = 0;
  let dragOriginOffsetY = 0;
  let dragBaseLeft = 0;
  let dragBaseTop = 0;
  let dragWidth = 0;
  let dragHeight = 0;

  let state: OverlayState = {
    isCapturingThisTab: false,
    status: 'idle',
    tabTitle: '',
    message: '',
    tempo: null,
    key: null,
    settings: { ...DEFAULT_SETTINGS },
  };

  /* Build isolated Shadow DOM tree (zero innerHTML). */
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('data-pulsekey-overlay', 'true');

  const shadow = host.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = OVERLAY_STYLES;

  const pill = document.createElement('div');
  pill.className = 'pk-pill';
  pill.setAttribute('role', 'region');
  pill.setAttribute('aria-label', 'Pulsekey now playing');
  pill.hidden = true;

  const dot = document.createElement('span');
  dot.className = 'pk-dot';
  dot.setAttribute('aria-hidden', 'true');

  const body = document.createElement('div');
  body.className = 'pk-body';

  const metricsRow = document.createElement('div');
  metricsRow.className = 'pk-metrics';
  metricsRow.hidden = true;

  const bpmWrap = document.createElement('span');
  bpmWrap.className = 'pk-bpm';
  const bpmVal = document.createElement('span');
  bpmVal.className = 'pk-bpm-val';
  const bpmUnit = document.createElement('span');
  bpmUnit.className = 'pk-bpm-unit';
  bpmUnit.textContent = 'BPM';
  bpmWrap.appendChild(bpmVal);
  bpmWrap.appendChild(bpmUnit);

  const keySep = document.createElement('span');
  keySep.className = 'pk-sep';
  keySep.setAttribute('aria-hidden', 'true');

  const keyGroup = document.createElement('span');
  keyGroup.className = 'pk-key-group';
  const keyLabel = document.createElement('span');
  keyLabel.className = 'pk-key-label';
  const keyBadge = document.createElement('span');
  keyBadge.className = 'pk-badge';
  keyGroup.appendChild(keyLabel);
  keyGroup.appendChild(keyBadge);

  const trackSep = document.createElement('span');
  trackSep.className = 'pk-sep';
  trackSep.setAttribute('aria-hidden', 'true');

  metricsRow.appendChild(bpmWrap);
  metricsRow.appendChild(keySep);
  metricsRow.appendChild(keyGroup);
  metricsRow.appendChild(trackSep);

  const trackEl = document.createElement('div');
  trackEl.className = 'pk-track';

  const captionEl = document.createElement('div');
  captionEl.className = 'pk-caption';

  body.appendChild(metricsRow);
  body.appendChild(trackEl);
  body.appendChild(captionEl);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'pk-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Dismiss Pulsekey overlay');
  closeBtn.setAttribute('title', 'Hide for this track');
  closeBtn.appendChild(createCloseIcon());

  pill.appendChild(dot);
  pill.appendChild(body);
  pill.appendChild(closeBtn);

  shadow.appendChild(styleEl);
  shadow.appendChild(pill);

  function mountHost(): void {
    const parent = document.body ?? document.documentElement;
    if (parent && !host.isConnected) {
      parent.appendChild(host);
    }
  }

  function applyTransform(x: number, y: number): void {
    offsetX = x;
    offsetY = y;
    pill.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function clampCurrentOffset(): void {
    if (pill.hidden || (offsetX === 0 && offsetY === 0)) {
      return;
    }
    const rect = pill.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) {
      return;
    }
    const baseLeft = rect.left - offsetX;
    const baseTop = rect.top - offsetY;
    const nextX = clamp(
      offsetX,
      VIEWPORT_MARGIN_PX - baseLeft,
      window.innerWidth - VIEWPORT_MARGIN_PX - (baseLeft + rect.width),
    );
    const nextY = clamp(
      offsetY,
      VIEWPORT_MARGIN_PX - baseTop,
      window.innerHeight - VIEWPORT_MARGIN_PX - (baseTop + rect.height),
    );
    if (nextX !== offsetX || nextY !== offsetY) {
      applyTransform(nextX, nextY);
    }
  }

  function getDisplayTitle(): string {
    return currentTrackTitle || cleanDocumentTitle(state.tabTitle);
  }

  function render(): void {
    if (destroyed) {
      return;
    }

    const showEnabled = state.settings.showFloatingOverlay !== false;
    const displayTitle = getDisplayTitle();
    const dismissalKey = displayTitle || '__untitled__';
    const isDismissed = dismissedForTitle !== null && dismissedForTitle === dismissalKey;
    const shouldShow = (state.isCapturingThisTab || isMediaPlaying) && !isDismissed && showEnabled;

    if (!shouldShow) {
      pill.hidden = true;
      return;
    }

    mountHost();
    pill.setAttribute('data-theme', resolveTheme(state.settings.theme));

    const hasTempo =
      state.tempo !== null && Number.isFinite(state.tempo.bpm) && state.tempo.bpm > 0;
    const hasKey = state.key !== null;
    const hasMetrics = state.isCapturingThisTab && (hasTempo || hasKey);

    if (hasMetrics) {
      dot.setAttribute(
        'data-state',
        state.status === 'error' ? 'error' : state.status === 'confident' ? 'ready' : 'live',
      );

      metricsRow.hidden = false;
      bpmWrap.hidden = !hasTempo;
      if (hasTempo && state.tempo) {
        bpmVal.textContent = state.tempo.bpm.toFixed(state.settings.bpmDecimals);
      }

      keySep.hidden = !(hasTempo && hasKey);
      keyGroup.hidden = !hasKey;
      if (hasKey && state.key) {
        keyLabel.textContent = formatKey(
          state.key.pitchClass,
          state.key.mode,
          state.settings.accidentals,
        );
        keyBadge.textContent = formatKeyCode(
          state.key.pitchClass,
          state.key.mode,
          state.settings.notation,
          state.settings.accidentals,
        );
      }

      const isRefining =
        state.status === 'starting' ||
        state.status === 'waiting_audio' ||
        state.status === 'analyzing';

      trackSep.hidden = true;
      if (displayTitle) {
        trackEl.hidden = false;
        trackEl.setAttribute('data-secondary', 'true');
        trackEl.textContent = displayTitle;
        trackEl.title = displayTitle;
      } else {
        trackEl.hidden = true;
        trackEl.textContent = '';
        trackEl.removeAttribute('title');
      }

      if (isRefining) {
        captionEl.hidden = false;
        captionEl.textContent = 'Analyzing…';
      } else {
        captionEl.hidden = true;
        captionEl.textContent = '';
      }
    } else if (state.isCapturingThisTab) {
      dot.setAttribute('data-state', state.status === 'error' ? 'error' : 'live');
      metricsRow.hidden = true;

      if (displayTitle) {
        trackEl.hidden = false;
        trackEl.setAttribute('data-secondary', 'false');
        trackEl.textContent = displayTitle;
        trackEl.title = displayTitle;
      } else {
        trackEl.hidden = true;
        trackEl.textContent = '';
        trackEl.removeAttribute('title');
      }

      captionEl.hidden = false;
      if (state.status === 'error') {
        captionEl.textContent = state.message || 'Capture error';
      } else if (state.status === 'paused') {
        captionEl.textContent = 'Paused';
      } else {
        captionEl.textContent = 'Analyzing…';
      }
    } else {
      dot.setAttribute('data-state', 'idle');
      metricsRow.hidden = true;

      if (displayTitle) {
        trackEl.hidden = false;
        trackEl.setAttribute('data-secondary', 'false');
        trackEl.textContent = displayTitle;
        trackEl.title = displayTitle;
      } else {
        trackEl.hidden = false;
        trackEl.setAttribute('data-secondary', 'false');
        trackEl.textContent = 'Media playing';
        trackEl.removeAttribute('title');
      }

      captionEl.hidden = false;
      captionEl.textContent = 'Click Pulsekey icon to detect';
    }

    pill.hidden = false;
    clampCurrentOffset();
  }

  function applyStateUpdate(message: OverlayStateUpdateMessage): void {
    if (destroyed) {
      return;
    }
    state = {
      isCapturingThisTab: message.isCapturingThisTab,
      status: message.status,
      tabTitle: message.tabTitle,
      message: message.message,
      tempo: message.tempo,
      key: message.key,
      settings: { ...DEFAULT_SETTINGS, ...message.settings },
    };

    const nextDisplay = getDisplayTitle();
    if (nextDisplay && dismissedForTitle !== null && nextDisplay !== dismissedForTitle) {
      dismissedForTitle = null;
    }
    render();
  }

  function requestState(force = false): void {
    if (destroyed) {
      return;
    }
    if (!isExtensionContextAlive()) {
      destroy();
      return;
    }
    const now = Date.now();
    if (!force && now - lastRequestAt < REQUEST_THROTTLE_MS) {
      return;
    }
    lastRequestAt = now;

    const payload: OverlayRequestStateMessage = { type: 'OVERLAY_REQUEST_STATE' };
    try {
      const maybePromise = chrome.runtime.sendMessage(payload);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise
          .then((response: unknown) => {
            if (isOverlayStateUpdate(response)) {
              applyStateUpdate(response);
            }
          })
          .catch(() => {
            // Background worker may be waking up or context invalidated.
          });
      }
    } catch {
      destroy();
    }
  }

  function syncTitleAndPlayback(fromPlayEvent: boolean): void {
    const nextTitle = readTrackTitle();
    if (nextTitle !== currentTrackTitle) {
      currentTrackTitle = nextTitle;
      if (nextTitle && dismissedForTitle !== null && nextTitle !== dismissedForTitle) {
        dismissedForTitle = null;
      }
    }

    const wasPlaying = isMediaPlaying;
    isMediaPlaying = fromPlayEvent ? true : detectMediaPlaying();

    if (!wasPlaying && isMediaPlaying) {
      requestState();
    }

    render();
  }

  function onMediaPlay(event: Event): void {
    if (event.target instanceof HTMLMediaElement) {
      if (event.target.tagName === 'VIDEO' && event.target.muted) {
        return;
      }
    }
    syncTitleAndPlayback(true);
  }

  function onMediaStop(): void {
    syncTitleAndPlayback(false);
  }

  function onCloseClick(event: MouseEvent): void {
    event.stopPropagation();
    const displayTitle = getDisplayTitle();
    dismissedForTitle = displayTitle || '__untitled__';
    render();
  }

  function onPointerDown(event: PointerEvent): void {
    if (
      event.button !== 0 ||
      event.target === closeBtn ||
      closeBtn.contains(event.target as Node)
    ) {
      return;
    }
    const rect = pill.getBoundingClientRect();
    dragPointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragOriginOffsetX = offsetX;
    dragOriginOffsetY = offsetY;
    dragBaseLeft = rect.left - offsetX;
    dragBaseTop = rect.top - offsetY;
    dragWidth = rect.width;
    dragHeight = rect.height;
    pill.setAttribute('data-dragging', 'true');
    try {
      pill.setPointerCapture(event.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported on target.
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (dragPointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    const nextX = clamp(
      dragOriginOffsetX + dx,
      VIEWPORT_MARGIN_PX - dragBaseLeft,
      window.innerWidth - VIEWPORT_MARGIN_PX - (dragBaseLeft + dragWidth),
    );
    const nextY = clamp(
      dragOriginOffsetY + dy,
      VIEWPORT_MARGIN_PX - dragBaseTop,
      window.innerHeight - VIEWPORT_MARGIN_PX - (dragBaseTop + dragHeight),
    );
    applyTransform(nextX, nextY);
  }

  function onPointerEnd(event: PointerEvent): void {
    if (dragPointerId !== event.pointerId) {
      return;
    }
    dragPointerId = null;
    pill.removeAttribute('data-dragging');
    try {
      pill.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore if already released.
    }
  }

  function onRuntimeMessage(message: unknown): void {
    if (destroyed || !isOverlayStateUpdate(message)) {
      return;
    }
    applyStateUpdate(message);
  }

  function onWindowResize(): void {
    clampCurrentOffset();
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === 'visible') {
      syncTitleAndPlayback(false);
    }
  }

  function onIntervalTick(): void {
    if (destroyed || document.visibilityState !== 'visible') {
      return;
    }
    if (!isExtensionContextAlive()) {
      destroy();
      return;
    }
    const nextTitle = readTrackTitle();
    const nextPlaying = detectMediaPlaying();
    const titleChanged = nextTitle !== currentTrackTitle;
    const playbackChanged = nextPlaying !== isMediaPlaying;
    if (titleChanged || playbackChanged) {
      if (titleChanged) {
        currentTrackTitle = nextTitle;
        if (nextTitle && dismissedForTitle !== null && nextTitle !== dismissedForTitle) {
          dismissedForTitle = null;
        }
      }
      const startedPlaying = !isMediaPlaying && nextPlaying;
      isMediaPlaying = nextPlaying;
      if (startedPlaying) {
        requestState();
      }
      render();
    }
  }

  const intervalId = window.setInterval(onIntervalTick, META_CHECK_INTERVAL_MS);

  function destroy(): void {
    if (destroyed) {
      return;
    }
    destroyed = true;
    window.clearInterval(intervalId);
    document.removeEventListener('play', onMediaPlay, true);
    document.removeEventListener('playing', onMediaPlay, true);
    document.removeEventListener('pause', onMediaStop, true);
    document.removeEventListener('ended', onMediaStop, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);
    closeBtn.removeEventListener('click', onCloseClick);
    pill.removeEventListener('pointerdown', onPointerDown);
    pill.removeEventListener('pointermove', onPointerMove);
    pill.removeEventListener('pointerup', onPointerEnd);
    pill.removeEventListener('pointercancel', onPointerEnd);
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {
      // Ignore invalidated context errors during teardown.
    }
    if (host.isConnected) {
      host.remove();
    }
  }

  document.addEventListener('play', onMediaPlay, true);
  document.addEventListener('playing', onMediaPlay, true);
  document.addEventListener('pause', onMediaStop, true);
  document.addEventListener('ended', onMediaStop, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('resize', onWindowResize, { passive: true });
  closeBtn.addEventListener('click', onCloseClick);
  pill.addEventListener('pointerdown', onPointerDown);
  pill.addEventListener('pointermove', onPointerMove);
  pill.addEventListener('pointerup', onPointerEnd);
  pill.addEventListener('pointercancel', onPointerEnd);

  try {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  } catch {
    destroy();
    return;
  }

  render();
  requestState(true);
}

initOverlay();
