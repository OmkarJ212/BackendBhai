import React from 'react';
import {
  AlertCircle,
  Command,
  Compass,
  RefreshCw,
  TerminalSquare,
  X
} from 'lucide-react';
import {
  FailureChainEntry,
  RequestSummary,
  TopologyGranularity,
  TopologyWindowHours
} from '../api/client';
import { TopologyStatus } from '../hooks/useDynamicTopology';
import { isLocalInspector } from '../config';
import { SegmentedControl } from './SegmentedControl';

const WINDOW_OPTIONS: Array<{ value: TopologyWindowHours; label: string }> = [
  { value: 1, label: '1h' },
  { value: 6, label: '6h' },
  { value: 24, label: '24h' },
  { value: 168, label: '7d' },
  { value: 'all', label: 'All' }
];

interface WorkspaceHeaderProps {
  productName: string | null;
  granularity: TopologyGranularity;
  windowHours: TopologyWindowHours;
  topologyStatus: TopologyStatus;
  nodeCount: number;
  edgeCount: number;
  endpointCount: number | null;
  selectedRequest: RequestSummary | null;
  traceHopCount: number | null;
  tracePathLoading: boolean;
  tracePathError: string | null;
  failureChain: FailureChainEntry[];
  workbenchOpen: boolean;
  onGranularityChange: (g: TopologyGranularity) => void;
  onWindowHoursChange: (w: TopologyWindowHours) => void;
  onRefresh: () => void;
  onOpenDiscovery: () => void;
  onOpenCommandPalette: () => void;
  onDeselectTrace: () => void;
  onRetryTracePath: () => void;
  onFocusNode: (nodeId: string) => void;
  onOpenWorkbench: () => void;
}

