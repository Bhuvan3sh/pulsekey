import { useEffect, useRef } from 'preact/hooks';
import type { HistoryEntry, NotationPref } from '../../../shared/types';
import { getMixCompatibility } from '../../../shared/key-notation';
import { CloseIcon } from './Icons';

interface HistoryDrawerProps {
  entries: HistoryEntry[];
  notation: NotationPref;
  bpmDecimals: 0 | 1;
  currentBpm: number | null;
  currentCamelot: string | null;
  onDeleteEntry: (id: string) => void;
  onClear: () => void;
  onClose: () => void;
}

function entryCode(entry: HistoryEntry, notation: NotationPref): string {
  if (notation === 'open_key') return entry.openKey;
  if (notation === 'standard') return entry.keyLabel.replace(' major', '').replace(' minor', 'm');
  return entry.camelot;
}

function formatTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function HistoryDrawer({
  entries,
  notation,
  bpmDecimals,
  currentBpm,
  currentCamelot,
  onDeleteEntry,
  onClear,
  onClose,
}: HistoryDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeBtnRef.current?.focus();
  }, []);

  const hasCurrentRef =
    currentCamelot !== null && currentBpm !== null && Number.isFinite(currentBpm) && currentBpm > 0;

  return (
    <section class="drawer" role="dialog" aria-modal="true" aria-labelledby="history-title">
      <header class="drawer-header">
        <h2 id="history-title" class="drawer-title">
          History
        </h2>
        <button
          ref={closeBtnRef}
          type="button"
          class="icon-btn"
          aria-label="Close history"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>

      {hasCurrentRef && (
        <div class="history-legend" aria-label="Mix compatibility reference">
          <span>
            vs {currentBpm.toFixed(bpmDecimals)} · {currentCamelot}
          </span>
          <span class="history-legend-keys">
            <span class="history-legend-item">
              <span class="match-swatch" data-match="green" aria-hidden="true" />
              <span>Mix</span>
            </span>
            <span class="history-legend-item">
              <span class="match-swatch" data-match="yellow" aria-hidden="true" />
              <span>Same key</span>
            </span>
          </span>
        </div>
      )}

      <div class="drawer-body">
        {entries.length === 0 ? (
          <div class="history-empty">No detections saved yet</div>
        ) : (
          <div class="history-list" role="list" aria-label="Recent detections">
            {entries.map((entry) => {
              const code = entryCode(entry, notation);
              const time = formatTime(entry.timestamp);
              const match = hasCurrentRef
                ? getMixCompatibility(entry.camelot, entry.bpm, currentCamelot, currentBpm)
                : null;
              const matchLevel = match && match.level !== 'none' ? match.level : undefined;
              const stampAriaLabel =
                match?.level === 'green'
                  ? `${code}, compatible mix`
                  : match?.level === 'yellow'
                    ? `${code}, same key`
                    : code;
              const rowTitle = entry.title || 'Untitled tab';

              return (
                <div key={entry.id} class="history-item" role="listitem" title={match?.reason}>
                  <div class="history-meta">
                    <span class="history-title" title={rowTitle}>
                      {rowTitle}
                    </span>
                    <span class="history-key">
                      {entry.keyLabel}
                      {time ? ` · ${time}` : ''}
                    </span>
                  </div>
                  <span class="history-bpm">{entry.bpm.toFixed(bpmDecimals)}</span>
                  <span
                    class="code-stamp code-stamp-sm"
                    data-match={matchLevel}
                    title={match?.reason}
                    aria-label={stampAriaLabel}
                  >
                    {code}
                  </span>
                  <button
                    type="button"
                    class="history-remove-btn"
                    aria-label={`Remove ${rowTitle}`}
                    title="Remove entry"
                    onClick={() => onDeleteEntry(entry.id)}
                  >
                    <CloseIcon />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <footer class="drawer-footer">
        <span class="drawer-footer-note">
          {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
        </span>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          disabled={entries.length === 0}
          onClick={onClear}
        >
          Clear history
        </button>
      </footer>
    </section>
  );
}
