import { useEffect, useRef } from 'preact/hooks';
import type {
  AccidentalPref,
  NotationPref,
  PulsekeySettings,
  ThemePref,
} from '../../../shared/types';
import { CloseIcon } from './Icons';

interface SettingsDrawerProps {
  settings: PulsekeySettings;
  onChange: (patch: Partial<PulsekeySettings>) => void;
  onClose: () => void;
}

const WINDOW_OPTIONS: ReadonlyArray<PulsekeySettings['windowSeconds']> = [12, 15, 24, 30, 45];

interface SwitchRowProps {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onToggle: () => void;
}

function SwitchRow({ id, label, hint, checked, onToggle }: SwitchRowProps) {
  return (
    <div class="setting-row">
      <div class="setting-label-group">
        <label htmlFor={id} class="setting-label">
          {label}
        </label>
        {hint && <span class="setting-hint">{hint}</span>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        class="switch"
        onClick={onToggle}
      >
        <span class="switch-thumb" />
      </button>
    </div>
  );
}

export function SettingsDrawer({ settings, onChange, onClose }: SettingsDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeBtnRef.current?.focus();
  }, []);

  const notationOptions: ReadonlyArray<{ value: NotationPref; label: string }> = [
    { value: 'camelot', label: 'Camelot' },
    { value: 'open_key', label: 'Open Key' },
    { value: 'standard', label: 'Standard' },
  ];

  const accidentalOptions: ReadonlyArray<{ value: AccidentalPref; label: string }> = [
    { value: 'sharps', label: 'Sharps' },
    { value: 'flats', label: 'Flats' },
  ];

  const themeOptions: ReadonlyArray<{ value: ThemePref; label: string }> = [
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
    { value: 'system', label: 'System' },
  ];

  return (
    <section class="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <header class="drawer-header">
        <h2 id="settings-title" class="drawer-title">
          Settings
        </h2>
        <button
          ref={closeBtnRef}
          type="button"
          class="icon-btn"
          aria-label="Close settings"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>

      <div class="drawer-body">
        <div class="setting-row">
          <span class="setting-label">Notation</span>
          <div class="seg-group" role="group" aria-label="Key notation">
            {notationOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                class="seg-btn"
                aria-pressed={settings.notation === opt.value}
                onClick={() => onChange({ notation: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-label">Accidentals</span>
          <div class="seg-group" role="group" aria-label="Accidentals">
            {accidentalOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                class="seg-btn"
                aria-pressed={settings.accidentals === opt.value}
                onClick={() => onChange({ accidentals: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-label">BPM decimals</span>
          <div class="seg-group" role="group" aria-label="BPM decimal places">
            <button
              type="button"
              class="seg-btn"
              aria-pressed={settings.bpmDecimals === 0}
              onClick={() => onChange({ bpmDecimals: 0 })}
            >
              0
            </button>
            <button
              type="button"
              class="seg-btn"
              aria-pressed={settings.bpmDecimals === 1}
              onClick={() => onChange({ bpmDecimals: 1 })}
            >
              1
            </button>
          </div>
        </div>

        <div class="setting-row">
          <span class="setting-label">Theme</span>
          <div class="seg-group" role="group" aria-label="Color theme">
            {themeOptions.map((opt) => (
              <button
                key={opt.value}
                type="button"
                class="seg-btn"
                aria-pressed={settings.theme === opt.value}
                onClick={() => onChange({ theme: opt.value })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div class="setting-row">
          <label htmlFor="window-seconds" class="setting-label">
            Analysis window
          </label>
          <select
            id="window-seconds"
            class="select-input"
            value={settings.windowSeconds}
            onChange={(e) => {
              const next = Number(
                (e.currentTarget as HTMLSelectElement).value,
              ) as PulsekeySettings['windowSeconds'];
              if (WINDOW_OPTIONS.includes(next)) {
                onChange({ windowSeconds: next });
              }
            }}
          >
            {WINDOW_OPTIONS.map((sec) => (
              <option key={sec} value={sec}>
                {sec}s
              </option>
            ))}
          </select>
        </div>

        <div class="drawer-divider" />

        <SwitchRow
          id="toggle-badge"
          label="Toolbar BPM badge"
          hint="Shows rounded tempo on the icon"
          checked={settings.showBadge}
          onToggle={() => onChange({ showBadge: !settings.showBadge })}
        />

        <SwitchRow
          id="toggle-low-power"
          label="Low-power mode"
          hint="Longer intervals, lighter DSP"
          checked={settings.lowPowerMode}
          onToggle={() => onChange({ lowPowerMode: !settings.lowPowerMode })}
        />

        <SwitchRow
          id="toggle-overlay"
          label="Floating overlay"
          hint="Shows track info on music sites"
          checked={settings.showFloatingOverlay}
          onToggle={() => onChange({ showFloatingOverlay: !settings.showFloatingOverlay })}
        />

        <SwitchRow
          id="toggle-history"
          label="Keep local history"
          hint="Stored only in this browser"
          checked={settings.keepHistory}
          onToggle={() => onChange({ keepHistory: !settings.keepHistory })}
        />
      </div>
    </section>
  );
}
