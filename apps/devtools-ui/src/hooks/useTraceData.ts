import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  fetchTraceDetail,
  fetchTraceLogs,
  fetchTraceWaterfall,
  TraceDetail,
  TraceLogEntry,
  TraceWaterfall
} from '../api/client';
import { isLocalInspector } from '../config';

interface CachedTraceBundle {
  detail: TraceDetail | null;
  waterfall: TraceWaterfall | null;
  logs: TraceLogEntry[];
}

const MAX_CACHE_ENTRIES = 20;

/**
 * Lazily loads full trace detail, waterfall timeline, and structured logs for
 * the selected trace in standalone mode, with LRU caching and abort safety.
 * Skips standalone-only endpoints cleanly when running in local inspector mode.
 */
export function useTraceData(traceId: string | null) {
  const cacheRef = useRef<Map<string, CachedTraceBundle>>(new Map());
  const [detail, setDetail] = useState<TraceDetail | null>(null);
  const [waterfall, setWaterfall] = useState<TraceWaterfall | null>(null);
  const [logs, setLogs] = useState<TraceLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => {
    if (!traceId) return;
    cacheRef.current.delete(traceId);
    setReloadToken((n) => n + 1);
  }, [traceId]);

  useEffect(() => {
    if (!traceId || isLocalInspector) {
      setDetail(null);
      setWaterfall(null);
      setLogs([]);
      setLoading(false);
      setError(null);
      return;
    }

    const cached = cacheRef.current.get(traceId);
    if (cached) {
      // Refresh LRU order
      cacheRef.current.delete(traceId);
      cacheRef.current.set(traceId, cached);
      setDetail(cached.detail);
      setWaterfall(cached.waterfall);
      setLogs(cached.logs);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.allSettled([
      fetchTraceDetail(traceId, controller.signal),
      fetchTraceWaterfall(traceId, controller.signal),
      fetchTraceLogs(traceId, {}, controller.signal)
    ]).then(([detailRes, waterfallRes, logsRes]) => {
      if (controller.signal.aborted) return;

      const nextDetail = detailRes.status === 'fulfilled' ? detailRes.value : null;
      const nextWaterfall = waterfallRes.status === 'fulfilled' ? waterfallRes.value : null;
      const nextLogs =
        logsRes.status === 'fulfilled'
          ? logsRes.value.logs
          : nextDetail?.logs || [];

      if (!nextDetail && !nextWaterfall && logsRes.status === 'rejected') {
        const reason = detailRes.status === 'rejected' ? detailRes.reason : waterfallRes.status === 'rejected' ? waterfallRes.reason : null;
        const msg =
          reason instanceof ApiError
            ? reason.detail || reason.message
            : 'Could not load trace telemetry';
        setError(msg);
        setDetail(null);
        setWaterfall(null);
        setLogs([]);
      } else {
        const bundle: CachedTraceBundle = {
          detail: nextDetail,
          waterfall: nextWaterfall,
          logs: nextLogs
        };
        if (cacheRef.current.size >= MAX_CACHE_ENTRIES) {
          const oldest = cacheRef.current.keys().next().value;
          if (oldest) cacheRef.current.delete(oldest);
        }
        cacheRef.current.set(traceId, bundle);
        setDetail(nextDetail);
        setWaterfall(nextWaterfall);
        setLogs(nextLogs);
        setError(null);
      }
      setLoading(false);
    });

    return () => {
      controller.abort();
    };
  }, [traceId, reloadToken]);

  return {
    detail,
    waterfall,
    logs,
    loading,
    error,
    reload
  };
}
