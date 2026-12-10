import { API_BASE, PlatformConfig } from '../config';

export interface RequestSummary {
  traceId: string;
  method: string;
  path: string;
  statusCode: number | null;
  durationMs: number | null;
  timestamp: string;
  services: string[];
  rootService: string;
  hasError: boolean;
  state?: 'pending' | 'completed' | 'aborted';
}

export interface RequestsPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface RequestsPage {
  data: RequestSummary[];
  pagination?: RequestsPagination;
}

export type FailureRole = 'root_cause' | 'propagated' | 'recovered' | 'ok';
export type TopologyGranularity = 'service' | 'endpoint';
export type TopologyWindowHours = 1 | 6 | 24 | 168 | 'all';

export interface TopologyNode {
  id: string;
  label: string;
  /** Derived at ingest from span attributes, never from the service name. */
  kind: 'gateway' | 'service' | 'database' | 'cache' | 'queue' | 'external' | null;
  serviceName?: string;
  spanCount: number;
  errorCount: number;
  avgDurationMs: number;
  p95DurationMs: number;
  state?: 'ok' | 'slow' | 'error';
}

export interface TopologyEdgeOperation {
  operation: string;
  count: number;
  errorCount: number;
}

export interface TopologyEdge {
  source: string;
  target: string;
  requestCount: number;
  errorCount: number;
  avgDurationMs: number;
  p95DurationMs: number;
  topOperations?: TopologyEdgeOperation[];
}

export interface TopologySnapshot {
  granularity?: TopologyGranularity;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
}

export interface TracePathEdge {
  source: string;
  target: string;
  operation: string;
  status: 'ok' | 'error';
  statusCode: number | null;
  durationMs: number;
  startOffsetMs?: number;
  errorMessage?: string | null;
}

export interface FailureChainEntry {
  nodeId: string;
  label: string;
  operation: string;
  statusCode: number | null;
  errorMessage: string | null;
  role: FailureRole;
}

export interface TracePathStep {
  id?: string;
  label?: string;
  serviceName: string;
  kind?: TopologyNode['kind'];
  isVirtualLeaf?: boolean;
  representativeOperation: string;
  spanCount: number;
  errorCount: number;
  /** Wall-clock window for this service, including time awaiting downstream calls. */
  totalDurationMs: number | null;
  /** Time actually spent in this service, excluding downstream work. */
  selfTimeMs: number | null;
  status: 'ok' | 'error';
  failureRole?: FailureRole;
  errorSummary?: string | null;
  httpStatusCode?: number | null;
  order: number;
}

export interface TracePath {
  traceId: string;
  path: TracePathStep[];
  edges?: TracePathEdge[];
  rootCauseNodeIds?: string[];
  failureChain?: FailureChainEntry[];
}

export interface TraceNodeOutboundCall {
  target: string;
  targetKind?: TopologyNode['kind'];
  operation: string;
  status: 'ok' | 'error';
  statusCode: number | null;
  durationMs: number;
  errorMessage?: string | null;
}

export interface TraceNodeDetail {
  nodeId: string;
  nodeType: string;
  serviceName: string;
  operationName?: string;
  spanCount: number;
  firstSpanStart: string;
  lastSpanEnd: string;
  totalDurationMs: number;
  status: 'ok' | 'error';
  failureRole?: FailureRole;
  errorCount: number;
  errorSummary?: string | null;
  outboundCalls?: TraceNodeOutboundCall[];
  spans: Array<{
    spanId: string;
    operationName: string;
    spanType: string;
    status: string;
    statusMessage?: string | null;
    startTime: string;
    endTime: string;
    durationMs: number;
    attributes: Record<string, unknown>;
  }>;
  logs: Array<{
    timestamp: string;
    level: string;
    service: string;
    message: string;
    spanId?: string;
    attributes: Record<string, unknown>;
  }>;
}

export interface TraceDetailSpan {
  spanId: string;
  parentSpanId: string | null;
  service: string;
  operation: string;
  kind: string;
  startTimestamp: string;
  durationMs: number;
  status: 'OK' | 'ERROR' | string;
  statusCode?: number;
  attributes: Record<string, unknown>;
}

export interface TraceLogEntry {
  timestamp: string;
  level: string;
  service: string;
  message: string;
  traceId?: string;
  spanId?: string;
  attributes: Record<string, unknown>;
}

export interface TraceDbQuery {
  spanId: string;
  service: string;
  operation: string;
  table: string;
  statement: string;
  durationMs: number;
  status: string;
}

export interface TraceExternalCall {
  spanId: string;
  service: string;
  method: string;
  url: string;
  statusCode?: number;
  durationMs: number;
  status: string;
}

export interface TraceDetail {
  traceId: string;
  method: string;
  path: string;
  statusCode: number | null;
  durationMs: number;
  timestamp: string;
  rootService: string;
  requestBody: unknown;
  responseBody: unknown;
  requestHeaders: Record<string, unknown> | null;
  responseHeaders: Record<string, unknown> | null;
  spans: TraceDetailSpan[];
  logs: TraceLogEntry[];
  dbQueries: TraceDbQuery[];
  externalCalls: TraceExternalCall[];
}

export interface WaterfallSpan {
  spanId: string;
  parentSpanId: string | null;
  service: string;
  operation: string;
  kind: string;
  startOffsetMs: number;
  durationMs: number;
  percentageOfTotal: number;
  depth: number;
  order: number;
  status: 'OK' | 'ERROR' | string;
  statusCode?: number;
  attributes: Record<string, unknown>;
}

export interface TraceWaterfall {
  traceId: string;
  totalDurationMs: number;
  startTimestamp: string;
  spans: WaterfallSpan[];
}

