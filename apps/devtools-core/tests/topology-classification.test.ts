import { describe, it, expect, vi, afterEach } from 'vitest';
import { pool } from '../src/db/connection.js';
import { QueryRepository } from '../src/db/repositories/query-repository.js';
import { OtlpReceiver } from '../src/services/otlp-receiver.js';
import {
  buildDbNameContext,
  coalesceBareDbTargets,
  formatSpanOperation,
  hasMeaningfulPeerAttr,
  inferKindFromTargetId,
  isLowLevelNetSpan,
  resolveSpanTarget
} from '../src/services/path-normalizer.js';
import { wsHandler } from '../src/ws/handler.js';

describe('Topology Naming, Filtering & Node-Classification Fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves DB/cache targets consistently across db.name, db.namespace, db.connection_string, and net.peer.name', () => {
    expect(
      resolveSpanTarget({ 'db.system': 'postgresql', 'db.name': 'ecommerce', 'net.peer.name': 'postgres' })
    ).toEqual({ target: 'postgresql:ecommerce', kind: 'database' });

    expect(
      resolveSpanTarget({ 'db.system.name': 'postgres', 'db.namespace': 'ecommerce', 'server.address': 'postgres' })
    ).toEqual({ target: 'postgresql:ecommerce', kind: 'database' });

    expect(
      resolveSpanTarget({
        'db.system': 'postgresql',
        'db.connection_string': 'postgresql://app:secret@postgres:5432/analytics?sslmode=disable'
      })
    ).toEqual({ target: 'postgresql:analytics', kind: 'database' });

    expect(
      resolveSpanTarget({ 'db.system': 'postgresql', 'db.connection_string': 'postgresql://localhost:5432/' })
    ).toEqual({ target: 'postgresql', kind: 'database' });

    expect(
      resolveSpanTarget({ 'db.system': 'redis', 'net.peer.name': 'redis', 'net.peer.port': 6379 })
    ).toEqual({ target: 'redis', kind: 'cache' });
  });

  it('infers DB name for pg-pool.connect from sibling pg.query spans and coalesces bare DB nodes', () => {
    const spans = [
      {
        trace_id: 't1',
        service_name: 'order-service',
        attributes: { 'db.system': 'postgresql', 'db.connection_string': 'postgresql://localhost:5432/' }
      },
      {
        trace_id: 't1',
        service_name: 'order-service',
        attributes: { 'db.system': 'postgresql', 'db.name': 'ecommerce', 'net.peer.name': 'postgres' }
      }
    ];
    const inferDb = buildDbNameContext(spans);
    expect(inferDb('t1', 'order-service', 'postgresql')).toBe('ecommerce');
    expect(resolveSpanTarget(spans[0].attributes, undefined, inferDb('t1', 'order-service', 'postgresql'))).toEqual({
      target: 'postgresql:ecommerce',
      kind: 'database'
    });

    const coalesced = coalesceBareDbTargets(
      [
        { id: 'order-service', kind: 'service' },
        { id: 'postgresql', kind: 'database' },
        { id: 'postgres', kind: 'external' },
        { id: 'postgresql:ecommerce', kind: 'database' }
      ],
      [
        { source: 'order-service', target: 'postgresql', requestCount: 2, errorCount: 0, avgDurationMs: 4, p95DurationMs: 6 },
        { source: 'order-service', target: 'postgresql:ecommerce', requestCount: 8, errorCount: 1, avgDurationMs: 14, p95DurationMs: 25 }
      ]
    );
    expect(coalesced.nodes.map((n) => n.id)).toEqual(['order-service', 'postgresql:ecommerce']);
    expect(coalesced.edges).toEqual([
      { source: 'order-service', target: 'postgresql:ecommerce', requestCount: 10, errorCount: 1, avgDurationMs: 12, p95DurationMs: 25 }
    ]);
  });

  it('excludes low-level DNS/net spans and unattributed client spans from OtlpReceiver dependencies and services', async () => {
    expect(isLowLevelNetSpan('dns.lookup')).toBe(true);
    expect(isLowLevelNetSpan('dns.resolve4')).toBe(true);
    expect(isLowLevelNetSpan('tcp.connect')).toBe(true);
    expect(isLowLevelNetSpan('tls.connect')).toBe(true);
    expect(isLowLevelNetSpan('net.connect')).toBe(true);
    expect(isLowLevelNetSpan('GET /orders')).toBe(false);

    expect(hasMeaningfulPeerAttr({ 'peer.ipv4': '172.18.0.4' })).toBe(false);
    expect(hasMeaningfulPeerAttr({ 'net.peer.ip': '10.0.0.1' })).toBe(false);
    expect(hasMeaningfulPeerAttr({ 'db.system': 'postgresql' })).toBe(true);

    const recordedQueries: Array<{ sql: string; params: any[] }> = [];
    vi.spyOn(pool, 'connect').mockResolvedValue({
      query: vi.fn(async (sql: string, params?: any[]) => {
        recordedQueries.push({ sql: String(sql), params: params || [] });
        return { rows: [{ id: 'tr1', method: 'GET', path: '/', status_code: 200, duration_ms: '5', start_time: '1000', services: ['review-service'], root_service: 'review-service', status: 'ok' }] };
      }),
      release: vi.fn()
    } as any);
    vi.spyOn(wsHandler, 'broadcastNewRequest').mockImplementation(() => {});
    vi.spyOn(wsHandler, 'broadcastTraceUpdate').mockImplementation(() => {});

    await new OtlpReceiver().processOtlpTraces({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'review-service' } }] },
          scopeSpans: [
            {
              spans: [
                // Startup client spans with no parentSpanId (must NOT mark review-service as gateway!)
                {
                  traceId: '0123456789abcdef0123456789abcdef',
                  spanId: '1111111111111111',
                  name: 'dns.lookup',
                  kind: 3,
                  startTimeUnixNano: '1000000000',
                  endTimeUnixNano: '1001000000',
                  attributes: [{ key: 'peer.ipv4', value: { stringValue: '172.18.0.5' } }]
                },
                {
                  traceId: '0123456789abcdef0123456789abcdef',
                  spanId: '2222222222222222',
                  name: 'pg-pool.connect',
                  kind: 3,
                  startTimeUnixNano: '1001000000',
                  endTimeUnixNano: '1002000000',
                  attributes: [
                    { key: 'db.system', value: { stringValue: 'postgresql' } },
                    { key: 'db.connection_string', value: { stringValue: 'postgresql://localhost:5432/' } }
                  ]
                },
                {
                  traceId: '0123456789abcdef0123456789abcdef',
                  spanId: '3333333333333333',
                  name: 'pg.query:SELECT',
                  kind: 3,
                  startTimeUnixNano: '1002000000',
                  endTimeUnixNano: '1008000000',
                  attributes: [
                    { key: 'db.system', value: { stringValue: 'postgresql' } },
                    { key: 'db.name', value: { stringValue: 'ecommerce' } },
                    { key: 'net.peer.name', value: { stringValue: 'postgres' } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    });

    const svcInsert = recordedQueries.find((q) => q.sql.includes('INSERT INTO services'));
    expect(svcInsert).toBeDefined();
    // Only review-service (as 'service', NOT 'gateway') and postgresql:ecommerce (as 'database').
    // Never 'postgres', never 'postgresql', never 'external-service'!
    expect(svcInsert!.params).toEqual(['postgresql:ecommerce', 'database', 'review-service', 'service']);

    const depInsert = recordedQueries.find((q) => q.sql.includes('INSERT INTO service_dependencies'));
    expect(depInsert).toBeDefined();
    expect(depInsert!.params).toEqual(['review-service', 'postgresql:ecommerce', 'postgresql']);
  });

  it('getTopology(service) keeps un-trafficked/non-root services as service, drops orphan external/db nodes, and coalesces DB targets', async () => {
    vi.spyOn(pool, 'query').mockImplementation((q: any) => {
      const sql = String(q);
      if (sql.includes('FROM services sv')) {
        return Promise.resolve({
          rows: [
            { id: 'api-gateway', label: 'api-gateway', kind: 'gateway', span_count: 15, root_server_count: 15, error_count: 0, avg_duration_ms: 25, p95_duration_ms: 40 },
            { id: 'order-service', label: 'order-service', kind: 'service', span_count: 10, root_server_count: 1, error_count: 0, avg_duration_ms: 15, p95_duration_ms: 30 },
            { id: 'catalog-service', label: 'catalog-service', kind: 'service', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 },
            { id: 'review-service', label: 'review-service', kind: 'gateway', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 },
            { id: 'worker-service', label: 'worker-service', kind: 'service', span_count: 4, root_server_count: 0, error_count: 0, avg_duration_ms: 12, p95_duration_ms: 20 },
            { id: 'external-service', label: 'external-service', kind: 'external', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 },
            { id: 'postgres', label: 'postgres', kind: 'external', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 },
            { id: 'postgresql', label: 'postgresql', kind: 'database', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 },
            { id: 'postgresql:ecommerce', label: 'postgresql:ecommerce', kind: 'database', span_count: 0, root_server_count: 0, error_count: 0, avg_duration_ms: 0, p95_duration_ms: 0 }
          ]
        } as any);
      }
      if (sql.includes('FROM spans s')) {
        expect(sql).toContain("operation_name !~*");
        expect(sql).toContain("s.attributes->>'db.system'");
        return Promise.resolve({
          rows: [
            { source: 'api-gateway', target: 'order-service', request_count: 10, error_count: 0, avg_duration_ms: 18, p95_duration_ms: 30 },
            { source: 'order-service', target: 'postgresql', request_count: 2, error_count: 0, avg_duration_ms: 3, p95_duration_ms: 5 },
            { source: 'order-service', target: 'postgresql:ecommerce', request_count: 10, error_count: 0, avg_duration_ms: 8, p95_duration_ms: 15 },
            { source: 'review-service', target: 'postgresql:ecommerce', request_count: 1, error_count: 0, avg_duration_ms: 5, p95_duration_ms: 5 }
          ]
        } as any);
      }
      return Promise.resolve({ rows: [] } as any);
    });

    const topo = await new QueryRepository().getTopology(24, 'service');
    const byId = new Map(topo.nodes.map((n: any) => [n.id, n]));

    expect(byId.get('api-gateway')!.kind).toBe('gateway');
    expect(byId.get('order-service')!.kind).toBe('service');
    expect(byId.get('catalog-service')!.kind).toBe('service');
    expect(byId.get('review-service')!.kind).toBe('service');
    expect(byId.get('worker-service')!.kind).toBe('service');
    expect(byId.get('postgresql:ecommerce')!.kind).toBe('database');

    expect(byId.has('external-service')).toBe(false);
    expect(byId.has('postgres')).toBe(false);
    expect(byId.has('postgresql')).toBe(false);

    expect(topo.edges).toEqual([
      { source: 'api-gateway', target: 'order-service', requestCount: 10, errorCount: 0, avgDurationMs: 18, p95DurationMs: 30 },
      { source: 'order-service', target: 'postgresql:ecommerce', requestCount: 12, errorCount: 0, avgDurationMs: 7, p95DurationMs: 15 },
      { source: 'review-service', target: 'postgresql:ecommerce', requestCount: 1, errorCount: 0, avgDurationMs: 5, p95DurationMs: 5 }
    ]);
  });

  it('excludes dns.lookup/tcp.connect and merges pg-pool.connect + pg.query in endpoint topology, trace path, and node detail', async () => {
    const spans = [
      {
        id: 'gw-srv',
        trace_id: 'tr-db',
        parent_span_id: null,
        service_name: 'api-gateway',
        operation_name: 'GET /orders',
        span_type: 'server',
        status: 'ok',
        start_time: 1000,
        end_time: 1040,
        duration_ms: '40',
        attributes: { 'http.request.method': 'GET', 'url.path': '/orders' }
      },
      {
        id: 'gw-dns',
        trace_id: 'tr-db',
        parent_span_id: 'gw-srv',
        service_name: 'api-gateway',
        operation_name: 'dns.lookup',
        span_type: 'client',
        status: 'ok',
        start_time: 1001,
        end_time: 1002,
        duration_ms: '1',
        attributes: { 'peer.ipv4': '172.18.0.2' }
      },
      {
        id: 'gw-tcp',
        trace_id: 'tr-db',
        parent_span_id: 'gw-srv',
        service_name: 'api-gateway',
        operation_name: 'tcp.connect',
        span_type: 'client',
        status: 'ok',
        start_time: 1002,
        end_time: 1003,
        duration_ms: '1',
        attributes: { 'net.peer.ip': '172.18.0.2', 'net.peer.port': 3002 }
      },
      {
        id: 'gw-cli',
        trace_id: 'tr-db',
        parent_span_id: 'gw-srv',
        service_name: 'api-gateway',
        operation_name: 'GET',
        span_type: 'client',
        status: 'ok',
        start_time: 1003,
        end_time: 1038,
        duration_ms: '35',
        attributes: { 'http.request.method': 'GET', 'url.full': 'http://order-service:3002/orders', 'server.address': 'order-service' }
      },
      {
        id: 'ord-srv',
        trace_id: 'tr-db',
        parent_span_id: 'gw-cli',
        service_name: 'order-service',
        operation_name: 'GET /orders',
        span_type: 'server',
        status: 'ok',
        start_time: 1005,
        end_time: 1036,
        duration_ms: '31',
        attributes: { 'http.request.method': 'GET', 'url.path': '/orders' }
      },
      {
        id: 'ord-pool',
        trace_id: 'tr-db',
        parent_span_id: 'ord-srv',
        service_name: 'order-service',
        operation_name: 'pg-pool.connect',
        span_type: 'client',
        status: 'ok',
        start_time: 1006,
        end_time: 1008,
        duration_ms: '2',
        attributes: { 'db.system': 'postgresql', 'db.connection_string': 'postgresql://localhost:5432/' }
      },
      {
        id: 'ord-pg',
        trace_id: 'tr-db',
        parent_span_id: 'ord-srv',
        service_name: 'order-service',
        operation_name: 'pg.query:SELECT orders',
        span_type: 'client',
        status: 'ok',
        start_time: 1009,
        end_time: 1034,
        duration_ms: '25',
        attributes: { 'db.system': 'postgresql', 'db.name': 'ecommerce', 'net.peer.name': 'postgres', 'db.operation': 'SELECT', 'db.sql.table': 'orders' }
      }
    ];

    vi.spyOn(pool, 'query').mockImplementation((q: any) => {
      const sql = String(q);
      if (sql.includes('FROM spans')) return Promise.resolve({ rows: spans } as any);
      return Promise.resolve({ rows: [] } as any);
    });

    const repo = new QueryRepository();

    const epTopo = await repo.getTopology(24, 'endpoint');
    const epIds = epTopo.nodes.map((n: any) => n.id);
    expect(epIds).toContain('api-gateway::GET /orders');
    expect(epIds).toContain('order-service::GET /orders');
    expect(epIds).toContain('postgresql:ecommerce');
    expect(epIds).not.toContain('external-service');
    expect(epIds).not.toContain('postgres');
    expect(epIds).not.toContain('postgresql');
    const epById = new Map(epTopo.nodes.map((n: any) => [n.id, n]));
    expect(epById.get('api-gateway::GET /orders')!.kind).toBe('gateway');
    expect(epById.get('order-service::GET /orders')!.kind).toBe('service');

    const tracePath = await repo.getTracePath('tr-db');
    const stepIds = tracePath!.path.map((s: any) => s.serviceName);
    expect(stepIds).toEqual(['api-gateway', 'order-service', 'postgresql:ecommerce']);
    expect(tracePath!.edges.every((e: any) => e.target !== 'external-service')).toBe(true);

    const gwDetail = await repo.getTraceNodeDetail('tr-db', 'api-gateway', 'service');
    expect(gwDetail!.outboundCalls.map((c: any) => c.target)).toEqual(['order-service']);

    const pgDetail = await repo.getTraceNodeDetail('tr-db', 'postgresql:ecommerce', 'service');
    expect(pgDetail!.spanCount).toBe(2);
  });

  it('classifies cloud database gRPC peers (Firestore) as database and formats crisp RPC operations', () => {
    expect(
      resolveSpanTarget({
        'rpc.system': 'grpc',
        'rpc.service': 'google.firestore.v1.Firestore',
        'rpc.method': 'RunQuery',
        'net.peer.name': 'firestore.googleapis.com'
      })
    ).toEqual({ target: 'firestore.googleapis.com', kind: 'database' });

    expect(inferKindFromTargetId('firestore.googleapis.com')).toBe('database');

    expect(
      formatSpanOperation({
        operation_name: 'grpc.google.firestore.v1.Firestore/RunQuery',
        attributes: {
          'rpc.system': 'grpc',
          'rpc.service': 'google.firestore.v1.Firestore',
          'rpc.method': 'RunQuery'
        }
      })
    ).toBe('GRPC Firestore/RunQuery');

    expect(
      formatSpanOperation({
        operation_name: 'grpc.google.firestore.v1.Firestore/BatchGetDocuments',
        attributes: { 'rpc.system': 'grpc' }
      })
    ).toBe('GRPC Firestore/BatchGetDocuments');
  });
});
