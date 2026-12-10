import { useCallback, useEffect, useRef, useState } from 'react';

export interface CameraState {
  x: number;
  y: number;
  scale: number;
}

export interface CanvasBounds {
  width: number;
  height: number;
  minX: number;
  minY: number;
}

export interface CanvasSubRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const MIN_ZOOM = 0.28;
export const MAX_ZOOM = 2.4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface UseFluidCameraOptions {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  zoomLabelRef?: React.RefObject<HTMLElement | null>;
  onCameraFrame?: (cam: CameraState, viewportW: number, viewportH: number) => void;
}

/**
 * 120fps pan/zoom/focus camera controller with crisp vector re-rasterization.
 *
 * Uses GPU `translate3d` during active motion (drag, wheel glide, inertia) and
 * immediately releases `will-change` + snaps to 2D integer `translate(...) scale(...)`
 * on settle so Chromium re-rasterizes vector text & SVG natively at any zoom level
 * with zero bitmap upscaling blur.
 */
export function useFluidCamera({
  viewportRef,
  contentRef,
  zoomLabelRef,
  onCameraFrame
}: UseFluidCameraOptions) {
  const [isPanning, setIsPanning] = useState(false);

  const camRef = useRef<CameraState>({ x: 0, y: 0, scale: 1 });
  const targetRef = useRef<CameraState>({ x: 0, y: 0, scale: 1 });
  const velRef = useRef<{ vx: number; vy: number }>({ vx: 0, vy: 0 });
  const modeRef = useRef<'idle' | 'dragging' | 'glide' | 'inertia'>('idle');
  const rafRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);
  const didPanRef = useRef(false);
  const hasUserMovedRef = useRef(false);
  const onFrameRef = useRef(onCameraFrame);
  onFrameRef.current = onCameraFrame;

  const paint = useCallback(
    (settled = modeRef.current === 'idle') => {
      const cam = camRef.current;
      const content = contentRef.current;
      const vp = viewportRef.current;

      if (content) {
        if (settled) {
          // Drop 3D texture pinning so Chromium re-rasterizes text & SVG crisply at zoomed DPR
          content.style.willChange = 'auto';
          content.style.transform = `translate(${Math.round(cam.x)}px, ${Math.round(cam.y)}px) scale(${Number(
            cam.scale.toFixed(4)
          )})`;
        } else {
          content.style.willChange = 'transform';
          content.style.transform = `translate3d(${cam.x.toFixed(2)}px, ${cam.y.toFixed(2)}px, 0) scale(${cam.scale.toFixed(4)})`;
        }
      }
      if (vp) {
        const gridStep = Math.max(12, Math.min(48, 24 * cam.scale));
        vp.style.setProperty('--grid-size', `${gridStep.toFixed(2)}px`);
        vp.style.setProperty('--grid-x', `${(cam.x % gridStep).toFixed(2)}px`);
        vp.style.setProperty('--grid-y', `${(cam.y % gridStep).toFixed(2)}px`);
      }
      if (zoomLabelRef?.current) {
        zoomLabelRef.current.textContent = `${Math.round(cam.scale * 100)}%`;
      }
      if (onFrameRef.current && vp) {
        onFrameRef.current(cam, vp.clientWidth, vp.clientHeight);
      }
    },
    [contentRef, viewportRef, zoomLabelRef]
  );

  const stopLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    lastTsRef.current = 0;
  }, []);

  const tick = useCallback(
    (ts: number) => {
      rafRef.current = 0;
      const dt = lastTsRef.current ? Math.min(0.05, (ts - lastTsRef.current) / 1000) : 1 / 60;
      lastTsRef.current = ts;

      const cam = camRef.current;
      const mode = modeRef.current;

      if (mode === 'glide') {
        const target = targetRef.current;
        const alpha = prefersReducedMotion() ? 1 : 1 - Math.exp(-16 * dt);
        cam.x += (target.x - cam.x) * alpha;
        cam.y += (target.y - cam.y) * alpha;
        cam.scale += (target.scale - cam.scale) * alpha;

        const done =
          Math.abs(target.x - cam.x) < 0.25 &&
          Math.abs(target.y - cam.y) < 0.25 &&
          Math.abs(target.scale - cam.scale) < 0.0008;

        if (done) {
          cam.x = target.x;
          cam.y = target.y;
          cam.scale = target.scale;
          modeRef.current = 'idle';
          paint(true);
          lastTsRef.current = 0;
          return;
        }
        paint(false);
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      if (mode === 'inertia') {
        const vel = velRef.current;
        if (prefersReducedMotion()) {
          vel.vx = 0;
          vel.vy = 0;
          modeRef.current = 'idle';
          paint(true);
          lastTsRef.current = 0;
          return;
        }
        const decay = Math.exp(-13.5 * dt);
        cam.x += vel.vx * dt;
        cam.y += vel.vy * dt;
        vel.vx *= decay;
        vel.vy *= decay;
        targetRef.current = { ...cam };

        if (Math.hypot(vel.vx, vel.vy) < 12) {
          vel.vx = 0;
          vel.vy = 0;
          modeRef.current = 'idle';
          paint(true);
          lastTsRef.current = 0;
          return;
        }
        paint(false);
        rafRef.current = requestAnimationFrame(tick);
        return;
      }

      lastTsRef.current = 0;
    },
    [paint]
  );

  const ensureLoop = useCallback(() => {
    if (!rafRef.current) {
      lastTsRef.current = 0;
      rafRef.current = requestAnimationFrame(tick);
    }
  }, [tick]);

  const setImmediate = useCallback(
    (next: CameraState) => {
      stopLoop();
      modeRef.current = 'idle';
      velRef.current = { vx: 0, vy: 0 };
      camRef.current = { ...next };
      targetRef.current = { ...next };
      paint(true);
    },
    [paint, stopLoop]
  );

  const glideTo = useCallback(
    (next: CameraState, animate = true) => {
      if (!animate || prefersReducedMotion()) {
        setImmediate(next);
        return;
      }
      velRef.current = { vx: 0, vy: 0 };
      targetRef.current = { ...next };
      modeRef.current = 'glide';
      ensureLoop();
    },
    [ensureLoop, setImmediate]
  );

  const fitRect = useCallback(
    (
      rect: CanvasSubRect,
      options: { animate?: boolean; insetRight?: number; maxScale?: number } = {}
    ) => {
      const vp = viewportRef.current;
      if (!vp || rect.width <= 0 || rect.height <= 0) return;
      const insetRight = options.insetRight ?? 0;
      const availW = Math.max(200, vp.clientWidth - insetRight);
      const availH = Math.max(180, vp.clientHeight);
      const scale = clamp(
        Math.min(availW / rect.width, availH / rect.height),
        MIN_ZOOM,
        options.maxScale ?? 1.08
      );
      const x = (availW - rect.width * scale) / 2 - rect.x * scale;
      const y = (availH - rect.height * scale) / 2 - rect.y * scale;
      glideTo({ x, y, scale }, options.animate ?? true);
    },
    [glideTo, viewportRef]
  );

  const fitToView = useCallback(
    (bounds: CanvasBounds, options: { animate?: boolean; insetRight?: number; maxScale?: number } = {}) => {
      fitRect({ x: 0, y: 0, width: bounds.width, height: bounds.height }, options);
    },
    [fitRect]
  );

  const focusCanvasPoint = useCallback(
    (
      canvasX: number,
      canvasY: number,
      options: { minScale?: number; insetRight?: number; animate?: boolean } = {}
    ) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const insetRight = options.insetRight ?? 0;
      const availW = Math.max(200, vp.clientWidth - insetRight);
      const availH = Math.max(180, vp.clientHeight);
      const baseScale = modeRef.current === 'glide' ? targetRef.current.scale : camRef.current.scale;
      const nextScale = clamp(Math.max(baseScale, options.minScale ?? 0.94), MIN_ZOOM, 1.35);
      const x = availW / 2 - canvasX * nextScale;
      const y = availH / 2 - canvasY * nextScale;
      glideTo({ x, y, scale: nextScale }, options.animate ?? true);
    },
    [glideTo, viewportRef]
  );

  const zoomAt = useCallback(
    (factor: number, px?: number, py?: number, animate = true) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const cx = px ?? rect.width / 2;
      const cy = py ?? rect.height / 2;
      const base = modeRef.current === 'glide' ? targetRef.current : camRef.current;
      const nextScale = clamp(base.scale * factor, MIN_ZOOM, MAX_ZOOM);
      const ratio = nextScale / base.scale;
      const next: CameraState = {
        scale: nextScale,
        x: cx - ratio * (cx - base.x),
        y: cy - ratio * (cy - base.y)
      };
      hasUserMovedRef.current = true;
      glideTo(next, animate);
    },
    [glideTo, viewportRef]
  );

  const resetZoom = useCallback(
    (bounds: CanvasBounds, insetRight = 0) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const availW = Math.max(200, vp.clientWidth - insetRight);
      const availH = Math.max(180, vp.clientHeight);
      glideTo(
        {
          scale: 1,
          x: (availW - bounds.width) / 2,
          y: (availH - bounds.height) / 2
        },
        true
      );
    },
    [glideTo, viewportRef]
  );

  const panToCanvasCenter = useCallback(
    (canvasX: number, canvasY: number, animate = false) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const scale = camRef.current.scale;
      const x = vp.clientWidth / 2 - canvasX * scale;
      const y = vp.clientHeight / 2 - canvasY * scale;
      hasUserMovedRef.current = true;
      if (animate) glideTo({ x, y, scale }, true);
      else setImmediate({ x, y, scale });
    },
    [glideTo, setImmediate, viewportRef]
  );

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      const sensitivity = e.ctrlKey ? 0.0065 : 0.0014;
      const clampedDelta = clamp(e.deltaY, -160, 160);
      const factor = Math.exp(-clampedDelta * sensitivity);
      zoomAt(factor, px, py, true);
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [viewportRef, zoomAt]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => paint());
    ro.observe(vp);
    return () => ro.disconnect();
  }, [paint, viewportRef]);

  const cleanupDragRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      stopLoop();
    };
  }, [stopLoop]);

  const startPan = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0 && e.button !== 1) return;
      cleanupDragRef.current?.();
      stopLoop();

      didPanRef.current = false;
      modeRef.current = 'dragging';
      velRef.current = { vx: 0, vy: 0 };

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = camRef.current.x;
      const origY = camRef.current.y;

      const samples: Array<{ x: number; y: number; t: number }> = [
        { x: startX, y: startY, t: performance.now() }
      ];

      setIsPanning(true);

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!didPanRef.current && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
          didPanRef.current = true;
          hasUserMovedRef.current = true;
        }
        camRef.current.x = origX + dx;
        camRef.current.y = origY + dy;
        targetRef.current = { ...camRef.current };
        paint(false);

        const now = performance.now();
        samples.push({ x: ev.clientX, y: ev.clientY, t: now });
        while (samples.length > 5 && now - samples[0].t > 90) {
          samples.shift();
        }
      };

      const onUp = () => {
        setIsPanning(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        cleanupDragRef.current = null;

        const now = performance.now();
        const recent = samples.filter((s) => now - s.t <= 85);
        if (didPanRef.current && recent.length >= 2) {
          const first = recent[0];
          const last = recent[recent.length - 1];
          const dtSec = Math.max(0.012, (last.t - first.t) / 1000);
          const vx = clamp((last.x - first.x) / dtSec, -1800, 1800);
          const vy = clamp((last.y - first.y) / dtSec, -1800, 1800);
          if (Math.hypot(vx, vy) > 95) {
            velRef.current = { vx: vx * 0.55, vy: vy * 0.55 };
            modeRef.current = 'inertia';
            ensureLoop();
            return;
          }
        }
        modeRef.current = 'idle';
        paint(true);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      cleanupDragRef.current = onUp;
    },
    [ensureLoop, paint, stopLoop]
  );

  return {
    isPanning,
    didPanRef,
    hasUserMovedRef,
    camRef,
    startPan,
    fitToView,
    fitRect,
    focusCanvasPoint,
    zoomAt,
    resetZoom,
    panToCanvasCenter,
    paint
  };
}
