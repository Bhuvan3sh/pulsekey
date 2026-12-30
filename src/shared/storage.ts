/** Local-only Chrome storage helpers for settings, detection history, and session state. */

import { DEFAULT_SETTINGS, type ExtensionState, type HistoryEntry, type PulsekeySettings } from './types';

export { DEFAULT_SETTINGS };

const SETTINGS_KEY = 'pulsekey_settings_v1';
const HISTORY_KEY = 'pulsekey_history_v1';
const SESSION_STATE_KEY = 'pulsekey_session_state_v1';

const VALID_WINDOWS = new Set<number>([12, 15, 24, 30, 45]);

function hasLocalStorage(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.storage?.local !== 'undefined';
}

function hasSessionStorage(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.storage?.session !== 'undefined';
}

/** Sanitize and merge partial settings onto defaults. */
export function normalizeSettings(input?: Partial<PulsekeySettings> | null): PulsekeySettings {
  const merged: PulsekeySettings = {
    ...DEFAULT_SETTINGS,
    ...(input ?? {}),
  };

  if (merged.notation !== 'camelot' && merged.notation !== 'open_key' && merged.notation !== 'standard') {
    merged.notation = DEFAULT_SETTINGS.notation;
  }
  if (merged.accidentals !== 'sharps' && merged.accidentals !== 'flats') {
    merged.accidentals = DEFAULT_SETTINGS.accidentals;
  }
  if (merged.bpmDecimals !== 0 && merged.bpmDecimals !== 1) {
    merged.bpmDecimals = DEFAULT_SETTINGS.bpmDecimals;
  }
  if (merged.theme !== 'dark' && merged.theme !== 'light' && merged.theme !== 'system') {
    merged.theme = DEFAULT_SETTINGS.theme;
  }
  if (!VALID_WINDOWS.has(merged.windowSeconds)) {
    merged.windowSeconds = DEFAULT_SETTINGS.windowSeconds;
  }
  merged.showBadge = Boolean(merged.showBadge);
  merged.showFloatingOverlay = Boolean(merged.showFloatingOverlay);
  merged.lowPowerMode = Boolean(merged.lowPowerMode);
  merged.keepHistory = Boolean(merged.keepHistory);
  merged.maxHistory =
    Number.isFinite(merged.maxHistory) && merged.maxHistory > 0
      ? Math.min(200, Math.round(merged.maxHistory))
      : DEFAULT_SETTINGS.maxHistory;

  return merged;
}

/** Load user settings from `chrome.storage.local`, falling back to defaults. */
export async function loadSettings(): Promise<PulsekeySettings> {
  if (!hasLocalStorage()) {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    return normalizeSettings(result[SETTINGS_KEY] as Partial<PulsekeySettings> | undefined);
  } catch (err) {
    console.warn('Pulsekey: failed to load settings, using defaults.', err);
    return { ...DEFAULT_SETTINGS };
  }
}

/** Persist partial or full settings to `chrome.storage.local` and return normalized result. */
export async function saveSettings(
  next: Partial<PulsekeySettings>,
): Promise<PulsekeySettings> {
  const current = await loadSettings();
  const normalized = normalizeSettings({ ...current, ...next });
  if (!hasLocalStorage()) {
    return normalized;
  }
  try {
    await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  } catch (err) {
    console.warn('Pulsekey: failed to save settings.', err);
  }
  return normalized;
}

/** Load local-only detection history (newest first). */
export async function loadHistory(): Promise<HistoryEntry[]> {
  if (!hasLocalStorage()) {
    return [];
  }
  try {
    const result = await chrome.storage.local.get(HISTORY_KEY);
    const raw = result[HISTORY_KEY];
    return Array.isArray(raw) ? (raw as HistoryEntry[]) : [];
  } catch (err) {
    console.warn('Pulsekey: failed to load history.', err);
    return [];
  }
}

/** Append a new detection entry to local history, deduplicating consecutive matches. */
export async function appendHistory(
  entry: HistoryEntry,
  maxEntries: number = DEFAULT_SETTINGS.maxHistory,
): Promise<HistoryEntry[]> {
  const existing = await loadHistory();
  const cap = Math.max(1, Math.min(200, Math.round(maxEntries)));

  const head = existing[0];
  const isDuplicateConsecutive =
    head !== undefined &&
    head.title === entry.title &&
    head.camelot === entry.camelot &&
    Math.abs(head.bpm - entry.bpm) < 0.8;

  const updated = isDuplicateConsecutive
    ? [entry, ...existing.slice(1)].slice(0, cap)
    : [entry, ...existing].slice(0, cap);

  if (hasLocalStorage()) {
    try {
      await chrome.storage.local.set({ [HISTORY_KEY]: updated });
    } catch (err) {
      console.warn('Pulsekey: failed to append history.', err);
    }
  }
  return updated;
}

/**
 * Insert or update a detection entry by `entry.id` so live refinement sharpens
 * a single row in place without creating duplicates. New entries are prepended
 * and capped at `maxEntries`.
 */
export async function upsertHistoryEntry(
  entry: HistoryEntry,
  maxEntries: number = DEFAULT_SETTINGS.maxHistory,
): Promise<HistoryEntry[]> {
  const existing = await loadHistory();
  const cap = Math.max(1, Math.min(200, Math.round(maxEntries)));
  const idx = existing.findIndex((item) => item.id === entry.id);

  const updated =
    idx >= 0
      ? existing.map((item, i) => (i === idx ? entry : item)).slice(0, cap)
      : [entry, ...existing].slice(0, cap);

  if (hasLocalStorage()) {
    try {
      await chrome.storage.local.set({ [HISTORY_KEY]: updated });
    } catch (err) {
      console.warn('Pulsekey: failed to upsert history entry.', err);
    }
  }
  return updated;
}

/** Delete a single history entry by ID and return the updated list. */
export async function removeHistoryEntry(id: string): Promise<HistoryEntry[]> {
  const existing = await loadHistory();
  const updated = existing.filter((item) => item.id !== id);

  if (hasLocalStorage()) {
    try {
      await chrome.storage.local.set({ [HISTORY_KEY]: updated });
    } catch (err) {
      console.warn('Pulsekey: failed to remove history entry.', err);
    }
  }
  return updated;
}

/** Clear all stored local detection history. */
export async function clearHistory(): Promise<void> {
  if (!hasLocalStorage()) {
    return;
  }
  try {
    await chrome.storage.local.remove(HISTORY_KEY);
  } catch (err) {
    console.warn('Pulsekey: failed to clear history.', err);
  }
}

/** Persist active extension state snapshot in `chrome.storage.session` when available. */
export async function saveSessionState(state: ExtensionState): Promise<void> {
  if (!hasSessionStorage()) {
    return;
  }
  try {
    await chrome.storage.session.set({ [SESSION_STATE_KEY]: state });
  } catch (err) {
    console.warn('Pulsekey: failed to save session state.', err);
  }
}

/** Restore extension state snapshot from `chrome.storage.session` when available. */
export async function loadSessionState(): Promise<ExtensionState | null> {
  if (!hasSessionStorage()) {
    return null;
  }
  try {
    const result = await chrome.storage.session.get(SESSION_STATE_KEY);
    const raw = result[SESSION_STATE_KEY];
    return raw && typeof raw === 'object' ? (raw as ExtensionState) : null;
  } catch (err) {
    console.warn('Pulsekey: failed to load session state.', err);
    return null;
  }
}
