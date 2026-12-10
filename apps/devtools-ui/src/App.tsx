import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  fetchConfig,
  fetchEndpoints,
  fetchRequestsPage,
  RequestSummary,
  RequestsPagination,
  TopologyGranularity,
  TopologyWindowHours
} from './api/client';
import { isLocalInspector, PlatformConfig, websocketUrl } from './config';
import { useDynamicTopology } from './hooks/useDynamicTopology';
import { usePanelResize } from './hooks/usePanelResize';
import { useTraceData } from './hooks/useTraceData';
import { useConnectionMachine, useInspectionMachine, useReplayMachine } from './machines';
import { CommandPalette } from './components/CommandPalette';
import { DiscoveryDrawer } from './components/DiscoveryDrawer';
import { NodeInspector } from './components/NodeInspector';
import { StatusFilter, TrafficRail } from './components/TrafficRail';
import { TopologyCanvas, TopologyCanvasHandle } from './components/TopologyCanvas';
import { TraceWorkbench, WorkbenchTab } from './components/TraceWorkbench';
import { WorkspaceHeader } from './components/WorkspaceHeader';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export default function App() {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<TopologyCanvasHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Requests + Pagination + Live Stream Buffer
  const [requests, setRequests] = useState<RequestSummary[]>([]);
  const [pagination, setPagination] = useState<RequestsPagination | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isPaused, setIsPaused] = useState(false);
  const [bufferedCount, setBufferedCount] = useState(0);
  const [recentArrivalIds, setRecentArrivalIds] = useState<Set<string>>(() => new Set());

  const isPausedRef = useRef(false);
  isPausedRef.current = isPaused;
  const listScrolledDownRef = useRef(false);
  const bufferedMapRef = useRef<Map<string, RequestSummary>>(new Map());
  const liveUpdatesDuringRefresh = useRef<Map<string, RequestSummary> | null>(null);

  // Platform config & endpoint count (standalone mode)
  const [platformConfig, setPlatformConfig] = useState<PlatformConfig | null>(null);
  const [platformConfigLoading, setPlatformConfigLoading] = useState(!isLocalInspector);
  const [endpointCount, setEndpointCount] = useState<number | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [slowerThanMs, setSlowerThanMs] = useState(0);
  const [methodFilter, setMethodFilter] = useState<Set<string>>(() => new Set());
  const [serviceFilter, setServiceFilter] = useState<string | null>(null);

  // Topology view settings
  const [granularity, setGranularity] = useState<TopologyGranularity>('service');
  const [windowHours, setWindowHours] = useState<TopologyWindowHours>(24);

  // Panels & overlays
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>('waterfall');
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  // 120fps RAF panel resizers
  const sidebarResize = usePanelResize({
    cssVar: '--sidebar-w',
    storageKey: 'backendbhai.sidebarW',
    defaultSize: 312,
    min: 260,
    max: 440,
    axis: 'x',
    targetRef: shellRef
  });

  const workbenchResize = usePanelResize({
    cssVar: '--workbench-h',
    storageKey: 'backendbhai.workbenchH',
    defaultSize: 320,
    min: 180,
    max: 560,
    axis: 'y',
    invert: true,
    targetRef: shellRef
  });

  // 1. Inspection State Machine
  const inspection = useInspectionMachine(isLocalInspector ? requests : undefined);
  const selectedTraceId = inspection.selectedTraceId;
  const selectedNodeId = inspection.selectedNodeId;
  const hoveredNodeId = inspection.hoveredNodeId;
  const selectedRequest =
    requests.find((r) => r.traceId === selectedTraceId) ||
    inspection.selectedRequest ||
    null;

  // 2. Dynamic Topology Hook (barycenter layout + windowHours)
  const {
    nodes: graphNodes,
    edges: graphEdges,
    refresh: refreshTopology,
    status: topologyStatus,
    loading: topologyLoading,
    error: topologyError
  } = useDynamicTopology(inspection.tracePath, inspection.traceEdges, granularity, windowHours);

  // 3. Lazy Trace Data (waterfall, full detail, structured logs)
  const traceData = useTraceData(selectedTraceId);

  // 4. Replay State Machine
  const replay = useReplayMachine();

  // Merge requests helper
  const mergeIncoming = useCallback((incomingList: RequestSummary[], markRecent = false) => {
    setRequests((current) => {
      const byId = new Map(current.map((r) => [r.traceId, r]));
      for (const req of incomingList) byId.set(req.traceId, req);
      return [...byId.values()]
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, Math.max(150, current.length + incomingList.length));
    });
    if (markRecent && incomingList.length > 0) {
      const ids = incomingList.map((r) => r.traceId);
      setRecentArrivalIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });
      setTimeout(() => {
        setRecentArrivalIds((prev) => {
          const next = new Set(prev);
          ids.forEach((id) => next.delete(id));
          return next;
        });
      }, 600);
    }
  }, []);

  const refreshRequests = useCallback(async () => {
    const liveUpdates = new Map<string, RequestSummary>();
    liveUpdatesDuringRefresh.current = liveUpdates;
    try {
      const page = await fetchRequestsPage({ page: 1, limit: 50 });
      if (liveUpdatesDuringRefresh.current !== liveUpdates) return;
      setPagination(page.pagination ?? null);
      setRequests((current) => {
        const byId = new Map(current.map((r) => [r.traceId, r]));
        for (const r of page.data) byId.set(r.traceId, r);
        for (const [id, r] of liveUpdates) byId.set(id, r);
        return [...byId.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 200);
      });
      setLoadError(null);
    } catch (err) {
      if (liveUpdatesDuringRefresh.current === liveUpdates && liveUpdates.size === 0) {
        setLoadError(
          err instanceof ApiError ? err.detail || err.message : 'Could not reach the platform API'
        );
      }
    } finally {
      if (liveUpdatesDuringRefresh.current === liveUpdates) {
        liveUpdatesDuringRefresh.current = null;
      }
    }
  }, []);

  const handleLoadMore = useCallback(async () => {
    if (!pagination || pagination.page >= pagination.totalPages || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await fetchRequestsPage({ page: pagination.page + 1, limit: pagination.limit });
      setPagination(next.pagination ?? null);
      mergeIncoming(next.data, false);
    } catch {
      // keep existing items
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, mergeIncoming, pagination]);

  const handleNewRequest = useCallback(
    (incoming: RequestSummary) => {
      liveUpdatesDuringRefresh.current?.set(incoming.traceId, incoming);
      setLoadError(null);

      // Update an already-visible trace in place (e.g., pending -> completed),
      // otherwise buffer if user paused or scrolled down so rows never jump under cursor.
      if (isPausedRef.current || listScrolledDownRef.current) {
        bufferedMapRef.current.set(incoming.traceId, incoming);
        setBufferedCount(bufferedMapRef.current.size);
        return;
      }
      mergeIncoming([incoming], true);
    },
    [mergeIncoming]
  );

  const flushBufferedRequests = useCallback(() => {
    if (bufferedMapRef.current.size === 0) return;
    const queued = [...bufferedMapRef.current.values()];
    bufferedMapRef.current.clear();
    setBufferedCount(0);
    setIsPaused(false);
    mergeIncoming(queued, true);
  }, [mergeIncoming]);

  const handleTogglePause = useCallback(() => {
    setIsPaused((prev) => {
      const next = !prev;
      if (!next && bufferedMapRef.current.size > 0) {
        const queued = [...bufferedMapRef.current.values()];
        bufferedMapRef.current.clear();
        setBufferedCount(0);
        mergeIncoming(queued, false);
      }
      return next;
    });
  }, [mergeIncoming]);

  const handleListScrollStateChange = useCallback((scrolledDown: boolean) => {
    listScrolledDownRef.current = scrolledDown;
    if (!scrolledDown && !isPausedRef.current && bufferedMapRef.current.size > 0) {
      const queued = [...bufferedMapRef.current.values()];
      bufferedMapRef.current.clear();
      setBufferedCount(0);
      mergeIncoming(queued, true);
    }
  }, [mergeIncoming]);

  // Debounced topology refresh on incoming WS events to avoid jitter
  const wsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleTopologyRefresh = useCallback(() => {
    if (wsRefreshTimerRef.current) return;
    wsRefreshTimerRef.current = setTimeout(() => {
      wsRefreshTimerRef.current = null;
      void refreshTopology();
    }, 800);
  }, [refreshTopology]);

  useEffect(() => {
    return () => {
      if (wsRefreshTimerRef.current) clearTimeout(wsRefreshTimerRef.current);
    };
  }, []);

  const handleConnectionOpen = useCallback(() => {
    void refreshRequests();
    void refreshTopology();
  }, [refreshRequests, refreshTopology]);

  // 5. Connection State Machine
  const connection = useConnectionMachine({
    url: isLocalInspector ? '/api/local/events' : websocketUrl('/ws'),
    transport: isLocalInspector ? 'event-stream' : 'websocket',
    onOpen: handleConnectionOpen,
    onNewRequest: handleNewRequest,
    onRefresh: scheduleTopologyRefresh
  });

  // Initial data & platform config load
  useEffect(() => {
    void refreshRequests();
  }, [refreshRequests]);

  useEffect(() => {
    if (isLocalInspector) return;
    const controller = new AbortController();
    setPlatformConfigLoading(true);
    fetchConfig(controller.signal)
      .then((cfg) => setPlatformConfig(cfg))
      .catch(() => setPlatformConfig(null))
      .finally(() => setPlatformConfigLoading(false));

    fetchEndpoints({}, controller.signal)
      .then((res) => setEndpointCount(res.meta.total))
      .catch(() => {});

    return () => controller.abort();
  }, []);

  // Filters
  const observedMethods = useMemo(
    () => Array.from(new Set(requests.map((r) => r.method).filter(Boolean))).sort(),
    [requests]
  );

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter((r) => {
      if (serviceFilter) {
        const services = Array.isArray(r.services) ? r.services : [];
        if (r.rootService !== serviceFilter && !services.includes(serviceFilter)) return false;
      }
      if (q) {
        const servicesText = Array.isArray(r.services) ? r.services.join(' ') : '';
        const haystack = `${r.path || ''} ${r.method || ''} ${r.rootService || ''} ${r.traceId || ''} ${r.statusCode ?? ''} ${servicesText}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (statusFilter === 'error' && !r.hasError) return false;
      if (statusFilter === 'success' && (r.hasError || r.state === 'pending')) return false;
      if (slowerThanMs > 0 && (r.durationMs ?? 0) < slowerThanMs) return false;
      if (methodFilter.size > 0 && !methodFilter.has(r.method)) return false;
      return true;
    });
  }, [requests, searchQuery, statusFilter, slowerThanMs, methodFilter, serviceFilter]);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (slowerThanMs > 0 ? 1 : 0) +
    (methodFilter.size > 0 ? 1 : 0) +
    (serviceFilter ? 1 : 0);

  const clearFilters = useCallback(() => {
    setStatusFilter('all');
    setSlowerThanMs(0);
    setMethodFilter(new Set());
    setServiceFilter(null);
    setSearchQuery('');
  }, []);

  const toggleMethod = useCallback((method: string) => {
    setMethodFilter((prev) => {
      const next = new Set(prev);
      if (next.has(method)) next.delete(method);
      else next.add(method);
      return next;
    });
  }, []);

  // Actions
  const handleSelectRequest = useCallback(
    (traceId: string) => {
      const nextReq =
        traceId === selectedTraceId
          ? null
          : requests.find((r) => r.traceId === traceId) || null;
      inspection.selectTrace(nextReq);
      replay.selectTarget(nextReq);
    },
    [inspection, replay, requests, selectedTraceId]
  );

  const handleDeselectTrace = useCallback(() => {
    inspection.selectTrace(null);
    replay.selectTarget(null);
  }, [inspection, replay]);

  // Focus node + smoothly glide camera to center it
  const handleFocusNodeAndGlide = useCallback(
    (nodeId: string) => {
      inspection.focusNode(nodeId);
      canvasRef.current?.focusNodeById(nodeId, true);
    },
    [inspection]
  );

  const handleSelectNode = useCallback(
    (nodeId: string) => {
      inspection.selectNode(nodeId);
    },
    [inspection]
  );

  const handleRefreshAll = useCallback(() => {
    void refreshRequests();
    void refreshTopology();
  }, [refreshRequests, refreshTopology]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Command Palette: Ctrl+K or Cmd+K works even inside inputs
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }

      if (paletteOpen || discoveryOpen) return;

      if (e.key === 'Escape') {
        if (selectedNodeId) {
          inspection.deselectNode();
        } else if (selectedTraceId) {
          handleDeselectTrace();
        }
        return;
      }

      if (isTypingTarget(e.target)) return;

      if (e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        canvasRef.current?.fitToView(true);
      } else if (e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setGranularity((g) => (g === 'service' ? 'endpoint' : 'service'));
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setWorkbenchOpen((o) => !o);
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        canvasRef.current?.zoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        canvasRef.current?.zoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        canvasRef.current?.resetZoom();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (filteredRequests.length === 0) return;
        e.preventDefault();
        const idx = selectedTraceId
          ? filteredRequests.findIndex((r) => r.traceId === selectedTraceId)
          : -1;
        const nextIdx =
          e.key === 'ArrowDown'
            ? idx < filteredRequests.length - 1
              ? idx + 1
              : 0
            : idx > 0
            ? idx - 1
            : filteredRequests.length - 1;
        const nextReq = filteredRequests[nextIdx];
        if (nextReq) {
          inspection.selectTrace(nextReq);
          replay.selectTarget(nextReq);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    discoveryOpen,
    filteredRequests,
    handleDeselectTrace,
    inspection,
    paletteOpen,
    replay,
    selectedNodeId,
    selectedTraceId
  ]);

  const selectedNode = useMemo(
    () => graphNodes.find((n) => n.id === selectedNodeId) || null,
    [graphNodes, selectedNodeId]
  );

  const selectedTraceStep = useMemo(() => {
    if (!selectedNode || !selectedTraceId || !inspection.tracePath) return null;
    const svc = selectedNode.serviceName || selectedNode.id;
    return (
      inspection.tracePath.find((s) => s.serviceName === selectedNode.id) ||
      inspection.tracePath.find((s) => s.serviceName === svc) ||
      null
    );
  }, [inspection.tracePath, selectedNode, selectedTraceId]);

  const granularityKey = `${granularity}:${windowHours}`;

  return (
    <div
      ref={shellRef}
      className="flex h-screen w-screen bg-earth-base text-earth-text font-sans antialiased overflow-hidden selection:bg-earth-border"
      data-app="backendbhai"
      data-connection-status={connection.status}
      data-connection-attempts={connection.reconnectAttempts}
      data-connection-latency={connection.latencyMs ?? ''}
      data-inspection-mode={inspection.mode}
      data-active-trace-id={inspection.selectedTraceId ?? ''}
      data-selected-node-id={inspection.selectedNodeId ?? ''}
      data-topology-status={topologyStatus}
      data-replay-status={replay.status}
      data-replay-delta={replay.comparison?.durationDeltaMs ?? ''}
      data-replay-status-match={String(replay.comparison?.statusMatch ?? '')}
    >
      {/* 1. LEFT LIVE TRAFFIC RAIL */}
      <TrafficRail
        requests={requests}
        filteredRequests={filteredRequests}
        selectedTraceId={selectedTraceId}
        searchQuery={searchQuery}
        statusFilter={statusFilter}
        slowerThanMs={slowerThanMs}
        methodFilter={methodFilter}
        serviceFilter={serviceFilter}
        observedMethods={observedMethods}
        activeFilterCount={activeFilterCount}
        loadError={loadError}
        pagination={pagination}
        loadingMore={loadingMore}
        isPaused={isPaused}
        bufferedCount={bufferedCount}
        recentArrivalIds={recentArrivalIds}
        connection={connection}
        platformConfig={platformConfig}
        platformConfigLoading={platformConfigLoading}
        searchInputRef={searchInputRef}
        isResizing={sidebarResize.isResizing}
        onStartResize={sidebarResize.startResize}
        onSearchChange={setSearchQuery}
        onStatusFilterChange={setStatusFilter}
        onSlowerThanChange={setSlowerThanMs}
        onToggleMethod={toggleMethod}
        onClearServiceFilter={() => setServiceFilter(null)}
        onClearFilters={clearFilters}
        onSelectRequest={handleSelectRequest}
        onTogglePause={handleTogglePause}
        onFlushBuffer={flushBufferedRequests}
        onLoadMore={handleLoadMore}
        onListScrollStateChange={handleListScrollStateChange}
      />

      {/* 2. WORKSPACE STAGE */}
      <main className="flex-1 flex flex-col min-w-0 bg-earth-base relative">
        <WorkspaceHeader
          productName={platformConfig?.product?.name ?? null}
          granularity={granularity}
          windowHours={windowHours}
          topologyStatus={topologyStatus}
          nodeCount={graphNodes.length}
          edgeCount={graphEdges.length}
          endpointCount={endpointCount}
          selectedRequest={selectedRequest}
          traceHopCount={inspection.tracePath ? inspection.tracePath.length : null}
          tracePathLoading={inspection.tracePathLoading}
          tracePathError={inspection.tracePathError}
          failureChain={inspection.failureChain}
          workbenchOpen={workbenchOpen}
          onGranularityChange={setGranularity}
          onWindowHoursChange={setWindowHours}
          onRefresh={handleRefreshAll}
          onOpenDiscovery={() => setDiscoveryOpen(true)}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onDeselectTrace={handleDeselectTrace}
          onRetryTracePath={inspection.retryTracePath}
          onFocusNode={handleFocusNodeAndGlide}
          onOpenWorkbench={() => setWorkbenchOpen(true)}
        />

        {/* Center Canvas + Right Slide-Over Node Inspector */}
        <div className="flex-1 relative flex flex-col min-h-0 overflow-hidden">
          <TopologyCanvas
            ref={canvasRef}
            nodes={graphNodes}
            edges={graphEdges}
            selectedTraceId={selectedTraceId}
            selectedNodeId={selectedNodeId}
            hoveredNodeId={hoveredNodeId}
            topologyStatus={topologyStatus}
            loading={topologyLoading}
            error={topologyError}
            inspectorOpen={selectedNode !== null}
            granularityKey={granularityKey}
            onSelectNode={handleSelectNode}
            onDeselectNode={inspection.deselectNode}
            onHoverNode={inspection.hoverNode}
            onRefresh={handleRefreshAll}
            onOpenDiscovery={!isLocalInspector ? () => setDiscoveryOpen(true) : undefined}
          />

          {selectedNode && (
            <NodeInspector
              node={selectedNode}
              selectedTraceId={selectedTraceId}
              traceStep={selectedTraceStep}
              nodeDetail={inspection.nodeDetail}
              nodeDetailLoading={inspection.nodeDetailLoading}
              onClose={inspection.deselectNode}
              onFocusNode={handleFocusNodeAndGlide}
              onCenterOnCanvas={(id) => canvasRef.current?.focusNodeById(id, true)}
              onFilterByService={(svc) => setServiceFilter(svc)}
            />
          )}
        </div>

        {/* 3. BOTTOM TRACE & REPLAY WORKBENCH */}
        <TraceWorkbench
          open={workbenchOpen}
          isResizing={workbenchResize.isResizing}
          activeTab={workbenchTab}
          selectedRequest={selectedRequest}
          tracePath={inspection.tracePath}
          traceEdges={inspection.traceEdges}
          traceDetail={traceData.detail}
          waterfall={traceData.waterfall}
          logs={traceData.logs}
          traceDataLoading={traceData.loading}
          traceDataError={traceData.error}
          productBaseUrl={platformConfig?.product?.baseUrl ?? null}
          replay={replay}
          onToggleOpen={() => setWorkbenchOpen((o) => !o)}
          onTabChange={setWorkbenchTab}
          onStartResize={workbenchResize.startResize}
          onReloadTraceData={traceData.reload}
          onFocusNode={handleFocusNodeAndGlide}
        />
      </main>

      {/* 4. OVERLAYS */}
      {!isLocalInspector && (
        <DiscoveryDrawer
          open={discoveryOpen}
          platformConfig={platformConfig}
          onClose={() => setDiscoveryOpen(false)}
          onEndpointsChanged={setEndpointCount}
          onProbeCompleted={handleRefreshAll}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        nodes={graphNodes}
        requests={requests}
        granularity={granularity}
        isPaused={isPaused}
        onClose={() => setPaletteOpen(false)}
        onFocusNode={handleFocusNodeAndGlide}
        onSelectRequest={handleSelectRequest}
        onFitView={() => canvasRef.current?.fitToView(true)}
        onToggleGranularity={() => setGranularity((g) => (g === 'service' ? 'endpoint' : 'service'))}
        onToggleWorkbench={() => setWorkbenchOpen((o) => !o)}
        onOpenDiscovery={() => setDiscoveryOpen(true)}
        onTogglePause={handleTogglePause}
        onRefresh={handleRefreshAll}
      />
    </div>
  );
}
