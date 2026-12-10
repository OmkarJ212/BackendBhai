import { pool, requireDb } from '../connection.js';
import {
  buildDbNameContext,
  coalesceBareDbTargets,
  extractDbIdentity,
  extractSpanErrorMessage,
  extractSpanStatusCode,
  formatSpanOperation,
  hasMeaningfulPeerAttr,
  inferKindFromTargetId,
  isLowLevelNetSpan,
  resolveSpanTarget,
  type ResolvedNodeKind
} from '../../services/path-normalizer.js';

export class QueryRepository {
  async getRequestsSummary(params: any = {}) {
    requireDb();
    try {
      let {
      page = 1,
      limit = 50,
      method,
      status,
      service,
      search,
      minDuration,
      maxDuration,
      sort = 'timestamp',
      order = 'desc'
    } = params;

    page = Math.max(1, parseInt(page as any, 10) || 1);
    limit = Math.min(100, Math.max(1, parseInt(limit as any, 10) || 50));
    
    const conditions = [];
    const values: any[] = [];
    let paramCount = 1;

    if (method) {
      conditions.push(`t.method = $${paramCount++}`);
      values.push(method.toUpperCase());
    }

    if (status === 'error' || status === 'ok') {
      const hasError = `(t.status = 'error' OR COALESCE(t.status_code, 0) >= 400 OR EXISTS (SELECT 1 FROM log_events l WHERE l.trace_id = t.id AND l."level" = 'error'))`;
      conditions.push(status === 'error' ? hasError : `NOT ${hasError}`);
    } else if (status) {
      const classMatch = status.match(/^([2345])xx$/i);
      if (classMatch) {
        const base = parseInt(classMatch[1], 10) * 100;
        conditions.push(`t.status_code >= $${paramCount++} AND t.status_code < $${paramCount++}`);
        values.push(base, base + 100);
      } else {
        const exactCode = parseInt(status, 10);
        if (!isNaN(exactCode)) {
           conditions.push(`t.status_code = $${paramCount++}`);
           values.push(exactCode);
        }
      }
    }

    if (service) {
      conditions.push(`$${paramCount++} = ANY(t.services)`);
      values.push(service);
    }

    if (search) {
      conditions.push(`t.path ILIKE $${paramCount++}`);
      values.push(`%${search}%`);
    }

    if (minDuration !== undefined && minDuration !== '') {
      const parsedMin = parseInt(String(minDuration), 10);
      if (!Number.isNaN(parsedMin)) {
        conditions.push(`t.duration_ms >= $${paramCount++}`);
        values.push(parsedMin);
      }
    }
    if (maxDuration !== undefined && maxDuration !== '') {
      const parsedMax = parseInt(String(maxDuration), 10);
      if (!Number.isNaN(parsedMax)) {
        conditions.push(`t.duration_ms <= $${paramCount++}`);
        values.push(parsedMax);
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const allowedSorts: Record<string, string> = {
      timestamp: 'start_time',
      duration: 'duration_ms',
      status: 'status_code'
    };
    const sortField = allowedSorts[sort] || 'start_time';
    const sortOrder = order.toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const offset = (page - 1) * limit;

    const countQuery = `SELECT COUNT(*) FROM traces t ${whereClause}`;
    const dataQuery = `
      SELECT t.id AS trace_id, t.method, t.path, t.status_code, t.status, t.duration_ms,
             t.root_service, t.services, t.start_time, t.created_at
      FROM traces t
      ${whereClause}
      ORDER BY t.${sortField} ${sortOrder}
      LIMIT $${paramCount++} OFFSET $${paramCount++}
    `;

    const countValues = values.slice();
    values.push(limit, offset);

    const [countRes, dataRes] = await Promise.all([
      pool.query(countQuery, countValues),
      pool.query(dataQuery, values)
    ]);

    const errorCountsByTrace = new Map<string, number>();
    const traceIds = dataRes.rows.map((r: any) => r.trace_id).filter(Boolean);
    if (traceIds.length > 0) {
      const errRes = await pool.query(
        `SELECT trace_id, COUNT(*)::int AS error_count
         FROM log_events
         WHERE trace_id = ANY($1) AND "level" = 'error'
         GROUP BY trace_id`,
        [traceIds]
      );
      for (const r of errRes.rows) {
        errorCountsByTrace.set(r.trace_id, Number(r.error_count) || 0);
      }
    }

    const total = parseInt(countRes.rows[0].count, 10);
    const totalPages = Math.ceil(total / limit);

    const data = dataRes.rows.map(row => {
      let ts = row.start_time;
      if (typeof ts === 'string' && /^\d+$/.test(ts)) {
         ts = new Date(parseInt(ts, 10)).toISOString();
      } else if (typeof ts === 'number') {
         ts = new Date(ts).toISOString();
      } else if (ts instanceof Date) {
         ts = ts.toISOString();
      } else {
         try {
           ts = new Date(ts).toISOString();
         } catch(e) {
           ts = new Date().toISOString();
         }
      }

      const errorCount = errorCountsByTrace.get(row.trace_id) ?? Number(row.error_count || 0);

      return {
        traceId: row.trace_id,
        method: row.method,
        path: row.path,
        statusCode: row.status_code,
        durationMs: Number(row.duration_ms),
        timestamp: ts,
        services: row.services || [],
        rootService: row.root_service,
        hasError: row.status_code >= 400 || row.status === 'error' || errorCount > 0
      };
    });

      return {
        data,
        pagination: {
          page,
          limit,
          total,
          totalPages
        }
      };
    } catch (err) {
      console.error(err);
      throw err;
    }
  }

  private parseJson(val: any) {
    if (typeof val === 'string') {
      try { return JSON.parse(val); } catch { return val; }
    }
    return val;
  }

  private toIsoString(val: any) {
    if (val === null || val === undefined || val === '') return new Date().toISOString();
    try {
      const num = typeof val === 'number' ? val : (typeof val === 'string' && /^\d+$/.test(val) ? Number(val) : NaN);
      const date = Number.isFinite(num) ? new Date(num) : (val instanceof Date ? val : new Date(val));
      return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  async getTraceById(traceId: string) {
    requireDb();
    try {
      const traceQuery = `SELECT * FROM traces WHERE id = $1`;
    const { rows: traceRows } = await pool.query(traceQuery, [traceId]);
    if (traceRows.length === 0) return null;
    const trace = traceRows[0];

    const spanQuery = `SELECT * FROM spans WHERE trace_id = $1 ORDER BY start_time ASC`;
    const { rows: spanRows } = await pool.query(spanQuery, [traceId]);

    const logsQuery = `SELECT * FROM log_events WHERE trace_id = $1 ORDER BY timestamp ASC`;
    const { rows: logRows } = await pool.query(logsQuery, [traceId]);

    const mappedSpans = spanRows.map(span => {
      const attrs = this.parseJson(span.attributes) || {};
      return {
        spanId: span.id,
        parentSpanId: span.parent_span_id,
        service: span.service_name,
        operation: span.operation_name,
        kind: span.span_type,
        startTimestamp: this.toIsoString(span.start_time),
        durationMs: parseInt(span.duration_ms || '0', 10),
        status: span.status === 'error' ? 'ERROR' : 'OK',
        statusCode: attrs['http.response.status_code'] ? parseInt(attrs['http.response.status_code'], 10) : undefined,
        attributes: attrs
      };
    });

    const dbQueries = mappedSpans
      .filter(s => s.attributes['db.system'])
      .map(s => ({
        spanId: s.spanId,
        service: s.service,
        operation: s.attributes['db.operation.name'] || 'DB',
        table: s.attributes['db.sql.table'] || '',
        statement: s.attributes['db.statement'] || '',
        durationMs: s.durationMs,
        status: s.status
      }));

    const externalCalls = mappedSpans
      .filter(s => s.kind === 'client' && s.attributes['http.request.method'])
      .map(s => ({
        spanId: s.spanId,
        service: s.service,
        method: s.attributes['http.request.method'],
        url: s.attributes['url.full'] || '',
        statusCode: s.statusCode,
        durationMs: s.durationMs,
        status: s.status
      }));

    const mappedLogs = logRows.map(l => ({
      timestamp: this.toIsoString(l.timestamp),
      level: l.level,
      service: l.service_name,
      message: l.message,
      traceId: l.trace_id,
      spanId: l.span_id || undefined,
      attributes: this.parseJson(l.attributes) || {}
    }));

      return {
        traceId: trace.id,
        method: trace.method,
        path: trace.path,
        statusCode: trace.status_code,
        durationMs: parseInt(trace.duration_ms || '0', 10),
        timestamp: this.toIsoString(trace.start_time),
        rootService: trace.root_service,
        requestBody: this.parseJson(trace.request_body),
        responseBody: this.parseJson(trace.response_body),
        requestHeaders: this.parseJson(trace.request_headers),
        responseHeaders: this.parseJson(trace.response_headers),
        spans: mappedSpans,
        logs: mappedLogs,
        dbQueries,
        externalCalls
      };
    } catch (err) {
      console.error(err);
      throw err;
    }
  }

  async getTraceWaterfall(traceId: string) {
    requireDb();
    try {
      const traceQuery = `SELECT start_time, duration_ms FROM traces WHERE id = $1`;
    const { rows: traceRows } = await pool.query(traceQuery, [traceId]);
    if (traceRows.length === 0) return null;

    const trace = traceRows[0];
    const traceStart = parseInt(trace.start_time, 10);
    const traceDuration = parseInt(trace.duration_ms || '0', 10);

    const spanQuery = `SELECT * FROM spans WHERE trace_id = $1 ORDER BY start_time ASC`;
    const { rows: spanRows } = await pool.query(spanQuery, [traceId]);

    const idToNode = new Map<string, any>();
    spanRows.forEach(s => {
      idToNode.set(s.id, { ...s, children: [] });
    });

    const rootNodes: any[] = [];
    spanRows.forEach(s => {
      if (s.parent_span_id && idToNode.has(s.parent_span_id)) {
        idToNode.get(s.parent_span_id).children.push(idToNode.get(s.id));
      } else {
        rootNodes.push(idToNode.get(s.id));
      }
    });

    const orderedSpans: any[] = [];
    let currentOrder = 0;
    const visited = new Set<string>();

    function traverse(node: any, depth: number) {
      if (!node || visited.has(node.id)) return;
      visited.add(node.id);
      node.computedDepth = depth;
      node.computedOrder = currentOrder++;
      orderedSpans.push(node);
      node.children.forEach((c: any) => traverse(c, depth + 1));
    }

    rootNodes.forEach(r => traverse(r, 0));

    const waterfallSpans = orderedSpans.map(s => {
      const startOffsetMs = parseInt(s.start_time, 10) - traceStart;
      const dur = parseInt(s.duration_ms || '0', 10);
      const attrs = this.parseJson(s.attributes) || {};
      
      return {
        spanId: s.id,
        parentSpanId: s.parent_span_id,
        service: s.service_name,
        operation: s.operation_name,
        kind: s.span_type,
        startOffsetMs: Math.max(0, startOffsetMs),
        durationMs: dur,
        percentageOfTotal: traceDuration > 0 ? Number(((dur / traceDuration) * 100).toFixed(2)) : 0,
        depth: s.computedDepth,
        order: s.computedOrder,
        status: s.status === 'error' ? 'ERROR' : 'OK',
        statusCode: attrs['http.response.status_code'] ? parseInt(attrs['http.response.status_code'], 10) : undefined,
        attributes: attrs
      };
    });

      return {
        traceId,
        totalDurationMs: traceDuration,
        startTimestamp: this.toIsoString(traceStart),
        spans: waterfallSpans
      };
    } catch (err) {
      console.error(err);
      throw err;
    }
  }

  async getLogsByTraceId(traceId: string, filters: { level?: string; service?: string } = {}) {
    requireDb();
    try {
      const traceCheck = await pool.query('SELECT id FROM traces WHERE id = $1', [traceId]);
      if (traceCheck.rows.length === 0) return null;

      const conditions = ['trace_id = $1'];
      const values: any[] = [traceId];
      let paramCount = 2;

      if (filters.level) {
        conditions.push(`"level" = $${paramCount++}`);
        values.push(filters.level);
      }
      if (filters.service) {
        conditions.push(`service_name = $${paramCount++}`);
        values.push(filters.service);
      }

      const query = `
      SELECT * FROM log_events 
      WHERE ${conditions.join(' AND ')} 
      ORDER BY timestamp ASC
    `;
      const { rows } = await pool.query(query, values);
      return {
        traceId,
        logs: rows.map(l => ({
          timestamp: this.toIsoString(l.timestamp),
          level: l.level,
          service: l.service_name,
          message: l.message,
          traceId: l.trace_id,
          spanId: l.span_id || undefined,
          attributes: this.parseJson(l.attributes) || {}
        }))
      };
    } catch (err) {
      console.error(err);
      throw err;
    }
  }

  // Topology is derived entirely from observed telemetry. Nodes come from the services
  // registry (which includes call targets that never emit spans of their own, e.g. a
  // database), and edges are aggregated from client spans, so latency is measured rather
  // than taken from counters that nothing maintains.
  async getTopology(windowHours: number | 'all' = 24, granularity: 'service' | 'endpoint' = 'service') {
    requireDb();
    const useWindow = windowHours !== 'all';
    const hours =
      typeof windowHours === 'number' && Number.isFinite(windowHours) && windowHours > 0
        ? windowHours
        : 24;
    const queryParams = useWindow ? [Date.now() - hours * 3600 * 1000] : [];
    const spanWindowClause = useWindow ? 'AND start_time >= $1' : '';
    const edgeWindowClause = useWindow ? 'AND s.start_time >= $1' : '';

    if (granularity === 'endpoint') {
      return this.getEndpointTopology(queryParams, spanWindowClause);
    }

    const nodesQuery = `
      SELECT sv.name AS id,
             sv.name AS label,
             sv.kind,
             COALESCE(agg.span_count, 0)::int        AS span_count,
             COALESCE(agg.root_server_count, 0)::int AS root_server_count,
             COALESCE(agg.error_count, 0)::int       AS error_count,
             COALESCE(agg.avg_duration_ms, 0)::int   AS avg_duration_ms,
             COALESCE(agg.p95_duration_ms, 0)::int   AS p95_duration_ms
      FROM services sv
      LEFT JOIN (
        SELECT service_name,
               COUNT(*) AS span_count,
               COUNT(*) FILTER (WHERE parent_span_id IS NULL) AS root_server_count,
               COUNT(*) FILTER (WHERE status = 'error') AS error_count,
               ROUND(AVG(duration_ms)) AS avg_duration_ms,
               ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms)) AS p95_duration_ms
        FROM spans
        -- Server spans only. A service also emits hundreds of 0ms Express middleware
        -- spans and client spans that double-count downstream time; averaging those in
        -- produced figures like '192ms avg, p95 39ms', which are arithmetically correct
        -- and describe nothing anyone wants to know. A server span is one request this
        -- service handled, which is the number the graph is asking about.
        WHERE span_type = 'server' ${spanWindowClause}
        GROUP BY service_name
      ) agg ON agg.service_name = sv.name
      ORDER BY sv.name
    `;

    const rawDbSysExpr = `COALESCE(NULLIF(TRIM(s.attributes->>'db.system'), ''), NULLIF(TRIM(s.attributes->>'db.system.name'), ''))`;
    const canonicalDbSysExpr = `CASE WHEN LOWER(${rawDbSysExpr}) = 'postgres' THEN 'postgresql' ELSE ${rawDbSysExpr} END`;
    const dbNameExpr = `COALESCE(
      NULLIF(TRIM(s.attributes->>'db.name'), ''),
      NULLIF(TRIM(s.attributes->>'db.namespace'), ''),
      NULLIF(SUBSTRING(s.attributes->>'db.connection_string' FROM '^[a-zA-Z0-9+.-]+://[^/]*/([^/?#]+)'), '')
    )`;
    const msgSysExpr = `NULLIF(TRIM(s.attributes->>'messaging.system'), '')`;
    const msgDestExpr = `COALESCE(NULLIF(TRIM(s.attributes->>'messaging.destination.name'), ''), NULLIF(TRIM(s.attributes->>'messaging.destination'), ''))`;
    const urlValExpr = `COALESCE(NULLIF(TRIM(s.attributes->>'url.full'), ''), NULLIF(TRIM(s.attributes->>'http.url'), ''))`;
    const urlHostExpr = `NULLIF(SUBSTRING(${urlValExpr} FROM '^[a-zA-Z0-9+.-]+://(?:[^/@]+@)?(\\[[^\\]]+\\]|[^/:?#]+)'), '')`;
    const urlPortExpr = `NULLIF(SUBSTRING(${urlValExpr} FROM '^[a-zA-Z0-9+.-]+://(?:[^/@]+@)?(?:\\[[^\\]]+\\]|[^/:?#]+):([0-9]+)'), '')`;
    const rawHostRawExpr = `COALESCE(NULLIF(TRIM(s.attributes->>'server.address'), ''), NULLIF(TRIM(s.attributes->>'net.peer.name'), ''), ${urlHostExpr})`;
    const cleanHostExpr = `COALESCE(
      NULLIF(SUBSTRING(${rawHostRawExpr} FROM '^(\\[[^\\]]+\\])(?::[0-9]+)?$'), ''),
      CASE
        WHEN ${rawHostRawExpr} IS NOT NULL AND POSITION(':' IN ${rawHostRawExpr}) > 0 AND POSITION('::' IN ${rawHostRawExpr}) = 0
          THEN SPLIT_PART(${rawHostRawExpr}, ':', 1)
        ELSE ${rawHostRawExpr}
      END
    )`;
    const cleanPortExpr = `COALESCE(
      NULLIF(TRIM(s.attributes->>'server.port'), ''),
      NULLIF(TRIM(s.attributes->>'net.peer.port'), ''),
      CASE
        WHEN ${rawHostRawExpr} LIKE '[%]:%' THEN SUBSTRING(${rawHostRawExpr} FROM '^\\[[^\\]]+\\]:([0-9]+)$')
        WHEN ${rawHostRawExpr} IS NOT NULL AND POSITION(':' IN ${rawHostRawExpr}) > 0 AND POSITION('::' IN ${rawHostRawExpr}) = 0
          THEN SPLIT_PART(${rawHostRawExpr}, ':', 2)
        ELSE NULL
      END,
      ${urlPortExpr}
    )`;
    const childServiceExpr = `(SELECT c.service_name FROM spans c WHERE c.parent_span_id = s.id AND c.span_type = 'server' AND c.service_name <> s.service_name LIMIT 1)`;
    const rpcPeerExpr = `COALESCE(NULLIF(TRIM(s.attributes->>'rpc.service'), ''), NULLIF(TRIM(s.attributes->>'peer.service'), ''))`;

    const edgesQuery = `
      WITH client_base AS (
        SELECT s.service_name AS source,
               s.status,
               s.duration_ms,
               ${childServiceExpr} AS child_service,
               ${canonicalDbSysExpr} AS db_system,
               ${dbNameExpr} AS db_name,
               CASE
                 WHEN ${msgSysExpr} IS NOT NULL THEN
                   CASE WHEN ${msgDestExpr} IS NOT NULL THEN ${msgSysExpr} || ':' || ${msgDestExpr} ELSE ${msgSysExpr} END
               END AS msg_target,
               CASE
                 WHEN ${cleanHostExpr} IS NOT NULL THEN
                   CASE
                     WHEN LOWER(${cleanHostExpr}) IN ('localhost', '127.0.0.1', '::1', '[::1]') AND ${cleanPortExpr} IS NOT NULL
                       THEN ${cleanHostExpr} || ':' || ${cleanPortExpr}
                     ELSE ${cleanHostExpr}
                   END
               END AS host_target,
               ${rpcPeerExpr} AS rpc_target
        FROM spans s
        WHERE s.span_type = 'client'
          AND s.operation_name !~* '^(tcp\\.connect|dns\\.|tls\\.connect|net\\.connect|ipc\\.connect)'
          AND (
            NULLIF(TRIM(s.attributes->>'db.system'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'db.system.name'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'messaging.system'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'rpc.system'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'rpc.service'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'server.address'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'net.peer.name'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'url.full'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'http.url'), '') IS NOT NULL
            OR NULLIF(TRIM(s.attributes->>'peer.service'), '') IS NOT NULL
            OR EXISTS (
              SELECT 1 FROM spans c
              WHERE c.parent_span_id = s.id AND c.span_type = 'server' AND c.service_name <> s.service_name
            )
          )
          ${edgeWindowClause}
      ),
      svc_db_map AS (
        SELECT source, LOWER(db_system) AS sys_key, MAX(db_name) AS single_db_name
        FROM client_base
        WHERE db_system IS NOT NULL AND db_name IS NOT NULL
        GROUP BY source, LOWER(db_system)
        HAVING COUNT(DISTINCT db_name) = 1
      ),
      global_db_map AS (
        SELECT LOWER(db_system) AS sys_key, MAX(db_name) AS single_db_name
        FROM client_base
        WHERE db_system IS NOT NULL AND db_name IS NOT NULL
        GROUP BY LOWER(db_system)
        HAVING COUNT(DISTINCT db_name) = 1
      ),
      resolved_edges AS (
        SELECT cb.source,
               cb.status,
               cb.duration_ms,
               COALESCE(
                 cb.child_service,
                 CASE
                   WHEN cb.db_system IS NOT NULL THEN
                     CASE
                       WHEN COALESCE(cb.db_name, sdm.single_db_name, gdm.single_db_name) IS NOT NULL
                         THEN cb.db_system || ':' || COALESCE(cb.db_name, sdm.single_db_name, gdm.single_db_name)
                       ELSE cb.db_system
                     END
                 END,
                 cb.msg_target,
                 cb.host_target,
                 cb.rpc_target
               ) AS target
        FROM client_base cb
        LEFT JOIN svc_db_map sdm ON sdm.source = cb.source AND sdm.sys_key = LOWER(cb.db_system)
        LEFT JOIN global_db_map gdm ON gdm.sys_key = LOWER(cb.db_system)
      )
      SELECT source,
             target,
             COUNT(*)::int AS request_count,
             COUNT(*) FILTER (WHERE status = 'error')::int AS error_count,
             ROUND(AVG(duration_ms))::int AS avg_duration_ms,
             ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration_ms))::int AS p95_duration_ms
      FROM resolved_edges
      WHERE target IS NOT NULL AND source <> target
      GROUP BY 1, 2
    `;

    const [nodesRes, edgesRes] = await Promise.all([
      pool.query(nodesQuery, queryParams),
      pool.query(edgesQuery, queryParams)
    ]);

    const rawNodes = nodesRes.rows.map((n: any) => ({
      id: n.id as string,
      label: n.label as string,
      kind: n.kind as string | null,
      spanCount: Number(n.span_count ?? 0),
      rootServerCount: n.root_server_count !== undefined ? Number(n.root_server_count) : undefined,
      errorCount: Number(n.error_count ?? 0),
      avgDurationMs: Number(n.avg_duration_ms ?? 0),
      p95DurationMs: Number(n.p95_duration_ms ?? 0)
    }));

    const rawEdges = edgesRes.rows.map((e: any) => ({
      source: e.source as string,
      target: e.target as string,
      requestCount: Number(e.request_count ?? 0),
      errorCount: Number(e.error_count ?? 0),
      avgDurationMs: Number(e.avg_duration_ms ?? 0),
      p95DurationMs: Number(e.p95_duration_ms ?? 0)
    }));

    const coalesced = coalesceBareDbTargets(rawNodes, rawEdges);
    const nodeById = new Map(coalesced.nodes.map((n) => [n.id, n]));
    for (const e of coalesced.edges) {
      if (!nodeById.has(e.target)) {
        const inferred = {
          id: e.target,
          label: e.target,
          kind: inferKindFromTargetId(e.target),
          spanCount: 0,
          rootServerCount: 0,
          errorCount: 0,
          avgDurationMs: 0,
          p95DurationMs: 0
        };
        coalesced.nodes.push(inferred);
        nodeById.set(e.target, inferred);
      }
    }

    // A service that emits root server spans looks like an entry point, unless another
    // service calls it or it has handled zero inbound server traffic (no traffic yet).
    const calledByOthers = new Set(coalesced.edges.map((e) => e.target));

    const nodes = coalesced.nodes
      .filter((n) => {
        if (n.kind === 'database' || n.kind === 'cache' || n.kind === 'queue' || n.kind === 'external') {
          return n.spanCount > 0 || calledByOthers.has(n.id);
        }
        return true;
      })
      .map((n) => {
        const isServiceLike = n.kind === 'gateway' || n.kind === 'service';
        const hasRootServer = n.rootServerCount === undefined ? true : n.rootServerCount > 0;
        const resolvedKind = isServiceLike
          ? n.spanCount > 0 && hasRootServer && !calledByOthers.has(n.id)
            ? 'gateway'
            : 'service'
          : n.kind || null;
        return {
          id: n.id,
          label: n.label,
          kind: resolvedKind,
          spanCount: n.spanCount,
          errorCount: n.errorCount,
          avgDurationMs: n.avgDurationMs,
          p95DurationMs: n.p95DurationMs
        };
      });

    return {
      granularity: 'service' as const,
      nodes,
      edges: coalesced.edges
    };
  }

  private async getEndpointTopology(queryParams: any[], spanWindowClause: string) {
    const { rows } = await pool.query(
      `SELECT id, trace_id, parent_span_id, service_name, operation_name, span_type, status, duration_ms, attributes
       FROM spans
       WHERE span_type IN ('server', 'client') ${spanWindowClause}
       ORDER BY start_time DESC
       LIMIT 5000`,
      queryParams
    );

    const parsedSpans = rows.map((r: any) => ({
      ...r,
      attributes: this.parseJson(r.attributes) || {},
      durationMs: parseInt(r.duration_ms || '0', 10)
    }));

    const spanById = new Map<string, any>();
    const childServerByClientId = new Map<string, any>();
    for (const s of parsedSpans) spanById.set(s.id, s);
    for (const s of parsedSpans) {
      if (s.span_type === 'server' && s.parent_span_id) {
        const parent = spanById.get(s.parent_span_id);
        if (parent && parent.span_type === 'client') {
          childServerByClientId.set(parent.id, s);
        }
      }
    }

    const findEnclosingServer = (s: any) => {
      let cur = s.parent_span_id ? spanById.get(s.parent_span_id) : null;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.span_type === 'server' && cur.service_name === s.service_name) return cur;
        cur = cur.parent_span_id ? spanById.get(cur.parent_span_id) : null;
      }
      return null;
    };

    type NodeAgg = {
      id: string;
      label: string;
      kind: ResolvedNodeKind;
      serviceName: string;
      hasRootServer: boolean;
      durations: number[];
      errorCount: number;
    };
    type EdgeAgg = {
      source: string;
      target: string;
      durations: number[];
      errorCount: number;
      ops: Map<string, { count: number; errorCount: number }>;
    };

    const nodeMap = new Map<string, NodeAgg>();
    const edgeMap = new Map<string, EdgeAgg>();

    const ensureNode = (id: string, label: string, kind: ResolvedNodeKind, serviceName: string) => {
      let n = nodeMap.get(id);
      if (!n) {
        n = { id, label, kind, serviceName, hasRootServer: false, durations: [], errorCount: 0 };
        nodeMap.set(id, n);
      }
      return n;
    };

    const endpointIdOf = (s: any) => {
      const op = formatSpanOperation(s);
      return { id: `${s.service_name}::${op}`, label: `${op} (${s.service_name})`, op };
    };

    const inferDbName = buildDbNameContext(parsedSpans);

    for (const s of parsedSpans) {
      if (s.span_type === 'server') {
        const { id, label } = endpointIdOf(s);
        const node = ensureNode(id, label, s.parent_span_id ? 'service' : 'gateway', s.service_name);
        if (!s.parent_span_id) node.hasRootServer = true;
        node.durations.push(s.durationMs);
        if (s.status === 'error') node.errorCount += 1;
      }
    }

    for (const s of parsedSpans) {
      if (s.span_type !== 'client') continue;
      if (isLowLevelNetSpan(s)) continue;
      const childServer = childServerByClientId.get(s.id);
      if (!childServer && !hasMeaningfulPeerAttr(s.attributes)) continue;

      const enclosing = findEnclosingServer(s);
      const sourceId = enclosing ? endpointIdOf(enclosing).id : s.service_name;
      if (!enclosing) ensureNode(sourceId, s.service_name, 'service', s.service_name);

      const op = formatSpanOperation(s);
      let targetId: string;
      if (childServer) {
        const ep = endpointIdOf(childServer);
        targetId = ep.id;
        ensureNode(targetId, ep.label, 'service', childServer.service_name);
      } else {
        const db = extractDbIdentity(s.attributes);
        const inferredDbName = db && !db.dbName ? inferDbName(s.trace_id, s.service_name, db.dbSystem) : '';
        const resolved = resolveSpanTarget(s.attributes, undefined, inferredDbName);
        targetId = resolved.target;
        ensureNode(targetId, resolved.target, resolved.kind, resolved.target);
      }

      if (sourceId === targetId) continue;
      const key = `${sourceId}->${targetId}`;
      let edge = edgeMap.get(key);
      if (!edge) {
        edge = { source: sourceId, target: targetId, durations: [], errorCount: 0, ops: new Map() };
        edgeMap.set(key, edge);
      }
      edge.durations.push(s.durationMs);
      if (s.status === 'error') edge.errorCount += 1;
      const opStat = edge.ops.get(op) ?? { count: 0, errorCount: 0 };
      opStat.count += 1;
      if (s.status === 'error') opStat.errorCount += 1;
      edge.ops.set(op, opStat);
    }

    const p95 = (vals: number[]) => {
      if (!vals.length) return 0;
      const sorted = [...vals].sort((a, b) => a - b);
      return Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0);
    };
    const avg = (vals: number[]) =>
      vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : 0;

    // Cardinality cap: keep all failing endpoints + top 120 highest-traffic endpoints.
    const allNodes = Array.from(nodeMap.values());
    const failing = allNodes.filter((n) => n.errorCount > 0);
    const healthy = allNodes
      .filter((n) => n.errorCount === 0)
      .sort((a, b) => b.durations.length - a.durations.length);
    const kept = [...failing, ...healthy].slice(0, Math.max(120, failing.length));
    const keptIds = new Set(kept.map((n) => n.id));
    const calledByOthers = new Set<string>();

    const edges = Array.from(edgeMap.values())
      .filter((e) => keptIds.has(e.source) && keptIds.has(e.target))
      .map((e) => {
        calledByOthers.add(e.target);
        const topOperations = Array.from(e.ops.entries())
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 3)
          .map(([operation, stat]) => ({ operation, count: stat.count, errorCount: stat.errorCount }));
        return {
          source: e.source,
          target: e.target,
          requestCount: e.durations.length,
          errorCount: e.errorCount,
          avgDurationMs: avg(e.durations),
          p95DurationMs: p95(e.durations),
          topOperations
        };
      });

    const nodes = kept.map((n) => ({
      id: n.id,
      label: n.label,
      serviceName: n.serviceName,
      kind:
        n.kind === 'gateway' || n.kind === 'service'
          ? n.durations.length > 0 && n.hasRootServer && !calledByOthers.has(n.id)
            ? ('gateway' as const)
            : ('service' as const)
          : n.kind,
      spanCount: n.durations.length,
      errorCount: n.errorCount,
      avgDurationMs: avg(n.durations),
      p95DurationMs: p95(n.durations)
    }));

    return { granularity: 'endpoint' as const, nodes, edges };
  }

