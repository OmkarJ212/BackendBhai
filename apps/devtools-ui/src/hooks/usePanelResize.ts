import { useCallback, useEffect, useRef, useState } from 'react';

interface UsePanelResizeOptions {
  cssVar: string;
  storageKey: string;
  defaultSize: number;
  min: number;
  max: number;
  axis: 'x' | 'y';
  invert?: boolean;
  targetRef: React.RefObject<HTMLElement | null>;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return clamp(parsed, min, max);
  } catch {
    // storage unavailable
  }
  return fallback;
}

/**
 * 120fps RAF-driven panel resizer that mutates a CSS custom property directly
 * during pointer drag (zero React re-renders per pixel) and commits final size
 * on pointerup.
 */
export function usePanelResize({
  cssVar,
  storageKey,
  defaultSize,
  min,
  max,
  axis,
  invert = false,
  targetRef
}: UsePanelResizeOptions) {
  const [size, setSize] = useState<number>(() => readStoredNumber(storageKey, defaultSize, min, max));
  const [isResizing, setIsResizing] = useState(false);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    const el = targetRef.current;
    if (el) {
      el.style.setProperty(cssVar, `${size}px`);
    }
  }, [cssVar, size, targetRef]);

  const cleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => { cleanupRef.current?.(); }, []);

  const startResize = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      cleanupRef.current?.();

      const startCoord = axis === 'x' ? e.clientX : e.clientY;
      const startSize = sizeRef.current;
      let latestSize = startSize;
      let rafId = 0;

      setIsResizing(true);
      document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';

      const apply = () => {
        rafId = 0;
        const el = targetRef.current;
        if (el) el.style.setProperty(cssVar, `${latestSize}px`);
      };

      const onMove = (ev: PointerEvent) => {
        const currentCoord = axis === 'x' ? ev.clientX : ev.clientY;
        const delta = (currentCoord - startCoord) * (invert ? -1 : 1);
        latestSize = Math.round(clamp(startSize + delta, min, max));
        if (!rafId) rafId = requestAnimationFrame(apply);
      };

      const onUp = () => {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        const el = targetRef.current;
        if (el) el.style.setProperty(cssVar, `${latestSize}px`);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        setIsResizing(false);
        sizeRef.current = latestSize;
        setSize(latestSize);
        try {
          window.localStorage.setItem(storageKey, String(latestSize));
        } catch {
          // ignore
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        cleanupRef.current = null;
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      cleanupRef.current = onUp;
    },
    [axis, cssVar, invert, max, min, storageKey, targetRef]
  );

  return { size, isResizing, startResize };
}
