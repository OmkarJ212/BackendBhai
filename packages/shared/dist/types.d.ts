/**
 * BackendBhai — Shared TypeScript Types
 *
 * This is the single source of truth for all cross-workstream data shapes.
 * Dev 1, Dev 2, and Dev 3 MUST import from here — never hand-roll parallel interfaces.
 *
 * Source: dev5-abhinav.md §5
 * Last updated: 2026-09-06
 */
export interface Trace {
    id: string;
    name: string;
    root_service: string;
    start_time: number;
    end_time: number;
    duration_ms: number;
    status: "ok" | "error" | "unset";
    method: string | null;
    path: string | null;
    status_code: number | null;
    request_headers: Record<string, string>;
    request_body: string | null;
    response_headers: Record<string, string>;
    response_body: string | null;
    response_size: number | null;
    services: string[];
    metadata: Record<string, unknown>;
    created_at: string;
}
export interface Span {
    id: string;
    trace_id: string;
    parent_span_id: string | null;
    service_name: string;
    operation_name: string;
    span_type: "server" | "client" | "producer" | "consumer" | "internal";
    start_time: number;
    end_time: number;
    duration_ms: number;
    status: "ok" | "error" | "unset";
    status_message: string | null;
    attributes: Record<string, unknown>;
    depth: number;
    order: number;
}
export interface WaterfallSpan extends Span {
    start_offset_ms: number;
    percentage_of_total: number;
}
export interface SpanEvent {
    id: number;
    span_id: string;
    event_name: string;
    timestamp: number;
    attributes: Record<string, unknown>;
}
export interface LogEvent {
    id: number;
    trace_id: string | null;
    service_name: string;
    level: "debug" | "info" | "warn" | "error";
    message: string;
    attributes: Record<string, unknown>;
    timestamp: number;
}
export interface Service {
    name: string;
    version: string;
    environment: string;
    request_count: number;
    error_count: number;
    avg_duration_ms: number;
    last_seen: string | null;
    first_seen: string;
}
export interface ServiceDependency {
    source_service: string;
    target_service: string;
    dependency_type: "http" | "database" | "cache" | "external";
    request_count: number;
    error_count: number;
    avg_duration_ms: number;
    protocol: "http" | "grpc" | "sql" | "redis" | null;
}
/**
 * GET /api/v1/requests item shape — matches the WebSocket `new_request` payload.
 */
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
    state?: "pending" | "completed" | "aborted";
}
export interface LegacyRequestSummary {
    trace_id: string;
    method: string;
    path: string;
    status_code: number;
    status: "ok" | "error" | "unset";
    duration_ms: number;
    root_service: string;
    services: string[];
    span_count: number;
    log_count: number;
    error_count: number;
    start_time: number;
    created_at: string;
}
export interface RequestSnapshot {
    method: string;
    path: string;
    query: Record<string, string>;
    headers: Record<string, string>;
    body: string | null;
    trace_id: string;
    service: string;
    timestamp: number;
    duration_ms: number;
    status_code: number;
}
export interface ReplaySession {
    id: string;
    original_trace_id: string;
    replay_trace_id: string | null;
    status: "pending" | "running" | "completed" | "failed";
    request_snapshot: RequestSnapshot;
    overrides: Record<string, unknown>;
    original_duration_ms: number | null;
    replay_duration_ms: number | null;
    error_message: string | null;
    created_at: string;
    completed_at: string | null;
}
export interface ComparisonResult {
    trace_a: {
        trace_id: string;
        total_duration_ms: number;
        status: string;
        status_code: number;
        services: string[];
    };
    trace_b: {
        trace_id: string;
        total_duration_ms: number;
        status: string;
        status_code: number;
        services: string[];
    };
    duration_diff_ms: number;
    duration_diff_percentage: number;
    status_match: boolean;
    status_code_match: boolean;
    service_diff: {
        added: string[];
        removed: string[];
        unchanged: string[];
    };
    span_diff: {
        total_spans_a: number;
        total_spans_b: number;
        matched: number;
        unmatched_a: number;
        unmatched_b: number;
        details: Array<{
            operation_name: string;
            service_name: string;
            duration_a_ms: number;
            duration_b_ms: number;
            diff_ms: number;
            status_a: string;
            status_b: string;
            status_match: boolean;
        }>;
    };
    db_query_diff: {
        queries_a: number;
        queries_b: number;
        matched: number;
        details: unknown[];
    };
}
export type FailureRole = "root_cause" | "propagated" | "recovered" | "ok";
export type TopologyGranularity = "service" | "endpoint";
export interface TopologyNode {
    id: string;
    label: string;
    /** Derived at ingest from span attributes, never from the service name. */
    kind: "gateway" | "service" | "database" | "cache" | "queue" | "external" | null;
    serviceName?: string;
    spanCount: number;
    errorCount: number;
    avgDurationMs: number;
    p95DurationMs: number;
    state?: "ok" | "slow" | "error";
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
    status: "ok" | "error";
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
    kind?: TopologyNode["kind"];
    isVirtualLeaf?: boolean;
    representativeOperation: string;
    spanCount: number;
    errorCount: number;
    /** Wall-clock window for this service, including time awaiting downstream calls. */
    totalDurationMs: number | null;
    /** Time actually spent in this service, excluding downstream work. */
    selfTimeMs: number | null;
    status: "ok" | "error";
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
    targetKind?: TopologyNode["kind"];
    operation: string;
    status: "ok" | "error";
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
    status: "ok" | "error";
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
export interface ReplayResult {
    replayId: string;
    originalTraceId: string;
    url: string;
    method: string;
    status: "completed" | "failed";
    statusCode: number | null;
    durationMs: number;
    responseHeaders: Record<string, string>;
    responseBody: string | null;
    error?: string;
    original: {
        statusCode: number | null;
        durationMs: number | null;
        body: string | null;
    };
    timestamp: string;
}
export interface DiscoveredEndpoint {
    serviceName: string;
    method: string;
    path: string;
    source: "observed" | "spec" | "probe";
    observationCount: number;
    lastStatusCode: number | null;
    lastDurationMs: number | null;
}
export interface ProbeResult {
    dryRun: boolean;
    target: string;
    plannedCount: number;
    executedCount?: number;
    planned?: Array<{
        method: string;
        path: string;
        url: string;
    }>;
    results: Array<{
        method: string;
        path: string;
        url: string;
        statusCode?: number;
        durationMs?: number;
        error?: string;
    }>;
}
export interface PlatformConfig {
    version: string;
    product: {
        name: string | null;
        baseUrl: string | null;
    };
    ingest: {
        otlpHttpUrl: string | null;
        otlpGrpcUrl: string | null;
        directOtlpPath: string;
    };
    features: {
        allowMutatingProbes: boolean;
    };
    serverTime: string;
}
export interface LegacyTopologyNode {
    id: string;
    label: string;
    type: "service" | "database" | "cache" | "external";
    request_count: number;
    error_count: number;
    avg_duration_ms: number;
}
export interface LegacyTopologyEdge {
    source: string;
    target: string;
    type: "http" | "database" | "cache" | "external";
    request_count: number;
    error_count: number;
    avg_duration_ms: number;
    protocol: "http" | "sql" | "redis" | null;
}
export interface TopologyResult {
    nodes: TopologyNode[];
    edges: TopologyEdge[];
}
export interface PaginatedResponse<T> {
    data: T[];
    pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
    };
}
export interface TraceDetailResponse {
    traceId: string;
    method: string | null;
    path: string | null;
    statusCode: number | null;
    durationMs: number;
    timestamp: string;
    rootService: string;
    requestBody: unknown;
    responseBody: unknown;
    requestHeaders: Record<string, string> | null;
    responseHeaders: Record<string, string> | null;
    spans: Array<{
        spanId: string;
        parentSpanId: string | null;
        service: string;
        operation: string;
        kind: string;
        startTime: string;
        endTime: string;
        durationMs: number;
        status: string;
        statusCode?: number;
        attributes: Record<string, unknown>;
    }>;
    logs: Array<{
        timestamp: string;
        level: string;
        service: string;
        message: string;
        traceId: string;
        spanId?: string;
        attributes: Record<string, unknown>;
    }>;
    dbQueries: Array<{
        spanId: string;
        service: string;
        operation: string;
        table: string;
        statement: string;
        durationMs: number;
        status: string;
    }>;
    externalCalls: Array<{
        spanId: string;
        service: string;
        method: string;
        url: string;
        statusCode?: number;
        durationMs: number;
        status: string;
    }>;
}
export interface WaterfallResponse {
    traceId: string;
    totalDurationMs: number;
    startTimestamp: string;
    spans: Array<{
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
        status: "OK" | "ERROR";
        statusCode?: number;
        attributes: Record<string, unknown>;
    }>;
}
export interface LogsResponse {
    traceId: string;
    logs: Array<{
        timestamp: string;
        level: string;
        service: string;
        message: string;
        traceId: string;
        spanId?: string;
        attributes: Record<string, unknown>;
    }>;
}
export interface ReplayResponse extends ReplayResult {
}
export interface CompareRequest {
    trace_id_a: string;
    trace_id_b: string;
}
export interface ApiError {
    error: string;
    detail?: string;
}
/**
 * Server → client WebSocket events.
 * The `new_request` event payload is identical to RequestSummary —
 * this is enforced by using the same type (dev5 §6.5, audit MUST FIX #5).
 */
