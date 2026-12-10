export type ResolvedNodeKind = 'gateway' | 'service' | 'database' | 'cache' | 'queue' | 'external';

const CACHE_DB_SYSTEMS = new Set(['redis', 'memcached', 'valkey', 'hazelcast']);
const KNOWN_DATABASE_SYSTEMS = new Set([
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
  'opensearch'
]);
const KNOWN_QUEUE_SYSTEMS = new Set(['kafka', 'rabbitmq', 'amqp', 'sqs', 'sns', 'nats', 'pulsar', 'bullmq']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOW_LEVEL_NET_RE = /^(tcp\.connect|dns\.|tls\.connect|net\.connect|ipc\.connect)/i;
const CLOUD_DB_HOST_RE = /(?:^|\.)(?:firestore|spanner|datastore|bigtable|sqladmin)\.googleapis\.com$|(?:^|\.)firebaseio\.com$|^dynamodb\.[a-z0-9-]+\.amazonaws\.com$|(?:^|\.)documents\.azure\.com$|(?:^|\.)mongodb\.net$/i;
const CLOUD_DB_RPC_RE = /^(?:google\.(?:firestore|spanner|datastore|bigtable)\.|dynamodb\.)/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_RE = /^[0-9a-f]{16,}$/i;
const NUMERIC_RE = /^\d+$/;

function isCloudDatabasePeer(host: string, rpcService: string): boolean {
  return (Boolean(host) && CLOUD_DB_HOST_RE.test(host)) || (Boolean(rpcService) && CLOUD_DB_RPC_RE.test(rpcService));
}

function shortRpcService(raw: string): string {
  const cleaned = raw.replace(/^\/+/, '').replace(/^grpc\./i, '').trim();
  if (!cleaned) return '';
  const parts = cleaned.split('.').filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function nonEmptyStr(val: unknown): string {
  return val === null || val === undefined ? '' : String(val).trim();
}

export function isLowLevelNetSpan(spanOrName: string | { operation_name?: string; name?: string }): boolean {
  const name =
    typeof spanOrName === 'string'
      ? spanOrName
      : spanOrName?.operation_name || spanOrName?.name || '';
  return LOW_LEVEL_NET_RE.test(String(name).trim());
}

export function hasMeaningfulPeerAttr(attrs: Record<string, any> = {}): boolean {
  return Boolean(
    nonEmptyStr(attrs['db.system']) ||
      nonEmptyStr(attrs['db.system.name']) ||
      nonEmptyStr(attrs['messaging.system']) ||
      nonEmptyStr(attrs['rpc.system']) ||
      nonEmptyStr(attrs['rpc.service']) ||
      nonEmptyStr(attrs['server.address']) ||
      nonEmptyStr(attrs['net.peer.name']) ||
      nonEmptyStr(attrs['url.full']) ||
      nonEmptyStr(attrs['http.url']) ||
      nonEmptyStr(attrs['peer.service'])
  );
}

export function canonicalDbSystem(rawSystem: string): string {
  const lower = rawSystem.trim().toLowerCase();
  if (lower === 'postgres') return 'postgresql';
  return rawSystem.trim();
}

export function parseDbNameFromConnectionString(rawConn: unknown): string {
  const conn = nonEmptyStr(rawConn);
  if (!conn) return '';
  try {
    const parsed = new URL(conn);
    const segment = parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim() || '';
    return segment;
  } catch {
    const match = conn.match(/^[a-zA-Z0-9+.-]+:\/\/[^/]*\/([^/?#]+)/);
    return match?.[1]?.trim() || '';
  }
}

export function extractDbIdentity(attrs: Record<string, any> = {}): {
  dbSystem: string;
  dbName: string;
  isCache: boolean;
} | null {
  const rawSystem = nonEmptyStr(attrs['db.system']) || nonEmptyStr(attrs['db.system.name']);
  if (!rawSystem) return null;
  const dbSystem = canonicalDbSystem(rawSystem);
  const dbName =
    nonEmptyStr(attrs['db.name']) ||
    nonEmptyStr(attrs['db.namespace']) ||
    parseDbNameFromConnectionString(attrs['db.connection_string']);
  const isCache = CACHE_DB_SYSTEMS.has(dbSystem.toLowerCase());
  return { dbSystem, dbName, isCache };
}

export function buildDbNameContext(
  spans: Array<{ trace_id?: string; traceId?: string; service_name?: string; serviceName?: string; attributes?: Record<string, any> }>
): (traceId: string, serviceName: string, dbSystem: string) => string {
  const byTraceSystem = new Map<string, Set<string>>();
  const byServiceSystem = new Map<string, Set<string>>();
  const bySystem = new Map<string, Set<string>>();

  const add = (map: Map<string, Set<string>>, key: string, val: string) => {
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    set.add(val);
  };

  for (const s of spans) {
    const db = extractDbIdentity(s.attributes || {});
    if (!db || !db.dbName) continue;
    const sysKey = db.dbSystem.toLowerCase();
    const traceId = s.trace_id || s.traceId || '';
    const serviceName = s.service_name || s.serviceName || '';
    if (traceId) add(byTraceSystem, `${traceId}\0${sysKey}`, db.dbName);
    if (serviceName) add(byServiceSystem, `${serviceName}\0${sysKey}`, db.dbName);
    add(bySystem, sysKey, db.dbName);
  }

  return (traceId: string, serviceName: string, dbSystem: string): string => {
    const sysKey = canonicalDbSystem(dbSystem).toLowerCase();
    const traceMatch = traceId ? byTraceSystem.get(`${traceId}\0${sysKey}`) : undefined;
    if (traceMatch && traceMatch.size === 1) return Array.from(traceMatch)[0];
    const svcMatch = serviceName ? byServiceSystem.get(`${serviceName}\0${sysKey}`) : undefined;
    if (svcMatch && svcMatch.size === 1) return Array.from(svcMatch)[0];
    const sysMatch = bySystem.get(sysKey);
    if (sysMatch && sysMatch.size === 1) return Array.from(sysMatch)[0];
    return '';
  };
}

export function inferKindFromTargetId(targetId: string): ResolvedNodeKind {
  const prefix = targetId.split(':', 1)[0].toLowerCase();
  if (CACHE_DB_SYSTEMS.has(prefix)) return 'cache';
  if (KNOWN_DATABASE_SYSTEMS.has(prefix)) return 'database';
  if (KNOWN_QUEUE_SYSTEMS.has(prefix)) return 'queue';
  if (isCloudDatabasePeer(targetId, targetId)) return 'database';
  return 'external';
}

export function coalesceBareDbTargets<
  N extends { id: string; kind?: string | null },
  E extends { source: string; target: string; requestCount: number; errorCount: number; avgDurationMs: number; p95DurationMs: number }
>(nodes: N[], edges: E[]): { nodes: N[]; edges: E[] } {
  const qualifiedByBare = new Map<string, Set<string>>();
  const collect = (id: string) => {
    const idx = id.indexOf(':');
    if (idx <= 0) return;
    const prefix = id.slice(0, idx);
    const lowerPrefix = prefix.toLowerCase();
    if (!KNOWN_DATABASE_SYSTEMS.has(lowerPrefix) && !CACHE_DB_SYSTEMS.has(lowerPrefix)) return;
    let set = qualifiedByBare.get(lowerPrefix);
    if (!set) {
      set = new Set<string>();
      qualifiedByBare.set(lowerPrefix, set);
    }
    set.add(id);
  };

  for (const n of nodes) collect(n.id);
  for (const e of edges) collect(e.target);

  const aliasMap = new Map<string, string>();
  for (const [bareLower, qualified] of qualifiedByBare) {
    if (qualified.size === 1) {
      const target = Array.from(qualified)[0];
      aliasMap.set(bareLower, target);
      if (bareLower === 'postgresql') aliasMap.set('postgres', target);
    }
  }
  if (aliasMap.size === 0) return { nodes, edges };

  const remap = (id: string): string => aliasMap.get(id.toLowerCase()) ?? id;

  const mergedNodesMap = new Map<string, N>();
  for (const n of nodes) {
    const nextId = remap(n.id);
    const existing = mergedNodesMap.get(nextId);
    if (!existing) {
      mergedNodesMap.set(nextId, nextId === n.id ? n : { ...n, id: nextId, label: nextId } as N);
    } else if (n.id === nextId || (existing.kind === 'external' && (n.kind === 'database' || n.kind === 'cache'))) {
      mergedNodesMap.set(nextId, nextId === n.id ? n : { ...existing, kind: n.kind } as N);
    }
  }

  const mergedEdgesMap = new Map<string, E>();
  for (const e of edges) {
    const source = remap(e.source);
    const target = remap(e.target);
    if (source === target) continue;
    const key = `${source}->${target}`;
    const existing = mergedEdgesMap.get(key);
    if (!existing) {
      mergedEdgesMap.set(key, { ...e, source, target });
    } else {
      const totalCount = existing.requestCount + e.requestCount;
      const weightedAvg =
        totalCount > 0
          ? Math.round((existing.avgDurationMs * existing.requestCount + e.avgDurationMs * e.requestCount) / totalCount)
          : 0;
      existing.requestCount = totalCount;
      existing.errorCount += e.errorCount;
      existing.avgDurationMs = weightedAvg;
      existing.p95DurationMs = Math.max(existing.p95DurationMs, e.p95DurationMs);
    }
  }

  return {
    nodes: Array.from(mergedNodesMap.values()),
    edges: Array.from(mergedEdgesMap.values())
  };
}

/**
 * Collapses high-cardinality ID segments in API paths (/users/12345 -> /users/:id)
 * while preserving readable route structure and version prefixes (/v1/, /api/).
 */
export function normalizeApiPath(rawPath: string): string {
  if (!rawPath) return '/';
  let pathname = rawPath.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname || '/';
    } catch {
      pathname = pathname.split(/[?#]/, 1)[0] || '/';
    }
  } else {
    pathname = pathname.split(/[?#]/, 1)[0] || '/';
  }
  if (!pathname.startsWith('/')) pathname = '/' + pathname;

  const segments = pathname.split('/').map((seg) => {
    if (!seg) return seg;
    if (UUID_RE.test(seg)) return ':uuid';
    if (NUMERIC_RE.test(seg)) return ':id';
    if (HEX_ID_RE.test(seg)) return ':id';
    return seg;
  });
  return segments.join('/') || '/';
}

/**
 * 3-tier target resolution for outbound/client spans:
 * 1. Matched instrumented child service (via parent_span_id -> child server span)
 * 2. Database / Cache / Queue semantic conventions
 * 3. Network peer host (+ :port when loopback so local services never collide) or RPC/peer.service
 */
export function resolveSpanTarget(
  attributes: Record<string, any> = {},
  childServiceName?: string,
  inferredDbName?: string
): { target: string; kind: ResolvedNodeKind } {
  if (childServiceName) {
    return { target: childServiceName, kind: 'service' };
  }

  const db = extractDbIdentity(attributes);
  if (db) {
    const effectiveName = db.dbName || nonEmptyStr(inferredDbName);
    const target = effectiveName ? `${db.dbSystem}:${effectiveName}` : db.dbSystem;
    return { target, kind: db.isCache ? 'cache' : 'database' };
  }

  const messagingSystem = nonEmptyStr(attributes['messaging.system']);
  if (messagingSystem) {
    const dest = nonEmptyStr(attributes['messaging.destination.name']) || nonEmptyStr(attributes['messaging.destination']);
    return { target: dest ? `${messagingSystem}:${dest}` : messagingSystem, kind: 'queue' };
  }

  let host = nonEmptyStr(attributes['server.address'] || attributes['net.peer.name']);
  let port = nonEmptyStr(attributes['server.port'] || attributes['net.peer.port']);

  const fullUrl = attributes['url.full'] || attributes['http.url'];
  if ((!host || !port) && fullUrl) {
    try {
      const parsed = new URL(String(fullUrl));
      if (!host) host = parsed.hostname;
      if (!port && parsed.port) port = parsed.port;
    } catch {
      // Ignore malformed URLs
    }
  }

  if (host) {
    // Strip embedded port if already present so we apply consistent formatting
    const bracketedIpv6 = host.match(/^(\[[^\]]+\])(?::(\d+))?$/);
    if (bracketedIpv6) {
      host = bracketedIpv6[1];
      if (!port && bracketedIpv6[2]) port = bracketedIpv6[2];
    } else if (host.includes(':') && !host.includes('::')) {
      const idx = host.lastIndexOf(':');
      if (!port) port = host.slice(idx + 1);
      host = host.slice(0, idx);
    }

    const lowerHost = host.toLowerCase();
    const isLoopback = LOOPBACK_HOSTS.has(lowerHost);
    const target = port && isLoopback ? `${host}:${port}` : host;
    const rpcService = nonEmptyStr(attributes['rpc.service']);
    return { target, kind: isCloudDatabasePeer(host, rpcService) ? 'database' : 'external' };
  }

  const peerService = nonEmptyStr(attributes['rpc.service']) || nonEmptyStr(attributes['peer.service']);
  if (peerService) {
    return { target: peerService, kind: isCloudDatabasePeer('', peerService) ? 'database' : 'external' };
  }

  return { target: 'external-service', kind: 'external' };
}

/**
 * Formats a concise, human-readable API/DB operation label for a span
 * (e.g. "POST /payments", "GET /users/:id", "SELECT orders", "redis.get").
 */
export function formatSpanOperation(span: {
  operation_name?: string;
  attributes?: Record<string, any>;
}): string {
  const attrs = span.attributes || {};
  const method = attrs['http.request.method'] || attrs['http.method'];
  const route = attrs['http.route'];
  const rawPath = route || attrs['url.path'] || attrs['http.target'] || attrs['url.full'] || attrs['http.url'];
  if (method && rawPath) {
    return `${String(method).toUpperCase()} ${route ? String(route) : normalizeApiPath(String(rawPath))}`;
  }

  const dbSystem = attrs['db.system'];
  if (dbSystem) {
    const op = attrs['db.operation.name'] || attrs['db.operation'];
    const table = attrs['db.sql.table'];
    if (op && table) return `${String(op).toUpperCase()} ${String(table)}`;
    if (op) return `${String(dbSystem)} ${String(op)}`;
  }

  const rpcSystem = nonEmptyStr(attrs['rpc.system']).toLowerCase();
  const rpcService = nonEmptyStr(attrs['rpc.service']);
  const rpcMethod = nonEmptyStr(attrs['rpc.method']);
  if (rpcService && rpcMethod) {
    const proto = rpcSystem === 'grpc' || !rpcSystem ? 'GRPC' : rpcSystem.toUpperCase().slice(0, 12);
    return `${proto} ${shortRpcService(rpcService)}/${rpcMethod}`;
  }
  const opStr = nonEmptyStr(span.operation_name);
  const grpcMatch = opStr.match(/^(?:grpc\.|\/)?([a-zA-Z0-9_.-]+)\/([A-Za-z0-9_]+)$/);
  if (grpcMatch && (rpcSystem === 'grpc' || /^grpc\./i.test(opStr) || grpcMatch[1].includes('.'))) {
    const proto = rpcSystem && rpcSystem !== 'grpc' ? rpcSystem.toUpperCase().slice(0, 12) : 'GRPC';
    return `${proto} ${shortRpcService(grpcMatch[1])}/${grpcMatch[2]}`;
  }

  return String(span.operation_name || 'operation');
}

export function extractSpanStatusCode(attributes: Record<string, any> = {}): number | null {
  const raw = attributes['http.response.status_code'] ?? attributes['http.status_code'];
  const num = Number(raw);
  return Number.isInteger(num) && num >= 100 && num <= 599 ? num : null;
}

export function extractSpanErrorMessage(span: {
  status?: string;
  status_message?: string | null;
  attributes?: Record<string, any>;
}): string | null {
  const attrs = span.attributes || {};
  if (span.status_message && String(span.status_message).trim()) {
    return String(span.status_message).trim().slice(0, 512);
  }
  const excMsg = attrs['exception.message'] || attrs['error.message'];
  const excType = attrs['exception.type'] || attrs['error.type'];
  if (excMsg) {
    const text = excType ? `${excType}: ${excMsg}` : String(excMsg);
    return text.trim().slice(0, 512);
  }
  if (excType) {
    return String(excType).trim().slice(0, 512);
  }
  const statusCode = extractSpanStatusCode(attrs);
  if (statusCode !== null && statusCode >= 400) {
    return `HTTP ${statusCode}`;
  }
  if (span.status === 'error') {
    return 'Span recorded an error';
  }
  return null;
}
