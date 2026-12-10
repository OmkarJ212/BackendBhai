import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Database,
  FileText,
  Globe,
  PanelBottomClose,
  PanelBottomOpen,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TerminalSquare
} from 'lucide-react';
import {
  ReplayOverrides,
  ReplayResult,
  RequestSummary,
  TraceDetail,
  TraceLogEntry,
  TracePathEdge,
  TracePathStep,
  TraceWaterfall,
  WaterfallSpan
} from '../api/client';
import { ReplayComparison } from '../machines/replayMachine';
import { isLocalInspector } from '../config';
import { SegmentedControl } from './SegmentedControl';

export type WorkbenchTab = 'waterfall' | 'payloads' | 'logs' | 'replay';

function formatJson(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={!text}
      className="btn-tactile inline-flex items-center gap-1 px-2 py-1 rounded-md border border-earth-border bg-earth-surface hover:bg-earth-subtle text-[11px] font-medium text-earth-secondary hover:text-earth-text disabled:opacity-40 cursor-pointer"
    >
      {copied ? <Check className="w-3 h-3 text-earth-success" /> : <Copy className="w-3 h-3" />}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  );
}

interface TraceWorkbenchProps {
  open: boolean;
  isResizing: boolean;
  activeTab: WorkbenchTab;
  selectedRequest: RequestSummary | null;
  tracePath: TracePathStep[] | null;
  traceEdges: TracePathEdge[] | null;
  traceDetail: TraceDetail | null;
  waterfall: TraceWaterfall | null;
  logs: TraceLogEntry[];
  traceDataLoading: boolean;
  traceDataError: string | null;
  productBaseUrl: string | null;
  replay: {
    status: string;
    isExecuting: boolean;
    canReplay: boolean;
    currentStepMessage: string | null;
    replayLog: string | null;
    comparison: ReplayComparison | null;
    result: ReplayResult | null;
    runReplay: (trace: RequestSummary, overrides?: ReplayOverrides) => Promise<ReplayResult>;
    clearConsole: () => void;
  };
  onToggleOpen: () => void;
  onTabChange: (tab: WorkbenchTab) => void;
  onStartResize: (e: React.PointerEvent) => void;
  onReloadTraceData: () => void;
  onFocusNode: (nodeId: string) => void;
}

