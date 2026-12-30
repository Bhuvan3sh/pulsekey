import type { JSX } from 'preact';

interface IconProps {
  className?: string;
}

const baseProps: JSX.SVGAttributes<SVGSVGElement> = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': 1.5,
  'stroke-linecap': 'square',
  'stroke-linejoin': 'miter',
  'aria-hidden': true,
};

/** Flat geometric Pulsekey mark — three calibrated pulse bars. */
export function BrandMark({ className }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect x="2" y="6" width="2.5" height="6" fill="currentColor" />
      <rect x="6.75" y="2" width="2.5" height="12" fill="var(--accent)" />
      <rect x="11.5" y="5" width="2.5" height="7" fill="currentColor" />
    </svg>
  );
}

export function HistoryIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2.5 8A5.5 5.5 0 1 0 4.2 4" />
      <path d="M2.5 2.5V5.2H5.2" />
      <path d="M8 5.2V8.2L10.2 9.6" />
    </svg>
  );
}

export function SettingsIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M2 4.5H14" />
      <path d="M2 8H14" />
      <path d="M2 11.5H14" />
      <rect x="4.5" y="3" width="2.5" height="3" fill="var(--bg-chassis)" />
      <rect x="9.5" y="6.5" width="2.5" height="3" fill="var(--bg-chassis)" />
      <rect x="5.5" y="10" width="2.5" height="3" fill="var(--bg-chassis)" />
    </svg>
  );
}

export function RefreshIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M13 8A5 5 0 1 1 11.4 4.3" />
      <path d="M13 2.5V5.5H10" />
    </svg>
  );
}

export function CloseIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3.5 3.5L12.5 12.5" />
      <path d="M12.5 3.5L3.5 12.5" />
    </svg>
  );
}

export function CopyIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <rect x="5.5" y="5.5" width="8" height="8" />
      <path d="M10.5 5.5V2.5H2.5V10.5H5.5" />
    </svg>
  );
}

export function CheckIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 8.5L6.5 12L13 4.5" />
    </svg>
  );
}

export function PlayIcon({ className }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M4.5 3L13 8L4.5 13V3Z" />
    </svg>
  );
}

export function StopIcon({ className }: IconProps) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <rect x="4" y="4" width="8" height="8" />
    </svg>
  );
}

export function TapIcon({ className }: IconProps) {
  return (
    <svg {...baseProps} className={className}>
      <path d="M3 12.5H13" />
      <path d="M8 3.5V9.5" />
      <path d="M5.5 7L8 9.5L10.5 7" />
    </svg>
  );
}
