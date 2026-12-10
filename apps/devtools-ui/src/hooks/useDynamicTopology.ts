import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, Server, Shield, Box, Database, CreditCard, Layers } from 'lucide-react';
import {
  FailureRole,
  fetchTopology,
  fetchTracePath,
  TopologyEdge,
  TopologyGranularity,
  TopologyNode,
  TopologyWindowHours,
  TracePathEdge,
  TracePathStep
} from '../api/client';

// Presentation only: which glyph represents each telemetry-derived kind. The kind
// itself comes from span attributes at ingest, so no service name is interpreted here.
const KIND_ICONS: Record<string, typeof Box> = {
  gateway: Server,
  service: Box,
  database: Database,
  cache: Layers,
  queue: Layers,
  external: CreditCard,
  client: Globe
};

const FALLBACK_ICON = Shield;

// Generous horizontal corridor (430 - 204 = 226px) so edge curves and chips stay clear of cards.
const X_SPACING = 430;
const Y_SPACING = 176;
const BASE_X = 160;
const BASE_Y = 140;
const COMPONENT_GAP_Y = 96;
const ISOLATED_X_SPACING = 248;
const ISOLATED_Y_SPACING = 148;

export interface GraphNode extends TopologyNode {
  x: number;
  y: number;
  layer: number;
  isIsolated: boolean;
  icon: typeof Box;
  /** Caller-measured traffic for uninstrumented leaves (DBs, caches, external APIs). */
  inboundCalls: number;
  inboundAvgMs: number;
  inboundErrors: number;
  /** Outgoing call totals (useful for nodes that emit client spans without inbound server spans). */
  outboundCalls: number;
  outboundAvgMs: number;
  outboundErrors: number;
  /** Populated only while a trace is selected. */
  traceTotalMs?: number;
  traceSelfMs?: number;
  traceSpanCount?: number;
  traceStatus?: 'ok' | 'error';
  failureRole?: FailureRole;
  errorSummary?: string | null;
  httpStatusCode?: number | null;
}

export interface GraphEdge extends TopologyEdge {
  id: string;
  /** True when this edge took part in the currently selected trace. */
  inSelectedTrace: boolean;
  status: 'healthy' | 'error';
  traceOperation?: string;
  traceDurationMs?: number;
  traceStatus?: 'ok' | 'error';
  traceStatusCode?: number | null;
  traceErrorMessage?: string | null;
  /** All individual calls that crossed this edge during the selected trace. */
  traceCalls?: TracePathEdge[];
  traceCallCount?: number;
  traceTotalDurationMs?: number;
  traceErrorCount?: number;
}

/**
 * Splits a set of nodes into weakly connected components based on undirected edges.
 */
function findConnectedComponents(
  nodes: TopologyNode[],
  edges: TopologyEdge[]
): { connectedComponents: string[][]; isolated: string[] } {
  const ids = new Set(nodes.map((n) => n.id));
  const adj = new Map<string, Set<string>>();
  ids.forEach((id) => adj.set(id, new Set()));

  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }

  const visited = new Set<string>();
  const connectedComponents: string[][] = [];
  const isolated: string[] = [];

  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const neighbors = adj.get(node.id)!;
    if (neighbors.size === 0) {
      visited.add(node.id);
      isolated.push(node.id);
      continue;
    }
    const comp: string[] = [];
    const queue = [node.id];
    visited.add(node.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const next of adj.get(cur) || []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    connectedComponents.push(comp);
  }

  // Largest active component first; deterministic tie-breaker by lexicographical minimum ID
  connectedComponents.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    const minA = [...a].sort()[0] || '';
    const minB = [...b].sort()[0] || '';
    return minA.localeCompare(minB);
  });

  // Sort isolated nodes cleanly: active traffic first, then alphabetical
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  isolated.sort((a, b) => {
    const na = nodeById.get(a);
    const nb = nodeById.get(b);
    const diff = (nb?.spanCount ?? 0) - (na?.spanCount ?? 0);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  return { connectedComponents, isolated };
}

/**
 * Longest-path layer assignment inside a connected component (cycle-safe).
 */
function computeComponentLayers(compIds: string[], edges: TopologyEdge[]): Record<string, number> {
  const ids = new Set(compIds);
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  ids.forEach((id) => {
    incoming.set(id, 0);
    outgoing.set(id, []);
  });
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target) || e.source === e.target) continue;
    incoming.set(e.target, (incoming.get(e.target) || 0) + 1);
    outgoing.get(e.source)!.push(e.target);
  }

  const layer: Record<string, number> = Object.create(null);
  const roots = compIds.filter((id) => (incoming.get(id) || 0) === 0);
  const queue = roots.length > 0 ? [...roots] : compIds.slice(0, 1);
  queue.forEach((id) => (layer[id] = 0));

  const maxDepth = Math.max(ids.size - 1, 0);
  const inQueue = new Set(queue);
  while (queue.length > 0) {
    const current = queue.shift()!;
    inQueue.delete(current);
    const nextLayer = (layer[current] ?? 0) + 1;
    if (nextLayer > maxDepth) continue;
    for (const next of outgoing.get(current) || []) {
      if (layer[next] === undefined || nextLayer > layer[next]) {
        layer[next] = nextLayer;
        if (!inQueue.has(next)) {
          inQueue.add(next);
          queue.push(next);
        }
      }
    }
  }

  compIds.forEach((id) => {
    if (layer[id] === undefined) layer[id] = 0;
  });
  return layer;
}