export const WorkspaceHeader = React.memo(function WorkspaceHeader({
  productName,
  granularity,
  windowHours,
  topologyStatus,
  nodeCount,
  edgeCount,
  endpointCount,
  selectedRequest,
  traceHopCount,
  tracePathLoading,
  tracePathError,
  failureChain,
  workbenchOpen,
  onGranularityChange,
  onWindowHoursChange,
  onRefresh,
  onOpenDiscovery,
  onOpenCommandPalette,
  onDeselectTrace,
  onRetryTracePath,
  onFocusNode,
  onOpenWorkbench
}: WorkspaceHeaderProps) {
  return (
    <header className="bg-earth-surface border-b border-earth-border shrink-0 z-20">
      {/* Main Toolbar Row */}
      <div className="px-5 h-14 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <h1 className="text-[15px] font-semibold text-earth-text tracking-tight whitespace-nowrap">
            System Topology Graph
          </h1>
          {productName && (
            <span className="px-2 py-0.5 rounded-md bg-earth-subtle border border-earth-border text-[11px] font-medium text-earth-secondary truncate max-w-[180px]">
              {productName}
            </span>
          )}
          <span className="hidden 2xl:inline whitespace-nowrap shrink-0 text-xs font-mono text-earth-muted tabular-nums">
            {nodeCount} {nodeCount === 1 ? 'node' : 'nodes'} · {edgeCount} {edgeCount === 1 ? 'edge' : 'edges'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <SegmentedControl<TopologyGranularity>
            ariaLabel="Topology granularity"
            size="xs"
            value={granularity}
            onChange={onGranularityChange}
            options={[
              { value: 'service', label: 'Services' },
              { value: 'endpoint', label: 'API Calls' }
            ]}
          />

          {!isLocalInspector && (
            <div className="hidden md:block">
              <SegmentedControl<TopologyWindowHours>
                ariaLabel="Topology time window"
                size="xs"
                value={windowHours}
                onChange={onWindowHoursChange}
                options={WINDOW_OPTIONS}
              />
            </div>
          )}

          {!isLocalInspector && (
            <button
              type="button"
              onClick={onOpenDiscovery}
              className="btn-tactile h-7.5 px-2.5 rounded-lg border border-earth-border bg-earth-surface hover:bg-earth-subtle hover:border-earth-border-strong text-xs font-medium text-earth-text inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Compass className="w-3.5 h-3.5 text-earth-accent stroke-[1.75]" />
              <span>Discovery</span>
              {endpointCount !== null && endpointCount > 0 && (
                <span className="font-mono text-[10px] text-earth-muted tabular-nums">
                  {endpointCount}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onRefresh}
            title="Refresh topology and requests"
            aria-label="Refresh topology"
            className="btn-tactile w-7.5 h-7.5 rounded-lg border border-earth-border bg-earth-surface hover:bg-earth-subtle text-earth-secondary hover:text-earth-text inline-flex items-center justify-center cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 stroke-[1.75] ${
                topologyStatus === 'refreshing' || topologyStatus === 'loading' ? 'animate-spin text-earth-accent' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Open Command Palette (Ctrl+K)"
            className="btn-tactile h-7.5 px-2.5 rounded-lg border border-earth-border bg-earth-subtle hover:bg-earth-hover text-xs text-earth-secondary hover:text-earth-text inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Command className="w-3.5 h-3.5 stroke-[1.75]" />
            <span className="hidden sm:inline">Jump</span>
            <kbd className="font-mono text-[10px] px-1 py-0.25 rounded bg-earth-surface border border-earth-border text-earth-muted">
              Ctrl K
            </kbd>
          </button>
        </div>
      </div>

      {/* Smoothly Collapsible Active Trace & Root-Cause Failure Strip */}
      <div className="collapse-grid" data-open={Boolean(selectedRequest)}>
        <div className="collapse-grid-inner">
          {selectedRequest && (
            <div className="px-5 py-2 border-t border-earth-border bg-earth-base/75 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-earth-surface border border-earth-border text-xs min-w-0">
                  <span
                    className={`font-mono font-semibold ${
                      selectedRequest.hasError ? 'text-earth-error' : 'text-earth-accent'
                    }`}
                  >
                    {selectedRequest.method}
                  </span>
                  <span className="font-mono text-earth-text truncate max-w-[260px]" title={selectedRequest.path}>
                    {selectedRequest.path}
                  </span>
                  <span className="font-mono text-earth-secondary tabular-nums">
                    {selectedRequest.state === 'pending'
                      ? 'Pending'
                      : selectedRequest.state === 'aborted'
                      ? 'Aborted'
                      : selectedRequest.statusCode !== null
                      ? `HTTP ${selectedRequest.statusCode}`
                      : 'Done'}
                  </span>
                  <span className="text-earth-border-strong">·</span>
                  {tracePathLoading ? (
                    <span className="inline-flex items-center gap-1 text-earth-muted">
                      <RefreshCw className="w-3 h-3 animate-spin" /> Mapping hops
                    </span>
                  ) : tracePathError ? (
                    <span className="inline-flex items-center gap-1.5 text-earth-error font-mono">
                      <span>{tracePathError}</span>
                      <button
                        type="button"
                        onClick={onRetryTracePath}
                        className="underline hover:no-underline font-semibold cursor-pointer"
                      >
                        Retry
                      </button>
                    </span>
                  ) : (
                    <span className="font-mono text-earth-muted tabular-nums">
                      {traceHopCount !== null ? `${traceHopCount} hops` : 'Active trace'}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={onDeselectTrace}
                    title="Clear trace selection (Esc)"
                    aria-label="Clear trace selection"
                    className="ml-0.5 p-0.5 rounded text-earth-muted hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {failureChain.length > 0 && (
                  <div
                    className={`inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono ${
                      failureChain[0].role === 'recovered'
                        ? 'bg-earth-warning/10 border-earth-warning/35 text-earth-text'
                        : 'bg-earth-error/8 border-earth-error/30 text-earth-error'
                    }`}
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-sans font-semibold text-[11px]">
                      {failureChain[0].role === 'recovered' ? 'Recovered at' : 'Failed at'}
                    </span>
                    {failureChain.map((entry, idx) => (
                      <span key={entry.nodeId} className="inline-flex items-center gap-1">
                        {idx > 0 && <span className="opacity-55">←</span>}
                        <button
                          type="button"
                          onClick={() => onFocusNode(entry.nodeId)}
                          title={entry.errorMessage || entry.operation}
                          className={`btn-tactile px-1.5 py-0.5 rounded text-[11px] cursor-pointer ${
                            idx === 0
                              ? entry.role === 'recovered'
                                ? 'bg-earth-warning/20 hover:bg-earth-warning/30 font-semibold text-earth-text'
                                : 'bg-earth-error text-white hover:bg-earth-error/90 font-semibold'
                              : 'hover:bg-earth-error/10 underline-offset-2 hover:underline'
                          }`}
                        >
                          {entry.label}
                          {idx === 0 && entry.operation
                            ? ` (${entry.operation}${entry.statusCode ? ` · ${entry.statusCode}` : ''})`
                            : ''}
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {!workbenchOpen && (
                <button
                  type="button"
                  onClick={onOpenWorkbench}
                  className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-earth-accent text-white text-xs font-medium hover:bg-earth-accent/90 cursor-pointer shrink-0"
                >
                  <TerminalSquare className="w-3.5 h-3.5" />
                  <span>Inspect Trace</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
});
