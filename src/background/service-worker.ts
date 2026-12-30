/**
 * Background MV3 service worker for Pulsekey.
 *
 * Coordinates tab audio capture via `chrome.tabCapture` and the offscreen
 * document host, manages toolbar badge state, persists settings/history/session
 * state locally, and handles tab navigation/close lifecycles safely.
 */

import type {
  ContentToSwMessage,
  OffscreenEventPayload,
  OffscreenToSwMessage,
  OverlayStateUpdateMessage,
  SwToContentMessage,
  SwToOffscreenMessage,
  SwToUiMessage,
  UiToSwMessage,
} from '../shared/messages';
import {
  clearHistory,
  loadHistory,
  loadSessionState,
  loadSettings,
  removeHistoryEntry,
  saveSessionState,
  saveSettings,
  upsertHistoryEntry,
} from '../shared/storage';
import { createInitialState, createInitialTelemetry, type ExtensionState } from '../shared/types';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';
const OVERLAY_URL_PATTERNS = [
  '*://*.youtube.com/*',
  '*://music.youtube.com/*',
  '*://open.spotify.com/*',
  '*://music.apple.com/*',
  '*://*.soundcloud.com/*',
  '*://*.bandcamp.com/*',
  '*://*.deezer.com/*',
  '*://listen.tidal.com/*',
  '*://*.twitch.tv/*',
];
const BADGE_BG_COLOR = '#e2a452';
const BADGE_TEXT_COLOR = '#171614';
const MIN_BADGE_CONFIDENCE = 0.45;
const LEADING_COUNT_PREFIX_RE = /^\(\d+\+?\)\s+/;

let initPromise: Promise<void> | null = null;
let currentState: ExtensionState = createInitialState();
let creatingOffscreenPromise: Promise<void> | null = null;
let lifecycleChain: Promise<void> = Promise.resolve();
let activeHistoryId: string | null = null;
let activeHistoryTrackKey: string | null = null;
let suppressedHistoryTrackKey: string | null = null;
let lastSavedHistoryFingerprint = '';
let lastCapturedUrlKey = '';

function cleanTitleForTrackKey(rawTitle: string): string {
  const cleaned = rawTitle.replace(LEADING_COUNT_PREFIX_RE, '').replace(/\s+/g, ' ').trim();
  return cleaned || 'Untitled tab';
}

function buildTrackKey(tabId: number | null, rawTitle: string): string {
  return `${tabId ?? 'none'}:${cleanTitleForTrackKey(rawTitle)}`;
}

function resetActiveHistoryTrack(clearSuppression = true): void {
  activeHistoryId = null;
  activeHistoryTrackKey = null;
  lastSavedHistoryFingerprint = '';
  if (clearSuppression) {
    suppressedHistoryTrackKey = null;
  }
}

function enqueueLifecycle(task: () => Promise<void>): Promise<void> {
  const next = lifecycleChain.then(task, task);
  lifecycleChain = next.catch((err) => {
    console.warn('Pulsekey SW: lifecycle operation failed.', err);
  });
  return next;
}

function normalizeUrlForReset(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl;
  }
}

function getRestrictedUrlReason(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const lower = rawUrl.toLowerCase();
  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('chrome-extension://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('brave://') ||
    lower.startsWith('about:') ||
    lower.startsWith('view-source:') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('chrome-search://')
  ) {
    return 'Browser system pages cannot be captured. Switch to a regular tab playing audio and press Listen.';
  }
  if (
    lower.includes('chrome.google.com/webstore') ||
    lower.includes('chromewebstore.google.com')
  ) {
    return 'Chrome Web Store pages cannot be captured. Switch to a tab playing audio and press Listen.';
  }
  return null;
}

function formatStartError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('cannot capture a tab with an active stream')) {
    return 'This tab is already being captured. Press Stop and try Listen again.';
  }
  if (
    lower.includes('chrome pages cannot be captured') ||
    lower.includes('extensions gallery cannot be scripted')
  ) {
    return 'This page is restricted by Chrome. Switch to a regular tab playing audio and press Listen.';
  }
  if (
    lower.includes('has not been invoked') ||
    lower.includes('permission') ||
    lower.includes('activeTab'.toLowerCase())
  ) {
    return 'Click the Pulsekey icon on the tab you want to analyze, then press Listen.';
  }
  return raw || 'Unable to start audio capture for this tab.';
}