  // Per-service walk of a trace with causal failure root-cause analysis,
  // virtual leaf hops (uninstrumented external APIs / DBs / caches), and per-edge API ops.
  async getTracePath(traceId: string) {
    requireDb();
    const spans = await pool.query(
      'SELECT * FROM spans WHERE trace_id = $1 ORDER BY start_time ASC',
      [traceId]
    );
    if (spans.rows.length === 0) return null;

    const parsedSpans = spans.rows.map((s: any) => ({
      ...s,
      attributes: this.parseJson(s.attributes) || {}
    }));

    // Exclusive (self) time: a span's own duration minus the time spent inside its
    // children. Without it a gateway looks slow when it is only awaiting a downstream
    // call, and every hop in the trace reports the same total.
    const childDurationByParent = new Map<string, number>();
    const spanById = new Map<string, any>();
    const childrenByParent = new Map<string, any[]>();
    for (const s of parsedSpans) {
      spanById.set(s.id, s);
      if (!s.parent_span_id) continue;
      const d = parseInt(s.duration_ms || '0', 10);
      childDurationByParent.set(s.parent_span_id, (childDurationByParent.get(s.parent_span_id) || 0) + d);
      const list = childrenByParent.get(s.parent_span_id);
      if (list) list.push(s);
      else childrenByParent.set(s.parent_span_id, [s]);
    }
    const selfTimeOf = (s: any) =>
      Math.max(0, parseInt(s.duration_ms || '0', 10) - (childDurationByParent.get(s.id) || 0));

    const isInternalNoise = (s: any) =>
      s.span_type === 'internal' && String(s.operation_name).indexOf('/internal') === 0;

    // Match client spans to instrumented child server spans via parent_span_id.
    const childServerByClientId = new Map<string, any>();
    for (const s of parsedSpans) {
      if (s.span_type !== 'client') continue;
      const directChildren = childrenByParent.get(s.id) || [];
      const childServer = directChildren.find((c: any) => c.span_type === 'server' && c.service_name !== s.service_name);
      if (childServer) childServerByClientId.set(s.id, childServer);
    }

    const inferDbName = buildDbNameContext(parsedSpans);

    // Causal error tree: a failing span has a failing descendant if any transitive child has status === 'error'.
    const hasErrorDescendantMemo = new Map<string, boolean>();
    const hasErrorDescendant = (spanId: string, stack = new Set<string>()): boolean => {
      if (hasErrorDescendantMemo.has(spanId)) return hasErrorDescendantMemo.get(spanId)!;
      if (stack.has(spanId)) return false;
      stack.add(spanId);
      let found = false;
      for (const child of childrenByParent.get(spanId) || []) {
        if (child.status === 'error' || hasErrorDescendant(child.id, stack)) {
          found = true;
          break;
        }
      }
      stack.delete(spanId);
      hasErrorDescendantMemo.set(spanId, found);
      return found;
    };

    const rootSpans = parsedSpans.filter((s: any) => !s.parent_span_id || !spanById.has(s.parent_span_id));
    const traceFailed = rootSpans.some((s: any) => {
      const code = extractSpanStatusCode(s.attributes);
      return s.status === 'error' || (code !== null && code >= 400);
    });

    const orderedServices: string[] = [];
    const svcMap = new Map<string, { firstSpan: any; lastSpan: any; spanCount: number; errorCount: number }>();
    const spansByService = new Map<string, any[]>();

    for (const s of parsedSpans) {
      if (isInternalNoise(s)) continue;

      const existing = svcMap.get(s.service_name);
      if (!existing) {
        svcMap.set(s.service_name, {
          firstSpan: s,
          lastSpan: s,
          spanCount: 1,
          errorCount: s.status === 'error' ? 1 : 0
        });
        orderedServices.push(s.service_name);
      } else {
        existing.spanCount += 1;
        if (s.status === 'error') existing.errorCount += 1;
        existing.lastSpan = s;
      }

      const list = spansByService.get(s.service_name);
      if (list) list.push(s);
      else spansByService.set(s.service_name, [s]);
    }

    const instrumentedServices = new Set(orderedServices);

    // Collect virtual leaf targets (uninstrumented DBs, caches, external APIs) and per-trace edges.
    type VirtualLeafAgg = {
      target: string;
      kind: ResolvedNodeKind;
      spans: any[];
    };
    const virtualLeaves = new Map<string, VirtualLeafAgg>();
    const traceEdges: Array<{
      source: string;
      target: string;
      operation: string;
      status: 'ok' | 'error';
      statusCode: number | null;
      durationMs: number;
      errorMessage: string | null;
    }> = [];

    // Track failing leaves per node ID so we can classify root_cause vs propagated vs recovered.
    const nodeLeafFailures = new Map<string, any[]>();
    const addLeafFailure = (nodeId: string, span: any) => {
      const list = nodeLeafFailures.get(nodeId) ?? [];
      list.push(span);
      nodeLeafFailures.set(nodeId, list);
    };

    for (const s of parsedSpans) {
      if (isInternalNoise(s) || isLowLevelNetSpan(s)) continue;

      if (s.span_type === 'client') {
        const childServer = childServerByClientId.get(s.id);
        const op = formatSpanOperation(s);
        const statusCode = extractSpanStatusCode(s.attributes);
        const errorMessage = s.status === 'error' ? extractSpanErrorMessage(s) : null;
        const durationMs = parseInt(s.duration_ms || '0', 10);

        if (childServer) {
          traceEdges.push({
            source: s.service_name,
            target: childServer.service_name,
            operation: formatSpanOperation(childServer) || op,
            status: s.status === 'error' || childServer.status === 'error' ? 'error' : 'ok',
            statusCode: extractSpanStatusCode(childServer.attributes) ?? statusCode,
            durationMs,
            errorMessage: errorMessage || (childServer.status === 'error' ? extractSpanErrorMessage(childServer) : null)
          });
        } else if (hasMeaningfulPeerAttr(s.attributes)) {
          const db = extractDbIdentity(s.attributes);
          const inferredDbName = db && !db.dbName ? inferDbName(s.trace_id, s.service_name, db.dbSystem) : '';
          const resolved = resolveSpanTarget(s.attributes, undefined, inferredDbName);
          if (resolved.target !== s.service_name) {
            traceEdges.push({
              source: s.service_name,
              target: resolved.target,
              operation: op,
              status: s.status === 'error' ? 'error' : 'ok',
              statusCode,
              durationMs,
              errorMessage
            });

            if (!instrumentedServices.has(resolved.target)) {
              const leaf = virtualLeaves.get(resolved.target) ?? {
                target: resolved.target,
                kind: resolved.kind,
                spans: []
              };
              leaf.spans.push(s);
              virtualLeaves.set(resolved.target, leaf);
            }

            // If this client span failed with no failing child spans, the uninstrumented leaf failed!
            if (s.status === 'error' && !hasErrorDescendant(s.id)) {
              addLeafFailure(resolved.target, s);
            }
          }
        }
      } else if (s.status === 'error' && !hasErrorDescendant(s.id)) {
        // Server or internal span failed with no failing child spans -> this service itself is the root cause!
        addLeafFailure(s.service_name, s);
      }
    }

    const failureRoleOf = (nodeId: string, hasError: boolean): 'root_cause' | 'propagated' | 'recovered' | 'ok' => {
      if (!hasError) return 'ok';
      if (nodeLeafFailures.has(nodeId)) {
        return traceFailed ? 'root_cause' : 'recovered';
      }
      return traceFailed ? 'propagated' : 'recovered';
    };

    const instrumentedPath = orderedServices.map((serviceName, idx) => {
      const entry = svcMap.get(serviceName)!;
      const { firstSpan } = entry;
      const serviceRows = spansByService.get(serviceName) || [];
      const ops = serviceRows.map((s: any) => ({
        id: s.operation_name,
        label: s.operation_name,
        kind: s.span_type,
        status: s.status,
        durationMs: parseInt(s.duration_ms || '0', 10),
        selfTimeMs: selfTimeOf(s)
      }));
      const representativeOp =
        ops.find((o: any) => o.kind === 'server') ?? ops.find((o: any) => o.kind === 'client') ?? ops[0];

      const minStart = Math.min(...serviceRows.map((s: any) => Number(s.start_time)));
      const maxEnd = Math.max(...serviceRows.map((s: any) => Number(s.end_time)));
      const errorSpans = serviceRows.filter((s: any) => s.status === 'error');
      const primaryErrorSpan = nodeLeafFailures.get(serviceName)?.[0] || errorSpans[0] || null;
      const serverSpan = serviceRows.find((s: any) => s.span_type === 'server') || firstSpan;
      const hasError = entry.errorCount > 0;

      return {
        id: serviceName,
        label: serviceName,
        serviceName,
        kind: (idx === 0 ? 'gateway' : 'service') as ResolvedNodeKind,
        isVirtualLeaf: false,
        representativeOperation: representativeOp ? representativeOp.id : '',
        isBusinessOperation: !!representativeOp,
        spanCount: entry.spanCount,
        errorCount: entry.errorCount,
        firstSpanStart: this.toIsoString(minStart),
        lastSpanEnd: this.toIsoString(maxEnd),
        totalDurationMs: Math.max(0, maxEnd - minStart),
        selfTimeMs: serviceRows.reduce((sum: number, s: any) => sum + selfTimeOf(s), 0),
        status: (hasError ? 'error' : 'ok') as 'ok' | 'error',
        failureRole: failureRoleOf(serviceName, hasError),
        errorSummary: primaryErrorSpan ? extractSpanErrorMessage(primaryErrorSpan) : null,
        httpStatusCode: serverSpan ? extractSpanStatusCode(serverSpan.attributes) : null,
        order: idx,
        depth: idx,
        representativeSpan: firstSpan
          ? {
              spanId: firstSpan.id,
              operationName: firstSpan.operation_name,
              spanType: firstSpan.span_type,
              status: firstSpan.status,
              startTime: firstSpan.start_time,
              endTime: maxEnd,
              durationMs: parseInt(firstSpan.duration_ms || '0', 10)
            }
          : null,
        operations: ops
      };
    });

    const virtualPath = Array.from(virtualLeaves.values()).map((leaf, offset) => {
      const idx = instrumentedPath.length + offset;
      const minStart = Math.min(...leaf.spans.map((s: any) => Number(s.start_time || 0)));
      const maxEnd = Math.max(...leaf.spans.map((s: any) => Number(s.end_time || s.start_time || 0)));
      const errorSpans = leaf.spans.filter((s: any) => s.status === 'error');
      const hasError = errorSpans.length > 0;
      const primarySpan = errorSpans[0] || leaf.spans[0];
      const totalDur = leaf.spans.reduce((sum: number, s: any) => sum + parseInt(s.duration_ms || '0', 10), 0);

      return {
        id: leaf.target,
        label: leaf.target,
        serviceName: leaf.target,
        kind: leaf.kind,
        isVirtualLeaf: true,
        representativeOperation: formatSpanOperation(primarySpan),
        isBusinessOperation: true,
        spanCount: leaf.spans.length,
        errorCount: errorSpans.length,
        firstSpanStart: this.toIsoString(minStart),
        lastSpanEnd: this.toIsoString(maxEnd),
        totalDurationMs: totalDur,
        selfTimeMs: totalDur,
        status: (hasError ? 'error' : 'ok') as 'ok' | 'error',
        failureRole: failureRoleOf(leaf.target, hasError),
        errorSummary: hasError ? extractSpanErrorMessage(primarySpan) : null,
        httpStatusCode: extractSpanStatusCode(primarySpan.attributes),
        order: idx,
        depth: idx,
        representativeSpan: {
          spanId: primarySpan.id,
          operationName: formatSpanOperation(primarySpan),
          spanType: primarySpan.span_type,
          status: primarySpan.status,
          startTime: primarySpan.start_time,
          endTime: maxEnd,
          durationMs: parseInt(primarySpan.duration_ms || '0', 10)
        },
        operations: leaf.spans.map((s: any) => ({
          id: formatSpanOperation(s),
          label: formatSpanOperation(s),
          kind: s.span_type,
          status: s.status,
          durationMs: parseInt(s.duration_ms || '0', 10),
          selfTimeMs: parseInt(s.duration_ms || '0', 10)
        }))
      };
    });

    const path = [...instrumentedPath, ...virtualPath];
    const rootCauseNodeIds = path
      .filter((step) => step.failureRole === 'root_cause')
      .map((step) => step.serviceName);

    // Build causal failure chain from the first root-cause failing leaf up to the trace root.
    const failureChain: Array<{
      nodeId: string;
      label: string;
      operation: string;
      statusCode: number | null;
      errorMessage: string | null;
      role: 'root_cause' | 'propagated' | 'recovered' | 'ok';
    }> = [];

    const primaryRootId =
      rootCauseNodeIds[0] ||
      path.find((step) => step.failureRole === 'recovered')?.serviceName;

    if (primaryRootId) {
      const failingLeafSpan = nodeLeafFailures.get(primaryRootId)?.[0];
      const visitedChainNodes = new Set<string>();
      const primaryStep = path.find((step) => step.serviceName === primaryRootId);
      if (primaryStep) {
        visitedChainNodes.add(primaryStep.serviceName);
        failureChain.push({
          nodeId: primaryStep.serviceName,
          label: primaryStep.label,
          operation: failingLeafSpan ? formatSpanOperation(failingLeafSpan) : primaryStep.representativeOperation,
          statusCode: failingLeafSpan ? extractSpanStatusCode(failingLeafSpan.attributes) : primaryStep.httpStatusCode,
          errorMessage: primaryStep.errorSummary,
          role: primaryStep.failureRole
        });
      }

      let cur = failingLeafSpan;
      const seenSpanIds = new Set<string>();
      while (cur && !seenSpanIds.has(cur.id)) {
        seenSpanIds.add(cur.id);
        if (!visitedChainNodes.has(cur.service_name)) {
          visitedChainNodes.add(cur.service_name);
          const step = path.find((st) => st.serviceName === cur.service_name);
          failureChain.push({
            nodeId: cur.service_name,
            label: cur.service_name,
            operation: step?.representativeOperation || formatSpanOperation(cur),
            statusCode: step?.httpStatusCode ?? extractSpanStatusCode(cur.attributes),
            errorMessage: step?.errorSummary ?? null,
            role: step?.failureRole ?? 'propagated'
          });
        }
        cur = cur.parent_span_id ? spanById.get(cur.parent_span_id) : null;
      }
    }

    return { traceId, path, edges: traceEdges, rootCauseNodeIds, failureChain };
  }