export const TraceWorkbench = React.memo(function TraceWorkbench({
  open,
  isResizing,
  activeTab,
  selectedRequest,
  tracePath,
  traceEdges,
  traceDetail,
  waterfall,
  logs,
  traceDataLoading,
  traceDataError,
  productBaseUrl,
  replay,
  onToggleOpen,
  onTabChange,
  onStartResize,
  onReloadTraceData,
  onFocusNode
}: TraceWorkbenchProps) {
  // Waterfall local selection
  const [selectedSpanId, setSelectedSpanId] = useState<string | null>(null);

  // Logs filters
  const [logLevel, setLogLevel] = useState<string>('all');
  const [logService, setLogService] = useState<string>('all');
  const [logSearch, setLogSearch] = useState('');

  // Replay studio override editors
  const [showOverrides, setShowOverrides] = useState(false);
  const [overridePath, setOverridePath] = useState('');
  const [overrideHeadersText, setOverrideHeadersText] = useState('');
  const [overrideBodyText, setOverrideBodyText] = useState('');
  const [overrideParseError, setOverrideParseError] = useState<string | null>(null);
  const [replayViewMode, setReplayViewMode] = useState<'diff' | 'log'>('diff');

  // Reset per-trace workbench state cleanly when trace changes
  useEffect(() => {
    setSelectedSpanId(null);
    setLogLevel('all');
    setLogService('all');
    setLogSearch('');
    setOverridePath(selectedRequest?.path || '');
    setOverrideParseError(null);
  }, [selectedRequest?.traceId, selectedRequest?.path]);

  // Seed replay editors from real captured trace headers/body
  useEffect(() => {
    if (!traceDetail) {
      setOverrideHeadersText('');
      setOverrideBodyText('');
      return;
    }
    const cleanHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(traceDetail.requestHeaders || {})) {
      const lower = k.toLowerCase();
      if (
        ['host', 'content-length', 'connection', 'traceparent', 'tracestate', 'accept-encoding'].includes(lower) ||
        String(v) === '**REDACTED**'
      ) {
        continue;
      }
      cleanHeaders[k] = String(v);
    }
    setOverrideHeadersText(Object.keys(cleanHeaders).length > 0 ? JSON.stringify(cleanHeaders, null, 2) : '{}');
    setOverrideBodyText(traceDetail.requestBody ? formatJson(traceDetail.requestBody) : '');
  }, [traceDetail]);

  // Synthesize local waterfall rows from root step + every individual outbound call in local inspector mode
  const effectiveWaterfall: TraceWaterfall | null = useMemo(() => {
    if (waterfall) return waterfall;
    if (!isLocalInspector || !selectedRequest || !tracePath || tracePath.length === 0) return null;

    const rootStep = tracePath[0];
    const hasIndividualEdges = Boolean(traceEdges && traceEdges.length > 0);
    const total = Math.max(
      selectedRequest.durationMs ?? 0,
      rootStep.totalDurationMs ?? 0,
      ...(hasIndividualEdges
        ? traceEdges!.map((e) => (e.startOffsetMs ?? 0) + e.durationMs)
        : tracePath.map((s) => s.totalDurationMs ?? 0)),
      1
    );

    const rootDur = rootStep.totalDurationMs ?? selectedRequest.durationMs ?? total;
    const rootSpanId = `${selectedRequest.traceId}-root`;
    const spans: WaterfallSpan[] = [
      {
        spanId: rootSpanId,
        parentSpanId: null,
        service: rootStep.serviceName,
        operation: rootStep.representativeOperation || `${selectedRequest.method} ${selectedRequest.path}`,
        kind: 'server',
        startOffsetMs: 0,
        durationMs: rootDur,
        percentageOfTotal: Number(((rootDur / total) * 100).toFixed(1)),
        depth: 0,
        order: 0,
        status: rootStep.status === 'error' ? 'ERROR' : 'OK',
        statusCode: rootStep.httpStatusCode ?? undefined,
        attributes: {
          ...(rootStep.selfTimeMs !== null ? { 'backendbhai.self_time_ms': rootStep.selfTimeMs } : {}),
          ...(rootStep.failureRole ? { 'backendbhai.failure_role': rootStep.failureRole } : {}),
          ...(rootStep.errorSummary ? { 'error.message': rootStep.errorSummary } : {})
        }
      }
    ];

    if (hasIndividualEdges) {
      let fallbackOffset = 0;
      traceEdges!.forEach((edge, idx) => {
        const startOffset =
          edge.startOffsetMs !== undefined ? Math.min(total, Math.max(0, edge.startOffsetMs)) : fallbackOffset;
        spans.push({
          spanId: `${selectedRequest.traceId}-call-${idx}`,
          parentSpanId: rootSpanId,
          service: edge.target,
          operation: edge.operation || edge.target,
          kind: 'client',
          startOffsetMs: startOffset,
          durationMs: edge.durationMs,
          percentageOfTotal: Number(((edge.durationMs / total) * 100).toFixed(1)),
          depth: 1,
          order: idx + 1,
          status: edge.status === 'error' ? 'ERROR' : 'OK',
          statusCode: edge.statusCode ?? undefined,
          attributes: {
            'peer.service': edge.target,
            'caller.service': edge.source,
            ...(edge.statusCode !== null ? { 'http.response.status_code': edge.statusCode } : {}),
            ...(edge.errorMessage ? { 'error.message': edge.errorMessage } : {})
          }
        });
        fallbackOffset = Math.min(total, fallbackOffset + Math.max(1, Math.round(edge.durationMs * 0.2)));
      });
    } else {
      let offset = 0;
      tracePath.slice(1).forEach((step, idx) => {
        const dur = step.totalDurationMs ?? step.selfTimeMs ?? 0;
        spans.push({
          spanId: `${selectedRequest.traceId}-hop-${idx + 1}`,
          parentSpanId: rootSpanId,
          service: step.serviceName,
          operation: step.representativeOperation || step.serviceName,
          kind: 'client',
          startOffsetMs: offset,
          durationMs: dur,
          percentageOfTotal: Number(((dur / total) * 100).toFixed(1)),
          depth: 1,
          order: idx + 1,
          status: step.status === 'error' ? 'ERROR' : 'OK',
          statusCode: step.httpStatusCode ?? undefined,
          attributes: {
            ...(step.selfTimeMs !== null ? { 'backendbhai.self_time_ms': step.selfTimeMs } : {}),
            ...(step.failureRole ? { 'backendbhai.failure_role': step.failureRole } : {}),
            ...(step.errorSummary ? { 'error.message': step.errorSummary } : {})
          }
        });
        offset = Math.min(total, offset + Math.max(1, Math.round(dur * 0.2)));
      });
    }

    return {
      traceId: selectedRequest.traceId,
      totalDurationMs: total,
      startTimestamp: selectedRequest.timestamp,
      spans
    };
  }, [waterfall, selectedRequest, tracePath, traceEdges]);

  const selectedSpan = useMemo(
    () => effectiveWaterfall?.spans.find((s) => s.spanId === selectedSpanId) || null,
    [effectiveWaterfall, selectedSpanId]
  );

  const logServices = useMemo(
    () => Array.from(new Set(logs.map((l) => l.service).filter(Boolean))).sort(),
    [logs]
  );

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return logs.filter((l) => {
      if (logLevel !== 'all' && l.level.toLowerCase() !== logLevel) return false;
      if (logService !== 'all' && l.service !== logService) return false;
      if (q) {
        const hay = `${l.service} ${l.level} ${l.message} ${JSON.stringify(l.attributes || {})}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, logLevel, logService, logSearch]);

  const buildCurlCommand = (): string => {
    if (!selectedRequest) return '';
    const origin = (productBaseUrl || 'http://localhost:3000').replace(/\/$/, '');
    const targetPath = (overridePath || selectedRequest.path).startsWith('/')
      ? overridePath || selectedRequest.path
      : `/${overridePath || selectedRequest.path}`;
    const parts = [`curl -X ${selectedRequest.method} '${origin}${targetPath}'`];
    try {
      const parsedHeaders = overrideHeadersText.trim() ? JSON.parse(overrideHeadersText) : {};
      for (const [k, v] of Object.entries(parsedHeaders)) {
        parts.push(`  -H '${k}: ${String(v).replace(/'/g, "'\\''")}'`);
      }
    } catch {
      // ignore invalid JSON while editing
    }
    if (overrideBodyText.trim() && !['GET', 'HEAD'].includes(selectedRequest.method.toUpperCase())) {
      parts.push(`  -d '${overrideBodyText.replace(/'/g, "'\\''")}'`);
    }
    return parts.join(' \\\n');
  };

  const handleRunReplay = async () => {
    if (!selectedRequest || isLocalInspector || !replay.canReplay) return;
    setOverrideParseError(null);
    let overrides: ReplayOverrides | undefined;

    if (showOverrides) {
      overrides = {};
      if (overridePath.trim() && overridePath.trim() !== selectedRequest.path) {
        overrides.path = overridePath.trim();
      }
      if (overrideHeadersText.trim()) {
        try {
          const parsed = JSON.parse(overrideHeadersText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            overrides.headers = Object.fromEntries(
              Object.entries(parsed).map(([k, v]) => [k, String(v)])
            );
          } else {
            setOverrideParseError('Headers override must be a JSON object.');
            return;
          }
        } catch (err: any) {
          setOverrideParseError(`Invalid headers JSON: ${err.message}`);
          return;
        }
      }
      if (overrideBodyText.trim()) {
        try {
          overrides.body = JSON.parse(overrideBodyText);
        } catch {
          // Allow raw string payloads (text/plain, form-encoded, etc.)
          overrides.body = overrideBodyText;
        }
      }
      if (Object.keys(overrides).length === 0) overrides = undefined;
    }

    try {
      await replay.runReplay(selectedRequest, overrides);
    } catch {
      // Error details stored in replay machine
    }
  };

  const tabOptions = useMemo(() => {
    if (isLocalInspector) {
      return [{ value: 'waterfall' as WorkbenchTab, label: 'Execution Hops', count: effectiveWaterfall?.spans.length }];
    }
    return [
      { value: 'waterfall' as WorkbenchTab, label: 'Waterfall', count: effectiveWaterfall?.spans.length },
      {
        value: 'payloads' as WorkbenchTab,
        label: 'Payloads & DB',
        count: traceDetail ? traceDetail.dbQueries.length + traceDetail.externalCalls.length || undefined : undefined
      },
      { value: 'logs' as WorkbenchTab, label: 'Logs', count: logs.length || undefined },
      { value: 'replay' as WorkbenchTab, label: 'Replay Studio' }
    ];
  }, [effectiveWaterfall?.spans.length, traceDetail, logs.length]);

  const effectiveTab: WorkbenchTab = isLocalInspector ? 'waterfall' : activeTab;

  return (
    <section
      aria-label="Trace inspection workbench"
      data-resizing={isResizing}
      className="workbench-dock bg-earth-surface border-t border-earth-border shrink-0 flex flex-col shadow-[0_-6px_28px_rgba(45,36,27,0.04)] z-25"
      style={{ height: open ? 'var(--workbench-h)' : 42 }}
    >
      {/* 120fps RAF Vertical Resize Handle */}
      {open && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize trace workbench"
          onPointerDown={onStartResize}
          className="h-1.5 cursor-ns-resize flex items-center justify-center hover:bg-earth-accent/15 active:bg-earth-accent/25 transition-colors shrink-0 group"
        >
          <div className="w-10 h-0.5 rounded-full bg-earth-border-strong group-hover:bg-earth-accent transition-colors" />
        </div>
      )}

      {/* Dock Header Bar */}
      <div className="px-4 h-[41px] border-b border-earth-border bg-earth-base/75 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onToggleOpen}
            className="inline-flex items-center gap-2 text-xs font-semibold text-earth-text hover:text-earth-accent cursor-pointer transition-colors shrink-0"
          >
            <TerminalSquare className="w-4 h-4 text-earth-accent stroke-[1.75]" />
            <span>Trace Workbench</span>
          </button>

          {open ? (
            <SegmentedControl<WorkbenchTab>
              ariaLabel="Workbench tabs"
              size="xs"
              value={effectiveTab}
              onChange={onTabChange}
              options={tabOptions}
            />
          ) : selectedRequest ? (
            <button
              type="button"
              onClick={onToggleOpen}
              className="font-mono text-[11px] text-earth-secondary hover:text-earth-text truncate cursor-pointer"
            >
              <span className="font-semibold text-earth-accent">{selectedRequest.method}</span>{' '}
              {selectedRequest.path}
              {selectedRequest.durationMs !== null ? ` · ${selectedRequest.durationMs}ms` : ''}
            </button>
          ) : (
            <span className="text-[11px] text-earth-muted truncate">
              Select a request from the traffic rail to inspect waterfall, payloads, logs, and replay
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {open && selectedRequest && !isLocalInspector && (
            <button
              type="button"
              onClick={onReloadTraceData}
              title="Refresh trace telemetry"
              className="btn-tactile p-1.5 rounded-md text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${traceDataLoading ? 'animate-spin text-earth-accent' : ''}`} />
            </button>
          )}
          <button
            type="button"
            onClick={onToggleOpen}
            title={open ? 'Collapse workbench (J)' : 'Expand workbench (J)'}
            aria-label={open ? 'Collapse workbench' : 'Expand workbench'}
            className="btn-tactile inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-xs text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
          >
            <kbd className="hidden sm:inline font-mono text-[10px] px-1 rounded bg-earth-surface border border-earth-border text-earth-muted">
              J
            </kbd>
            {open ? <PanelBottomClose className="w-4 h-4" /> : <PanelBottomOpen className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Body */}
      {open && (
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col bg-earth-surface">
          {!selectedRequest ? (
            <div className="flex-1 flex items-center justify-center text-xs text-earth-muted px-6 text-center">
              Select any captured request on the left to inspect its span waterfall, headers &amp; payloads, database queries, structured logs, or run an interactive replay.
            </div>
          ) : effectiveTab === 'waterfall' ? (
            /* ================= WATERFALL TAB ================= */
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="flex-1 min-w-0 overflow-auto">
                {traceDataLoading && !effectiveWaterfall ? (
                  <div className="p-6 text-xs text-earth-muted flex items-center gap-2">
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Loading span waterfall…
                  </div>
                ) : traceDataError && !effectiveWaterfall ? (
                  <div className="p-6 text-xs text-earth-error flex items-center gap-2">
                    <AlertCircle className="w-4 h-4" /> {traceDataError}
                  </div>
                ) : !effectiveWaterfall || effectiveWaterfall.spans.length === 0 ? (
                  <div className="p-6 text-xs text-earth-muted">
                    No spans recorded for this trace yet.
                  </div>
                ) : (
                  <div className="min-w-[640px]">
                    {/* Timeline Ruler + Quiet Color Legend */}
                    <div className="sticky top-0 z-10 grid grid-cols-[minmax(260px,38%)_1fr] items-center border-b border-earth-border bg-earth-subtle px-4 py-1.5 text-[10.5px] font-mono text-earth-muted tabular-nums">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="truncate">
                          Service / Operation ({effectiveWaterfall.spans.length} spans)
                        </span>
                        <span className="hidden xl:inline-flex items-center gap-2 font-sans text-[10px] text-earth-muted shrink-0">
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-earth-success/85" /> Server
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-earth-accent/75" /> Client
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-earth-warning" /> Slow ≥1s
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <span className="w-2 h-2 rounded-xs bg-earth-error" /> Error
                          </span>
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>0ms</span>
                        <span>{Math.round(effectiveWaterfall.totalDurationMs * 0.25)}ms</span>
                        <span>{Math.round(effectiveWaterfall.totalDurationMs * 0.5)}ms</span>
                        <span>{Math.round(effectiveWaterfall.totalDurationMs * 0.75)}ms</span>
                        <span>{effectiveWaterfall.totalDurationMs}ms</span>
                      </div>
                    </div>

                    <div className="divide-y divide-earth-border/60">
                      {effectiveWaterfall.spans.map((span) => {
                        const total = Math.max(effectiveWaterfall.totalDurationMs, 1);
                        const leftPct = Math.min(98, Math.max(0, (span.startOffsetMs / total) * 100));
                        const widthPct = Math.max(1.2, Math.min(100 - leftPct, (span.durationMs / total) * 100));
                        const isErr = span.status === 'ERROR' || span.status === 'error';
                        const isSlow = !isErr && span.durationMs >= 1000;
                        const isSelected = selectedSpanId === span.spanId;

                        return (
                          <div
                            key={span.spanId}
                            role="button"
                            tabIndex={0}
                            onClick={() => setSelectedSpanId(isSelected ? null : span.spanId)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setSelectedSpanId(isSelected ? null : span.spanId);
                              }
                            }}
                            className={`grid grid-cols-[minmax(260px,38%)_1fr] items-center px-4 py-1.5 text-xs cursor-pointer transition-colors ${
                              isSelected ? 'bg-earth-accent/10' : 'hover:bg-earth-base'
                            }`}
                          >
                            <div
                              className="flex items-center gap-1.5 min-w-0 pr-3"
                              style={{ paddingLeft: `${Math.min(span.depth, 6) * 14}px` }}
                            >
                              {span.depth > 0 && (
                                <span className="w-2 h-2 border-l border-b border-earth-border-strong shrink-0 -mt-1" />
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFocusNode(span.service);
                                }}
                                title={`Focus ${span.service} on topology graph`}
                                className="px-1.5 py-0.5 rounded bg-earth-subtle border border-earth-border hover:border-earth-accent font-mono text-[10px] font-medium text-earth-accent shrink-0 cursor-pointer"
                              >
                                {span.service}
                              </button>
                              <span
                                className={`font-mono text-[11px] truncate ${
                                  isErr ? 'text-earth-error font-medium' : 'text-earth-text'
                                }`}
                                title={span.operation}
                              >
                                {span.operation}
                              </span>
                            </div>

                            <div className="relative h-5 flex items-center">
                              {/* Subtle vertical guide lines */}
                              <div className="absolute inset-0 grid grid-cols-4 pointer-events-none">
                                <div className="border-l border-earth-border/50" />
                                <div className="border-l border-earth-border/50" />
                                <div className="border-l border-earth-border/50" />
                                <div className="border-l border-earth-border/50" />
                              </div>

                              <div
                                className={`relative h-3.5 rounded-sm ${
                                  isErr
                                    ? 'bg-earth-error'
                                    : isSlow
                                    ? 'bg-earth-warning'
                                    : span.kind === 'client'
                                    ? 'bg-earth-accent/75'
                                    : 'bg-earth-success/85'
                                }`}
                                style={{
                                  marginLeft: `${leftPct}%`,
                                  width: `${widthPct}%`
                                }}
                              />
                              <span className="ml-2 font-mono text-[10.5px] text-earth-secondary tabular-nums whitespace-nowrap">
                                {span.durationMs}ms
                                {span.statusCode ? ` · ${span.statusCode}` : ''}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Selected Span Attributes Side Pane */}
              {selectedSpan && (
                <div className="w-80 border-l border-earth-border bg-earth-base overflow-y-auto p-3.5 text-xs shrink-0">
                  <div className="flex items-start justify-between gap-2 pb-2 mb-2.5 border-b border-earth-border">
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] text-earth-muted uppercase">
                        {selectedSpan.kind} · {selectedSpan.service}
                      </div>
                      <div className="font-mono text-xs font-semibold text-earth-text break-all mt-0.5">
                        {selectedSpan.operation}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedSpanId(null)}
                      className="text-earth-muted hover:text-earth-text cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 mb-3 font-mono text-[11px] tabular-nums">
                    <div className="p-2 rounded-lg bg-earth-surface border border-earth-border">
                      <div className="text-[10px] text-earth-muted">Offset</div>
                      <div>+{selectedSpan.startOffsetMs}ms</div>
                    </div>
                    <div className="p-2 rounded-lg bg-earth-surface border border-earth-border">
                      <div className="text-[10px] text-earth-muted">Duration</div>
                      <div>
                        {selectedSpan.durationMs}ms ({selectedSpan.percentageOfTotal}%)
                      </div>
                    </div>
                  </div>
                  <div className="text-[10.5px] font-semibold text-earth-secondary mb-1.5">
                    Span Attributes
                  </div>
                  <div className="space-y-1 font-mono text-[10.5px] select-text">
                    {Object.entries(selectedSpan.attributes || {}).length === 0 ? (
                      <div className="text-earth-muted italic">No attributes captured.</div>
                    ) : (
                      Object.entries(selectedSpan.attributes).map(([k, v]) => (
                        <div
                          key={k}
                          className="p-1.5 rounded bg-earth-surface border border-earth-border flex flex-col gap-0.5"
                        >
                          <span className="text-earth-muted">{k}</span>
                          <span className="text-earth-text break-all">
                            {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : effectiveTab === 'payloads' ? (
            /* ================= PAYLOADS & DB TAB ================= */
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
              {traceDataLoading && !traceDetail ? (
                <div className="text-xs text-earth-muted flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Loading payloads &amp; queries…
                </div>
              ) : !traceDetail ? (
                <div className="text-xs text-earth-muted">Trace detail unavailable for this trace.</div>
              ) : (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Request Headers & Body */}
                    <div className="rounded-xl border border-earth-border bg-earth-base overflow-hidden flex flex-col">
                      <div className="px-3.5 py-2 border-b border-earth-border bg-earth-subtle flex items-center justify-between">
                        <span className="text-xs font-semibold text-earth-text flex items-center gap-1.5">
                          <Code2 className="w-3.5 h-3.5 text-earth-accent" /> Request
                        </span>
                        <CopyButton text={formatJson(traceDetail.requestBody)} label="Copy body" />
                      </div>
                      <div className="p-3 space-y-3 text-xs">
                        {traceDetail.requestHeaders && Object.keys(traceDetail.requestHeaders).length > 0 && (
                          <details open>
                            <summary className="text-[11px] font-medium text-earth-secondary cursor-pointer mb-1.5">
                              Headers ({Object.keys(traceDetail.requestHeaders).length})
                            </summary>
                            <div className="rounded-lg bg-earth-surface border border-earth-border divide-y divide-earth-border/60 font-mono text-[11px] max-h-36 overflow-y-auto select-text">
                              {Object.entries(traceDetail.requestHeaders).map(([k, v]) => (
                                <div key={k} className="px-2.5 py-1 flex justify-between gap-3">
                                  <span className="text-earth-muted shrink-0">{k}</span>
                                  <span className="text-earth-text text-right break-all">{String(v)}</span>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                        <div>
                          <div className="text-[11px] font-medium text-earth-secondary mb-1">Body</div>
                          <pre className="p-2.5 rounded-lg bg-earth-terminal text-earth-base font-mono text-[11px] overflow-auto max-h-44 select-text">
                            {formatJson(traceDetail.requestBody) || '(empty)'}
                          </pre>
                        </div>
                      </div>
                    </div>

                    {/* Response Headers & Body */}
                    <div className="rounded-xl border border-earth-border bg-earth-base overflow-hidden flex flex-col">
                      <div className="px-3.5 py-2 border-b border-earth-border bg-earth-subtle flex items-center justify-between">
                        <span className="text-xs font-semibold text-earth-text flex items-center gap-1.5">
                          <FileText className="w-3.5 h-3.5 text-earth-accent" /> Response
                        </span>
                        <CopyButton text={formatJson(traceDetail.responseBody)} label="Copy body" />
                      </div>
                      <div className="p-3 space-y-3 text-xs">
                        {traceDetail.responseHeaders && Object.keys(traceDetail.responseHeaders).length > 0 && (
                          <details open>
                            <summary className="text-[11px] font-medium text-earth-secondary cursor-pointer mb-1.5">
                              Headers ({Object.keys(traceDetail.responseHeaders).length})
                            </summary>
                            <div className="rounded-lg bg-earth-surface border border-earth-border divide-y divide-earth-border/60 font-mono text-[11px] max-h-36 overflow-y-auto select-text">
                              {Object.entries(traceDetail.responseHeaders).map(([k, v]) => (
                                <div key={k} className="px-2.5 py-1 flex justify-between gap-3">
                                  <span className="text-earth-muted shrink-0">{k}</span>
                                  <span className="text-earth-text text-right break-all">{String(v)}</span>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                        <div>
                          <div className="text-[11px] font-medium text-earth-secondary mb-1">Body</div>
                          <pre className="p-2.5 rounded-lg bg-earth-terminal text-earth-base font-mono text-[11px] overflow-auto max-h-44 select-text">
                            {formatJson(traceDetail.responseBody) || '(empty)'}
                          </pre>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* DB Queries */}
                  {traceDetail.dbQueries.length > 0 && (
                    <div className="rounded-xl border border-earth-border bg-earth-base overflow-hidden">
                      <div className="px-3.5 py-2 border-b border-earth-border bg-earth-subtle flex items-center gap-1.5 text-xs font-semibold text-earth-text">
                        <Database className="w-3.5 h-3.5 text-earth-accent" />
                        <span>Database Queries ({traceDetail.dbQueries.length})</span>
                      </div>
                      <div className="divide-y divide-earth-border/60 font-mono text-[11px] select-text">
                        {traceDetail.dbQueries.map((q) => (
                          <div key={q.spanId} className="px-3.5 py-2 flex items-start justify-between gap-4">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-[10.5px] text-earth-muted mb-0.5">
                                <span className="font-semibold text-earth-accent">{q.service}</span>
                                {q.table && <span>table: {q.table}</span>}
                                <span>{q.operation}</span>
                              </div>
                              <div className="text-earth-text break-all">{q.statement || '(statement unavailable)'}</div>
                            </div>
                            <span
                              className={`shrink-0 font-semibold tabular-nums ${
                                q.status === 'ERROR' ? 'text-earth-error' : 'text-earth-secondary'
                              }`}
                            >
                              {q.durationMs}ms
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* External HTTP Calls */}
                  {traceDetail.externalCalls.length > 0 && (
                    <div className="rounded-xl border border-earth-border bg-earth-base overflow-hidden">
                      <div className="px-3.5 py-2 border-b border-earth-border bg-earth-subtle flex items-center gap-1.5 text-xs font-semibold text-earth-text">
                        <Globe className="w-3.5 h-3.5 text-earth-accent" />
                        <span>External HTTP Calls ({traceDetail.externalCalls.length})</span>
                      </div>
                      <div className="divide-y divide-earth-border/60 font-mono text-[11px] select-text">
                        {traceDetail.externalCalls.map((c) => (
                          <div key={c.spanId} className="px-3.5 py-2 flex items-center justify-between gap-4">
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="px-1.5 py-0.5 rounded bg-earth-surface border border-earth-border text-[10px] font-semibold text-earth-accent shrink-0">
                                {c.method}
                              </span>
                              <span className="text-earth-muted shrink-0">{c.service}</span>
                              <span className="text-earth-text truncate" title={c.url}>
                                {c.url}
                              </span>
                            </div>
                            <span
                              className={`shrink-0 font-semibold tabular-nums ${
                                c.status === 'ERROR' ? 'text-earth-error' : 'text-earth-secondary'
                              }`}
                            >
                              {c.statusCode ? `${c.statusCode} · ` : ''}
                              {c.durationMs}ms
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          ) : effectiveTab === 'logs' ? (
            /* ================= TRACE LOGS TAB ================= */
            <div className="flex-1 min-h-0 flex flex-col">
              <div className="px-4 py-2 border-b border-earth-border bg-earth-base/70 flex flex-wrap items-center gap-2 shrink-0">
                <SegmentedControl<string>
                  ariaLabel="Filter logs by level"
                  size="xs"
                  value={logLevel}
                  onChange={setLogLevel}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'error', label: 'Error' },
                    { value: 'warn', label: 'Warn' },
                    { value: 'info', label: 'Info' }
                  ]}
                />
                {logServices.length > 0 && (
                  <select
                    aria-label="Filter logs by service"
                    value={logService}
                    onChange={(e) => setLogService(e.target.value)}
                    className="h-7 px-2 rounded-md border border-earth-border bg-earth-surface text-xs text-earth-text outline-none cursor-pointer"
                  >
                    <option value="all">All services</option>
                    {logServices.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                )}
                <div className="relative flex items-center flex-1 min-w-[160px] max-w-xs h-7 rounded-md border border-earth-border bg-earth-surface px-2">
                  <Search className="w-3.5 h-3.5 text-earth-muted shrink-0" />
                  <input
                    type="text"
                    value={logSearch}
                    onChange={(e) => setLogSearch(e.target.value)}
                    placeholder="Filter log messages"
                    className="w-full h-full px-2 text-xs text-earth-text placeholder:text-earth-muted bg-transparent outline-none select-text"
                  />
                </div>
                <span className="ml-auto font-mono text-[11px] text-earth-muted tabular-nums">
                  {filteredLogs.length} of {logs.length} logs
                </span>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-earth-border/60 font-mono text-[11px] select-text">
                {traceDataLoading && logs.length === 0 ? (
                  <div className="p-4 text-earth-muted font-sans text-xs">Loading structured trace logs…</div>
                ) : filteredLogs.length === 0 ? (
                  <div className="p-4 text-earth-muted font-sans text-xs">
                    {logs.length === 0
                      ? 'No structured logs were emitted for this trace.'
                      : 'No logs match the current filters.'}
                  </div>
                ) : (
                  filteredLogs.map((log, idx) => {
                    const lvl = log.level.toLowerCase();
                    const attrCount = Object.keys(log.attributes || {}).length;
                    return (
                      <div key={`${log.timestamp}-${idx}`} className="px-4 py-2 hover:bg-earth-base">
                        <div className="flex items-start gap-2.5">
                          <span className="text-earth-muted shrink-0 tabular-nums">
                            {new Date(log.timestamp).toLocaleTimeString()}
                          </span>
                          <span
                            className={`px-1.5 py-0.25 rounded text-[10px] font-semibold uppercase shrink-0 ${
                              lvl === 'error'
                                ? 'bg-earth-error/10 text-earth-error'
                                : lvl === 'warn'
                                ? 'bg-earth-warning/15 text-earth-warning'
                                : 'bg-earth-subtle text-earth-secondary'
                            }`}
                          >
                            {log.level}
                          </span>
                          <button
                            type="button"
                            onClick={() => onFocusNode(log.service)}
                            className="text-earth-accent hover:underline font-semibold shrink-0 cursor-pointer"
                          >
                            {log.service}
                          </button>
                          <span className="text-earth-text break-words flex-1">{log.message}</span>
                        </div>
                        {attrCount > 0 && (
                          <details className="mt-1 ml-24">
                            <summary className="text-[10px] text-earth-muted cursor-pointer">
                              Attributes ({attrCount})
                            </summary>
                            <pre className="mt-1 p-2 rounded bg-earth-subtle border border-earth-border text-[10.5px] overflow-x-auto">
                              {formatJson(log.attributes)}
                            </pre>
                          </details>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            /* ================= REPLAY STUDIO TAB ================= */
            <div className="flex-1 min-h-0 flex flex-col p-4 gap-3 overflow-hidden">
              {/* Target + Controls Row */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="flex-1 min-w-[240px] flex items-center rounded-lg border border-earth-border bg-earth-base overflow-hidden focus-within:border-earth-accent">
                  <span className="px-2.5 py-1.5 bg-earth-subtle border-r border-earth-border font-mono text-xs font-semibold text-earth-accent">
                    {selectedRequest.method}
                  </span>
                  <input
                    type="text"
                    aria-label="Replay request path override"
                    value={overridePath}
                    onChange={(e) => {
                      setOverridePath(e.target.value);
                      if (!showOverrides && e.target.value !== selectedRequest.path) {
                        setShowOverrides(true);
                      }
                    }}
                    className="flex-1 px-2.5 py-1.5 font-mono text-xs text-earth-text bg-transparent outline-none select-text"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setShowOverrides((v) => !v)}
                  className={`btn-tactile h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                    showOverrides
                      ? 'bg-earth-subtle border-earth-accent/50 text-earth-accent'
                      : 'bg-earth-surface border-earth-border text-earth-secondary hover:text-earth-text hover:bg-earth-subtle'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Overrides</span>
                </button>

                <CopyButton text={buildCurlCommand()} label="Copy cURL" />

                <button
                  type="button"
                  onClick={handleRunReplay}
                  disabled={!replay.canReplay}
                  className="btn-tactile h-8 px-3.5 rounded-lg bg-earth-accent text-white text-xs font-semibold hover:bg-earth-accent/92 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {replay.isExecuting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  )}
                  <span>{replay.isExecuting ? 'Executing…' : 'Run Replay'}</span>
                </button>
              </div>

              {overrideParseError && (
                <div className="px-3 py-1.5 rounded-lg bg-earth-error/8 border border-earth-error/25 text-xs text-earth-error shrink-0">
                  {overrideParseError}
                </div>
              )}

              {replay.isExecuting && replay.currentStepMessage && (
                <div className="text-xs text-earth-accent flex items-center gap-1.5 shrink-0">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>{replay.currentStepMessage}</span>
                </div>
              )}

              {/* Optional Headers & Body Override Editors */}
              {showOverrides && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 shrink-0">
                  <div>
                    <div className="text-[11px] font-medium text-earth-secondary mb-1">
                      Headers Override (JSON)
                    </div>
                    <textarea
                      rows={4}
                      value={overrideHeadersText}
                      onChange={(e) => setOverrideHeadersText(e.target.value)}
                      spellCheck={false}
                      className="w-full p-2 rounded-lg border border-earth-border bg-earth-base font-mono text-[11px] text-earth-text outline-none focus:border-earth-accent resize-none select-text"
                    />
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-earth-secondary mb-1">
                      Request Body Override
                    </div>
                    <textarea
                      rows={4}
                      value={overrideBodyText}
                      onChange={(e) => setOverrideBodyText(e.target.value)}
                      spellCheck={false}
                      placeholder="(leave empty for original body)"
                      className="w-full p-2 rounded-lg border border-earth-border bg-earth-base font-mono text-[11px] text-earth-text outline-none focus:border-earth-accent resize-none select-text"
                    />
                  </div>
                </div>
              )}

              {/* Replay Delta Telemetry Strip */}
              {(replay.comparison || replay.replayLog) && (
                <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-earth-base rounded-lg border border-earth-border text-xs shrink-0 tabular-nums">
                  {replay.comparison?.durationDeltaMs !== null &&
                    replay.comparison?.durationDeltaMs !== undefined && (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] font-semibold border ${
                          replay.comparison.durationDeltaMs > 0
                            ? 'bg-earth-warning/12 text-earth-text border-earth-warning/35'
                            : 'bg-earth-success/10 text-earth-success border-earth-success/30'
                        }`}
                      >
                        Delta: {replay.comparison.durationDeltaMs >= 0 ? '+' : ''}
                        {replay.comparison.durationDeltaMs}ms
                        {replay.comparison.durationPercentageDelta !== null &&
                          ` (${replay.comparison.durationDeltaMs >= 0 ? '+' : ''}${replay.comparison.durationPercentageDelta}%)`}
                      </span>
                    )}

                  {replay.comparison?.statusMatch !== null &&
                    replay.comparison?.statusMatch !== undefined && (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] font-semibold border ${
                          replay.comparison.statusMatch
                            ? 'bg-earth-success/10 text-earth-success border-earth-success/30'
                            : 'bg-earth-error/10 text-earth-error border-earth-error/30'
                        }`}
                      >
                        Status: {replay.comparison.originalStatusCode ?? '—'} →{' '}
                        {replay.comparison.replayStatusCode ?? '—'}{' '}
                        {replay.comparison.statusMatch ? '(match)' : '(diverged)'}
                      </span>
                    )}

                  {replay.comparison?.bodyMatch !== null &&
                    replay.comparison?.bodyMatch !== undefined && (
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[11px] font-medium border ${
                          replay.comparison.bodyMatch
                            ? 'bg-earth-success/10 text-earth-success border-earth-success/30'
                            : 'bg-earth-warning/12 text-earth-text border-earth-warning/35'
                        }`}
                      >
                        {replay.comparison.bodyMatch ? 'Body matched' : 'Body diverged'}
                      </span>
                    )}

                  <div className="ml-auto flex items-center gap-2">
                    <SegmentedControl<'diff' | 'log'>
                      ariaLabel="Replay output view"
                      size="xs"
                      value={replayViewMode}
                      onChange={setReplayViewMode}
                      options={[
                        { value: 'diff', label: 'Side-by-side' },
                        { value: 'log', label: 'Raw log' }
                      ]}
                    />
                    {replay.replayLog && <CopyButton text={replay.replayLog} label="Copy log" />}
                    <button
                      type="button"
                      onClick={replay.clearConsole}
                      className="text-xs text-earth-muted hover:text-earth-text cursor-pointer px-1"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              )}

              {/* Replay Output */}
              <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                {replay.result && replayViewMode === 'diff' ? (
                  <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-3 overflow-hidden">
                    <div className="flex flex-col min-h-0 rounded-lg border border-earth-border overflow-hidden">
                      <div className="px-3 py-1.5 bg-earth-subtle border-b border-earth-border flex items-center justify-between text-[11px] font-mono tabular-nums">
                        <span className="font-semibold text-earth-secondary">Original</span>
                        <span className="text-earth-muted">
                          HTTP {replay.result.original.statusCode ?? '—'} ·{' '}
                          {replay.result.original.durationMs ?? '—'}ms
                        </span>
                      </div>
                      <pre className="flex-1 min-h-0 p-3 bg-earth-terminal text-earth-base font-mono text-[11px] overflow-auto whitespace-pre-wrap select-text">
                        {formatJson(replay.result.original.body) || '(no captured response body)'}
                      </pre>
                    </div>
                    <div className="flex flex-col min-h-0 rounded-lg border border-earth-border overflow-hidden">
                      <div className="px-3 py-1.5 bg-earth-subtle border-b border-earth-border flex items-center justify-between text-[11px] font-mono tabular-nums">
                        <span className="font-semibold text-earth-accent">Replay</span>
                        <span className="text-earth-muted">
                          HTTP {replay.result.statusCode ?? '—'} · {replay.result.durationMs}ms
                        </span>
                      </div>
                      <pre className="flex-1 min-h-0 p-3 bg-earth-terminal text-earth-base font-mono text-[11px] overflow-auto whitespace-pre-wrap select-text">
                        {replay.result.error
                          ? `Error: ${replay.result.error}`
                          : formatJson(replay.result.responseBody) || '(empty response)'}
                      </pre>
                    </div>
                  </div>
                ) : (
                  <pre className="flex-1 min-h-0 rounded-lg bg-earth-terminal text-earth-base/92 p-3.5 font-mono text-xs overflow-auto whitespace-pre-wrap select-text">
                    {replay.replayLog || (
                      <span className="text-earth-muted">
                        Click Run Replay to execute this request against the upstream service and compare status, latency, and response body.
                      </span>
                    )}
                  </pre>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
});
