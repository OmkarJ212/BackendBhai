import { describe, it, expect, vi, afterEach } from 'vitest';
import { QueryRepository } from '../src/db/repositories/query-repository.js';
import { TraceRepository } from '../src/db/repositories/trace-repository.js';
import { pool, setDbAvailable, DatabaseUnavailableError } from '../src/db/connection.js';
import { redactBody, redactHeaders, redactUrl } from '../src/services/redactor.js';
import { validateOutboundUrl, probeEndpoints } from '../src/services/discovery.js';
import { OtlpReceiver } from '../src/services/otlp-receiver.js';
import { buildServer } from '../src/index.js';

describe('Core & DB Hardening Fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setDbAvailable(true);
    delete process.env.ALLOW_MUTATING_PROBES;
  });

  it('[H-11] throws DatabaseUnavailableError when DB is unavailable across query methods', async () => {
    setDbAvailable(false);
    const repo = new QueryRepository();
    await expect(repo.getTopology()).rejects.toThrow(DatabaseUnavailableError);
    await expect(repo.getTracePath('t1')).rejects.toThrow(DatabaseUnavailableError);
    await expect(repo.getTraceNodeDetail('t1', 'svc')).rejects.toThrow(DatabaseUnavailableError);
    await expect(repo.getTraceSummary('t1')).rejects.toThrow(DatabaseUnavailableError);
  });

  it('[H-12] getTraceNodeDetail computes min/max window, filters logs by service, and filters endpoint spans', async () => {
    vi.spyOn(pool, 'query').mockImplementation((q: any) => {
      if (String(q).includes('FROM spans')) {
        return Promise.resolve({
          rows: [
            { id: 's1', service_name: 'api', operation_name: 'GET /items', span_type: 'server', status: 'ok', start_time: 1000, end_time: 1020, duration_ms: '20', attributes: {} },
            { id: 's2', service_name: 'api', operation_name: 'tcp.connect', span_type: 'client', status: 'ok', start_time: 1002, end_time: 1005, duration_ms: '3', attributes: {} }
          ]
        } as any);
      }
      return Promise.resolve({
        rows: [
          { service_name: 'api', level: 'info', message: 'api log', timestamp: 1005, attributes: {} },
          { service_name: 'other-svc', level: 'error', message: 'other log', timestamp: 1006, attributes: {} }
        ]
      } as any);
    });

    const repo = new QueryRepository();
    const svcDetail = await repo.getTraceNodeDetail('t1', 'api', 'service');
    expect(svcDetail!.totalDurationMs).toBe(20);
    expect(svcDetail!.logs).toHaveLength(1);
    expect(svcDetail!.logs[0].service).toBe('api');

    const epDetail = await repo.getTraceNodeDetail('t1', 'GET /items', 'endpoint');
    expect(epDetail!.spanCount).toBe(1);
    expect(epDetail!.operationName).toBe('GET /items');
  });

  it('[H-08] TraceRepository batches insertSpans into a single multi-row query', async () => {
    const mockClient = { query: vi.fn().mockResolvedValue({ rows: [] }) } as any;
    const repo = new TraceRepository(mockClient);
    await repo.insertSpans([
      { id: 's1', trace_id: 't1', parent_span_id: null, service_name: 'svc', operation_name: 'op1', span_type: 'server', start_time: 1, end_time: 2, status: 'ok', status_message: null, attributes: {}, depth: 0, order: 0 },
      { id: 's2', trace_id: 't1', parent_span_id: 's1', service_name: 'svc', operation_name: 'op2', span_type: 'client', start_time: 1, end_time: 2, status: 'ok', status_message: null, attributes: {}, depth: 1, order: 1 }
    ]);
    expect(mockClient.query).toHaveBeenCalledTimes(1);
    expect(mockClient.query.mock.calls[0][0]).toContain('VALUES ($1,');
    expect(mockClient.query.mock.calls[0][0]).toContain('($14,');
  });

  it('[M-14] getTraceWaterfall guards against parent-child cycles', async () => {
    vi.spyOn(pool, 'query').mockImplementation((q: any) => {
      if (String(q).includes('FROM traces')) {
        return Promise.resolve({ rows: [{ start_time: '1000', duration_ms: '10' }] } as any);
      }
      return Promise.resolve({
        rows: [
          { id: 'a', parent_span_id: 'b', service_name: 'svc', operation_name: 'opA', span_type: 'server', start_time: '1000', duration_ms: '5', status: 'ok', attributes: {} },
          { id: 'b', parent_span_id: 'a', service_name: 'svc', operation_name: 'opB', span_type: 'internal', start_time: '1001', duration_ms: '5', status: 'ok', attributes: {} }
        ]
      } as any);
    });

    const wf = await new QueryRepository().getTraceWaterfall('t1');
    expect(wf!.spans).toHaveLength(0); // Cycle with no root should not infinite-loop
  });

  it('[H-21b] redacts non-JSON bodies, sensitive headers, URLs, and blocks metadata URLs', () => {
    expect(redactBody('username=alice&password=secret123&token=abc')).toBe('username=alice&password=***&token=***');
    expect(redactHeaders({ 'Set-Cookie': 'sid=123', 'Proxy-Authorization': 'Basic xyz', Accept: '*/*' })).toEqual({
      'Set-Cookie': '**REDACTED**',
      'Proxy-Authorization': '**REDACTED**',
      Accept: '*/*'
    });
    expect(redactUrl('/callback?token=secret123&page=1')).toBe('/callback?token=***&page=1');
    expect(() => validateOutboundUrl('http://169.254.169.254/latest/meta-data/')).toThrow(/metadata/i);
    expect(() => validateOutboundUrl('file:///etc/passwd')).toThrow(/http:/i);
  });

  it('[H-21b] rejects mutating probes when ALLOW_MUTATING_PROBES is not true', async () => {
    await expect(
      probeEndpoints({ baseUrl: 'http://localhost:3000', methods: ['POST'], allowMutating: true })
    ).rejects.toMatchObject({ code: 'MUTATING_NOT_ALLOWED' });
  });

  it('[M-15 & M-17] handles leading whitespace in OTLP JSON, returns 400 on malformed payloads, and truncates long fields', async () => {
    const server = await buildServer();
    const res = await server.inject({
      method: 'POST',
      url: '/v1/traces',
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.from('   { invalid json')
    });
    expect(res.statusCode).toBe(400);
    await server.close();

    const queries: any[] = [];
    vi.spyOn(pool, 'connect').mockResolvedValue({
      query: vi.fn(async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return { rows: [{ id: 't1', method: 'GET', path: '/', status_code: 200, duration_ms: '1', start_time: '1', services: ['svc'], root_service: 'svc', status: 'error' }] };
      }),
      release: vi.fn()
    } as any);
    vi.spyOn(pool, 'query').mockResolvedValue({ rows: [] } as any);

    const receiver = new OtlpReceiver();
    await receiver.processOtlpTraces({
      resourceSpans: [{
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'svc' } }] },
        scopeSpans: [{
          spans: [{
            traceId: '0af7651916cd43dd8448eb211c80319c',
            spanId: 'b7ad6b7169203331',
            name: 'x'.repeat(600),
            kind: 2,
            status: { code: 'STATUS_CODE_ERROR' },
            startTimeUnixNano: '1725345600000000000',
            endTimeUnixNano: '1725345600100000000',
            attributes: [
              { key: 'http.request.method', value: { stringValue: 'GET' } },
              { key: 'url.path', value: { stringValue: '/' + 'a'.repeat(1200) } }
            ]
          }]
        }]
      }]
    });

    const traceInsert = queries.find(q => String(q.sql).includes('INSERT INTO traces'));
    expect(traceInsert.params[1].length).toBe(255);
    expect(traceInsert.params[5]).toBe('error');
    expect(traceInsert.params[7].length).toBe(1024);
  });

  it('[M-18] returns 404 for logs on missing trace and filters logs by level & service', async () => {
    vi.spyOn(pool, 'query').mockImplementation((q: any, params?: any[]) => {
      if (String(q).includes('FROM traces WHERE id')) {
        return Promise.resolve({ rows: params?.[0] === 'missing' ? [] : [{ id: 't1' }] } as any);
      }
      return Promise.resolve({
        rows: [{ trace_id: 't1', level: 'error', service_name: 'api', message: 'boom', timestamp: '1000', attributes: '{}' }]
      } as any);
    });

    const server = await buildServer();
    const notFound = await server.inject({ method: 'GET', url: '/api/v1/traces/missing/logs' });
    expect(notFound.statusCode).toBe(404);

    const filtered = await server.inject({ method: 'GET', url: '/api/v1/traces/t1/logs?level=error&service=api' });
    expect(filtered.statusCode).toBe(200);
    expect(JSON.parse(filtered.payload).logs).toHaveLength(1);
    await server.close();
  });

  it('[smart-fix] safely formats invalid timestamps, retains fallback topology edges, and handles OTLP doubleValue/zero startTime', async () => {
    vi.spyOn(pool, 'query').mockImplementation((q: any) => {
      const sql = String(q);
      if (sql.includes('FROM traces WHERE id')) {
        return Promise.resolve({ rows: [{ id: 't1' }] } as any);
      }
      if (sql.includes('FROM log_events')) {
        return Promise.resolve({
          rows: [{ trace_id: 't1', level: 'info', service_name: 'api', message: 'bad ts', timestamp: 'not-a-number', attributes: '{}' }]
        } as any);
      }
      if (sql.includes('FROM services sv')) {
        return Promise.resolve({ rows: [{ id: 'api', label: 'api', kind: 'gateway', span_count: 1, error_count: 0, avg_duration_ms: 10, p95_duration_ms: 10 }] } as any);
      }
      if (sql.includes('FROM spans s')) {
        expect(sql).toContain("s.attributes->>'db.system'");
        expect(sql).not.toContain("COALESCE(s.attributes->>'server.address', s.attributes->>'net.peer.name') IS NOT NULL");
        return Promise.resolve({ rows: [{ source: 'api', target: 'postgresql:app', request_count: 1, error_count: 0, avg_duration_ms: 5, p95_duration_ms: 5 }] } as any);
      }
      return Promise.resolve({ rows: [] } as any);
    });

    const repo = new QueryRepository();
    const logs = await repo.getLogsByTraceId('t1');
    expect(logs!.logs[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const topo = await repo.getTopology();
    expect(topo.edges).toEqual([
      { source: 'api', target: 'postgresql:app', requestCount: 1, errorCount: 0, avgDurationMs: 5, p95DurationMs: 5 }
    ]);

    const queries: any[] = [];
    vi.spyOn(pool, 'connect').mockResolvedValue({
      query: vi.fn(async (sql: string, params?: any[]) => {
        queries.push({ sql, params });
        return { rows: [{ id: 't2', method: 'GET', path: '/ok', status_code: 200, duration_ms: '5', start_time: '2000', services: ['api'], root_service: 'api', status: 'ok' }] };
      }),
      release: vi.fn()
    } as any);

    await new OtlpReceiver().processOtlpTraces({
      resourceSpans: [{
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] },
        scopeSpans: [{
          spans: [
            {
              traceId: Buffer.from('0123456789abcdef0123456789abcdef', 'hex').toString('base64'),
              spanId: Buffer.from('0123456789abcdef', 'hex').toString('base64'),
              name: 'GET /ok',
              kind: 2,
              startTimeUnixNano: '2000000000',
              endTimeUnixNano: '2005000000',
              attributes: [{ key: 'custom.score', value: { doubleValue: 99.5 } }]
            },
            {
              traceId: Buffer.from('0123456789abcdef0123456789abcdef', 'hex').toString('base64'),
              spanId: Buffer.from('fedcba9876543210', 'hex').toString('base64'),
              parentSpanId: Buffer.from('0123456789abcdef', 'hex').toString('base64'),
              name: 'missing-start',
              kind: 1,
              startTimeUnixNano: '0',
              endTimeUnixNano: '2004000000',
              attributes: []
            }
          ]
        }]
      }]
    });

    const traceInsert = queries.find(q => String(q.sql).includes('INSERT INTO traces'));
    expect(traceInsert.params[3]).toBe(2000);
    const spanInsert = queries.find(q => String(q.sql).includes('INSERT INTO spans'));
    expect(spanInsert.params[10]['custom.score']).toBe(99.5);
  });
});