export interface ReplayOverrides {
  path?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface ReplayResult {
  replayId: string;
  originalTraceId: string;
  url: string;
  method: string;
  status: 'completed' | 'failed';
  statusCode: number | null;
  durationMs: number;
  responseHeaders: Record<string, string>;
  responseBody: string | null;
  error?: string;
  original: { statusCode: number | null; durationMs: number | null; body: string | null };
  timestamp: string;
}

export interface DiscoveredEndpoint {
  serviceName: string;
  method: string;
  path: string;
  source: 'observed' | 'spec' | 'probe';
  observationCount: number;
  lastStatusCode: number | null;
  lastDurationMs: number | null;
}

export interface OpenApiImportResult {
  serviceName: string;
  imported: number;
  endpoints: Array<{ method: string; path: string }>;
}

export interface ProbeResult {
  dryRun: boolean;
  target: string;
  plannedCount: number;
  executedCount?: number;
  planned?: Array<{ method: string; path: string; url: string }>;
  results: Array<{
    method: string;
    path: string;
    url: string;
    statusCode?: number;
    durationMs?: number;
    error?: string;
  }>;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public detail?: string) {
    super(message);
  }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { signal });
  if (!res.ok) {
    let detail: string | undefined;
    let message = `Request failed with ${res.status}`;
    try {
      const body = await res.json();
      message = body.error || message;
      detail = body.detail;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, message, detail);
  }
  return res.json() as Promise<T>;
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  });
  if (!res.ok) {
    let detail: string | undefined;
    let message = `Request failed with ${res.status}`;
    try {
      const parsed = await res.json();
      message = parsed.error || message;
      detail = parsed.detail;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, message, detail);
  }
  return res.json() as Promise<T>;
}

export const fetchConfig = (signal?: AbortSignal) => get<PlatformConfig>('/api/v1/config', signal);

export const fetchTopology = (
  granularity: TopologyGranularity = 'service',
  windowHours: TopologyWindowHours = 24,
  signal?: AbortSignal
) => {
  const params = new URLSearchParams();
  if (granularity === 'endpoint') params.set('granularity', 'endpoint');
  if (windowHours !== 24) params.set('windowHours', String(windowHours));
  const qs = params.toString();
  return get<{ data: TopologySnapshot }>(`/api/v1/topology${qs ? `?${qs}` : ''}`, signal).then((r) => r.data);
};

export const fetchRequestsPage = (
  params: { page?: number; limit?: number } = {},
  signal?: AbortSignal
) => {
  const qs = new URLSearchParams();
  if (params.page && params.page > 1) qs.set('page', String(params.page));
  qs.set('limit', String(params.limit ?? 50));
  return get<RequestsPage>(`/api/v1/requests?${qs.toString()}`, signal);
};

export const fetchTracePath = (traceId: string, signal?: AbortSignal) =>
  get<TracePath>(`/api/v1/traces/${encodeURIComponent(traceId)}/path`, signal);

export const fetchTraceDetail = (traceId: string, signal?: AbortSignal) =>
  get<TraceDetail>(`/api/v1/requests/${encodeURIComponent(traceId)}`, signal);

export const fetchTraceWaterfall = (traceId: string, signal?: AbortSignal) =>
  get<TraceWaterfall>(`/api/v1/traces/${encodeURIComponent(traceId)}/waterfall`, signal);

export const fetchTraceLogs = (
  traceId: string,
  filters: { level?: string; service?: string } = {},
  signal?: AbortSignal
) => {
  const qs = new URLSearchParams();
  if (filters.level) qs.set('level', filters.level);
  if (filters.service) qs.set('service', filters.service);
  const query = qs.toString();
  return get<{ traceId: string; logs: TraceLogEntry[] }>(
    `/api/v1/traces/${encodeURIComponent(traceId)}/logs${query ? `?${query}` : ''}`,
    signal
  );
};

export const fetchTraceNodeDetail = (
  traceId: string,
  nodeId: string,
  nodeType: 'service' | 'endpoint' = 'service',
  signal?: AbortSignal
) =>
  get<TraceNodeDetail>(
    `/api/v1/traces/${encodeURIComponent(traceId)}/node/${encodeURIComponent(nodeId)}${
      nodeType === 'endpoint' ? '?nodeType=endpoint' : ''
    }`,
    signal
  );

export const replayTrace = (traceId: string, overrides?: ReplayOverrides) =>
  post<ReplayResult>('/api/v1/replay', overrides ? { traceId, overrides } : { traceId });

export const fetchEndpoints = (
  filters: { service?: string; source?: string } = {},
  signal?: AbortSignal
) => {
  const qs = new URLSearchParams();
  if (filters.service) qs.set('service', filters.service);
  if (filters.source) qs.set('source', filters.source);
  const query = qs.toString();
  return get<{ data: DiscoveredEndpoint[]; meta: { total: number; bySource: Record<string, number> } }>(
    `/api/v1/discovery/endpoints${query ? `?${query}` : ''}`,
    signal
  );
};

export const importOpenApiSpec = (payload: {
  serviceName: string;
  specUrl?: string;
  spec?: unknown;
  baseUrl?: string;
}) => post<OpenApiImportResult>('/api/v1/discovery/openapi', payload);

export const probeEndpoints = (
  baseUrl: string,
  options: {
    dryRun?: boolean;
    service?: string;
    allowMutating?: boolean;
    maxEndpoints?: number;
  } = {}
) =>
  post<ProbeResult>('/api/v1/discovery/probe', {
    baseUrl,
    dryRun: options.dryRun === true,
    ...(options.service ? { service: options.service } : {}),
    ...(options.allowMutating ? { allowMutating: true } : {}),
    ...(options.maxEndpoints ? { maxEndpoints: options.maxEndpoints } : {})
  });