  async getTraceNodeDetail(traceId: string, nodeId: string, nodeType: string = 'service') {
    requireDb();
    const spans = await pool.query(
      'SELECT * FROM spans WHERE trace_id = $1 ORDER BY start_time ASC',
      [traceId]
    );
    const logs = await pool.query(
      'SELECT * FROM log_events WHERE trace_id = $1 ORDER BY timestamp ASC',
      [traceId]
    );

    const parsedSpans = spans.rows.map((s: any) => ({
      ...s,
      attributes: this.parseJson(s.attributes) || {}
    }));

    const spanById = new Map<string, any>();
    const childrenByParent = new Map<string, any[]>();
    for (const s of parsedSpans) {
      spanById.set(s.id, s);
      if (s.parent_span_id) {
        const list = childrenByParent.get(s.parent_span_id) ?? [];
        list.push(s);
        childrenByParent.set(s.parent_span_id, list);
      }
    }

    let relevantSpans =
      nodeType === 'endpoint'
        ? parsedSpans.filter((s: any) => s.operation_name === nodeId || formatSpanOperation(s) === nodeId)
        : parsedSpans.filter((s: any) => s.service_name === nodeId);

    const inferDbName = buildDbNameContext(parsedSpans);
    const resolveClientTarget = (s: any, childServiceName?: string) => {
      const db = extractDbIdentity(s.attributes);
      const inferredDbName = db && !db.dbName ? inferDbName(s.trace_id, s.service_name, db.dbSystem) : '';
      return resolveSpanTarget(s.attributes, childServiceName, inferredDbName);
    };

    let isVirtualLeaf = false;
    if (relevantSpans.length === 0 && nodeType !== 'endpoint') {
      // Support clicking uninstrumented leaf nodes (external APIs, databases, caches)
      relevantSpans = parsedSpans.filter(
        (s: any) =>
          s.span_type === 'client' &&
          !isLowLevelNetSpan(s) &&
          hasMeaningfulPeerAttr(s.attributes) &&
          resolveClientTarget(s).target === nodeId
      );
      isVirtualLeaf = relevantSpans.length > 0;
    }
    if (relevantSpans.length === 0) return null;

    const firstSpan = relevantSpans[0];
    const minStart = Math.min(...relevantSpans.map((s: any) => Number(s.start_time || 0)));
    const maxEnd = Math.max(...relevantSpans.map((s: any) => Number(s.end_time || s.start_time || 0)));
    const totalDurationMs = Math.max(0, maxEnd - minStart);
    const errors = relevantSpans.filter((s: any) => s.status === 'error');
    const targetService = nodeType === 'endpoint' ? firstSpan.service_name : nodeId;
    const filteredLogs = logs.rows.filter((l: any) => l.service_name === targetService);

    const outboundCalls = isVirtualLeaf
      ? []
      : relevantSpans
          .filter((s: any) => {
            if (s.span_type !== 'client' || isLowLevelNetSpan(s)) return false;
            const directChildren = childrenByParent.get(s.id) || [];
            const hasChild = directChildren.some((c: any) => c.span_type === 'server' && c.service_name !== s.service_name);
            return hasChild || hasMeaningfulPeerAttr(s.attributes);
          })
          .map((s: any) => {
            const directChildren = childrenByParent.get(s.id) || [];
            const childServer = directChildren.find((c: any) => c.span_type === 'server' && c.service_name !== s.service_name);
            const resolved = resolveClientTarget(s, childServer?.service_name);
            return {
              target: resolved.target,
              targetKind: resolved.kind,
              operation: childServer ? formatSpanOperation(childServer) : formatSpanOperation(s),
              status: (s.status === 'error' || childServer?.status === 'error' ? 'error' : 'ok') as 'ok' | 'error',
              statusCode: extractSpanStatusCode(childServer?.attributes || s.attributes),
              durationMs: parseInt(s.duration_ms || '0', 10),
              errorMessage: s.status === 'error' ? extractSpanErrorMessage(s) : null
            };
          });

    const primaryError = errors[0] || null;

    return {
      nodeId: nodeType === 'endpoint' ? nodeId : (isVirtualLeaf ? nodeId : firstSpan.service_name),
      nodeType,
      serviceName: isVirtualLeaf ? nodeId : firstSpan.service_name,
      operationName: nodeType === 'endpoint' ? firstSpan.operation_name || undefined : undefined,
      spanCount: relevantSpans.length,
      firstSpanStart: this.toIsoString(minStart),
      lastSpanEnd: this.toIsoString(maxEnd),
      totalDurationMs,
      status: errors.length > 0 ? 'error' : 'ok',
      errorCount: errors.length,
      errorSummary: primaryError ? extractSpanErrorMessage(primaryError) : null,
      outboundCalls,
      spans: relevantSpans.map((s: any) => ({
        spanId: s.id,
        operationName: formatSpanOperation(s),
        spanType: s.span_type,
        status: s.status,
        statusMessage: s.status_message || null,
        startTime: this.toIsoString(s.start_time),
        endTime: this.toIsoString(s.end_time),
        durationMs: parseInt(s.duration_ms || '0', 10),
        attributes: s.attributes || {}
      })),
      logs: filteredLogs.map((l: any) => ({
        timestamp: this.toIsoString(l.timestamp),
        level: l.level,
        service: l.service_name,
        message: l.message,
        spanId: l.span_id || undefined,
        attributes: this.parseJson(l.attributes) || {}
      }))
    };
  }

