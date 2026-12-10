import { describe, it, expect, vi, afterEach } from 'vitest';
import { pool } from '../src/db/connection.js';
import { QueryRepository } from '../src/db/repositories/query-repository.js';
import { normalizeApiPath, resolveSpanTarget } from '../src/services/path-normalizer.js';

describe('Generalized API Call Graph & Causal Root-Cause Attribution', () => {
  afterEach(() => vi.restoreAllMocks());

  it('normalizes dynamic IDs in API paths while preserving version prefixes', () => {
    expect(normalizeApiPath('/api/v1/users/12345/orders?token=secret')).toBe('/api/v1/users/:id/orders');
    expect(normalizeApiPath('/orders/550e8400-e29b-41d4-a716-446655440000/items')).toBe('/orders/:uuid/items');
    expect(normalizeApiPath('/products/507f1f77bcf86cd799439011')).toBe('/products/:id');
    expect(normalizeApiPath('https://api.stripe.com/v1/charges/123?expand=balance')).toBe('/v1/charges/:id');
  });

  it('resolves targets across child services, DB/cache/queue, loopback ports, and DNS names', () => {
    expect(resolveSpanTarget({ 'server.address': 'localhost', 'server.port': 3002 }, 'order-service')).toEqual({
      target: 'order-service',
      kind: 'service'
    });
    expect(resolveSpanTarget({ 'server.address': 'localhost', 'server.port': 3002 })).toEqual({
      target: 'localhost:3002',
      kind: 'external'
    });
    expect(resolveSpanTarget({ 'server.address': 'auth-service', 'server.port': 3001 })).toEqual({
      target: 'auth-service',
      kind: 'external'
    });
    expect(resolveSpanTarget({ 'db.system': 'postgresql', 'db.name': 'app' })).toEqual({
      target: 'postgresql:app',
      kind: 'database'
    });
    expect(resolveSpanTarget({ 'db.system': 'redis' })).toEqual({
      target: 'redis',
      kind: 'cache'
    });
    expect(resolveSpanTarget({ 'messaging.system': 'kafka', 'messaging.destination.name': 'orders' })).toEqual({
      target: 'kafka:orders',
      kind: 'queue'
    });
  });

  it('pinpoints uninstrumented downstream leaf failure as root_cause and callers as propagated', async () => {
    const spans = [
      {
        id: 'gw-s', trace_id: 't-leaf', parent_span_id: null, service_name: 'api-gateway',
        operation_name: 'POST /api/orders', span_type: 'server', status: 'error', status_message: 'HTTP 503',
        start_time: 1000, end_time: 1050, duration_ms: '50',
        attributes: { 'http.request.method': 'POST', 'url.path': '/api/orders', 'http.response.status_code': 503 }
      },
      {
        id: 'gw-c', trace_id: 't-leaf', parent_span_id: 'gw-s', service_name: 'api-gateway',
        operation_name: 'POST /payments', span_type: 'client', status: 'error', status_message: null,
        start_time: 1005, end_time: 1045, duration_ms: '40',
        attributes: { 'http.request.method': 'POST', 'url.path': '/payments', 'server.address': 'payment-service', 'http.response.status_code': 503 }
      },
      {
        id: 'pay-s', trace_id: 't-leaf', parent_span_id: 'gw-c', service_name: 'payment-service',
        operation_name: 'POST /payments', span_type: 'server', status: 'error', status_message: null,
        start_time: 1007, end_time: 1042, duration_ms: '35',
        attributes: { 'http.request.method': 'POST', 'url.path': '/payments', 'http.response.status_code': 503 }
      },
      {
        id: 'pay-c', trace_id: 't-leaf', parent_span_id: 'pay-s', service_name: 'payment-service',
        operation_name: 'POST', span_type: 'client', status: 'error', status_message: 'Upstream 503 Service Unavailable',
        start_time: 1010, end_time: 1040, duration_ms: '30',
        attributes: { 'http.request.method': 'POST', 'url.full': 'http://mock-payment-api:4000/charges', 'server.address': 'mock-payment-api', 'http.response.status_code': 503 }
      }
    ];

    vi.spyOn(pool, 'query').mockImplementation((q: any) =>
      Promise.resolve({ rows: String(q).includes('FROM spans') ? spans : [] } as any)
    );

    const repo = new QueryRepository();
    const tracePath = await repo.getTracePath('t-leaf');
    expect(tracePath).not.toBeNull();
    expect(tracePath!.rootCauseNodeIds).toEqual(['mock-payment-api']);

    const byName = new Map(tracePath!.path.map((s: any) => [s.serviceName, s]));
    expect(byName.get('mock-payment-api')!.failureRole).toBe('root_cause');
    expect(byName.get('mock-payment-api')!.isVirtualLeaf).toBe(true);
    expect(byName.get('payment-service')!.failureRole).toBe('propagated');
    expect(byName.get('api-gateway')!.failureRole).toBe('propagated');
    expect(tracePath!.failureChain!.map((c: any) => c.nodeId)).toEqual([
      'mock-payment-api',
      'payment-service',
      'api-gateway'
    ]);

    // Virtual leaf node detail works when clicked in the UI
    const leafDetail = await repo.getTraceNodeDetail('t-leaf', 'mock-payment-api', 'service');
    expect(leafDetail).not.toBeNull();
    expect(leafDetail!.errorSummary).toContain('503');
    expect(leafDetail!.spans).toHaveLength(1);

    // Caller detail exposes outboundCalls to jump to the failing leaf
    const callerDetail = await repo.getTraceNodeDetail('t-leaf', 'payment-service', 'service');
    expect(callerDetail!.outboundCalls).toHaveLength(1);
    expect(callerDetail!.outboundCalls![0].target).toBe('mock-payment-api');
    expect(callerDetail!.outboundCalls![0].status).toBe('error');
  });

  it('handles parallel fan-out failures and recovered fallback errors accurately', async () => {
    // 1. Parallel fan-out: slow healthy catalog + fast failing inventory
    const fanoutSpans = [
      {
        id: 'gw', trace_id: 't-fanout', parent_span_id: null, service_name: 'api-gateway',
        operation_name: 'GET /checkout', span_type: 'server', status: 'error', status_message: null,
        start_time: 1000, end_time: 1500, duration_ms: '500',
        attributes: { 'http.request.method': 'GET', 'url.path': '/checkout', 'http.response.status_code': 500 }
      },
      {
        id: 'c-cat', trace_id: 't-fanout', parent_span_id: 'gw', service_name: 'api-gateway',
        operation_name: 'GET /catalog', span_type: 'client', status: 'ok', status_message: null,
        start_time: 1005, end_time: 1495, duration_ms: '490',
        attributes: { 'server.address': 'catalog-service' }
      },
      {
        id: 's-cat', trace_id: 't-fanout', parent_span_id: 'c-cat', service_name: 'catalog-service',
        operation_name: 'GET /catalog', span_type: 'server', status: 'ok', status_message: null,
        start_time: 1010, end_time: 1490, duration_ms: '480', attributes: {}
      },
      {
        id: 'c-inv', trace_id: 't-fanout', parent_span_id: 'gw', service_name: 'api-gateway',
        operation_name: 'GET /inventory', span_type: 'client', status: 'error', status_message: null,
        start_time: 1005, end_time: 1025, duration_ms: '20',
        attributes: { 'server.address': 'inventory-service' }
      },
      {
        id: 's-inv', trace_id: 't-fanout', parent_span_id: 'c-inv', service_name: 'inventory-service',
        operation_name: 'GET /inventory', span_type: 'server', status: 'error', status_message: 'Out of stock crash',
        start_time: 1008, end_time: 1020, duration_ms: '12', attributes: {}
      }
    ];

    vi.spyOn(pool, 'query').mockResolvedValue({ rows: fanoutSpans } as any);
    const fanoutPath = await new QueryRepository().getTracePath('t-fanout');
    expect(fanoutPath!.rootCauseNodeIds).toEqual(['inventory-service']);

    // 2. Recovered error: Redis cache miss inside an overall 200 OK trace
    const recoveredSpans = [
      {
        id: 'ord', trace_id: 't-rec', parent_span_id: null, service_name: 'order-service',
        operation_name: 'GET /orders', span_type: 'server', status: 'ok', status_message: null,
        start_time: 2000, end_time: 2050, duration_ms: '50',
        attributes: { 'http.request.method': 'GET', 'url.path': '/orders', 'http.response.status_code': 200 }
      },
      {
        id: 'red', trace_id: 't-rec', parent_span_id: 'ord', service_name: 'order-service',
        operation_name: 'redis.get', span_type: 'client', status: 'error', status_message: 'Redis cache miss',
        start_time: 2005, end_time: 2010, duration_ms: '5',
        attributes: { 'db.system': 'redis' }
      }
    ];
    vi.spyOn(pool, 'query').mockResolvedValue({ rows: recoveredSpans } as any);
    const recPath = await new QueryRepository().getTracePath('t-rec');
    expect(recPath!.rootCauseNodeIds).toEqual([]);
    const redisStep = recPath!.path.find((s: any) => s.serviceName === 'redis')!;
    expect(redisStep.failureRole).toBe('recovered');
  });

  it('builds endpoint-granularity API Call Graph with normalized paths', async () => {
    const spans = [
      {
        id: 's1', trace_id: 't1', parent_span_id: null, service_name: 'my-app',
        operation_name: 'GET', span_type: 'server', status: 'ok', duration_ms: '25',
        attributes: { 'http.request.method': 'GET', 'url.path': '/users/42' }
      },
      {
        id: 'c1', trace_id: 't1', parent_span_id: 's1', service_name: 'my-app',
        operation_name: 'GET', span_type: 'client', status: 'error', duration_ms: '20',
        attributes: { 'http.request.method': 'GET', 'url.full': 'https://api.github.com/users/42', 'server.address': 'api.github.com' }
      }
    ];
    vi.spyOn(pool, 'query').mockResolvedValue({ rows: spans } as any);
    const topo = await new QueryRepository().getTopology(24, 'endpoint');
    expect(topo.granularity).toBe('endpoint');
    expect(topo.nodes.map((n: any) => n.id)).toContain('my-app::GET /users/:id');
    expect(topo.nodes.map((n: any) => n.id)).toContain('api.github.com');
    expect(topo.edges[0]).toMatchObject({
      source: 'my-app::GET /users/:id',
      target: 'api.github.com',
      errorCount: 1
    });
  });
});
