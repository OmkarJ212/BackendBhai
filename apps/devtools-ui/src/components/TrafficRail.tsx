import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowUp,
  Pause,
  Play,
  RefreshCw,
  Search,
  Server,
  X
} from 'lucide-react';
import { RequestSummary, RequestsPagination } from '../api/client';
import { isLocalInspector, PlatformConfig } from '../config';
import { SegmentedControl } from './SegmentedControl';
import { PlatformConfigPopover } from './PlatformConfigPopover';

export type StatusFilter = 'all' | 'error' | 'success';

const SLOW_THRESHOLDS = [
  { label: 'Any speed', value: 0 },
  { label: '> 100ms', value: 100 },
  { label: '> 500ms', value: 500 },
  { label: '> 1s', value: 1000 },
  { label: '> 3s', value: 3000 }
];

function formatMs(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value}ms`;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

interface TrafficRailProps {
  requests: RequestSummary[];
  filteredRequests: RequestSummary[];
  selectedTraceId: string | null;
  searchQuery: string;
  statusFilter: StatusFilter;
  slowerThanMs: number;
  methodFilter: Set<string>;
  serviceFilter: string | null;
  observedMethods: string[];
  activeFilterCount: number;
  loadError: string | null;
  pagination: RequestsPagination | null;
  loadingMore: boolean;
  isPaused: boolean;
  bufferedCount: number;
  recentArrivalIds: Set<string>;
  connection: {
    isConnected: boolean;
    isReconnecting: boolean;
    reconnectAttempts: number;
    latencyMs: number | null;
    reconnectNow: () => void;
  };
  platformConfig: PlatformConfig | null;
  platformConfigLoading: boolean;
  searchInputRef: React.RefObject<HTMLInputElement>;
  isResizing: boolean;
  onStartResize: (e: React.PointerEvent) => void;
  onSearchChange: (q: string) => void;
  onStatusFilterChange: (s: StatusFilter) => void;
  onSlowerThanChange: (ms: number) => void;
  onToggleMethod: (method: string) => void;
  onClearServiceFilter: () => void;
  onClearFilters: () => void;
  onSelectRequest: (traceId: string) => void;
  onTogglePause: () => void;
  onFlushBuffer: () => void;
  onLoadMore: () => void;
  onListScrollStateChange: (scrolledDown: boolean) => void;
}

export const TrafficRail = React.memo(function TrafficRail({
  requests,
  filteredRequests,
  selectedTraceId,
  searchQuery,
  statusFilter,
  slowerThanMs,
  methodFilter,
  serviceFilter,
  observedMethods,
  activeFilterCount,
  loadError,
  pagination,
  loadingMore,
  isPaused,
  bufferedCount,
  recentArrivalIds,
  connection,
  platformConfig,
  platformConfigLoading,
  searchInputRef,
  isResizing,
  onStartResize,
  onSearchChange,
  onStatusFilterChange,
  onSlowerThanChange,
  onToggleMethod,
  onClearServiceFilter,
  onClearFilters,
  onSelectRequest,
  onTogglePause,
  onFlushBuffer,
  onLoadMore,
  onListScrollStateChange
}: TrafficRailProps) {
  const [configOpen, setConfigOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const scrolledDownRef = useRef(false);

  const errorCount = useMemo(() => requests.filter((r) => r.hasError).length, [requests]);
  const maxDuration = useMemo(() => {
    let max = 1;
    for (const r of filteredRequests) {
      if (r.durationMs && r.durationMs > max) max = r.durationMs;
    }
    return max;
  }, [filteredRequests]);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const isDown = el.scrollTop > 28;
    if (isDown !== scrolledDownRef.current) {
      scrolledDownRef.current = isDown;
      onListScrollStateChange(isDown);
    }
  }, [onListScrollStateChange]);

  const handleShowBuffered = useCallback(() => {
    onFlushBuffer();
    if (listRef.current) {
      listRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [onFlushBuffer]);

  // Keep selected row smoothly visible when navigating via keyboard arrows
  useEffect(() => {
    if (!selectedTraceId || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-trace-row="${CSS.escape(selectedTraceId)}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [selectedTraceId]);

  const hasMore = Boolean(pagination && pagination.page < pagination.totalPages);

  return (
    <aside
      data-resizing={isResizing}
      className="sidebar-rail relative bg-earth-surface border-r border-earth-border flex flex-col shrink-0 z-20 select-none"
    >
      {/* Brand & Live Stream Header */}
      <div className="px-4 h-14 border-b border-earth-border flex items-center gap-2.5 shrink-0">
        <div className="w-7 h-7 bg-earth-accent rounded-lg flex items-center justify-center shadow-[0_1px_2px_rgba(45,36,27,0.16)] shrink-0">
          <Activity className="w-4 h-4 text-white stroke-[2]" />
        </div>
        <div className="min-w-0">
          <div className="font-semibold text-[15px] text-earth-text tracking-tight leading-tight">
            BackendBhai
          </div>
          {isLocalInspector && (
            <div className="text-[10px] font-mono text-earth-muted leading-none mt-0.5">
              local inspector
            </div>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {connection.isConnected ? (
            <span
              title={`Live telemetry stream active${
                connection.latencyMs !== null ? ` · ${connection.latencyMs}ms ping` : ''
              }`}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-earth-success/10 text-[11px] text-earth-success font-medium tabular-nums"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-earth-success" />
              <span>Live</span>
              {connection.latencyMs !== null && (
                <span className="font-mono text-[10px] opacity-80">{connection.latencyMs}ms</span>
              )}
            </span>
          ) : connection.isReconnecting ? (
            <button
              type="button"
              onClick={connection.reconnectNow}
              title={`Reconnecting (attempt #${connection.reconnectAttempts}). Click to retry now`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-earth-warning/12 text-[11px] text-earth-warning font-medium cursor-pointer"
            >
              <RefreshCw className="w-3 h-3 animate-spin" />
              <span>Retry</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={connection.reconnectNow}
              title="Stream disconnected. Click to reconnect"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-earth-subtle border border-earth-border text-[11px] text-earth-secondary hover:text-earth-text font-medium cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-earth-muted" />
              <span>Offline</span>
            </button>
          )}

          <button
            type="button"
            onClick={onTogglePause}
            title={isPaused ? 'Resume live traffic updates' : 'Pause live traffic list updates'}
            aria-label={isPaused ? 'Resume live traffic' : 'Pause live traffic'}
            className={`btn-tactile w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer ${
              isPaused
                ? 'bg-earth-accent text-white border-earth-accent'
                : 'bg-earth-surface border-earth-border text-earth-secondary hover:text-earth-text hover:bg-earth-subtle'
            }`}
          >
            {isPaused ? <Play className="w-3.5 h-3.5 fill-current" /> : <Pause className="w-3.5 h-3.5" />}
          </button>

          {!isLocalInspector && (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setConfigOpen((o) => !o)}
              title="Platform runtime & OTLP endpoints"
              aria-label="Platform runtime configuration"
              className={`btn-tactile w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer ${
                configOpen
                  ? 'bg-earth-subtle border-earth-accent/50 text-earth-accent'
                  : 'bg-earth-surface border-earth-border text-earth-secondary hover:text-earth-text hover:bg-earth-subtle'
              }`}
            >
              <Server className="w-3.5 h-3.5 stroke-[1.75]" />
            </button>
          )}
        </div>
      </div>

      {configOpen && !isLocalInspector && (
        <PlatformConfigPopover
          config={platformConfig}
          loading={platformConfigLoading}
          onClose={() => setConfigOpen(false)}
        />
      )}

      {/* Search & Filter Controls */}
      <div className="px-4 pt-3 pb-3 space-y-2.5 border-b border-earth-border shrink-0">
        <div className="relative flex items-center w-full h-9 rounded-lg border border-earth-border bg-earth-base focus-within:bg-earth-surface focus-within:border-earth-accent focus-within:ring-2 focus-within:ring-earth-accent/15 transition-colors">
          <Search className="w-3.5 h-3.5 text-earth-muted ml-2.5 shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Search paths, services, trace IDs"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full h-full px-2 text-xs text-earth-text placeholder:text-earth-muted bg-transparent outline-none select-text"
          />
          {searchQuery ? (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="mr-1.5 p-1 rounded text-earth-muted hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <kbd className="mr-2 px-1.5 py-0.5 rounded bg-earth-surface border border-earth-border font-mono text-[10px] text-earth-muted">
              /
            </kbd>
          )}
        </div>

        <SegmentedControl<StatusFilter>
          ariaLabel="Filter requests by status"
          size="xs"
          fullWidth
          value={statusFilter}
          onChange={onStatusFilterChange}
          options={[
            { value: 'all', label: 'All', count: requests.length },
            { value: 'error', label: 'Failed', count: errorCount > 0 ? errorCount : undefined },
            { value: 'success', label: 'OK' }
          ]}
        />

        <div className="flex items-center gap-1.5">
          <select
            aria-label="Filter by minimum duration"
            value={slowerThanMs}
            onChange={(e) => onSlowerThanChange(Number(e.target.value))}
            className={`flex-1 h-7 px-2 rounded-md text-[11px] font-medium border cursor-pointer outline-none transition-colors ${
              slowerThanMs > 0
                ? 'bg-earth-accent text-white border-earth-accent'
                : 'bg-earth-surface text-earth-secondary border-earth-border hover:border-earth-border-strong'
            }`}
          >
            {SLOW_THRESHOLDS.map((t) => (
              <option key={t.value} value={t.value} className="text-earth-text bg-earth-surface">
                {t.value === 0 ? t.label : `Slower than ${t.label.replace('> ', '')}`}
              </option>
            ))}
          </select>

          {(activeFilterCount > 0 || searchQuery || serviceFilter) && (
            <button
              type="button"
              onClick={onClearFilters}
              className="btn-tactile h-7 px-2 rounded-md border border-earth-border bg-earth-subtle text-[11px] font-medium text-earth-secondary hover:text-earth-text cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>

        {(observedMethods.length > 0 || serviceFilter) && (
          <div className="flex flex-wrap items-center gap-1">
            {serviceFilter && (
              <button
                type="button"
                onClick={onClearServiceFilter}
                title="Remove service filter"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-mono font-medium bg-earth-accent text-white cursor-pointer"
              >
                <span>svc:{serviceFilter}</span>
                <X className="w-3 h-3" />
              </button>
            )}
            {observedMethods.map((m) => {
              const active = methodFilter.has(m);
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => onToggleMethod(m)}
                  className={`btn-tactile px-2 py-0.5 rounded-md font-mono text-[10.5px] font-medium border cursor-pointer ${
                    active
                      ? 'bg-earth-accent text-white border-earth-accent'
                      : 'bg-earth-surface text-earth-secondary border-earth-border hover:border-earth-accent/45 hover:text-earth-text'
                  }`}
                >
                  {m}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] text-earth-muted tabular-nums">
          <span>
            Showing {filteredRequests.length} of {pagination?.total ?? requests.length}
          </span>
          <span className="font-mono text-[10px]">↑↓ navigate</span>
        </div>
      </div>

      {/* Buffered Live Requests Pill (prevents list shift under cursor) */}
      {bufferedCount > 0 && (
        <div className="px-3 pt-2 shrink-0">
          <button
            type="button"
            onClick={handleShowBuffered}
            className="btn-tactile w-full py-1.5 px-3 rounded-lg bg-earth-accent text-white text-xs font-medium flex items-center justify-center gap-1.5 shadow-xs cursor-pointer hover:bg-earth-accent/92"
          >
            <ArrowUp className="w-3.5 h-3.5" />
            <span>
              {bufferedCount} new {bufferedCount === 1 ? 'request' : 'requests'} · Show
            </span>
          </button>
        </div>
      )}

      {/* Request List */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-2.5 py-2 space-y-1 min-h-0"
      >
        {filteredRequests.length === 0 && (
          <div className="px-3 py-8 text-xs text-earth-secondary leading-relaxed">
            {loadError ? (
              <>
                <div className="font-semibold text-earth-error mb-1">Platform unreachable</div>
                <p className="text-earth-muted">{loadError}</p>
              </>
            ) : requests.length === 0 ? (
              <>
                <div className="font-semibold text-earth-text mb-1">Waiting for telemetry</div>
                <p className="text-earth-muted">
                  {isLocalInspector
                    ? 'Send a request to your local app to inspect it here.'
                    : 'Connect a service and send traffic. Captured requests stream here live.'}
                </p>
              </>
            ) : (
              <>
                <div className="font-semibold text-earth-text mb-1">No matching requests</div>
                <p className="text-earth-muted">
                  {requests.length} captured, none match the active filters.
                </p>
              </>
            )}
          </div>
        )}

        {filteredRequests.map((req) => {
          const isSelected = selectedTraceId === req.traceId;
          const isError = req.hasError;
          const isSlow = !isError && (req.durationMs ?? 0) >= 1000;
          const isRecent = recentArrivalIds.has(req.traceId);
          const barPct = req.durationMs ? Math.max(4, Math.min(100, Math.round((req.durationMs / maxDuration) * 100))) : 0;

          return (
            <div
              key={req.traceId}
              data-trace-row={req.traceId}
              role="button"
              tabIndex={0}
              onClick={() => onSelectRequest(req.traceId)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectRequest(req.traceId);
                }
              }}
              className={`group relative px-2.5 py-2 rounded-lg cursor-pointer transition-colors duration-120 border ${
                isRecent && !isSelected ? 'row-arrive' : ''
              } ${
                isSelected
                  ? 'bg-earth-accent text-white border-earth-accent shadow-[0_2px_8px_rgba(92,64,51,0.22)]'
                  : 'border-transparent text-earth-text hover:bg-earth-subtle hover:border-earth-border/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${
                      isSelected
                        ? 'bg-white/18 text-white'
                        : isError
                        ? 'bg-earth-error/10 text-earth-error'
                        : isSlow
                        ? 'bg-earth-warning/14 text-earth-warning'
                        : 'bg-earth-success/10 text-earth-success'
                    }`}
                  >
                    {req.method}
                  </span>
                  <span
                    className={`text-[13px] font-medium truncate ${
                      isSelected ? 'text-white' : 'text-earth-text'
                    }`}
                    title={req.path}
                  >
                    {req.path}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                  {req.statusCode !== null &&
                    req.statusCode !== undefined &&
                    req.state !== 'pending' &&
                    req.state !== 'aborted' && (
                      <span
                        className={`font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                          isSelected
                            ? 'bg-white/18 text-white'
                            : isError
                            ? 'bg-earth-error/10 text-earth-error'
                            : 'bg-earth-subtle text-earth-secondary'
                        }`}
                      >
                        {req.statusCode}
                      </span>
                    )}
                  {isError && !isSelected && <AlertCircle className="w-3.5 h-3.5 text-earth-error" />}
                </div>
              </div>

              <div className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums">
                <span className={`truncate ${isSelected ? 'text-white/75' : 'text-earth-muted'}`}>
                  {req.rootService || 'unknown'} · {formatTime(req.timestamp)}
                </span>
                <span
                  className={`shrink-0 font-medium ${
                    isSelected
                      ? 'text-white/90'
                      : isError
                      ? 'text-earth-error'
                      : isSlow
                      ? 'text-earth-warning'
                      : 'text-earth-secondary'
                  }`}
                >
                  {req.state === 'pending'
                    ? 'Pending'
                    : req.state === 'aborted'
                    ? 'Aborted'
                    : formatMs(req.durationMs)}
                </span>
              </div>

              {/* Subtle proportional duration bar */}
              {barPct > 0 && (
                <div
                  className={`mt-1.5 h-[2px] w-full rounded-full overflow-hidden ${
                    isSelected ? 'bg-white/20' : 'bg-earth-border/70'
                  }`}
                >
                  <div
                    className={`h-full rounded-full ${
                      isSelected
                        ? 'bg-white/80'
                        : isError
                        ? 'bg-earth-error/70'
                        : isSlow
                        ? 'bg-earth-warning/80'
                        : 'bg-earth-accent/45'
                    }`}
                    style={{ width: `${barPct}%` }}
                  />
                </div>
              )}
            </div>
          );
        })}

        {hasMore && (
          <div className="pt-2 pb-1 px-1">
            <button
              type="button"
              onClick={onLoadMore}
              disabled={loadingMore}
              className="btn-tactile w-full py-2 rounded-lg border border-earth-border bg-earth-subtle text-xs font-medium text-earth-secondary hover:text-earth-text hover:border-earth-border-strong disabled:opacity-50 cursor-pointer"
            >
              {loadingMore
                ? 'Loading older traces…'
                : `Load more (${requests.length} of ${pagination?.total})`}
            </button>
          </div>
        )}
      </div>

      {/* 120fps RAF Vertical Resize Handle */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize traffic sidebar"
        onPointerDown={onStartResize}
        className="absolute top-0 right-0 bottom-0 w-1.5 cursor-col-resize hover:bg-earth-accent/25 active:bg-earth-accent/40 transition-colors z-30"
      />
    </aside>
  );
});