async function ensureInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const [settings, history, session] = await Promise.all([
        loadSettings(),
        loadHistory(),
        loadSessionState(),
      ]);

      const base = createInitialState(settings);
      if (session) {
        currentState = {
          ...base,
          ...session,
          settings,
          history,
          targetSeconds: settings.windowSeconds,
        };
      } else {
        currentState = {
          ...base,
          history,
        };
      }

      // If browser restarted or offscreen is gone, reconcile stale active status.
      const isActiveStatus =
        currentState.status === 'starting' ||
        currentState.status === 'waiting_audio' ||
        currentState.status === 'analyzing' ||
        currentState.status === 'confident';
      if (isActiveStatus && !(await hasOffscreenDocument())) {
        currentState = {
          ...currentState,
          status: 'idle',
          tabId: null,
          message: 'Ready to listen',
          error: null,
          level: createInitialTelemetry(),
          updatedAt: Date.now(),
        };
        await saveSessionState(currentState);
      }

      await updateBadge();
    })();
  }
  await initPromise;
}

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) {
    return;
  }

  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }

  creatingOffscreenPromise = (async () => {
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: [chrome.offscreen.Reason.USER_MEDIA],
        justification:
          'Capture and analyze active tab audio 100% locally for musical key and BPM detection.',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.includes('Only a single offscreen document')) {
        throw err;
      }
      // Race won by another call; confirm document exists.
      if (!(await hasOffscreenDocument())) {
        throw err;
      }
    } finally {
      creatingOffscreenPromise = null;
    }
  })();

  await creatingOffscreenPromise;
}

async function closeOffscreenDocument(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) {
      await chrome.offscreen.closeDocument();
    }
  } catch (err) {
    console.warn('Pulsekey SW: failed to close offscreen document.', err);
  }
}

async function sendToOffscreen(message: SwToOffscreenMessage): Promise<void> {
  try {
    await chrome.runtime.sendMessage(message);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes('Receiving end does not exist')) {
      console.warn('Pulsekey SW: failed to message offscreen document.', err);
    }
  }
}

function broadcastState(): void {
  const message: SwToUiMessage = {
    type: 'STATE_UPDATE',
    state: currentState,
  };
  try {
    const result = chrome.runtime.sendMessage(message);
    if (result && typeof result.catch === 'function') {
      result.catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('Receiving end does not exist')) {
          console.warn('Pulsekey SW: failed to broadcast state to UI.', err);
        }
      });
    }
  } catch {
    // Popup is likely closed; ignore synchronous dispatch absence.
  }
}

function buildOverlayMessage(targetTabId: number | null): OverlayStateUpdateMessage {
  const isCapturingThisTab =
    targetTabId !== null &&
    currentState.tabId === targetTabId &&
    (currentState.status === 'starting' ||
      currentState.status === 'waiting_audio' ||
      currentState.status === 'analyzing' ||
      currentState.status === 'confident' ||
      currentState.status === 'paused');

  return {
    type: 'OVERLAY_STATE_UPDATE',
    isCapturingThisTab,
    status: isCapturingThisTab ? currentState.status : 'idle',
    tabTitle: isCapturingThisTab ? currentState.tabTitle : '',
    message: isCapturingThisTab ? currentState.message : 'Ready to listen',
    tempo: isCapturingThisTab ? currentState.tempo : null,
    key: isCapturingThisTab ? currentState.key : null,
    settings: currentState.settings,
  };
}

function pushOverlayToTab(tabId: number): void {
  const message: SwToContentMessage = buildOverlayMessage(tabId);
  try {
    const result = chrome.tabs.sendMessage(tabId, message);
    if (result && typeof result.catch === 'function') {
      result.catch(() => {
        // Tab may not host the scoped floating overlay content script.
      });
    }
  } catch {
    // Tab may already be closing or detached.
  }
}

