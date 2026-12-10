import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Filter,
  RefreshCw,
  X
} from 'lucide-react';
import { TraceNodeDetail, TracePathStep } from '../api/client';
import { GraphNode } from '../hooks/useDynamicTopology';

function formatMs(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value}ms`;
}

interface NodeInspectorProps {
  node: GraphNode;
  selectedTraceId: string | null;
  traceStep: TracePathStep | null;
  nodeDetail: TraceNodeDetail | null;
  nodeDetailLoading: boolean;
  onClose: () => void;
  onFocusNode: (nodeId: string) => void;
  onCenterOnCanvas: (nodeId: string) => void;
  onFilterByService: (serviceName: string) => void;
}

export const NodeInspector = React.memo(function NodeInspector({
  node,
  selectedTraceId,
  traceStep,
  nodeDetail,
  nodeDetailLoading,
  onClose,
  onFocusNode,
  onCenterOnCanvas,
  onFilterByService
}: NodeInspectorProps) {
  const [expandedSpanId, setExpandedSpanId] = useState<string | null>(null);
  const [onlyErrorLogs, setOnlyErrorLogs] = useState(false);
  const [copiedError, setCopiedError] = useState(false);

  const isError = selectedTraceId
    ? node.traceStatus === 'error'
    : node.errorCount > 0 || node.inboundErrors > 0;
  const isRecovered = node.failureRole === 'recovered';

  const errorReason = nodeDetail?.errorSummary || node.errorSummary || null;
  const serviceKey = node.serviceName || node.id;
  const outboundCalls = nodeDetail?.outboundCalls || [];
  const spans = nodeDetail?.spans || [];
  const allLogs = nodeDetail?.logs || [];
  const visibleLogs = onlyErrorLogs ? allLogs.filter((l) => l.level === 'error') : allLogs;

  const handleCopyError = async () => {
    if (!errorReason) return;
    try {
      await navigator.clipboard.writeText(errorReason);
      setCopiedError(true);
      setTimeout(() => setCopiedError(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <aside
      aria-label={`Node inspector for ${node.label}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="panel-enter-right absolute top-3 right-3 bottom-3 w-[356px] max-w-[calc(100%-24px)] bg-earth-surface rounded-2xl border border-earth-border shadow-[0_14px_40px_rgba(45,36,27,0.12)] flex flex-col overflow-hidden z-30"
    >
      {/* Status Header */}
      <div
        className={`px-4 py-3 border-b flex items-start justify-between gap-2 shrink-0 ${
          isRecovered
            ? 'bg-earth-warning/10 border-earth-warning/25'
            : isError
            ? 'bg-earth-error/8 border-earth-error/20'
            : 'bg-earth-subtle border-earth-border'
        }`}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            {isError ? (
              <AlertCircle
                className={`w-4 h-4 shrink-0 ${isRecovered ? 'text-earth-warning' : 'text-earth-error'}`}
              />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-earth-success" />
            )}
            <h2
              className={`text-xs font-semibold truncate ${
                isRecovered
                  ? 'text-earth-text'
                  : isError
                  ? 'text-earth-error'
                  : 'text-earth-success'
              }`}
            >
              {node.failureRole === 'root_cause'
                ? 'Root cause — failed here'
                : node.failureRole === 'propagated'
                ? 'Propagated failure'
                : isRecovered
                ? 'Recovered downstream error'
                : isError
                ? 'Errors recorded'
                : selectedTraceId
                ? 'Clean execution'
                : 'Healthy service'}
            </h2>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-sm font-semibold text-earth-text truncate" title={node.label}>
              {node.label}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-earth-surface border border-earth-border font-mono text-[10px] text-earth-muted capitalize shrink-0">
              {node.kind || 'service'}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close node inspector"
          className="p-1 rounded-lg text-earth-secondary hover:text-earth-text hover:bg-earth-surface/70 cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Actions */}
      <div className="px-4 py-2 border-b border-earth-border bg-earth-base/60 flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onCenterOnCanvas(node.id)}
          className="btn-tactile flex-1 h-7 px-2.5 rounded-lg border border-earth-border bg-earth-surface hover:bg-earth-subtle text-[11px] font-medium text-earth-text inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Crosshair className="w-3.5 h-3.5 text-earth-accent" />
          <span>Center on graph</span>
        </button>
        <button
          type="button"
          onClick={() => onFilterByService(serviceKey)}
          className="btn-tactile flex-1 h-7 px-2.5 rounded-lg border border-earth-border bg-earth-surface hover:bg-earth-subtle text-[11px] font-medium text-earth-text inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Filter className="w-3.5 h-3.5 text-earth-accent" />
          <span>Filter traffic</span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs min-h-0">
        {/* Key Telemetry Metrics */}
        <div className="grid grid-cols-2 gap-2 tabular-nums">
          {traceStep ? (
            <>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Self time</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {formatMs(traceStep.selfTimeMs)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Total time</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {formatMs(traceStep.totalDurationMs)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Spans in trace</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {traceStep.spanCount}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Trace errors</div>
                <div
                  className={`mt-0.5 font-mono text-sm font-semibold ${
                    traceStep.errorCount > 0 ? 'text-earth-error' : 'text-earth-success'
                  }`}
                >
                  {traceStep.errorCount}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Avg latency</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {formatMs(node.spanCount > 0 ? node.avgDurationMs : node.inboundAvgMs)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">p95 latency</div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {formatMs(node.p95DurationMs)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">
                  {node.spanCount > 0 ? 'Requests' : 'Inbound calls'}
                </div>
                <div className="mt-0.5 font-mono text-sm font-semibold text-earth-text">
                  {node.spanCount > 0 ? node.spanCount : node.inboundCalls}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-earth-base border border-earth-border">
                <div className="text-[10.5px] text-earth-muted">Errors</div>
                <div
                  className={`mt-0.5 font-mono text-sm font-semibold ${
                    (node.errorCount || node.inboundErrors) > 0 ? 'text-earth-error' : 'text-earth-success'
                  }`}
                >
                  {node.errorCount > 0 ? node.errorCount : node.inboundErrors}
                </div>
              </div>
            </>
          )}
        </div>

        {traceStep?.representativeOperation && (
          <div className="px-3 py-2 rounded-xl bg-earth-subtle border border-earth-border">
            <div className="text-[10px] text-earth-muted mb-0.5">Representative operation</div>
            <div className="font-mono text-[11px] text-earth-text break-all">
              {traceStep.representativeOperation}
            </div>
          </div>
        )}

        {/* Error Reason Callout */}
        {errorReason && (
          <div className="p-3 rounded-xl bg-earth-error/8 border border-earth-error/25 text-earth-error">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[10.5px] font-semibold">Error reason</span>
              <button
                type="button"
                onClick={handleCopyError}
                className="inline-flex items-center gap-1 text-[10.5px] text-earth-error/80 hover:text-earth-error cursor-pointer"
              >
                {copiedError ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                <span>{copiedError ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <div className="font-mono text-[11px] leading-relaxed break-words select-text">
              {errorReason}
            </div>
          </div>
        )}

        {nodeDetailLoading && (
          <div className="flex items-center gap-1.5 text-[11px] text-earth-muted">
            <RefreshCw className="w-3 h-3 animate-spin" />
            <span>Loading spans and logs…</span>
          </div>
        )}

        {/* Outbound Calls */}
        {outboundCalls.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-earth-secondary mb-1.5">
              Outbound calls ({outboundCalls.length})
            </div>
            <div className="space-y-1.5">
              {outboundCalls.map((call, idx) => (
                <button
                  key={`${call.target}-${idx}`}
                  type="button"
                  onClick={() => onFocusNode(call.target)}
                  title={call.errorMessage || `${call.operation} → ${call.target}`}
                  className={`btn-tactile w-full text-left px-2.5 py-2 rounded-lg border font-mono text-[11px] flex items-center justify-between gap-2 cursor-pointer ${
                    call.status === 'error'
                      ? 'bg-earth-error/6 border-earth-error/25 text-earth-error hover:bg-earth-error/10'
                      : 'bg-earth-base border-earth-border text-earth-text hover:border-earth-accent/45 hover:bg-earth-subtle'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <ArrowRight className="w-3 h-3 shrink-0 opacity-70" />
                    <span className="font-semibold">{call.target}</span>
                    <span className="opacity-70 truncate">· {call.operation}</span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {call.statusCode ? `${call.statusCode} · ` : ''}
                    {call.durationMs}ms
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Node Spans */}
        {spans.length > 0 && (
          <div>
            <div className="text-[11px] font-semibold text-earth-secondary mb-1.5">
              Spans ({spans.length})
            </div>
            <div className="space-y-1">
              {spans.map((span) => {
                const expanded = expandedSpanId === span.spanId;
                const attrEntries = Object.entries(span.attributes || {});
                return (
                  <div
                    key={span.spanId}
                    className="rounded-lg border border-earth-border bg-earth-base overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setExpandedSpanId(expanded ? null : span.spanId)}
                      className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-earth-subtle cursor-pointer"
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        {expanded ? (
                          <ChevronDown className="w-3 h-3 text-earth-muted shrink-0" />
                        ) : (
                          <ChevronRight className="w-3 h-3 text-earth-muted shrink-0" />
                        )}
                        <span
                          className={`font-mono text-[11px] truncate ${
                            span.status === 'error' ? 'text-earth-error font-medium' : 'text-earth-text'
                          }`}
                          title={span.operationName}
                        >
                          {span.operationName}
                        </span>
                      </span>
                      <span className="font-mono text-[10.5px] text-earth-secondary shrink-0 tabular-nums">
                        {span.durationMs}ms
                      </span>
                    </button>
                    {expanded && (
                      <div className="px-2.5 py-2 border-t border-earth-border bg-earth-surface font-mono text-[10.5px] space-y-1 select-text">
                        <div className="flex justify-between text-earth-muted">
                          <span>type: {span.spanType}</span>
                          <span>status: {span.status}</span>
                        </div>
                        {span.statusMessage && (
                          <div className="text-earth-error break-words">{span.statusMessage}</div>
                        )}
                        {attrEntries.length > 0 ? (
                          <div className="pt-1 border-t border-earth-border space-y-0.5 max-h-40 overflow-y-auto">
                            {attrEntries.map(([k, v]) => (
                              <div key={k} className="flex items-start justify-between gap-2">
                                <span className="text-earth-muted shrink-0">{k}</span>
                                <span className="text-earth-text text-right break-all">
                                  {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-earth-muted italic">No span attributes recorded</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Node Logs */}
        {allLogs.length > 0 && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-semibold text-earth-secondary">
                Logs ({visibleLogs.length})
              </span>
              <button
                type="button"
                onClick={() => setOnlyErrorLogs((v) => !v)}
                className={`text-[10.5px] font-medium px-2 py-0.5 rounded border cursor-pointer transition-colors ${
                  onlyErrorLogs
                    ? 'bg-earth-error/10 border-earth-error/30 text-earth-error'
                    : 'bg-earth-surface border-earth-border text-earth-muted hover:text-earth-text'
                }`}
              >
                Errors only
              </button>
            </div>
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {visibleLogs.map((log, i) => (
                <div
                  key={`${log.timestamp}-${i}`}
                  className={`p-2 rounded-lg border font-mono text-[11px] break-words select-text ${
                    log.level === 'error'
                      ? 'bg-earth-error/6 border-earth-error/25 text-earth-error'
                      : 'bg-earth-base border-earth-border text-earth-text'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] opacity-75 mb-0.5">
                    <span className="uppercase font-semibold">{log.level}</span>
                    <span>{new Date(log.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <div>{log.message}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
});