/**
 * 4-pass weighted barycenter ordering (forward + backward sweeps) inside a
 * component so parents and children sit directly across from one another with
 * minimal wire crossings and diagonal sprawl.
 */
function orderComponentLayers(
  byLayer: Record<number, string[]>,
  edges: TopologyEdge[],
  nodeById: Map<string, TopologyNode>
): Record<number, string[]> {
  const layerNums = Object.keys(byLayer)
    .map(Number)
    .sort((a, b) => a - b);

  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const e of edges) {
    if (e.source === e.target) continue;
    const p = parents.get(e.target);
    if (p) p.push(e.source);
    else parents.set(e.target, [e.source]);

    const c = children.get(e.source);
    if (c) c.push(e.target);
    else children.set(e.source, [e.target]);
  }

  // Initial seed: higher-traffic nodes first inside each layer for stable hierarchy
  const ordered: Record<number, string[]> = {};
  for (const l of layerNums) {
    ordered[l] = [...byLayer[l]].sort((a, b) => {
      const degA = (parents.get(a)?.length || 0) + (children.get(a)?.length || 0);
      const degB = (parents.get(b)?.length || 0) + (children.get(b)?.length || 0);
      if (degB !== degA) return degB - degA;
      const spanDiff = (nodeById.get(b)?.spanCount ?? 0) - (nodeById.get(a)?.spanCount ?? 0);
      return spanDiff !== 0 ? spanDiff : a.localeCompare(b);
    });
  }

  // Normalized 0..1 vertical coordinate inside each layer so uneven layer heights align cleanly
  const normalizedPos = () => {
    const pos = new Map<string, number>();
    for (const l of layerNums) {
      const arr = ordered[l];
      const denom = Math.max(arr.length - 1, 1);
      arr.forEach((id, idx) => pos.set(id, arr.length === 1 ? 0.5 : idx / denom));
    }
    return pos;
  };

  for (let pass = 0; pass < 4; pass++) {
    // Forward sweep: align each layer with its parents
    for (let idx = 1; idx < layerNums.length; idx++) {
      const l = layerNums[idx];
      const pos = normalizedPos();
      ordered[l].sort((a, b) => {
        const pa = (parents.get(a) || []).map((id) => pos.get(id)).filter((v): v is number => v !== undefined);
        const pb = (parents.get(b) || []).map((id) => pos.get(id)).filter((v): v is number => v !== undefined);
        const avgA = pa.length ? pa.reduce((s, v) => s + v, 0) / pa.length : pos.get(a) ?? 0.5;
        const avgB = pb.length ? pb.reduce((s, v) => s + v, 0) / pb.length : pos.get(b) ?? 0.5;
        return Math.abs(avgA - avgB) > 1e-4 ? avgA - avgB : a.localeCompare(b);
      });
    }

    // Backward sweep: align each layer (including Layer 0!) with its children
    for (let idx = layerNums.length - 2; idx >= 0; idx--) {
      const l = layerNums[idx];
      const pos = normalizedPos();
      ordered[l].sort((a, b) => {
        const ca = (children.get(a) || []).map((id) => pos.get(id)).filter((v): v is number => v !== undefined);
        const cb = (children.get(b) || []).map((id) => pos.get(id)).filter((v): v is number => v !== undefined);
        const avgA = ca.length ? ca.reduce((s, v) => s + v, 0) / ca.length : pos.get(a) ?? 0.5;
        const avgB = cb.length ? cb.reduce((s, v) => s + v, 0) / cb.length : pos.get(b) ?? 0.5;
        return Math.abs(avgA - avgB) > 1e-4 ? avgA - avgB : a.localeCompare(b);
      });
    }
  }

  return ordered;
}

