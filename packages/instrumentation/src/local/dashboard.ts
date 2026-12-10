import { normalizeLocalPath } from './capture';
import type { FailureRole, OutboundObservation, RequestObservation, TargetKind } from './types';

function hasError(request: RequestObservation) {
  return request.state === 'aborted' || (request.statusCode ?? 0) >= 400 || Boolean(request.errorMessage);
}

function p95(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0);
}

function avg(values: number[]): number {
  return values.length ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : 0;
}

function formatOutboundOperation(hop: OutboundObservation): string {
  const upperMethod = (hop.method || 'CALL').toUpperCase();
  if (upperMethod === 'GRPC' || upperMethod === 'RPC') {
    return `${upperMethod} ${String(hop.path || '').replace(/^\/+/, '')}`;
  }
  return `${upperMethod} ${normalizeLocalPath(hop.path)}`;
}

function mergedOutboundBusyMs(outbound: OutboundObservation[]): number {
  if (outbound.length === 0) return 0;
  const intervals = outbound
    .filter((h) => Number.isFinite(h.startedAt) && h.durationMs > 0)
    .map((h) => [h.startedAt, h.startedAt + h.durationMs] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  if (intervals.length === 0) {
    return outbound.reduce((sum, h) => sum + h.durationMs, 0);
  }
  let total = 0;
  let [curStart, curEnd] = intervals[0];
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  total += curEnd - curStart;
  return total;
}

export function requestSummary(request: RequestObservation) {
  const services = [request.service];
  for (const hop of request.outbound || []) {
    if (!services.includes(hop.target)) services.push(hop.target);
  }
  return {
    traceId: request.id,
    method: request.method,
    path: request.path,
    rootService: request.service,
    services,
    timestamp: new Date(request.startedAt).toISOString(),
    statusCode: request.statusCode,
    durationMs: request.durationMs,
    state: request.state,
    hasError: hasError(request),
  };
}

export function requestPath(request: RequestObservation) {
  const outbound = request.outbound || [];
  const rootFailed = hasError(request);
  const failingOutbound = outbound.filter((h) => h.status === 'error');
  const rootFailureRole: FailureRole = !rootFailed
    ? 'ok'
    : failingOutbound.length > 0
    ? 'propagated'
    : 'root_cause';

  const outboundBusyMs = mergedOutboundBusyMs(outbound);
  const rootSelfMs =
    outbound.length === 0
      ? null
      : request.durationMs === null
      ? null
      : Math.max(0, Math.round((request.durationMs - outboundBusyMs) * 10) / 10);

  const rootStep = {
    id: request.service,
    label: request.service,
    serviceName: request.service,
    kind: 'gateway' as TargetKind,
    isVirtualLeaf: false,
    representativeOperation: `${request.method} ${request.path}`,
    spanCount: 1,
    errorCount: rootFailed ? 1 : 0,
    totalDurationMs: request.durationMs,
    selfTimeMs: rootSelfMs,
    status: (rootFailed ? 'error' : 'ok') as 'ok' | 'error',
    failureRole: rootFailureRole,
    errorSummary: request.errorMessage ?? (rootFailed && request.statusCode ? `HTTP ${request.statusCode}` : null),
    httpStatusCode: request.statusCode,
    order: 0,
  };

  // Group outbound calls by target node
  const byTarget = new Map<string, OutboundObservation[]>();
  for (const hop of outbound) {
    const list = byTarget.get(hop.target) ?? [];
    list.push(hop);
    byTarget.set(hop.target, list);
  }

  const leafSteps = [...byTarget.entries()].map(([target, hops], index) => {
    const errs = hops.filter((h) => h.status === 'error');
    const primary = errs[0] || hops[0];
    const totalMs = Math.round(hops.reduce((sum, h) => sum + h.durationMs, 0) * 10) / 10;
    const role: FailureRole = errs.length === 0 ? 'ok' : rootFailed ? 'root_cause' : 'recovered';
    return {
      id: target,
      label: target,
      serviceName: target,
      kind: primary.targetKind,
      isVirtualLeaf: true,
      representativeOperation: formatOutboundOperation(primary),
      spanCount: hops.length,
      errorCount: errs.length,
      totalDurationMs: totalMs,
      selfTimeMs: totalMs,
      status: (errs.length > 0 ? 'error' : 'ok') as 'ok' | 'error',
      failureRole: role,
      errorSummary: errs.length > 0 ? (primary.errorMessage || (primary.statusCode ? `HTTP ${primary.statusCode}` : 'Downstream call failed')) : null,
      httpStatusCode: primary.statusCode,
      order: index + 1,
    };
  });

  const path = [rootStep, ...leafSteps];
  const edges = outbound.map((hop) => ({
    source: request.service,
    target: hop.target,
    operation: formatOutboundOperation(hop),
    status: hop.status,
    statusCode: hop.statusCode,
    durationMs: hop.durationMs,
    startOffsetMs: Math.max(0, Math.round((hop.startedAt - request.startedAt) * 10) / 10),
    errorMessage: hop.errorMessage ?? null,
  }));

  const rootCauseNodeIds = path
    .filter((step) => step.failureRole === 'root_cause')
    .map((step) => step.serviceName);

  const failureChain: Array<{
    nodeId: string;
    label: string;
    operation: string;
    statusCode: number | null;
    errorMessage: string | null;
    role: FailureRole;
  }> = [];

  const primaryCause =
    path.find((step) => step.failureRole === 'root_cause') ||
    path.find((step) => step.failureRole === 'recovered');

  if (primaryCause) {
    failureChain.push({
      nodeId: primaryCause.serviceName,
      label: primaryCause.label,
      operation: primaryCause.representativeOperation,
      statusCode: primaryCause.httpStatusCode,
      errorMessage: primaryCause.errorSummary,
      role: primaryCause.failureRole,
    });
    if (primaryCause.serviceName !== rootStep.serviceName) {
      failureChain.push({
        nodeId: rootStep.serviceName,
        label: rootStep.label,
        operation: rootStep.representativeOperation,
        statusCode: rootStep.httpStatusCode,
        errorMessage: rootStep.errorSummary,
        role: rootStep.failureRole,
      });
    }
  }

  return {
    traceId: request.id,
    path,
    edges,
    rootCauseNodeIds,
    failureChain,
  };
}

export function requestNodeDetail(request: RequestObservation, nodeId: string) {
  const tracePath = requestPath(request);
  const sepIdx = nodeId.indexOf('::');
  const baseService = sepIdx > 0 ? nodeId.slice(0, sepIdx) : nodeId;
  const endpointOpFilter = sepIdx > 0 ? nodeId.slice(sepIdx + 2) : null;
  const step = tracePath.path.find((s) => s.serviceName === nodeId || s.serviceName === baseService);
  if (!step) return null;

  const startIso = new Date(request.startedAt).toISOString();
  const endIso = new Date(request.startedAt + (request.durationMs ?? 0)).toISOString();

  if (baseService === request.service) {
    const outbound = request.outbound || [];
    return {
      nodeId,
      nodeType: endpointOpFilter ? 'endpoint' : 'service',
      serviceName: request.service,
      spanCount: 1 + outbound.length,
      firstSpanStart: startIso,
      lastSpanEnd: endIso,
      totalDurationMs: request.durationMs ?? 0,
      status: step.status,
      failureRole: step.failureRole,
      errorCount: step.errorCount,
      errorSummary: step.errorSummary,
      outboundCalls: outbound.map((h) => ({
        target: h.target,
        targetKind: h.targetKind,
        operation: formatOutboundOperation(h),
        status: h.status,
        statusCode: h.statusCode,
        durationMs: h.durationMs,
        errorMessage: h.errorMessage ?? null,
      })),
      spans: [
        {
          spanId: request.id,
          operationName: `${request.method} ${request.path}`,
          spanType: 'server',
          status: step.status,
          statusMessage: step.errorSummary,
          startTime: startIso,
          endTime: endIso,
          durationMs: request.durationMs ?? 0,
          attributes: {
            'http.request.method': request.method,
            'url.path': request.path,
            ...(request.statusCode !== null ? { 'http.response.status_code': request.statusCode } : {}),
          },
        },
      ],
      logs: [],
    };
  }

  const allTargetHops = (request.outbound || []).filter((h) => h.target === baseService);
  const matchingHops = endpointOpFilter
    ? allTargetHops.filter((h) => formatOutboundOperation(h) === endpointOpFilter)
    : allTargetHops;
  if (matchingHops.length === 0) return null;

  const errs = matchingHops.filter((h) => h.status === 'error');
  const totalDurationMs = Math.round(matchingHops.reduce((sum, h) => sum + h.durationMs, 0) * 10) / 10;

  return {
    nodeId,
    nodeType: endpointOpFilter ? 'endpoint' : 'service',
    serviceName: baseService,
    spanCount: matchingHops.length,
    firstSpanStart: new Date(matchingHops[0].startedAt).toISOString(),
    lastSpanEnd: new Date(matchingHops[matchingHops.length - 1].startedAt + matchingHops[matchingHops.length - 1].durationMs).toISOString(),
    totalDurationMs,
    status: errs.length > 0 ? ('error' as const) : ('ok' as const),
    failureRole: errs.length > 0 ? step.failureRole : ('ok' as const),
    errorCount: errs.length,
    errorSummary: errs[0]?.errorMessage ?? step.errorSummary,
    outboundCalls: [],
    spans: matchingHops.map((h) => ({
      spanId: h.id,
      operationName: formatOutboundOperation(h),
      spanType: 'client',
      status: h.status,
      statusMessage: h.errorMessage ?? null,
      startTime: new Date(h.startedAt).toISOString(),
      endTime: new Date(h.startedAt + h.durationMs).toISOString(),
      durationMs: h.durationMs,
      attributes: {
        ...(h.method === 'GRPC' || h.method === 'RPC'
          ? { 'rpc.system': h.method.toLowerCase(), 'rpc.operation': h.path }
          : { 'http.request.method': h.method, 'url.path': h.path }),
        ...(h.statusCode !== null ? { 'http.response.status_code': h.statusCode } : {}),
      },
    })),
    logs: [],
  };
}

const KNOWN_DB_AND_CACHE = new Set([
  'postgresql',
  'postgres',
  'mysql',
  'mariadb',
  'mongodb',
  'sqlite',
  'mssql',
  'oracle',
  'cockroachdb',
  'dynamodb',
  'cassandra',
  'clickhouse',
  'elasticsearch',
  'opensearch',
  'redis',
  'memcached',
  'valkey',
  'hazelcast',
]);

function buildDbAliasMap(requests: RequestObservation[]): Map<string, string> {
  const qualified = new Map<string, Set<string>>();
  for (const req of requests) {
    for (const hop of req.outbound || []) {
      if (hop.targetKind !== 'database' && hop.targetKind !== 'cache') continue;
      const idx = hop.target.indexOf(':');
      if (idx <= 0) continue;
      const prefix = hop.target.slice(0, idx).toLowerCase();
      if (!KNOWN_DB_AND_CACHE.has(prefix)) continue;
      let set = qualified.get(prefix);
      if (!set) {
        set = new Set<string>();
        qualified.set(prefix, set);
      }
      set.add(hop.target);
    }
  }
  const alias = new Map<string, string>();
  for (const [prefix, set] of qualified) {
    if (set.size === 1) {
      const target = Array.from(set)[0];
      alias.set(prefix, target);
      if (prefix === 'postgresql') alias.set('postgres', target);
    }
  }
  return alias;
}

export function requestTopology(requests: RequestObservation[], granularity: 'service' | 'endpoint' = 'service') {
  if (granularity === 'endpoint') {
    return buildEndpointTopology(requests);
  }

  const dbAliases = buildDbAliasMap(requests);
  const remapTarget = (target: string) => dbAliases.get(target.toLowerCase()) ?? target;

  const services = new Map<string, RequestObservation[]>();
  const targetKinds = new Map<string, TargetKind>();
  const edgeMap = new Map<
    string,
    { source: string; target: string; durations: number[]; errorCount: number; ops: Map<string, { count: number; errorCount: number }> }
  >();

  for (const request of requests) {
    const entries = services.get(request.service) ?? [];
    entries.push(request);
    services.set(request.service, entries);

    for (const hop of request.outbound || []) {
      const target = remapTarget(hop.target);
      if (!targetKinds.has(target)) targetKinds.set(target, hop.targetKind);
      const key = `${request.service}->${target}`;
      let edge = edgeMap.get(key);
      if (!edge) {
        edge = { source: request.service, target, durations: [], errorCount: 0, ops: new Map() };
        edgeMap.set(key, edge);
      }
      edge.durations.push(hop.durationMs);
      if (hop.status === 'error') edge.errorCount += 1;
      const opLabel = formatOutboundOperation(hop);
      const stat = edge.ops.get(opLabel) ?? { count: 0, errorCount: 0 };
      stat.count += 1;
      if (hop.status === 'error') stat.errorCount += 1;
      edge.ops.set(opLabel, stat);
    }
  }

  const calledByOthers = new Set<string>();
  const edges = [...edgeMap.values()].map((edge) => {
    calledByOthers.add(edge.target);
    const topOperations = [...edge.ops.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 3)
      .map(([operation, stat]) => ({ operation, count: stat.count, errorCount: stat.errorCount }));
    return {
      source: edge.source,
      target: edge.target,
      requestCount: edge.durations.length,
      errorCount: edge.errorCount,
      avgDurationMs: avg(edge.durations),
      p95DurationMs: p95(edge.durations),
      topOperations,
    };
  });

  const nodes: Array<{
    id: string;
    label: string;
    kind: TargetKind;
    spanCount: number;
    errorCount: number;
    avgDurationMs: number;
    p95DurationMs: number;
  }> = [];

  for (const [service, entries] of services) {
    const durations = entries.flatMap((entry) => entry.durationMs ?? []);
    const hasServerTraffic = entries.some((entry) => entry.hasServerSpan !== false);
    const isGateway = durations.length > 0 && hasServerTraffic && !calledByOthers.has(service);
    nodes.push({
      id: service,
      label: service,
      kind: isGateway ? 'gateway' : 'service',
      spanCount: durations.length,
      errorCount: entries.filter(hasError).length,
      avgDurationMs: avg(durations),
      p95DurationMs: p95(durations),
    });
  }

  for (const [target, kind] of targetKinds) {
    if (services.has(target)) continue;
    nodes.push({
      id: target,
      label: target,
      kind,
      spanCount: 0,
      errorCount: 0,
      avgDurationMs: 0,
      p95DurationMs: 0,
    });
  }

  return { nodes, edges };
}

function buildEndpointTopology(requests: RequestObservation[]) {
  const dbAliases = buildDbAliasMap(requests);
  const remapTarget = (target: string) => dbAliases.get(target.toLowerCase()) ?? target;

  type NodeAgg = { id: string; label: string; kind: TargetKind; serviceName: string; hasServerSpan: boolean; durations: number[]; errorCount: number };
  type EdgeAgg = { source: string; target: string; durations: number[]; errorCount: number; ops: Map<string, { count: number; errorCount: number }> };

  const nodeMap = new Map<string, NodeAgg>();
  const edgeMap = new Map<string, EdgeAgg>();

  const ensureNode = (id: string, label: string, kind: TargetKind, serviceName: string) => {
    let n = nodeMap.get(id);
    if (!n) {
      n = { id, label, kind, serviceName, hasServerSpan: false, durations: [], errorCount: 0 };
      nodeMap.set(id, n);
    }
    return n;
  };

  for (const req of requests) {
    const normPath = normalizeLocalPath(req.path);
    const routeOp = `${req.method} ${normPath}`;
    const routeId = `${req.service}::${routeOp}`;
    const hasServer = req.hasServerSpan !== false;
    const routeNode = ensureNode(routeId, `${routeOp} (${req.service})`, hasServer ? 'gateway' : 'service', req.service);
    if (hasServer) routeNode.hasServerSpan = true;
    if (req.durationMs !== null) routeNode.durations.push(req.durationMs);
    if (hasError(req)) routeNode.errorCount += 1;

    for (const hop of req.outbound || []) {
      const target = remapTarget(hop.target);
      const hopOp = formatOutboundOperation(hop);
      const targetId = `${target}::${hopOp}`;
      const targetNode = ensureNode(targetId, `${hopOp} (${target})`, hop.targetKind, target);
      targetNode.durations.push(hop.durationMs);
      if (hop.status === 'error') targetNode.errorCount += 1;

      const key = `${routeId}->${targetId}`;
      let edge = edgeMap.get(key);
      if (!edge) {
        edge = { source: routeId, target: targetId, durations: [], errorCount: 0, ops: new Map() };
        edgeMap.set(key, edge);
      }
      edge.durations.push(hop.durationMs);
      if (hop.status === 'error') edge.errorCount += 1;
      const stat = edge.ops.get(hopOp) ?? { count: 0, errorCount: 0 };
      stat.count += 1;
      if (hop.status === 'error') stat.errorCount += 1;
      edge.ops.set(hopOp, stat);
    }
  }

  const calledByOthers = new Set<string>();
  const edges = [...edgeMap.values()].map((edge) => {
    calledByOthers.add(edge.target);
    return {
      source: edge.source,
      target: edge.target,
      requestCount: edge.durations.length,
      errorCount: edge.errorCount,
      avgDurationMs: avg(edge.durations),
      p95DurationMs: p95(edge.durations),
      topOperations: [...edge.ops.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 3)
        .map(([operation, stat]) => ({ operation, count: stat.count, errorCount: stat.errorCount })),
    };
  });

  const nodes = [...nodeMap.values()].map((n) => ({
    id: n.id,
    label: n.label,
    serviceName: n.serviceName,
    kind:
      n.kind === 'gateway' || n.kind === 'service'
        ? n.durations.length > 0 && n.hasServerSpan && !calledByOthers.has(n.id)
          ? ('gateway' as const)
          : ('service' as const)
        : n.kind,
    spanCount: n.durations.length,
    errorCount: n.errorCount,
    avgDurationMs: avg(n.durations),
    p95DurationMs: p95(n.durations),
  }));

  return { granularity: 'endpoint' as const, nodes, edges };
}