export type WSEvent = {
    type: "new_request";
    data: RequestSummary;
    timestamp?: string;
} | {
    type: "trace_update";
    data: RequestSummary;
    timestamp?: string;
} | {
    type: "replay_progress";
    data: {
        replay_id: string;
        step: string;
        status: ReplaySession["status"];
    };
} | {
    type: "replay_complete";
    data: {
        replay_id: string;
        original_trace_id: string;
        replay_trace_id: string | null;
        status: ReplaySession["status"];
        duration_ms: number;
    };
} | {
    type: "service_update";
    data: {
        service_name: string;
        request_count: number;
        error_count: number;
        avg_duration_ms: number;
    };
} | {
    type: "error";
    data: {
        message: string;
        code: string;
    };
};
export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error';
export interface ConnectionStateMachine {
    status: ConnectionStatus;
    connectedAt: number | null;
    reconnectAttempts: number;
    nextRetryMs: number;
    lastPingLatencyMs: number | null;
}
export type ReplayExecutionStatus = 'idle' | 'ready' | 'validating' | 'executing' | 'comparing' | 'completed' | 'failed';
export interface ReplayStateMachine {
    status: ReplayExecutionStatus;
    activeTraceId: string | null;
    startedAt: number | null;
    completedAt: number | null;
    currentStepMessage: string | null;
}
export type InspectionMode = 'global' | 'trace_loading' | 'trace_inspecting' | 'node_inspecting';
export interface InspectionStateMachine {
    mode: InspectionMode;
    selectedTraceId: string | null;
    selectedNodeId: string | null;
    hoveredNodeId: string | null;
    hasTracePath: boolean;
}
export type TopologyStatus = 'idle' | 'loading' | 'empty' | 'ready' | 'refreshing' | 'error';
export interface TopologyStateMachine {
    status: TopologyStatus;
    nodeCount: number;
    edgeCount: number;
    lastSyncedAt: number | null;
}
export type DbHealthStatus = 'initializing' | 'connected' | 'disconnected' | 'standalone';
export interface DbHealthStateMachine {
    status: DbHealthStatus;
    lastCheckedAt: number;
    reconnectAttempts: number;
}
//# sourceMappingURL=types.d.ts.map