export type TopologyStatus = 'idle' | 'loading' | 'empty' | 'ready' | 'refreshing' | 'error';

export function useDynamicTopology(
  externalTracePath?: TracePathStep[] | null,
  externalTraceEdges?: TracePathEdge[] | null,
  granularity: TopologyGranularity = 'service',
  windowHours: TopologyWindowHours = 24
) {
  const [snapshot, setSnapshot] = useState<{ nodes: TopologyNode[]; edges: TopologyEdge[] }>({
    nodes: [],
    edges: []
  });
  const [internalTracePath, setInternalTracePath] = useState<TracePathStep[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const refreshing = useRef(false);
  const refreshQueued = useRef(false);
  const isMountedRef = useRef(true);
  const traceRequestIdRef = useRef(0);
  const granularityRef = useRef(granularity);
  granularityRef.current = granularity;
  const windowHoursRef = useRef(windowHours);
  windowHoursRef.current = windowHours;

  const activeTracePath = externalTracePath !== undefined ? externalTracePath : internalTracePath;

  const refresh = useCallback(async () => {
    if (refreshing.current) {
      refreshQueued.current = true;
      return;
    }
    refreshing.current = true;
    if (isMountedRef.current) setLoading(true);
    do {
      refreshQueued.current = false;
      const requestedGranularity = granularityRef.current;
      const requestedWindow = windowHoursRef.current;
      try {
        const nextSnapshot = await fetchTopology(requestedGranularity, requestedWindow);
        if (!isMountedRef.current) break;
        if (
          granularityRef.current !== requestedGranularity ||
          windowHoursRef.current !== requestedWindow
        ) {
          refreshQueued.current = true;
          continue;
        }
        setSnapshot(nextSnapshot);
        setHasLoadedOnce(true);
        setError(null);
      } catch (err: any) {
        if (!isMountedRef.current) break;
        setError(err?.message || 'Could not load topology');
      }
    } while (refreshQueued.current && isMountedRef.current);
    refreshing.current = false;
    if (isMountedRef.current) setLoading(false);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    void refresh();
    return () => {
      isMountedRef.current = false;
    };
  }, [refresh, granularity, windowHours]);

  const selectTrace = useCallback(async (traceId: string | null) => {
    const requestId = ++traceRequestIdRef.current;
    if (!traceId) {
      if (isMountedRef.current) setInternalTracePath(null);
      return;
    }
    try {
      const result = await fetchTracePath(traceId);
      if (!isMountedRef.current || traceRequestIdRef.current !== requestId) return;
      setInternalTracePath(result.path);
    } catch {
      if (!isMountedRef.current || traceRequestIdRef.current !== requestId) return;
      setInternalTracePath(null);
    }
  }, []);

  const status: TopologyStatus = useMemo(() => {
    if (error) return 'error';
    if (!hasLoadedOnce && loading) return 'loading';
    if (hasLoadedOnce && loading) return 'refreshing';
    if (hasLoadedOnce && snapshot.nodes.length === 0) return 'empty';
    if (hasLoadedOnce && snapshot.nodes.length > 0) return 'ready';
    return 'idle';
  }, [error, hasLoadedOnce, loading, snapshot.nodes.length]);

  const { nodes, edges } = useMemo(() => {
    const stepByService = new Map<string, TracePathStep>();
    (activeTracePath || []).forEach((s) => stepByService.set(s.serviceName, s));

    const mergedNodes: TopologyNode[] = [...snapshot.nodes];
    const mergedEdges: TopologyEdge[] = [...snapshot.edges];

    if (granularity === 'service') {
      const existingNodeIds = new Set(mergedNodes.map((n) => n.id));
      for (const step of activeTracePath || []) {
        if (!existingNodeIds.has(step.serviceName)) {
          existingNodeIds.add(step.serviceName);
          mergedNodes.push({
            id: step.serviceName,
            label: step.label || step.serviceName,
            kind: step.kind ?? (step.isVirtualLeaf ? 'external' : 'service'),
            spanCount: step.isVirtualLeaf ? 0 : step.spanCount,
            errorCount: step.isVirtualLeaf ? 0 : step.errorCount,
            avgDurationMs: step.totalDurationMs ?? 0,
            p95DurationMs: step.totalDurationMs ?? 0
          });
        }
      }
      const existingEdgeKeys = new Set(mergedEdges.map((e) => `${e.source}->${e.target}`));
      for (const te of externalTraceEdges || []) {
        const key = `${te.source}->${te.target}`;
        if (!existingEdgeKeys.has(key) && existingNodeIds.has(te.source) && existingNodeIds.has(te.target)) {
          existingEdgeKeys.add(key);
          mergedEdges.push({
            source: te.source,
            target: te.target,
            requestCount: 1,
            errorCount: te.status === 'error' ? 1 : 0,
            avgDurationMs: te.durationMs,
            p95DurationMs: te.durationMs
          });
        }
      }
    }

    const nodeById = new Map(mergedNodes.map((n) => [n.id, n]));
    const { connectedComponents, isolated } = findConnectedComponents(mergedNodes, mergedEdges);

    // Position connected components cleanly in vertical bands, then place isolated
    // zero-edge nodes in a compact horizontal grid shelf below so Column 0 never
    // stretches vertically and destroys auto-fit zoom readability.
    const posById = new Map<string, { x: number; y: number; layer: number; isIsolated: boolean }>();
    let cursorY = BASE_Y;
    let maxConnectedLayers = 1;

    for (const comp of connectedComponents) {
      const compSet = new Set(comp);
      const compEdges = mergedEdges.filter((e) => compSet.has(e.source) && compSet.has(e.target));
      const layers = computeComponentLayers(comp, compEdges);

      const rawByLayer: Record<number, string[]> = {};
      for (const id of comp) {
        const l = layers[id] ?? 0;
        (rawByLayer[l] = rawByLayer[l] || []).push(id);
      }
      const byLayer = orderComponentLayers(rawByLayer, compEdges, nodeById);

      const layerKeys = Object.keys(byLayer).map(Number);
      const maxLayerInComp = layerKeys.length ? Math.max(...layerKeys) + 1 : 1;
      maxConnectedLayers = Math.max(maxConnectedLayers, maxLayerInComp);
      const maxPeers = Math.max(1, ...Object.values(byLayer).map((arr) => arr.length));
      const bandHeight = (maxPeers - 1) * Y_SPACING;
      const bandCenterY = cursorY + bandHeight / 2;

      for (const l of layerKeys) {
        const peers = byLayer[l];
        const startY = bandCenterY - ((peers.length - 1) * Y_SPACING) / 2;
        peers.forEach((id, idx) => {
          posById.set(id, {
            x: Math.round(BASE_X + l * X_SPACING),
            y: Math.round(startY + idx * Y_SPACING),
            layer: l,
            isIsolated: false
          });
        });
      }

      cursorY += bandHeight + Y_SPACING + COMPONENT_GAP_Y;
    }

    if (isolated.length > 0) {
      const cols = Math.max(3, Math.min(5, maxConnectedLayers + 1));
      const shelfStartY = connectedComponents.length > 0 ? cursorY : BASE_Y;
      isolated.forEach((id, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        posById.set(id, {
          x: Math.round(BASE_X + col * ISOLATED_X_SPACING),
          y: Math.round(shelfStartY + row * ISOLATED_Y_SPACING),
          layer: col,
          isIsolated: true
        });
      });
    }

    const inboundByTarget = new Map<string, TopologyEdge[]>();
    const outboundBySource = new Map<string, TopologyEdge[]>();
    for (const edge of mergedEdges) {
      const inList = inboundByTarget.get(edge.target);
      if (inList) inList.push(edge);
      else inboundByTarget.set(edge.target, [edge]);

      const outList = outboundBySource.get(edge.source);
      if (outList) outList.push(edge);
      else outboundBySource.set(edge.source, [edge]);
    }

    const traceCallsByPair = new Map<string, TracePathEdge[]>();
    const traceCallsByTargetOp = new Map<string, TracePathEdge[]>();
    for (const te of externalTraceEdges || []) {
      const pairKey = `${te.source}->${te.target}`;
      const list = traceCallsByPair.get(pairKey);
      if (list) list.push(te);
      else traceCallsByPair.set(pairKey, [te]);

      if (te.operation) {
        const targetOpKey = `${te.target}::${te.operation}`;
        const opList = traceCallsByTargetOp.get(targetOpKey);
        if (opList) opList.push(te);
        else traceCallsByTargetOp.set(targetOpKey, [te]);
      }
    }

    const extractEndpointOp = (nodeId: string): string | null => {
      const idx = nodeId.indexOf('::');
      return idx > 0 ? nodeId.slice(idx + 2) : null;
    };

    const laidOut: GraphNode[] = mergedNodes.map((n) => {
      const p = posById.get(n.id) || { x: BASE_X, y: BASE_Y, layer: 0, isIsolated: true };
      const lookupService = n.serviceName || n.id;
      const directStep = stepByService.get(n.id);
      const serviceStep = granularity === 'endpoint' ? stepByService.get(lookupService) : undefined;
      const epOp = granularity === 'endpoint' ? extractEndpointOp(n.id) : null;
      const epMatchingCalls = epOp ? traceCallsByTargetOp.get(n.id) : undefined;

      let step = directStep;
      let traceTotalMs = step?.totalDurationMs ?? undefined;
      let traceSelfMs = step?.selfTimeMs ?? undefined;
      let traceSpanCount = step?.spanCount;
      let traceStatus = step?.status;
      let failureRole = step?.failureRole;
      let errorSummary = step?.errorSummary ?? null;
      let httpStatusCode = step?.httpStatusCode ?? null;

      if (!step && epMatchingCalls && epMatchingCalls.length > 0) {
        const epErrors = epMatchingCalls.filter((c) => c.status === 'error');
        const totalMs = Math.round(epMatchingCalls.reduce((sum, c) => sum + c.durationMs, 0) * 10) / 10;
        traceTotalMs = totalMs;
        traceSelfMs = totalMs;
        traceSpanCount = epMatchingCalls.length;
        traceStatus = epErrors.length > 0 ? 'error' : 'ok';
        failureRole = epErrors.length > 0 ? serviceStep?.failureRole || 'root_cause' : 'ok';
        errorSummary = epErrors[0]?.errorMessage ?? null;
        httpStatusCode = (epErrors[0] ?? epMatchingCalls[0])?.statusCode ?? null;
      } else if (!step && serviceStep) {
        // Only fall back to the service step when this endpoint is the entry route or has no distinct per-op target calls
        const matchesRootRoute = !epOp || serviceStep.representativeOperation === epOp;
        if (matchesRootRoute) {
          step = serviceStep;
          traceTotalMs = step.totalDurationMs ?? undefined;
          traceSelfMs = step.selfTimeMs ?? undefined;
          traceSpanCount = step.spanCount;
          traceStatus = step.status;
          failureRole = step.failureRole;
          errorSummary = step.errorSummary ?? null;
          httpStatusCode = step.httpStatusCode ?? null;
        }
      }

      const inbound = inboundByTarget.get(n.id) || [];
      const inboundCalls = inbound.reduce((sum, e) => sum + e.requestCount, 0);
      const inboundErrors = inbound.reduce((sum, e) => sum + e.errorCount, 0);
      const inboundAvgMs = inboundCalls
        ? Math.round(inbound.reduce((sum, e) => sum + e.avgDurationMs * e.requestCount, 0) / inboundCalls)
        : 0;

      const outbound = outboundBySource.get(n.id) || [];
      const outboundCalls = outbound.reduce((sum, e) => sum + e.requestCount, 0);
      const outboundErrors = outbound.reduce((sum, e) => sum + e.errorCount, 0);
      const outboundAvgMs = outboundCalls
        ? Math.round(outbound.reduce((sum, e) => sum + e.avgDurationMs * e.requestCount, 0) / outboundCalls)
        : 0;

      return {
        ...n,
        inboundCalls,
        inboundErrors,
        inboundAvgMs,
        outboundCalls,
        outboundErrors,
        outboundAvgMs,
        layer: p.layer,
        isIsolated: p.isIsolated,
        x: p.x,
        y: p.y,
        icon: KIND_ICONS[n.kind || ''] || FALLBACK_ICON,
        traceTotalMs,
        traceSelfMs,
        traceSpanCount,
        traceStatus,
        failureRole,
        errorSummary,
        httpStatusCode
      };
    });

    const nodeServiceById = new Map(mergedNodes.map((n) => [n.id, n.serviceName || n.id]));
    const traceServices = new Set(stepByService.keys());
    const hasExplicitTraceEdges = Boolean(externalTraceEdges && externalTraceEdges.length > 0);
    const laidOutEdges: GraphEdge[] = mergedEdges.map((e) => {
      const srcSvc = nodeServiceById.get(e.source) || e.source;
      const tgtSvc = nodeServiceById.get(e.target) || e.target;
      const targetOp = granularity === 'endpoint' ? extractEndpointOp(e.target) : null;
      const sourceOp = granularity === 'endpoint' ? extractEndpointOp(e.source) : null;
      const sourceStep = stepByService.get(e.source) || stepByService.get(srcSvc);

      let calls = traceCallsByPair.get(`${e.source}->${e.target}`);
      if (!calls) {
        const pairCalls = traceCallsByPair.get(`${srcSvc}->${tgtSvc}`);
        if (pairCalls && pairCalls.length > 0) {
          if (granularity === 'endpoint' && sourceOp && sourceStep && sourceStep.representativeOperation !== sourceOp) {
            calls = undefined;
          } else if (targetOp) {
            const matched = pairCalls.filter((c) => c.operation === targetOp);
            calls = matched.length > 0 ? matched : undefined;
          } else {
            calls = pairCalls;
          }
        }
      }

      const callCount = calls?.length ?? 0;
      const errorCalls = calls ? calls.filter((c) => c.status === 'error') : [];
      const primaryCall = errorCalls[0] ?? calls?.[0];
      const totalDurationMs =
        calls && calls.length > 0
          ? Math.round(calls.reduce((sum, c) => sum + c.durationMs, 0) * 10) / 10
          : undefined;
      const inSelectedTrace = hasExplicitTraceEdges
        ? callCount > 0
        : traceServices.has(srcSvc) && traceServices.has(tgtSvc);

      return {
        ...e,
        id: `${e.source}->${e.target}`,
        inSelectedTrace,
        status: e.errorCount > 0 ? 'error' : 'healthy',
        traceOperation: primaryCall?.operation,
        traceDurationMs: totalDurationMs,
        traceStatus: callCount > 0 ? (errorCalls.length > 0 ? 'error' : 'ok') : undefined,
        traceStatusCode: primaryCall?.statusCode ?? null,
        traceErrorMessage: primaryCall?.errorMessage ?? null,
        traceCalls: calls,
        traceCallCount: callCount > 0 ? callCount : undefined,
        traceTotalDurationMs: totalDurationMs,
        traceErrorCount: callCount > 0 ? errorCalls.length : undefined
      };
    });

    return { nodes: laidOut, edges: laidOutEdges };
  }, [snapshot, activeTracePath, externalTraceEdges, granularity]);

  return {
    nodes,
    edges,
    refresh,
    selectTrace,
    loading,
    error,
    status,
    isInitialLoading: status === 'loading',
    isRefreshing: status === 'refreshing',
    isEmpty: status === 'empty',
    hasTracePath: activeTracePath !== null
  };
}