async function broadcastOverlayToMusicTabs(): Promise<void> {
  const notified = new Set<number>();

  if (currentState.tabId !== null) {
    notified.add(currentState.tabId);
    pushOverlayToTab(currentState.tabId);
  }

  try {
    const matchedTabs = await chrome.tabs.query({ url: OVERLAY_URL_PATTERNS });
    for (const tab of matchedTabs) {
      if (typeof tab.id === 'number' && !notified.has(tab.id)) {
        notified.add(tab.id);
        pushOverlayToTab(tab.id);
      }
    }
  } catch {
    // Fallback gracefully without broad tabs permission.
  }

  try {
    const activeTabs = await chrome.tabs.query({ active: true });
    for (const tab of activeTabs) {
      if (typeof tab.id === 'number' && !notified.has(tab.id)) {
        notified.add(tab.id);
        pushOverlayToTab(tab.id);
      }
    }
  } catch {
    // Ignore query failures during shutdown.
  }
}

async function updateBadge(): Promise<void> {
  const { status, settings, tempo } = currentState;
  const shouldShow =
    settings.showBadge &&
    (status === 'analyzing' || status === 'confident') &&
    tempo !== null &&
    Number.isFinite(tempo.bpm) &&
    tempo.bpm > 0 &&
    tempo.confidence >= MIN_BADGE_CONFIDENCE;

  try {
    if (shouldShow && tempo) {
      await chrome.action.setBadgeText({ text: String(Math.round(tempo.bpm)) });
      await chrome.action.setBadgeBackgroundColor({ color: BADGE_BG_COLOR });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        await chrome.action.setBadgeTextColor({ color: BADGE_TEXT_COLOR });
      }
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch (err) {
    console.warn('Pulsekey SW: failed to update toolbar badge.', err);
  }
}

async function commitState(patch: Partial<ExtensionState>, persistSession = true): Promise<void> {
  const prevTabId = currentState.tabId;
  currentState = {
    ...currentState,
    ...patch,
    updatedAt: Date.now(),
  };

  broadcastState();

  if (persistSession) {
    if (currentState.tabId !== null) {
      pushOverlayToTab(currentState.tabId);
    }
    if (prevTabId !== null && prevTabId !== currentState.tabId) {
      pushOverlayToTab(prevTabId);
    }
    await Promise.all([saveSessionState(currentState), updateBadge()]);
  }
}

async function resolveTargetTab(requestedTabId?: number): Promise<chrome.tabs.Tab> {
  if (typeof requestedTabId === 'number' && Number.isInteger(requestedTabId)) {
    return await chrome.tabs.get(requestedTabId);
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || typeof activeTab.id !== 'number') {
    throw new Error('No active browser tab found to capture.');
  }
  return activeTab;
}

async function stopCaptureInternal(reasonMessage = 'Stopped', keepError?: string | null): Promise<void> {
  resetActiveHistoryTrack(true);
  lastCapturedUrlKey = '';

  if (await hasOffscreenDocument()) {
    await sendToOffscreen({ type: 'OFFSCREEN_STOP' });
    await closeOffscreenDocument();
  }

  await commitState({
    status: keepError ? 'error' : 'idle',
    tabId: null,
    tabTitle: keepError ? currentState.tabTitle : '',
    message: keepError ? 'Capture failed' : reasonMessage,
    error: keepError ?? null,
    analyzedSeconds: 0,
    tempo: null,
    key: null,
    level: createInitialTelemetry(),
  });
}

function getTabMediaStreamId(targetTabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId }, (streamId) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        reject(new Error(lastError.message || 'Unable to obtain tab audio stream ID.'));
        return;
      }
      if (!streamId) {
        reject(new Error('Chrome returned an empty audio stream ID for this tab.'));
        return;
      }
      resolve(streamId);
    });
  });
}

