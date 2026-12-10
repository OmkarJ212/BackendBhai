import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { ZoomIn, ZoomOut, Maximize2, RotateCcw, Radio } from 'lucide-react';
import { GraphEdge, GraphNode, TopologyStatus } from '../hooks/useDynamicTopology';
import { CameraState, CanvasBounds, CanvasSubRect, useFluidCamera } from '../hooks/useFluidCamera';
import { isLocalInspector } from '../config';

const NODE_W = 204;
const NODE_H = 112;
const CANVAS_PAD = 128;
const SLOW_HOP_MS = 1000;
const ERROR_RATE_SEVERE = 0.05;
const MINIMAP_W = 168;
const MINIMAP_H = 104;

const FLOW_STROKE: Record<'error' | 'slow' | 'ok', string> = {
  error: 'var(--color-earth-error)',
  slow: 'var(--color-earth-warning)',
  ok: 'var(--color-earth-success)'
};

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type NodeHealth = 'error' | 'warning' | 'ok' | 'idle';

function formatMs(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value}ms`;
}

/** Splits backend endpoint labels like "POST /api/orders (api-gateway)" cleanly. */
function splitNodeLabel(node: GraphNode): { title: string; subtitle: string | null } {
  const m = node.label.match(/^(.*)\s+\(([^()]+)\)$/);
  if (m) {
    return { title: m[1].trim(), subtitle: m[2].trim() };
  }
  return {
    title: node.label,
    subtitle: node.serviceName && node.serviceName !== node.label ? node.serviceName : null
  };
}

/**
 * Unified health & latency classifier shared by node cards, borders, icons, and minimap
 * so green / amber / red never contradict each other across views.
 */
function classifyNode(node: GraphNode, isTraceActive: boolean): {
  health: NodeHealth;
  latencyTone: 'error' | 'warning' | 'ok' | 'muted';
  errorRatePct: number | null;
  effectiveCalls: number;
  effectiveErrors: number;
  effectiveAvgMs: number;
} {
  const inTrace = node.traceStatus !== undefined;

  if (isTraceActive && inTrace) {
    const dur = node.traceTotalMs ?? node.traceSelfMs ?? 0;
    if (node.traceStatus === 'error') {
      const isRecovered = node.failureRole === 'recovered';
      return {
        health: isRecovered ? 'warning' : 'error',
        latencyTone: isRecovered ? 'warning' : 'error',
        errorRatePct: null,
        effectiveCalls: node.spanCount,
        effectiveErrors: node.errorCount,
        effectiveAvgMs: dur
      };
    }
    if (dur >= SLOW_HOP_MS) {
      return {
        health: 'warning',
        latencyTone: 'warning',
        errorRatePct: null,
        effectiveCalls: node.spanCount,
        effectiveErrors: 0,
        effectiveAvgMs: dur
      };
    }
    return {
      health: 'ok',
      latencyTone: 'ok',
      errorRatePct: null,
      effectiveCalls: node.spanCount,
      effectiveErrors: 0,
      effectiveAvgMs: dur
    };
  }

  // Global view: evaluate traffic consistently across instrumented services,
  // uninstrumented leaves (inbound), and client-only emitters (outbound).
  const effectiveCalls =
    node.spanCount > 0 ? node.spanCount : node.inboundCalls > 0 ? node.inboundCalls : node.outboundCalls;
  const effectiveErrors =
    node.spanCount > 0 ? node.errorCount : node.inboundCalls > 0 ? node.inboundErrors : node.outboundErrors;
  const effectiveAvgMs =
    node.spanCount > 0 ? node.avgDurationMs : node.inboundCalls > 0 ? node.inboundAvgMs : node.outboundAvgMs;

  if (effectiveCalls === 0) {
    return {
      health: 'idle',
      latencyTone: 'muted',
      errorRatePct: null,
      effectiveCalls: 0,
      effectiveErrors: 0,
      effectiveAvgMs: 0
    };
  }

  const errorRate = effectiveErrors / effectiveCalls;
  const errorRatePct = effectiveErrors > 0 ? Math.max(1, Math.round(errorRate * 100)) : null;
  const latencyTone: 'warning' | 'ok' = effectiveAvgMs >= SLOW_HOP_MS ? 'warning' : 'ok';

  const health: NodeHealth =
    errorRate >= ERROR_RATE_SEVERE
      ? 'error'
      : effectiveErrors > 0 || effectiveAvgMs >= SLOW_HOP_MS
      ? 'warning'
      : 'ok';

  return {
    health,
    latencyTone,
    errorRatePct,
    effectiveCalls,
    effectiveErrors,
    effectiveAvgMs
  };
}

export interface TopologyCanvasHandle {
  fitToView: (animate?: boolean) => void;
  focusNodeById: (nodeId: string, animate?: boolean) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetZoom: () => void;
}

interface TopologyCanvasProps {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedTraceId: string | null;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  topologyStatus: TopologyStatus;
  loading: boolean;
  error: string | null;
  inspectorOpen: boolean;
  granularityKey: string;
  onSelectNode: (nodeId: string) => void;
  onDeselectNode: () => void;
  onHoverNode: (nodeId: string | null) => void;
  onRefresh: () => void;
  onOpenDiscovery?: () => void;
}

interface NodeCardProps {
  node: GraphNode;
  leftPx: number;
  topPx: number;
  isSelected: boolean;
  isTraceActive: boolean;
  isHighlighted: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
}

const TopologyNodeCard = React.memo(function TopologyNodeCard({
  node,
  leftPx,
  topPx,
  isSelected,
  isTraceActive,
  isHighlighted,
  onSelect,
  onHover
}: NodeCardProps) {
  const inTrace = node.traceStatus !== undefined;
  const isClickable = !isTraceActive || inTrace;
  const Icon = node.icon;
  const { title, subtitle } = splitNodeLabel(node);
  const { health, latencyTone, errorRatePct, effectiveErrors } = classifyNode(node, isTraceActive);

  const selfPct =
    inTrace &&
    node.traceSelfMs !== undefined &&
    node.traceTotalMs !== undefined &&
    node.traceTotalMs > 0
      ? Math.max(4, Math.min(100, Math.round((node.traceSelfMs / node.traceTotalMs) * 100)))
      : null;

  const ringClass = isSelected
    ? 'border-earth-accent ring-2 ring-earth-accent/25 shadow-[0_8px_24px_rgba(45,36,27,0.12)]'
    : inTrace && node.failureRole === 'root_cause'
    ? 'border-earth-error ring-2 ring-earth-error/25 shadow-[0_6px_20px_rgba(224,22,39,0.12)]'
    : inTrace && node.failureRole === 'recovered'
    ? 'border-earth-warning border-dashed ring-1 ring-earth-warning/25 shadow-[0_4px_14px_rgba(45,36,27,0.06)]'
    : health === 'error'
    ? 'border-earth-error/45 shadow-[0_4px_14px_rgba(45,36,27,0.06)] hover:border-earth-error/70'
    : health === 'warning'
    ? 'border-earth-warning/55 shadow-[0_4px_14px_rgba(45,36,27,0.05)] hover:border-earth-warning/80'
    : 'border-earth-border shadow-[0_2px_10px_rgba(45,36,27,0.04)] hover:border-earth-accent/45 hover:shadow-[0_6px_18px_rgba(45,36,27,0.08)]';

  const latencyColorClass =
    latencyTone === 'error'
      ? 'text-earth-error'
      : latencyTone === 'warning'
      ? 'text-earth-warning'
      : latencyTone === 'ok'
      ? 'text-earth-success'
      : 'text-earth-muted';

  const iconColorClass =
    health === 'error'
      ? 'text-earth-error'
      : health === 'warning'
      ? 'text-earth-warning'
      : isSelected
      ? 'text-earth-accent'
      : health === 'idle'
      ? 'text-earth-muted'
      : 'text-earth-secondary';

  return (
    <div
      role={isClickable ? 'button' : undefined}
      tabIndex={isClickable ? 0 : undefined}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (!isClickable) return;
        e.stopPropagation();
        onSelect(node.id);
      }}
      onKeyDown={(e) => {
        if (!isClickable) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(node.id);
        }
      }}
      onMouseEnter={() => !isTraceActive && onHover(node.id)}
      onMouseLeave={() => !isTraceActive && onHover(null)}
      className={`topology-node-card absolute w-[204px] h-[112px] px-3.5 py-2.5 rounded-xl bg-earth-surface border z-10 select-none flex flex-col justify-between ${
        isClickable ? 'cursor-pointer' : 'cursor-default'
      } ${!isHighlighted ? 'opacity-30' : 'opacity-100'} ${ringClass}`}
      style={{
        left: leftPx,
        top: topPx
      }}
    >
      {inTrace && node.failureRole === 'root_cause' && (
        <div className="absolute -top-2.5 right-3 px-2 py-0.5 rounded-full bg-earth-error text-white text-[10px] font-semibold tracking-wide shadow-xs">
          Failed here
        </div>
      )}
      {inTrace && node.failureRole === 'propagated' && (
        <div className="absolute -top-2.5 right-3 px-2 py-0.5 rounded-full bg-earth-error/10 text-earth-error border border-earth-error/30 text-[10px] font-semibold">
          Propagated
        </div>
      )}
      {inTrace && node.failureRole === 'recovered' && (
        <div className="absolute -top-2.5 right-3 px-2 py-0.5 rounded-full bg-earth-warning/15 text-earth-text border border-earth-warning/40 text-[10px] font-semibold">
          Recovered
        </div>
      )}

      {/* Top Metadata Row: Kind + Service Subtitle + Status / Error-Rate Badge */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <span
          className="text-[10px] font-medium text-earth-muted truncate"
          title={subtitle ? `${node.kind || 'service'} · ${subtitle}` : node.kind || 'service'}
        >
          <span className="capitalize">{node.kind || 'service'}</span>
          {subtitle && <span className="text-earth-secondary"> · {subtitle}</span>}
        </span>

        {inTrace && node.httpStatusCode ? (
          <span
            className={`font-mono text-[10px] font-semibold tabular-nums shrink-0 ${
              node.httpStatusCode >= 400 ? 'text-earth-error' : 'text-earth-secondary'
            }`}
          >
            {node.httpStatusCode}
          </span>
        ) : inTrace && node.traceSpanCount && node.traceSpanCount > 1 ? (
          <span
            title={`${node.traceSpanCount} calls recorded in this trace`}
            className="px-1.5 py-0.25 rounded bg-earth-subtle border border-earth-border font-mono text-[9.5px] font-semibold tabular-nums text-earth-secondary shrink-0"
          >
            {node.traceSpanCount} calls
          </span>
        ) : !isTraceActive && errorRatePct !== null ? (
          <span
            title={`${effectiveErrors} recorded error${effectiveErrors === 1 ? '' : 's'}`}
            className={`px-1.5 py-0.25 rounded font-mono text-[9.5px] font-semibold tabular-nums shrink-0 ${
              health === 'error'
                ? 'bg-earth-error/10 text-earth-error'
                : 'bg-earth-warning/14 text-earth-warning'
            }`}
          >
            {errorRatePct}% err
          </span>
        ) : null}
      </div>

      {/* Main Title Row */}
      <div className="font-semibold flex items-center gap-2 text-[13px] text-earth-text" title={node.label}>
        <Icon className={`w-4 h-4 shrink-0 stroke-[1.75] ${iconColorClass}`} />
        <span className="truncate">{title}</span>
      </div>

      {/* Bottom Metrics Row */}
      {inTrace ? (
        <div>
          <div className="flex items-baseline justify-between gap-2 tabular-nums">
            <span className={`text-xs font-mono font-semibold ${latencyColorClass}`}>
              {formatMs(node.traceSelfMs)} <span className="font-normal text-earth-muted">self</span>
            </span>
            <span className="text-[11px] font-mono text-earth-secondary">
              {formatMs(node.traceTotalMs)}
            </span>
          </div>
          {selfPct !== null && (
            <div className="mt-1.5 h-1 w-full rounded-full bg-earth-border overflow-hidden">
              <div
                className={`h-full rounded-full ${
                  health === 'error'
                    ? 'bg-earth-error'
                    : health === 'warning'
                    ? 'bg-earth-warning'
                    : 'bg-earth-success'
                }`}
                style={{ width: `${selfPct}%` }}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-0.5 tabular-nums">
          {node.spanCount > 0 ? (
            <>
              <div className={`text-xs font-mono font-semibold ${latencyColorClass}`}>
                {node.avgDurationMs}ms <span className="font-normal text-earth-muted">avg</span>
              </div>
              <div className="text-[11px] font-mono text-earth-muted truncate">
                p95 {node.p95DurationMs}ms · {node.spanCount} reqs
              </div>
            </>
          ) : node.inboundCalls > 0 ? (
            <>
              <div className={`text-xs font-mono font-semibold ${latencyColorClass}`}>
                {node.inboundAvgMs}ms <span className="font-normal text-earth-muted">avg</span>
              </div>
              <div className="text-[11px] font-mono text-earth-muted truncate">
                {node.inboundCalls} calls in · callers
              </div>
            </>
          ) : node.outboundCalls > 0 ? (
            <>
              <div className={`text-xs font-mono font-semibold ${latencyColorClass}`}>
                {node.outboundAvgMs}ms <span className="font-normal text-earth-muted">avg</span>
              </div>
              <div className="text-[11px] font-mono text-earth-muted truncate">
                {node.outboundCalls} outbound · client
              </div>
            </>
          ) : (
            <div className="text-xs font-mono text-earth-muted">No traffic yet</div>
          )}
        </div>
      )}
    </div>
  );
});

export const TopologyCanvas = React.forwardRef<TopologyCanvasHandle, TopologyCanvasProps>(
  function TopologyCanvas(
    {
      nodes,
      edges,
      selectedTraceId,
      selectedNodeId,
      hoveredNodeId,
      topologyStatus,
      loading,
      error,
      inspectorOpen,
      granularityKey,
      onSelectNode,
      onDeselectNode,
      onHoverNode,
      onRefresh,
      onOpenDiscovery
    },
    ref
  ) {
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);
    const zoomLabelRef = useRef<HTMLDivElement | null>(null);
    const minimapBoxRef = useRef<HTMLDivElement | null>(null);

    const canvas: CanvasBounds = useMemo(() => {
      if (nodes.length === 0) return { width: 1000, height: 600, minX: 0, minY: 0 };
      const xs = nodes.map((n) => n.x);
      const ys = nodes.map((n) => n.y);
      return {
        minX: Math.min(...xs) - NODE_W / 2 - CANVAS_PAD,
        minY: Math.min(...ys) - NODE_H / 2 - CANVAS_PAD,
        width: Math.max(...xs) - Math.min(...xs) + NODE_W + CANVAS_PAD * 2,
        height: Math.max(...ys) - Math.min(...ys) + NODE_H + CANVAS_PAD * 2
      };
    }, [nodes]);

    // Bounding sub-rect for connected nodes only (used for smart initial framing)
    const connectedSubRect: CanvasSubRect | null = useMemo(() => {
      const connected = nodes.filter((n) => !n.isIsolated);
      if (connected.length === 0) return null;
      const pad = 88;
      const minX = Math.min(...connected.map((n) => n.x - canvas.minX - NODE_W / 2)) - pad;
      const minY = Math.min(...connected.map((n) => n.y - canvas.minY - NODE_H / 2)) - pad;
      const maxX = Math.max(...connected.map((n) => n.x - canvas.minX + NODE_W / 2)) + pad;
      const maxY = Math.max(...connected.map((n) => n.y - canvas.minY + NODE_H / 2)) + pad;
      return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    }, [nodes, canvas.minX, canvas.minY]);

    // Quiet shelf divider Y position when isolated nodes sit below connected components
    const isolatedShelfInfo = useMemo(() => {
      const hasConnected = nodes.some((n) => !n.isIsolated);
      const isolated = nodes.filter((n) => n.isIsolated);
      if (!hasConnected || isolated.length === 0) return null;
      const topY = Math.min(...isolated.map((n) => n.y - canvas.minY - NODE_H / 2));
      const leftX = Math.min(...isolated.map((n) => n.x - canvas.minX - NODE_W / 2));
      return { x: leftX, y: topY - 34, count: isolated.length };
    }, [nodes, canvas.minX, canvas.minY]);

    const canvasRef = useRef(canvas);
    canvasRef.current = canvas;
    const connectedSubRectRef = useRef(connectedSubRect);
    connectedSubRectRef.current = connectedSubRect;
    const nodesRef = useRef(nodes);
    nodesRef.current = nodes;
    const inspectorOpenRef = useRef(inspectorOpen);
    inspectorOpenRef.current = inspectorOpen;

    // Update minimap viewport rectangle directly inside camera RAF (0 React re-renders)
    const handleCameraFrame = useCallback((cam: CameraState, vpW: number, vpH: number) => {
      const box = minimapBoxRef.current;
      const c = canvasRef.current;
      if (!box || c.width <= 0 || c.height <= 0 || vpW <= 0 || vpH <= 0) return;

      const scale = Math.min((MINIMAP_W - 12) / c.width, (MINIMAP_H - 12) / c.height);
      const offsetX = (MINIMAP_W - c.width * scale) / 2;
      const offsetY = (MINIMAP_H - c.height * scale) / 2;

      const visibleX = -cam.x / cam.scale;
      const visibleY = -cam.y / cam.scale;
      const visibleW = vpW / cam.scale;
      const visibleH = vpH / cam.scale;

      const left = offsetX + visibleX * scale;
      const top = offsetY + visibleY * scale;
      const width = visibleW * scale;
      const height = visibleH * scale;

      box.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;
      box.style.width = `${Math.max(12, width).toFixed(1)}px`;
      box.style.height = `${Math.max(10, height).toFixed(1)}px`;
    }, []);

    const camera = useFluidCamera({
      viewportRef,
      contentRef,
      zoomLabelRef,
      onCameraFrame: handleCameraFrame
    });

    const getInsetRight = () => (inspectorOpenRef.current ? 372 : 0);

    const fitPreferred = useCallback(
      (animate = true, includeIsolated = false) => {
        const sub = !includeIsolated ? connectedSubRectRef.current : null;
        if (sub) {
          camera.fitRect(sub, { animate, insetRight: getInsetRight(), maxScale: 1.06 });
        } else {
          camera.fitToView(canvasRef.current, { animate, insetRight: getInsetRight(), maxScale: 1.06 });
        }
      },
      [camera]
    );

    // Auto-fit on first arrival or granularity/window switch (frames connected architecture cleanly)
    const didInitialFitRef = useRef(false);
    const lastGranularityKeyRef = useRef(granularityKey);

    useEffect(() => {
      if (nodes.length === 0) return;
      const granularityChanged = lastGranularityKeyRef.current !== granularityKey;
      if (!didInitialFitRef.current || granularityChanged) {
        lastGranularityKeyRef.current = granularityKey;
        const animate = didInitialFitRef.current;
        didInitialFitRef.current = true;
        camera.hasUserMovedRef.current = false;
        fitPreferred(animate, false);
      }
    }, [nodes.length, granularityKey, camera, fitPreferred]);

    // Smart active-trace auto-framing: when inspecting a trace, smoothly frame its active nodes
    const lastFramedTraceRef = useRef<string | null>(null);
    useEffect(() => {
      if (!selectedTraceId) {
        if (lastFramedTraceRef.current !== null) {
          lastFramedTraceRef.current = null;
          fitPreferred(true, false);
        }
        return;
      }
      const traceNodes = nodes.filter((n) => n.traceStatus !== undefined);
      if (traceNodes.length === 0) return;
      const frameKey = `${selectedTraceId}:${traceNodes.map((n) => n.id).sort().join('|')}`;
      if (lastFramedTraceRef.current === frameKey) return;
      lastFramedTraceRef.current = frameKey;

      const pad = 96;
      const minX = Math.min(...traceNodes.map((n) => n.x - canvas.minX - NODE_W / 2)) - pad;
      const minY = Math.min(...traceNodes.map((n) => n.y - canvas.minY - NODE_H / 2)) - pad;
      const maxX = Math.max(...traceNodes.map((n) => n.x - canvas.minX + NODE_W / 2)) + pad;
      const maxY = Math.max(...traceNodes.map((n) => n.y - canvas.minY + NODE_H / 2)) + pad;

      camera.fitRect(
        { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        { animate: true, insetRight: getInsetRight(), maxScale: 1.04 }
      );
    }, [selectedTraceId, nodes, canvas.minX, canvas.minY, camera, fitPreferred]);

    useImperativeHandle(
      ref,
      () => ({
        fitToView: (animate = true) => {
          camera.hasUserMovedRef.current = false;
          fitPreferred(animate, true);
        },
        focusNodeById: (nodeId: string, animate = true) => {
          const target = nodesRef.current.find((n) => n.id === nodeId);
          if (!target) return;
          const c = canvasRef.current;
          camera.focusCanvasPoint(target.x - c.minX, target.y - c.minY, {
            minScale: 0.96,
            insetRight: 372,
            animate
          });
        },
        zoomIn: () => camera.zoomAt(1.22),
        zoomOut: () => camera.zoomAt(1 / 1.22),
        resetZoom: () => camera.resetZoom(canvasRef.current, getInsetRight())
      }),
      [camera, fitPreferred]
    );

    const connectedNodes = useMemo(() => {
      if (!hoveredNodeId) return new Set<string>();
      const reachable = new Set<string>([hoveredNodeId]);
      const queue = [hoveredNodeId];
      while (queue.length > 0) {
        const current = queue.shift();
        for (const edge of edges) {
          if (edge.source === current && !reachable.has(edge.target)) {
            reachable.add(edge.target);
            queue.push(edge.target);
          }
          if (edge.target === current && !reachable.has(edge.source)) {
            reachable.add(edge.source);
            queue.push(edge.source);
          }
        }
      }
      return reachable;
    }, [hoveredNodeId, edges]);

    // Asymmetric obstacle-avoiding Bezier routing + padded label chip placement
    const edgeGeometry = useMemo(() => {
      const overlaps = (a: Rect, b: Rect) =>
        a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      const pointInRect = (x: number, y: number, r: Rect) =>
        x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const nodeRects: Rect[] = nodes.map((n) => ({
        x: n.x - canvas.minX - NODE_W / 2 - 12,
        y: n.y - canvas.minY - NODE_H / 2 - 12,
        w: NODE_W + 24,
        h: NODE_H + 24
      }));
      const obstacleById = new Map<string, Rect>(
        nodes.map((n) => [
          n.id,
          {
            x: n.x - canvas.minX - NODE_W / 2 - 16,
            y: n.y - canvas.minY - NODE_H / 2 - 16,
            w: NODE_W + 32,
            h: NODE_H + 32
          }
        ])
      );

      // Distribute outgoing/incoming ports cleanly along right/left card borders
      const outEdgesBySource = new Map<string, GraphEdge[]>();
      const inEdgesByTarget = new Map<string, GraphEdge[]>();
      for (const e of edges) {
        if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
        const outList = outEdgesBySource.get(e.source);
        if (outList) outList.push(e);
        else outEdgesBySource.set(e.source, [e]);
        const inList = inEdgesByTarget.get(e.target);
        if (inList) inList.push(e);
        else inEdgesByTarget.set(e.target, [e]);
      }

      const outOffsetByEdge = new Map<string, number>();
      outEdgesBySource.forEach((list) => {
        list.sort((a, b) => (nodeById.get(a.target)?.y ?? 0) - (nodeById.get(b.target)?.y ?? 0));
        const span = Math.min(44, (list.length - 1) * 18);
        list.forEach((e, idx) => {
          outOffsetByEdge.set(e.id, list.length === 1 ? 0 : -span / 2 + (idx * span) / (list.length - 1));
        });
      });

      const inOffsetByEdge = new Map<string, number>();
      inEdgesByTarget.forEach((list) => {
        list.sort((a, b) => (nodeById.get(a.source)?.y ?? 0) - (nodeById.get(b.source)?.y ?? 0));
        const span = Math.min(44, (list.length - 1) * 18);
        list.forEach((e, idx) => {
          inOffsetByEdge.set(e.id, list.length === 1 ? 0 : -span / 2 + (idx * span) / (list.length - 1));
        });
      });

      // Symmetric + asymmetric control-point detours handle steep diagonals around card corners
      const DETOUR_PAIRS: Array<[number, number]> = [
        [0, 0],
        [68, 68],
        [-68, -68],
        [110, 0],
        [0, 110],
        [-110, 0],
        [0, -110],
        [120, 120],
        [-120, -120],
        [160, -60],
        [-60, 160],
        [-160, 60],
        [60, -160],
        [185, 185],
        [-185, -185],
        [240, 120],
        [-240, -120],
        [260, 260],
        [-260, -260],
        [320, 320],
        [-320, -320]
      ];

      const placed: Rect[] = [];
      const CURVE_POSITIONS = [0.5, 0.43, 0.57, 0.35, 0.65, 0.27, 0.73];
      const LIFTS = [0, -24, 24, -46, 46, -68, 68];

      return edges.flatMap((edge) => {
        const s = nodeById.get(edge.source);
        const t = nodeById.get(edge.target);
        if (!s || !t) return [];

        const sxCenter = s.x - canvas.minX;
        const syCenter = s.y - canvas.minY;
        const txCenter = t.x - canvas.minX;
        const tyCenter = t.y - canvas.minY;

        const outOff = outOffsetByEdge.get(edge.id) ?? 0;
        const inOff = inOffsetByEdge.get(edge.id) ?? 0;

        const forward = txCenter > sxCenter + NODE_W * 0.6;
        const sx = forward ? sxCenter + NODE_W / 2 + 2 : sxCenter;
        const sy = forward ? syCenter + outOff : syCenter + (tyCenter >= syCenter ? NODE_H / 2 + 2 : -NODE_H / 2 - 2);
        const tx = forward ? txCenter - NODE_W / 2 - 6 : txCenter;
        const ty = forward ? tyCenter + inOff : tyCenter + (tyCenter >= syCenter ? -NODE_H / 2 - 6 : NODE_H / 2 + 6);
        const dx = Math.abs(tx - sx);

        const arch = !forward ? Math.max(120, dx * 0.5) : Math.max(56, dx * 0.44);
        const c1x = sx + arch;
        const c2x = tx - arch;

        const obstacles: Rect[] = [];
        obstacleById.forEach((rect, id) => {
          if (id !== edge.source && id !== edge.target) obstacles.push(rect);
        });

        const evalCubic = (u: number, y1: number, y2: number) => {
          const v = 1 - u;
          return {
            x: v * v * v * sx + 3 * v * v * u * c1x + 3 * v * u * u * c2x + u * u * u * tx,
            y: v * v * v * sy + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u * u * u * ty
          };
        };

        let bestC1y = sy;
        let bestC2y = ty;
        let bestCurveCost = Infinity;
        for (const [d1, d2] of DETOUR_PAIRS) {
          const candC1y = sy + d1;
          const candC2y = ty + d2;
          let hits = 0;
          for (let step = 2; step <= 28; step++) {
            const pt = evalCubic(step / 30, candC1y, candC2y);
            for (const ob of obstacles) {
              if (pointInRect(pt.x, pt.y, ob)) {
                hits++;
                break;
              }
            }
          }
          const cost = hits * 1000 + (Math.abs(d1) + Math.abs(d2)) * 0.5;
          if (cost < bestCurveCost) {
            bestCurveCost = cost;
            bestC1y = candC1y;
            bestC2y = candC2y;
          }
          if (hits === 0) break;
        }

        const c1y = bestC1y;
        const c2y = bestC2y;
        const pointAt = (u: number) => evalCubic(u, c1y, c2y);

        const hopMs = edge.traceDurationMs !== undefined ? edge.traceDurationMs : t.traceTotalMs;
        const edgeFailed = edge.traceStatus === 'error' || t.traceStatus === 'error';
        const flowState: 'error' | 'slow' | 'ok' = edgeFailed
          ? 'error'
          : hopMs !== undefined && hopMs >= SLOW_HOP_MS
          ? 'slow'
          : 'ok';
        const showsHop = edge.inSelectedTrace && hopMs !== undefined;

        const compactOp = (op: string, maxLen: number) => {
          const clean = op.replace(/^GRPC\s+/i, '');
          return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
        };

        const callCount = edge.traceCallCount ?? 0;
        const traceCalls = edge.traceCalls ?? [];
        const uniqueTraceOps = Array.from(new Set(traceCalls.map((c) => c.operation).filter(Boolean)));
        const traceErrCount = edge.traceErrorCount ?? 0;

        const shortOp = edge.traceOperation ? compactOp(edge.traceOperation, 26) : null;
        const topOp =
          !showsHop && edge.topOperations?.[0]?.operation
            ? compactOp(edge.topOperations[0].operation, 22)
            : null;

        let label: string;
        if (showsHop) {
          if (callCount > 1) {
            const errSuffix = traceErrCount > 0 ? ` · ${traceErrCount} err` : '';
            if (uniqueTraceOps.length === 1) {
              label = `${compactOp(uniqueTraceOps[0], 20)} ×${callCount} · ${hopMs}ms${errSuffix}`;
            } else {
              label = `${callCount} calls · ${hopMs}ms${errSuffix}`;
            }
          } else if (shortOp) {
            label = `${shortOp} · ${edgeFailed && edge.traceStatusCode ? `${edge.traceStatusCode} ERR` : `${hopMs}ms`}`;
          } else {
            label = `${hopMs}ms`;
          }
        } else if (topOp) {
          const extraOps = (edge.topOperations?.length ?? 0) > 1 ? ` +${edge.topOperations!.length - 1}` : '';
          label = `${topOp}${extraOps} · ${edge.avgDurationMs}ms${edge.errorCount > 0 ? ` · ${edge.errorCount} err` : ''}`;
        } else {
          label = `${edge.avgDurationMs}ms avg${edge.errorCount > 0 ? ` · ${edge.errorCount} err` : ''}`;
        }

        const tooltip =
          showsHop && traceCalls.length > 0
            ? traceCalls
                .map(
                  (c, idx) =>
                    `#${idx + 1} ${c.operation} · ${c.durationMs}ms${
                      c.status === 'error' ? ` (${c.errorMessage || c.statusCode || 'ERR'})` : ''
                    }`
                )
                .join('\n')
            : edge.topOperations && edge.topOperations.length > 0
            ? edge.topOperations
                .map((op) => `${op.operation} (${op.count}×${op.errorCount > 0 ? `, ${op.errorCount} err` : ''})`)
                .join('\n')
            : label;

        const chipW = label.length * 6.3 + 14;
        const chipH = 18;

        let best: Rect | null = null;
        let bestScore = Infinity;
        outer: for (const u of CURVE_POSITIONS) {
          const p = pointAt(u);
          for (const lift of LIFTS) {
            const rect: Rect = { x: p.x - chipW / 2, y: p.y - chipH / 2 + lift, w: chipW, h: chipH };
            // Inflate slightly for inter-pill spacing so adjacent chips never touch
            const paddedForPills: Rect = {
              x: rect.x - 6,
              y: rect.y - 5,
              w: rect.w + 12,
              h: rect.h + 10
            };
            let score = 0;
            for (const nr of nodeRects) if (overlaps(rect, nr)) score += 30;
            for (const pr of placed) if (overlaps(paddedForPills, pr)) score += 10;
            score += Math.abs(u - 0.5) * 2 + Math.abs(lift) * 0.03;
            if (score < bestScore) {
              bestScore = score;
              best = rect;
            }
            if (score < 1) break outer;
          }
        }
        const chip = best!;
        placed.push(chip);

        return [
          {
            edge,
            d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`,
            chip,
            label,
            tooltip,
            flowState,
            showsHop
          }
        ];
      });
    }, [edges, nodes, canvas]);

    const renderableEdges = useMemo(() => {
      return edgeGeometry.map((item) => {
        const isHighlighted = selectedTraceId
          ? item.edge.inSelectedTrace
          : !!hoveredNodeId && connectedNodes.has(item.edge.source) && connectedNodes.has(item.edge.target);
        const isDimmed =
          (!!selectedTraceId && !item.edge.inSelectedTrace) ||
          (!selectedTraceId && !!hoveredNodeId && !isHighlighted);
        return { ...item, isDimmed, isHighlighted };
      });
    }, [edgeGeometry, selectedTraceId, hoveredNodeId, connectedNodes]);

    const minimapScale = useMemo(
      () => Math.min((MINIMAP_W - 12) / canvas.width, (MINIMAP_H - 12) / canvas.height),
      [canvas.width, canvas.height]
    );
    const minimapOffsetX = (MINIMAP_W - canvas.width * minimapScale) / 2;
    const minimapOffsetY = (MINIMAP_H - canvas.height * minimapScale) / 2;

    const handleMinimapPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        e.preventDefault();
        const el = e.currentTarget;
        const scrub = (clientX: number, clientY: number, animate: boolean) => {
          const rect = el.getBoundingClientRect();
          const mx = clientX - rect.left;
          const my = clientY - rect.top;
          const cx = (mx - minimapOffsetX) / minimapScale;
          const cy = (my - minimapOffsetY) / minimapScale;
          camera.panToCanvasCenter(cx, cy, animate);
        };
        scrub(e.clientX, e.clientY, true);
        const onMove = (ev: PointerEvent) => scrub(ev.clientX, ev.clientY, false);
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      },
      [camera, minimapOffsetX, minimapOffsetY, minimapScale]
    );

    const handleViewportClick = useCallback(() => {
      if (camera.didPanRef.current) {
        camera.didPanRef.current = false;
        return;
      }
      if (selectedNodeId) onDeselectNode();
    }, [camera.didPanRef, onDeselectNode, selectedNodeId]);

    return (
      <div
        ref={viewportRef}
        onPointerDown={camera.startPan}
        onClick={handleViewportClick}
        className={`topology-grid-bg flex-1 relative overflow-hidden min-h-0 select-none ${
          camera.isPanning ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        {/* Empty / Error overlay */}
        {nodes.length === 0 && !loading && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
            <div className="pointer-events-auto text-center max-w-md px-7 py-6 rounded-2xl bg-earth-surface/95 border border-earth-border shadow-[0_8px_30px_rgba(45,36,27,0.06)]">
              <div className="w-10 h-10 mx-auto mb-3 rounded-xl bg-earth-subtle border border-earth-border flex items-center justify-center text-earth-accent">
                <Radio className="w-5 h-5 stroke-[1.6]" />
              </div>
              {error ? (
                <>
                  <div className="text-sm font-semibold text-earth-error mb-1">Could not reach topology API</div>
                  <p className="text-xs text-earth-secondary leading-relaxed mb-3">{error}</p>
                  <button
                    type="button"
                    onClick={onRefresh}
                    className="btn-tactile px-3 py-1.5 rounded-lg bg-earth-accent text-white text-xs font-medium hover:bg-earth-accent/90 cursor-pointer"
                  >
                    Retry connection
                  </button>
                </>
              ) : (
                <>
                  <div className="text-sm font-semibold text-earth-text mb-1">No services discovered yet</div>
                  <p className="text-xs text-earth-secondary leading-relaxed">
                    {isLocalInspector
                      ? 'Send a request to your local app to map its service graph here.'
                      : 'Point any instrumented service at the OTLP ingest endpoint and send traffic, or import an OpenAPI spec in Discovery.'}
                  </p>
                  {!isLocalInspector && onOpenDiscovery && (
                    <button
                      type="button"
                      onClick={onOpenDiscovery}
                      className="btn-tactile mt-3.5 px-3 py-1.5 rounded-lg border border-earth-border bg-earth-subtle text-earth-text text-xs font-medium hover:border-earth-accent/50 cursor-pointer"
                    >
                      Open API Discovery
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {topologyStatus === 'loading' && nodes.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
            <div className="px-4 py-2 rounded-full bg-earth-surface border border-earth-border shadow-xs text-xs text-earth-secondary">
              Loading system topology…
            </div>
          </div>
        )}

        {/* World layer (willChange toggled dynamically by useFluidCamera so zoomed text stays crisp!) */}
        <div
          ref={contentRef}
          style={{
            width: canvas.width,
            height: canvas.height,
            transformOrigin: '0 0',
            position: 'absolute',
            top: 0,
            left: 0
          }}
        >
          {/* Quiet shelf label separating standalone zero-edge endpoints */}
          {isolatedShelfInfo && (
            <div
              className="absolute pointer-events-none flex items-center gap-2 text-[11px] font-medium text-earth-muted"
              style={{
                left: Math.round(isolatedShelfInfo.x),
                top: Math.round(isolatedShelfInfo.y)
              }}
            >
              <span>Standalone endpoints ({isolatedShelfInfo.count}) · no downstream calls</span>
            </div>
          )}

          {/* SVG Edges */}
          <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" style={{ zIndex: 0 }}>
            <defs>
              <marker
                id="arrow-neutral"
                viewBox="0 0 8 8"
                refX="6"
                refY="4"
                markerWidth="5.5"
                markerHeight="5.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.2 L 6.5 4 L 0 6.8 z" fill="rgba(140, 130, 118, 0.55)" />
              </marker>
              <marker
                id="arrow-ok"
                viewBox="0 0 8 8"
                refX="6"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 6.8 4 L 0 7 z" fill="var(--color-earth-success)" />
              </marker>
              <marker
                id="arrow-slow"
                viewBox="0 0 8 8"
                refX="6"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 6.8 4 L 0 7 z" fill="var(--color-earth-warning)" />
              </marker>
              <marker
                id="arrow-error"
                viewBox="0 0 8 8"
                refX="6"
                refY="4"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 6.8 4 L 0 7 z" fill="var(--color-earth-error)" />
              </marker>
            </defs>

            {renderableEdges.map(({ edge, d, isDimmed, isHighlighted, flowState }) => (
              <g
                key={edge.id}
                className="transition-opacity duration-180"
                style={{ opacity: isDimmed ? 0.16 : 1 }}
              >
                <path
                  d={d}
                  fill="none"
                  stroke={isHighlighted && !edge.inSelectedTrace ? 'var(--color-earth-accent)' : 'rgba(140,130,118,0.45)'}
                  strokeWidth={isHighlighted && !edge.inSelectedTrace ? 2 : 1.5}
                  markerEnd={edge.inSelectedTrace ? `url(#arrow-${flowState})` : 'url(#arrow-neutral)'}
                />
                {edge.inSelectedTrace && (
                  <>
                    <path
                      d={d}
                      fill="none"
                      stroke={FLOW_STROKE[flowState]}
                      strokeOpacity={0.22}
                      strokeWidth={flowState === 'ok' ? 3 : 3.5}
                      strokeLinecap="round"
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke={FLOW_STROKE[flowState]}
                      strokeWidth={flowState === 'ok' ? 2.5 : 3.25}
                      strokeLinecap="round"
                      strokeDasharray="44 106"
                      className="edge-flow-active"
                    />
                  </>
                )}
              </g>
            ))}
          </svg>

          {/* Memoized Node Cards (integer left/top for razor-sharp zoomed text) */}
          {nodes.map((node) => {
            const inTrace = node.traceStatus !== undefined;
            const isHighlighted = selectedTraceId
              ? inTrace
              : !hoveredNodeId || connectedNodes.has(node.id);
            return (
              <TopologyNodeCard
                key={node.id}
                node={node}
                leftPx={Math.round(node.x - canvas.minX - NODE_W / 2)}
                topPx={Math.round(node.y - canvas.minY - NODE_H / 2)}
                isSelected={selectedNodeId === node.id}
                isTraceActive={selectedTraceId !== null}
                isHighlighted={isHighlighted}
                onSelect={onSelectNode}
                onHover={onHoverNode}
              />
            );
          })}

          {/* Edge Label Chips Layer */}
          <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible" style={{ zIndex: 20 }}>
            {renderableEdges.map(({ edge, chip, label, tooltip, isDimmed, showsHop, flowState }) => (
              <g
                key={edge.id}
                className="transition-opacity duration-180 pointer-events-auto cursor-pointer"
                style={{ opacity: isDimmed ? 0.18 : 1 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectNode(edge.target);
                }}
              >
                <title>{tooltip}</title>
                <rect
                  x={chip.x}
                  y={chip.y}
                  width={chip.w}
                  height={chip.h}
                  rx={5}
                  className="fill-earth-base stroke-earth-border"
                  strokeWidth="1"
                />
                <text
                  x={chip.x + chip.w / 2}
                  y={chip.y + chip.h / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="10.5"
                  className="font-mono font-medium tabular-nums"
                >
                  {showsHop ? (
                    <tspan
                      className={
                        flowState === 'error'
                          ? 'fill-earth-error'
                          : flowState === 'slow'
                          ? 'fill-earth-warning'
                          : 'fill-earth-success'
                      }
                    >
                      {label}
                    </tspan>
                  ) : (
                    <>
                      <tspan
                        className={
                          edge.avgDurationMs >= SLOW_HOP_MS ? 'fill-earth-warning' : 'fill-earth-text'
                        }
                      >
                        {label.replace(/ · \d+ err$/, '')}
                      </tspan>
                      {edge.errorCount > 0 && (
                        <tspan className="fill-earth-error"> · {edge.errorCount} err</tspan>
                      )}
                    </>
                  )}
                </text>
              </g>
            ))}
          </svg>
        </div>

        {/* Interactive Minimap (bottom-left, synchronized with unified health colors) */}
        {nodes.length > 0 && (
          <div
            onPointerDown={handleMinimapPointerDown}
            onClick={(e) => e.stopPropagation()}
            title="Drag to navigate topology"
            className="absolute bottom-4 left-4 z-20 rounded-xl bg-earth-surface/94 border border-earth-border shadow-[0_4px_16px_rgba(45,36,27,0.06)] overflow-hidden cursor-crosshair"
            style={{ width: MINIMAP_W, height: MINIMAP_H }}
          >
            <svg width={MINIMAP_W} height={MINIMAP_H} className="block pointer-events-none">
              {edges.map((edge) => {
                const s = nodes.find((n) => n.id === edge.source);
                const t = nodes.find((n) => n.id === edge.target);
                if (!s || !t) return null;
                const x1 = minimapOffsetX + (s.x - canvas.minX) * minimapScale;
                const y1 = minimapOffsetY + (s.y - canvas.minY) * minimapScale;
                const x2 = minimapOffsetX + (t.x - canvas.minX) * minimapScale;
                const y2 = minimapOffsetY + (t.y - canvas.minY) * minimapScale;
                return (
                  <line
                    key={edge.id}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={edge.inSelectedTrace ? 'var(--color-earth-accent)' : 'rgba(140,130,118,0.35)'}
                    strokeWidth={edge.inSelectedTrace ? 1.5 : 1}
                  />
                );
              })}
              {nodes.map((node) => {
                const cx = minimapOffsetX + (node.x - canvas.minX) * minimapScale;
                const cy = minimapOffsetY + (node.y - canvas.minY) * minimapScale;
                const w = Math.max(6, NODE_W * minimapScale);
                const h = Math.max(4, NODE_H * minimapScale);
                const { health } = classifyNode(node, selectedTraceId !== null);
                const inTrace = node.traceStatus !== undefined;
                const isDimmed = selectedTraceId !== null && !inTrace;
                const fill =
                  isDimmed
                    ? 'rgba(140,130,118,0.28)'
                    : health === 'error'
                    ? node.failureRole === 'propagated'
                      ? 'rgba(224,22,39,0.55)'
                      : 'var(--color-earth-error)'
                    : health === 'warning'
                    ? 'var(--color-earth-warning)'
                    : node.id === selectedNodeId
                    ? 'var(--color-earth-accent)'
                    : health === 'ok'
                    ? 'var(--color-earth-success)'
                    : 'rgba(140,130,118,0.45)';
                return (
                  <rect
                    key={node.id}
                    x={cx - w / 2}
                    y={cy - h / 2}
                    width={w}
                    height={h}
                    rx={2}
                    fill={fill}
                  />
                );
              })}
            </svg>
            <div
              ref={minimapBoxRef}
              className="absolute top-0 left-0 rounded border border-earth-accent/70 bg-earth-accent/10 pointer-events-none"
              style={{ willChange: 'transform' }}
            />
          </div>
        )}

        {/* Floating Canvas Controls (bottom-right) */}
        <div
          className="absolute bottom-4 right-4 z-20 flex items-center gap-1 p-1 rounded-xl bg-earth-surface/95 border border-earth-border shadow-[0_4px_16px_rgba(45,36,27,0.06)]"
          style={{
            transform: `translate3d(${inspectorOpen ? -368 : 0}px, 0, 0)`,
            transition: 'transform var(--dur-panel) var(--ease-fluid)',
            willChange: 'transform'
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => camera.zoomAt(1 / 1.22)}
            title="Zoom out (-)"
            aria-label="Zoom out"
            className="btn-tactile w-7 h-7 rounded-lg flex items-center justify-center text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5 stroke-[1.75]" />
          </button>
          <div
            ref={zoomLabelRef}
            className="w-10 text-center font-mono text-[11px] font-medium text-earth-secondary tabular-nums select-none"
          >
            100%
          </div>
          <button
            type="button"
            onClick={() => camera.zoomAt(1.22)}
            title="Zoom in (+)"
            aria-label="Zoom in"
            className="btn-tactile w-7 h-7 rounded-lg flex items-center justify-center text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5 stroke-[1.75]" />
          </button>
          <div className="w-px h-4 bg-earth-border mx-0.5" />
          <button
            type="button"
            onClick={() => camera.resetZoom(canvasRef.current, getInsetRight())}
            title="Reset zoom to 100% (0)"
            aria-label="Reset zoom to 100%"
            className="btn-tactile w-7 h-7 rounded-lg flex items-center justify-center text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 stroke-[1.75]" />
          </button>
          <button
            type="button"
            onClick={() => {
              camera.hasUserMovedRef.current = false;
              fitPreferred(true, true);
            }}
            title="Fit all nodes to view (F)"
            aria-label="Fit all nodes to view"
            className="btn-tactile w-7 h-7 rounded-lg flex items-center justify-center text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5 stroke-[1.75]" />
          </button>
        </div>
      </div>
    );
  }
);
