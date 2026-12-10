import { randomUUID } from 'node:crypto';
import type { OutboundObservation, RequestObservation, TargetKind } from './types';

const CACHE_DB_SYSTEMS = new Set(['redis', 'memcached', 'valkey', 'hazelcast']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const LOW_LEVEL_NET_RE = /^(tcp\.connect|dns\.|tls\.connect|net\.connect|ipc\.connect)/i;
const CLOUD_DB_HOST_RE = /(?:^|\.)(?:firestore|spanner|datastore|bigtable|sqladmin)\.googleapis\.com$|(?:^|\.)firebaseio\.com$|^dynamodb\.[a-z0-9-]+\.amazonaws\.com$|(?:^|\.)documents\.azure\.com$|(?:^|\.)mongodb\.net$/i;
const CLOUD_DB_RPC_RE = /^(?:google\.(?:firestore|spanner|datastore|bigtable)\.|dynamodb\.)/i;

function isCloudDatabasePeer(host: string, rpcService: string): boolean {
  return (Boolean(host) && CLOUD_DB_HOST_RE.test(host)) || (Boolean(rpcService) && CLOUD_DB_RPC_RE.test(rpcService));
}

function shortRpcService(raw: string): string {
  const cleaned = raw.replace(/^\/+/, '').replace(/^grpc\./i, '').trim();
  if (!cleaned) return '';
  const parts = cleaned.split('.').filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function extractRpcOperation(attrs: Record<string, any>, opName: string): { method: string; path: string } | null {
  const rpcSystem = nonEmptyStr(attrs['rpc.system']).toLowerCase();
  const rpcService = nonEmptyStr(attrs['rpc.service']);
  const rpcMethod = nonEmptyStr(attrs['rpc.method']);

  if (rpcService && rpcMethod) {
    const proto = rpcSystem === 'grpc' || !rpcSystem ? 'GRPC' : rpcSystem.toUpperCase().slice(0, 12);
    return { method: proto, path: `${shortRpcService(rpcService)}/${rpcMethod}` };
  }

  // Fallback: OTel gRPC instrumentation emits span names like
  // "grpc.google.firestore.v1.Firestore/RunQuery" or "/google.firestore.v1.Firestore/RunQuery"
  const trimmed = nonEmptyStr(opName);
  const grpcMatch = trimmed.match(/^(?:grpc\.|\/)?([a-zA-Z0-9_.-]+)\/([A-Za-z0-9_]+)$/);
  if (grpcMatch && (rpcSystem === 'grpc' || /^grpc\./i.test(trimmed) || grpcMatch[1].includes('.'))) {
    const svc = shortRpcService(grpcMatch[1]);
    const meth = grpcMatch[2];
    return { method: rpcSystem && rpcSystem !== 'grpc' ? rpcSystem.toUpperCase().slice(0, 12) : 'GRPC', path: `${svc}/${meth}` };
  }

  if (rpcService) {
    const proto = rpcSystem === 'grpc' || !rpcSystem ? 'GRPC' : rpcSystem.toUpperCase().slice(0, 12);
    return { method: proto, path: shortRpcService(rpcService) };
  }

  return null;
}

function nonEmptyStr(val: unknown): string {
  return val === null || val === undefined ? '' : String(val).trim();
}

function isLowLevelNetSpan(opName: string): boolean {
  return LOW_LEVEL_NET_RE.test(nonEmptyStr(opName));
}

function hasMeaningfulPeerAttr(attrs: Record<string, any>): boolean {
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

function canonicalDbSystem(rawSystem: string): string {
  const trimmed = rawSystem.trim();
  return trimmed.toLowerCase() === 'postgres' ? 'postgresql' : trimmed;
}

function parseDbNameFromConnectionString(rawConn: unknown): string {
  const conn = nonEmptyStr(rawConn);
  if (!conn) return '';
  try {
    const parsed = new URL(conn);
    return parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim() || '';
  } catch {
    const match = conn.match(/^[a-zA-Z0-9+.-]+:\/\/[^/]*\/([^/?#]+)/);
    return match?.[1]?.trim() || '';
  }
}

function extractDbIdentity(attrs: Record<string, any>): { dbSystem: string; dbName: string; isCache: boolean } | null {
  const rawSystem = nonEmptyStr(attrs['db.system']) || nonEmptyStr(attrs['db.system.name']);
  if (!rawSystem) return null;
  const dbSystem = canonicalDbSystem(rawSystem);
  const dbName =
    nonEmptyStr(attrs['db.name']) ||
    nonEmptyStr(attrs['db.namespace']) ||
    parseDbNameFromConnectionString(attrs['db.connection_string']);
  return { dbSystem, dbName, isCache: CACHE_DB_SYSTEMS.has(dbSystem.toLowerCase()) };
}

function toHex(input: unknown): string {
  if (!input || typeof input !== 'string') return '';
  if ((input.length === 32 || input.length === 16) && /^[0-9a-f]+$/i.test(input)) {
    return input.toLowerCase();
  }
  try {
    return Buffer.from(input, 'base64').toString('hex');
  } catch {
    return '';
  }
}

function nanosToMs(nano: unknown): number {
  if (nano === null || nano === undefined || nano === '') return 0;
  try {
    return Number(BigInt(typeof nano === 'number' ? Math.trunc(nano) : String(nano)) / 1000000n);
  } catch {
    return 0;
  }
}

function extractAttr(value: any): any {
  if (!value || typeof value !== 'object') return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.intValue !== undefined) return value.intValue;
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.boolValue !== undefined) return value.boolValue;
  return undefined;
}

export function resolveTarget(
  attrs: Record<string, any>,
  inferredDbName?: string
): { target: string; kind: TargetKind } {
  const db = extractDbIdentity(attrs);
  if (db) {
    const effectiveName = db.dbName || nonEmptyStr(inferredDbName);
    return {
      target: effectiveName ? `${db.dbSystem}:${effectiveName}` : db.dbSystem,
      kind: db.isCache ? 'cache' : 'database',
    };
  }
  const msgSystem = nonEmptyStr(attrs['messaging.system']);
  if (msgSystem) {
    const dest = nonEmptyStr(attrs['messaging.destination.name']) || nonEmptyStr(attrs['messaging.destination']);
    return { target: dest ? `${msgSystem}:${dest}` : msgSystem, kind: 'queue' };
  }
  let host = nonEmptyStr(attrs['server.address'] || attrs['net.peer.name']);
  let port = nonEmptyStr(attrs['server.port'] || attrs['net.peer.port']);
  const fullUrl = attrs['url.full'] || attrs['http.url'];
  if ((!host || !port) && fullUrl) {
    try {
      const parsed = new URL(String(fullUrl));
      if (!host) host = parsed.hostname;
      if (!port && parsed.port) port = parsed.port;
    } catch {}
  }
  if (host) {
    const bracketedIpv6 = host.match(/^(\[[^\]]+\])(?::(\d+))?$/);
    if (bracketedIpv6) {
      host = bracketedIpv6[1];
      if (!port && bracketedIpv6[2]) port = bracketedIpv6[2];
    } else if (host.includes(':') && !host.includes('::')) {
      const idx = host.lastIndexOf(':');
      if (!port) port = host.slice(idx + 1);
      host = host.slice(0, idx);
    }
    const isLoopback = LOOPBACK_HOSTS.has(host.toLowerCase());
    const target = port && isLoopback ? `${host}:${port}` : host;
    const rpcService = nonEmptyStr(attrs['rpc.service']);
    return { target, kind: isCloudDatabasePeer(host, rpcService) ? 'database' : 'external' };
  }
  const peerService = nonEmptyStr(attrs['rpc.service']) || nonEmptyStr(attrs['peer.service']);
  if (peerService) {
    return { target: peerService, kind: isCloudDatabasePeer('', peerService) ? 'database' : 'external' };
  }
  return { target: 'external-service', kind: 'external' };
}

/**
 * Lightweight in-memory OTLP/JSON parser for zero-DB local inspector mode.
 * Allows `npx backendbhai --deep` or any external OTel service (Python, Go, Java, Node)
 * to export straight to `http://127.0.0.1:<port>/v1/traces`.
 */
export function parseOtlpJsonTraces(payload: any): RequestObservation[] {
  if (!payload || !Array.isArray(payload.resourceSpans)) return [];

  const byTrace = new Map<
    string,
    {
      rootSpan: (any & { isServer?: boolean; isRoot?: boolean }) | null;
      rootService: string;
      hasServerSpan: boolean;
      minStart: number;
      maxEnd: number;
      hasError: boolean;
      errorMessage: string | null;
      outbound: OutboundObservation[];
      childServerByParentId: Map<string, { service: string; op: string; status: 'ok' | 'error'; statusCode: number | null; errorMessage: string | null }>;
      rawClients: Array<{ id: string; service: string; attrs: Record<string, any>; startMs: number; durMs: number; status: 'ok' | 'error'; statusCode: number | null; errorMessage: string | null; opName: string }>;
    }
  >();

  const dbByTraceSys = new Map<string, Set<string>>();
  const dbBySvcSys = new Map<string, Set<string>>();
  const dbBySys = new Map<string, Set<string>>();
  const addDb = (map: Map<string, Set<string>>, key: string, val: string) => {
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    set.add(val);
  };

  for (const rs of payload.resourceSpans) {
    const resAttrs = rs.resource?.attributes || [];
    const svcAttr = resAttrs.find((a: any) => a.key === 'service.name');
    const serviceName = String(svcAttr?.value?.stringValue || 'unknown-service').slice(0, 128);

    for (const ss of rs.scopeSpans || []) {
      for (const s of ss.spans || []) {
        const traceId = toHex(s.traceId);
        const spanId = toHex(s.spanId) || randomUUID();
        const parentSpanId = s.parentSpanId ? toHex(s.parentSpanId) : null;
        if (!traceId) continue;

        const attrs: Record<string, any> = {};
        for (const a of s.attributes || []) attrs[a.key] = extractAttr(a.value);

        const db = extractDbIdentity(attrs);
        if (db && db.dbName) {
          const sysKey = db.dbSystem.toLowerCase();
          addDb(dbByTraceSys, `${traceId}\0${sysKey}`, db.dbName);
          addDb(dbBySvcSys, `${serviceName}\0${sysKey}`, db.dbName);
          addDb(dbBySys, sysKey, db.dbName);
        }

        const startMs = nanosToMs(s.startTimeUnixNano) || Date.now();
        const endMs = nanosToMs(s.endTimeUnixNano) || startMs;
        const durMs = Math.max(0, Math.round((endMs - startMs) * 10) / 10);
        const status: 'ok' | 'error' = s.status?.code === 2 || s.status?.code === 'STATUS_CODE_ERROR' ? 'error' : 'ok';
        const rawCode = Number(attrs['http.response.status_code'] ?? attrs['http.status_code']);
        const statusCode = Number.isInteger(rawCode) && rawCode >= 100 && rawCode <= 599 ? rawCode : null;
        const errorMessage =
          status === 'error'
            ? String(s.status?.message || attrs['exception.message'] || attrs['error.message'] || (statusCode ? `HTTP ${statusCode}` : 'Span error')).slice(0, 512)
            : null;

        let entry = byTrace.get(traceId);
        if (!entry) {
          entry = {
            rootSpan: null,
            rootService: serviceName,
            hasServerSpan: false,
            minStart: startMs,
            maxEnd: endMs,
            hasError: false,
            errorMessage: null,
            outbound: [],
            childServerByParentId: new Map(),
            rawClients: [],
          };
          byTrace.set(traceId, entry);
        }
        entry.minStart = Math.min(entry.minStart, startMs);
        entry.maxEnd = Math.max(entry.maxEnd, endMs);
        if (status === 'error') {
          entry.hasError = true;
          if (!entry.errorMessage) entry.errorMessage = errorMessage;
        }

        const isServer = s.kind === 2;
        const isClient = s.kind === 3;
        if (isServer) entry.hasServerSpan = true;

        const method = String(attrs['http.request.method'] || attrs['http.method'] || (isServer ? 'GET' : 'CALL')).toUpperCase().slice(0, 20);
        const rawPath = String(attrs['http.route'] || attrs['url.path'] || attrs['http.target'] || s.name || '/').split(/[?#]/, 1)[0] || '/';

        const candidatePriority = isServer && !parentSpanId ? 3 : isServer ? 2 : !parentSpanId ? 1 : 0;
        const currentPriority = entry.rootSpan ? (entry.rootSpan.isServer && entry.rootSpan.isRoot ? 3 : entry.rootSpan.isServer ? 2 : entry.rootSpan.isRoot ? 1 : 0) : -1;
        if (candidatePriority > currentPriority) {
          entry.rootSpan = {
            method,
            path: rawPath.slice(0, 1024),
            statusCode,
            status,
            errorMessage,
            serviceName,
            isServer,
            isRoot: !parentSpanId,
          };
          entry.rootService = serviceName;
        }
        if (isServer && parentSpanId) {
          entry.childServerByParentId.set(parentSpanId, {
            service: serviceName,
            op: `${method} ${rawPath}`,
            status,
            statusCode,
            errorMessage,
          });
        }
        if (isClient) {
          entry.rawClients.push({
            id: spanId,
            service: serviceName,
            attrs,
            startMs,
            durMs,
            status,
            statusCode,
            errorMessage,
            opName: String(s.name || `${method} ${rawPath}`),
          });
        }
      }
    }
  }

  const inferDbName = (traceId: string, serviceName: string, dbSystem: string): string => {
    const sysKey = canonicalDbSystem(dbSystem).toLowerCase();
    const t = dbByTraceSys.get(`${traceId}\0${sysKey}`);
    if (t && t.size === 1) return Array.from(t)[0];
    const svc = dbBySvcSys.get(`${serviceName}\0${sysKey}`);
    if (svc && svc.size === 1) return Array.from(svc)[0];
    const g = dbBySys.get(sysKey);
    if (g && g.size === 1) return Array.from(g)[0];
    return '';
  };

  const results: RequestObservation[] = [];
  for (const [traceId, entry] of byTrace) {
    for (const c of entry.rawClients.slice(0, 128)) {
      if (isLowLevelNetSpan(c.opName)) continue;
      const child = entry.childServerByParentId.get(c.id);
      const childService = child && child.service !== c.service ? child.service : undefined;
      if (!childService && !hasMeaningfulPeerAttr(c.attrs)) continue;

      const db = extractDbIdentity(c.attrs);
      const inferredDbName = db && !db.dbName ? inferDbName(traceId, c.service, db.dbSystem) : '';
      const resolved = childService
        ? { target: childService, kind: 'service' as TargetKind }
        : resolveTarget(c.attrs, inferredDbName);
      if (resolved.target === c.service) continue;

      const rpcOp = extractRpcOperation(c.attrs, c.opName);
      const method = rpcOp
        ? rpcOp.method
        : String(
            c.attrs['http.request.method'] ||
              c.attrs['http.method'] ||
              c.attrs['db.operation.name'] ||
              c.attrs['db.operation'] ||
              'CALL'
          )
            .toUpperCase()
            .slice(0, 20);
      const rawPath = rpcOp
        ? rpcOp.path.slice(0, 1024)
        : String(
            c.attrs['http.route'] ||
              c.attrs['url.path'] ||
              c.attrs['http.target'] ||
              c.attrs['db.sql.table'] ||
              c.opName ||
              '/'
          )
            .split(/[?#]/, 1)[0]
            .slice(0, 1024);

      entry.outbound.push({
        id: c.id,
        target: resolved.target.slice(0, 128),
        targetKind: resolved.kind,
        method,
        path: rawPath || '/',
        startedAt: c.startMs,
        durationMs: c.durMs,
        statusCode: child?.statusCode ?? c.statusCode,
        status: c.status === 'error' || child?.status === 'error' ? 'error' : 'ok',
        errorMessage: child?.errorMessage || c.errorMessage,
      });
    }

    const root = entry.rootSpan;
    results.push({
      id: traceId,
      service: entry.rootService,
      method: root?.method || 'TRACE',
      path: root?.path || '/',
      startedAt: entry.minStart,
      state: 'completed',
      statusCode: root?.statusCode ?? (entry.hasError ? 500 : 200),
      durationMs: Math.max(0, Math.round((entry.maxEnd - entry.minStart) * 10) / 10),
      errorMessage: root?.errorMessage || entry.errorMessage,
      hasServerSpan: entry.hasServerSpan,
      ...(entry.outbound.length > 0 ? { outbound: entry.outbound } : {}),
    });
  }
  return results;
}