async function startCaptureInternal(requestedTabId?: number): Promise<void> {
  let targetTab: chrome.tabs.Tab;
  try {
    targetTab = await resolveTargetTab(requestedTabId);
  } catch (err) {
    await commitState({
      status: 'error',
      message: 'Capture failed',
      error: formatStartError(err),
    });
    return;
  }

  const tabId = targetTab.id;
  if (typeof tabId !== 'number') {
    await commitState({
      status: 'error',
      message: 'Capture failed',
      error: 'Could not determine the active tab.',
    });
    return;
  }

  const restrictedReason = getRestrictedUrlReason(targetTab.url);
  if (restrictedReason) {
    await commitState({
      status: 'error',
      tabId: null,
      tabTitle: targetTab.title ?? '',
      message: 'Restricted page',
      error: restrictedReason,
    });
    return;
  }

  // Cleanly stop any previous capture before starting a new tab stream.
  const wasActive =
    currentState.tabId !== null ||
    currentState.status === 'waiting_audio' ||
    currentState.status === 'analyzing' ||
    currentState.status === 'confident' ||
    currentState.status === 'starting';

  if (wasActive || (await hasOffscreenDocument())) {
    await stopCaptureInternal('Switching tab…');
  }

  const tabTitle = targetTab.title?.trim() || 'Active tab';
  resetActiveHistoryTrack(true);
  lastCapturedUrlKey = normalizeUrlForReset(targetTab.url);

  await commitState({
    status: 'starting',
    tabId,
    tabTitle,
    message: 'Starting capture…',
    error: null,
    analyzedSeconds: 0,
    targetSeconds: currentState.settings.windowSeconds,
    isLowPowerThrottled: currentState.settings.lowPowerMode,
    tempo: null,
    key: null,
    level: createInitialTelemetry(),
  });

  try {
    const streamId = await getTabMediaStreamId(tabId);
    await ensureOffscreenDocument();
    await sendToOffscreen({
      type: 'OFFSCREEN_START',
      streamId,
      tabId,
      tabTitle,
      settings: currentState.settings,
    });
  } catch (err) {
    await closeOffscreenDocument();
    await commitState({
      status: 'error',
      tabId: null,
      message: 'Capture failed',
      error: formatStartError(err),
      tempo: null,
      key: null,
      level: createInitialTelemetry(),
    });
  }
}