  async getTraceSummary(traceId: string) {
    requireDb();
    const trace = await pool.query(
      'SELECT id, root_service, method, path, status, status_code, duration_ms, start_time, end_time FROM traces WHERE id = $1',
      [traceId]
    );
    if (trace.rows.length === 0) return null;
    const t = trace.rows[0];

    const path = await this.getTracePath(traceId);
    const services = new Set<string>();
    const serviceDetails: Record<string, { durationMs: number; errorCount: number; spanCount: number }> = {};
    let errorCount = 0;

    if (path) {
      for (const step of path.path) {
        services.add(step.serviceName);
        const entry = serviceDetails[step.serviceName] ?? { durationMs: 0, errorCount: 0, spanCount: 0 };
        entry.durationMs = Math.max(entry.durationMs, step.totalDurationMs);
        entry.spanCount += 1;
        if (step.status === 'error') {
          entry.errorCount += 1;
          errorCount += 1;
        }
        serviceDetails[step.serviceName] = entry;
      }
    }

    return {
      traceId: t.id,
      rootService: t.root_service,
      method: t.method,
      path: t.path,
      status: t.status,
      statusCode: t.status_code,
      totalDurationMs: parseInt(t.duration_ms || '0', 10),
      timestamp: this.toIsoString(t.start_time),
      serviceCount: services.size,
      errorCount,
      services: Array.from(services),
      serviceDetails
    };
  }

