import { useLayoutEffect, useRef, useState } from 'react';

export interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
  count?: number;
  title?: string;
}

interface SegmentedControlProps<T extends string | number> {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'xs' | 'sm';
  fullWidth?: boolean;
  className?: string;
}

/**
 * Accessible segmented control with a GPU-composited sliding active thumb
 * (`transform: translate3d`) — zero overshoot, zero layout jitter.
 */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'sm',
  fullWidth = false,
  className = ''
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<T, HTMLButtonElement>>(new Map());
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false
  });

  useLayoutEffect(() => {
    const measure = () => {
      const el = itemRefs.current.get(value);
      const container = containerRef.current;
      if (!el || !container) return;
      setThumb({
        left: el.offsetLeft,
        width: el.offsetWidth,
        ready: true
      });
    };

    measure();
    if (typeof ResizeObserver === 'undefined' || !containerRef.current) return;
    const ro = new ResizeObserver(measure);
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [value, options]);

  const padClass = size === 'xs' ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs';

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center p-0.5 rounded-lg bg-earth-subtle border border-earth-border select-none ${
        fullWidth ? 'w-full' : ''
      } ${className}`}
    >
      {thumb.ready && (
        <div
          aria-hidden="true"
          className="absolute top-0.5 bottom-0.5 left-0 rounded-md bg-earth-accent shadow-[0_1px_2px_rgba(45,36,27,0.14)] pointer-events-none"
          style={{
            width: thumb.width,
            transform: `translate3d(${thumb.left}px, 0, 0)`,
            transition:
              'transform 180ms var(--ease-fluid), width 180ms var(--ease-fluid)'
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            ref={(node) => {
              if (node) itemRefs.current.set(opt.value, node);
              else itemRefs.current.delete(opt.value);
            }}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-md font-medium cursor-pointer transition-colors duration-150 ${padClass} ${
              fullWidth ? 'flex-1' : ''
            } ${active ? 'text-white' : 'text-earth-secondary hover:text-earth-text'}`}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span
                className={`font-mono text-[10px] tabular-nums ${
                  active ? 'text-white/80' : 'text-earth-muted'
                }`}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