async function maybeRecordHistory(event: OffscreenEventPayload): Promise<void> {
  if (!currentState.settings.keepHistory) return;
  const tempo = event.tempo !== undefined ? event.tempo : currentState.tempo;
  const key = event.key !== undefined ? event.key : currentState.key;
  if (!tempo || !key || !Number.isFinite(tempo.bpm) || tempo.bpm <= 0) return;

  const title = cleanTitleForTrackKey(currentState.tabTitle);
  const trackKey = buildTrackKey(currentState.tabId, title);
  if (suppressedHistoryTrackKey === trackKey) return;

  if (activeHistoryTrackKey !== trackKey) {
    activeHistoryId = null;
    activeHistoryTrackKey = trackKey;
    suppressedHistoryTrackKey = null;
    lastSavedHistoryFingerprint = '';
  }

  if (!activeHistoryId) {
    activeHistoryId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  const roundedBpm = Number(tempo.bpm.toFixed(1));
  const status = event.status ?? currentState.status;
  const fingerprint = `${activeHistoryId}|${title}|${roundedBpm}|${key.camelot}|${status === 'confident' ? 'c' : 'a'}`;
  if (fingerprint === lastSavedHistoryFingerprint) return;

  lastSavedHistoryFingerprint = fingerprint;

  const updatedHistory = await upsertHistoryEntry(
    {
      id: activeHistoryId,
      timestamp: Date.now(),
      title,
      bpm: roundedBpm,
      keyLabel: key.label,
      camelot: key.camelot,
      openKey: key.openKey,
      bpmConfidence: Number(tempo.confidence.toFixed(3)),
      keyConfidence: Number(key.confidence.toFixed(3)),
    },
    currentState.settings.maxHistory,
  );

  currentState = {
    ...currentState,
    history: updatedHistory,
  };
}

async function handleOffscreenEvent(event: OffscreenEventPayload): Promise<void> {
  await ensureInitialized();

  if (event.trackChanged) {
    resetActiveHistoryTrack(true);
  }

  const isLevelOnly =
    event.status === undefined &&
    event.message === undefined &&
    event.error === undefined &&
    event.tempo === undefined &&
    event.key === undefined &&
    event.analyzedSeconds === undefined &&
    event.ended !== true &&
    event.trackChanged !== true;

  if (isLevelOnly) {
    if (event.level) {
      await commitState({ level: event.level }, false);
    }
    return;
  }

  if (event.ended) {
    await enqueueLifecycle(async () => {
      await closeOffscreenDocument();
      resetActiveHistoryTrack(true);
      lastCapturedUrlKey = '';
      await commitState({
        status: event.status ?? 'idle',
        tabId: null,
        message: event.message ?? 'Audio stream ended',
        error: event.error ?? null,
        analyzedSeconds: 0,
        tempo: null,
        key: null,
        level: event.level ?? createInitialTelemetry(),
      });
    });
    return;
  }

  await maybeRecordHistory(event);

  const patch: Partial<ExtensionState> = {};
  if (event.status !== undefined) patch.status = event.status;
  if (event.message !== undefined) patch.message = event.message;
  if (event.error !== undefined) patch.error = event.error;
  if (event.analyzedSeconds !== undefined) patch.analyzedSeconds = event.analyzedSeconds;
  if (event.targetSeconds !== undefined) patch.targetSeconds = event.targetSeconds;
  if (event.isLowPowerThrottled !== undefined) {
    patch.isLowPowerThrottled = event.isLowPowerThrottled;
  }
  if (event.level !== undefined) patch.level = event.level;
  if (event.tempo !== undefined) patch.tempo = event.tempo;
  if (event.key !== undefined) patch.key = event.key;

  await commitState(patch, true);
}

async function handleUiMessage(message: UiToSwMessage): Promise<ExtensionState> {
  await ensureInitialized();

  switch (message.type) {
    case 'GET_STATE': {
      return currentState;
    }
    case 'START_CAPTURE': {
      await enqueueLifecycle(() => startCaptureInternal(message.tabId));
      return currentState;
    }
    case 'STOP_CAPTURE': {
      await enqueueLifecycle(() => stopCaptureInternal('Ready to listen'));
      return currentState;
    }
    case 'REANALYZE': {
      if (currentState.tabId !== null && (await hasOffscreenDocument())) {
        resetActiveHistoryTrack(true);
        await sendToOffscreen({
          type: 'OFFSCREEN_REANALYZE',
          tabTitle: currentState.tabTitle,
        });
      }
      return currentState;
    }
    case 'UPDATE_SETTINGS': {
      const prevSettings = currentState.settings;
      const nextSettings = await saveSettings(message.settings);
      await commitState({
        settings: nextSettings,
        targetSeconds: nextSettings.windowSeconds,
        isLowPowerThrottled: nextSettings.lowPowerMode ? true : currentState.isLowPowerThrottled,
      });
      if (await hasOffscreenDocument()) {
        await sendToOffscreen({
          type: 'OFFSCREEN_SETTINGS',
          settings: nextSettings,
        });
      }
      if (
        prevSettings.showFloatingOverlay !== nextSettings.showFloatingOverlay ||
        prevSettings.notation !== nextSettings.notation ||
        prevSettings.accidentals !== nextSettings.accidentals ||
        prevSettings.bpmDecimals !== nextSettings.bpmDecimals ||
        prevSettings.theme !== nextSettings.theme
      ) {
        void broadcastOverlayToMusicTabs();
      }
      return currentState;
    }
    case 'CLEAR_HISTORY': {
      await clearHistory();
      suppressedHistoryTrackKey =
        currentState.tabId !== null
          ? buildTrackKey(currentState.tabId, currentState.tabTitle)
          : null;
      resetActiveHistoryTrack(false);
      await commitState({ history: [] });
      return currentState;
    }
    case 'DELETE_HISTORY_ENTRY': {
      const updatedHistory = await removeHistoryEntry(message.id);
      if (activeHistoryId === message.id) {
        suppressedHistoryTrackKey =
          activeHistoryTrackKey ?? buildTrackKey(currentState.tabId, currentState.tabTitle);
        activeHistoryId = null;
        lastSavedHistoryFingerprint = '';
      }
      await commitState({ history: updatedHistory });
      return currentState;
    }
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: UiToSwMessage | OffscreenToSwMessage | ContentToSwMessage,
    sender: chrome.runtime.MessageSender,
    sendResponse: (
      response?:
        | OverlayStateUpdateMessage
        | { ok: boolean; state?: ExtensionState; error?: string },
    ) => void,
  ) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }

    if (message.type === 'OVERLAY_REQUEST_STATE') {
      const senderTabId = typeof sender.tab?.id === 'number' ? sender.tab.id : null;
      void ensureInitialized().then(
        () => {
          const payload = buildOverlayMessage(senderTabId);
          if (senderTabId !== null) {
            pushOverlayToTab(senderTabId);
          }
          sendResponse(payload);
        },
        (err: unknown) => {
          console.warn('Pulsekey SW: failed to serve overlay state.', err);
          sendResponse(buildOverlayMessage(senderTabId));
        },
      );
      return true;
    }

    if (message.type === 'OFFSCREEN_EVENT') {
      void handleOffscreenEvent(message.event).then(
        () => sendResponse({ ok: true }),
        (err: unknown) => {
          console.warn('Pulsekey SW: error handling offscreen event.', err);
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        },
      );
      return true;
    }

    if (
      message.type === 'GET_STATE' ||
      message.type === 'START_CAPTURE' ||
      message.type === 'STOP_CAPTURE' ||
      message.type === 'REANALYZE' ||
      message.type === 'UPDATE_SETTINGS' ||
      message.type === 'CLEAR_HISTORY' ||
      message.type === 'DELETE_HISTORY_ENTRY'
    ) {
      void handleUiMessage(message).then(
        (state) => sendResponse({ ok: true, state }),
        (err: unknown) => {
          const errorText = err instanceof Error ? err.message : String(err);
          console.warn('Pulsekey SW: UI message failed.', err);
          sendResponse({ ok: false, error: errorText });
        },
      );
      return true;
    }

    return false;
  },
);