  // Everything needed to re-issue a recorded request. The target origin comes from the
  // root server span, so replay follows whichever product emitted the telemetry rather
  // than a hard-coded demo URL.
  async getReplayRequest(traceId: string) {
    requireDb();
    const trace = await pool.query(
      'SELECT id, method, path, status_code, duration_ms, request_headers, request_body, response_body FROM traces WHERE id = $1',
      [traceId]
    );
    if (trace.rows.length === 0) return null;
    const t = trace.rows[0];

    const span = await pool.query(
      `SELECT attributes FROM spans
       WHERE trace_id = $1 AND span_type = 'server'
       ORDER BY start_time ASC LIMIT 1`,
      [traceId]
    );
    const attrs: any = span.rows[0] ? this.parseJson(span.rows[0].attributes) || {} : {};

    let origin: string | null = null;
    const fullUrl = attrs['http.url'] || attrs['url.full'];
    if (fullUrl) {
      try {
        origin = new URL(String(fullUrl)).origin;
      } catch {
        origin = null;
      }
    }
    if (!origin) {
      const scheme = attrs['url.scheme'] || attrs['http.scheme'] || 'http';
      const host = attrs['http.host'] || attrs['server.address'] || attrs['net.host.name'];
      const port = attrs['net.host.port'] || attrs['server.port'];
      if (host) {
        const hasPort = String(host).includes(':');
        origin = `${scheme}://${host}${!hasPort && port ? ':' + port : ''}`;
      }
    }

    return {
      traceId: t.id,
      method: t.method || 'GET',
      path: t.path || '/',
      origin,
      headers: this.parseJson(t.request_headers) || {},
      body: t.request_body ?? null,
      statusCode: t.status_code ?? null,
      durationMs: t.duration_ms !== null && t.duration_ms !== undefined ? parseInt(t.duration_ms, 10) : null,
      responseBody: typeof t.response_body === 'string' ? t.response_body : (t.response_body ?? null)
    };
  }
}

export function getRepository(): QueryRepository {
  return new QueryRepository();
}