chrome.tabs.onRemoved.addListener((tabId: number) => {
  void ensureInitialized().then(() => {
    if (currentState.tabId === tabId) {
      void enqueueLifecycle(() => stopCaptureInternal('Captured tab closed'));
    }
  });
});

chrome.tabs.onUpdated.addListener(
  (tabId: number, changeInfo: chrome.tabs.TabChangeInfo, tab: chrome.tabs.Tab) => {
    void ensureInitialized().then(async () => {
      if (currentState.tabId !== tabId) return;

      if (changeInfo.url) {
        const restricted = getRestrictedUrlReason(changeInfo.url);
        if (restricted) {
          await enqueueLifecycle(() => stopCaptureInternal('Restricted page', restricted));
          return;
        }

        const nextUrlKey = normalizeUrlForReset(changeInfo.url);
        if (nextUrlKey && nextUrlKey !== lastCapturedUrlKey) {
          lastCapturedUrlKey = nextUrlKey;
          resetActiveHistoryTrack(true);
          const nextTitle = tab.title?.trim() || currentState.tabTitle;
          await commitState({
            tabTitle: nextTitle,
            tempo: null,
            key: null,
            analyzedSeconds: 0,
            status: 'waiting_audio',
            message: 'New page — waiting for audio',
          });
          if (await hasOffscreenDocument()) {
            await sendToOffscreen({
              type: 'OFFSCREEN_REANALYZE',
              tabTitle: nextTitle,
            });
          }
          return;
        }
      }

      if (changeInfo.title) {
        const nextTitle = changeInfo.title.trim();
        if (nextTitle && nextTitle !== currentState.tabTitle) {
          const prevTrackKey = buildTrackKey(tabId, currentState.tabTitle);
          const nextTrackKey = buildTrackKey(tabId, nextTitle);
          if (nextTrackKey !== prevTrackKey) {
            resetActiveHistoryTrack(true);
          }
          await commitState({ tabTitle: nextTitle });
        }
      }
    });
  },
);

chrome.runtime.onInstalled.addListener(() => {
  void ensureInitialized();
});

chrome.runtime.onStartup.addListener(() => {
  void ensureInitialized();
});
