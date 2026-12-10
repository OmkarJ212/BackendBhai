import { pool, requireDb } from '../db/connection.js';
import { TraceRepository, type StoredTraceSummary } from '../db/repositories/trace-repository.js';
import { redactSpanAttributes, redactHeaders, redactBody, redactUrl } from './redactor.js';
import {
  buildDbNameContext,
  extractDbIdentity,
  hasMeaningfulPeerAttr,
  isLowLevelNetSpan,
  resolveSpanTarget
} from './path-normalizer.js';

function truncate(val: unknown, maxLen: number): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val);
  return str.length > maxLen ? str.slice(0, maxLen) : str;
}
import { wsHandler } from '../ws/handler.js';
import { recordObservedEndpoints } from './discovery.js';

// Trace/span ids reach us in three encodings and must all land as hex:
//  - OTLP/JSON (what the Collector sends with encoding: json) uses HEX already
//  - protobuf decoded via toObject({ bytes: String }) yields base64
//  - a raw Buffer when decoded straight from the wire
// A hex id is exactly 32 chars (16-byte trace) or 16 chars (8-byte span); base64
// of those is 24/12 chars and padded, so length + charset is an unambiguous test.
function toHex(input: string | Buffer): string {
  if (!input) return '';
  if (Buffer.isBuffer(input)) return input.toString('hex');
  if ((input.length === 32 || input.length === 16) && /^[0-9a-f]+$/i.test(input)) {
    return input.toLowerCase();
  }
  return Buffer.from(input, 'base64').toString('hex');
}

// Nanosecond timestamps exceed Number.MAX_SAFE_INTEGER, so parsing them as a
// float loses precision and skews span durations by up to a millisecond.
// BigInt division keeps the value exact before it is narrowed to millis.
function nanosToMillis(nano: unknown): number {
  if (nano === null || nano === undefined || nano === '') return 0;
  try {
    return Number(BigInt(typeof nano === 'number' ? Math.trunc(nano) : String(nano)) / 1000000n);
  } catch {
    return 0;
  }
}

function extractAttrValue(value: any): any {
  if (!value || typeof value !== 'object') return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.intValue !== undefined) return value.intValue;
  if (value.doubleValue !== undefined) return value.doubleValue;
  if (value.boolValue !== undefined) return value.boolValue;
  if (value.arrayValue?.values) return value.arrayValue.values.map(extractAttrValue);
  if (value.kvlistValue?.values) {
    const obj: Record<string, any> = {};
    for (const kv of value.kvlistValue.values) {
      if (kv?.key) obj[kv.key] = extractAttrValue(kv.value);
    }
    return obj;
  }
  return undefined;
}

export class OtlpReceiver {
  async processOtlpTraces(payload: any) {
    if (!payload?.resourceSpans) return;

    const tracesMap = new Map<string, any>();
    const allSpans: any[] = [];
    const allLogs: any[] = [];
    const serviceNames = new Set<string>();
    const rootServices = new Set<string>();
    const observedEndpoints: Array<{ serviceName: string; method: string; path: string }> = [];
    const dependencies = new Map<string, { source: string; target: string; type: string; targetKind: string }>();
    const childServerByClientId = new Map<string, { service_name: string }>();
    const rawClientSpans: Array<{
      id: string;
      trace_id: string;
      service_name: string;
      operation_name: string;
      attributes: Record<string, any>;
    }> = [];

    for (const rs of payload.resourceSpans) {
      const resourceAttrs = rs.resource?.attributes || [];
      const serviceNameAttr = resourceAttrs.find((a: any) => a.key === 'service.name');
      const serviceName = serviceNameAttr?.value?.stringValue || 'unknown';
      serviceNames.add(serviceName);

      for (const ss of rs.scopeSpans || []) {
        for (const s of ss.spans || []) {
          const traceId = toHex(s.traceId);
          const spanId = toHex(s.spanId);
          const parentSpanId = s.parentSpanId ? toHex(s.parentSpanId) : null;

          const startTimeMs = nanosToMillis(s.startTimeUnixNano);
          const endTimeMs = nanosToMillis(s.endTimeUnixNano);
          const attributes: any = {};
          for (const attr of s.attributes || []) {
            attributes[attr.key] = extractAttrValue(attr.value);
          }

          let spanType = 'internal';
          if (s.kind === 2) spanType = 'server';
          else if (s.kind === 3) spanType = 'client';
          else if (s.kind === 4) spanType = 'producer';
          else if (s.kind === 5) spanType = 'consumer';

          // Only root server spans denote a real entry-point gateway; startup client spans
          // (e.g. schema init / DNS checks) must not mark internal services as gateways.
          if (!parentSpanId && spanType === 'server') {
            rootServices.add(serviceName);
          }
          if (spanType === 'server' && parentSpanId && !childServerByClientId.has(parentSpanId)) {
            childServerByClientId.set(parentSpanId, { service_name: serviceName });
          }

          const status = s.status?.code === 2 || s.status?.code === 'STATUS_CODE_ERROR' ? 'error' : 'ok';
          // Support both new (http.request.method) and old (http.method) semconv
          const httpStatus = Number(attributes['http.response.status_code'] ?? attributes['http.status_code']);
          const statusCode = Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? httpStatus : null;
          const method = attributes['http.request.method'] || attributes['http.method'];
          const rawPath = attributes['url.path'] || attributes['http.target'] || attributes['http.route'];
          const path = rawPath ? truncate(redactUrl(String(rawPath)), 1024) : null;

          // Using the product is enough to teach the platform its API surface.
          // Prefer the templated route so /orders/123 and /orders/456 collapse into one.
          const routeTemplate = attributes['http.route'] || path;
          if (spanType === 'server' && method && routeTemplate) {
            observedEndpoints.push({
              serviceName,
              method: String(method),
              path: truncate(redactUrl(String(routeTemplate)), 1024) || '/'
            });
          }

          const redactedAttrs = redactSpanAttributes(attributes);
          const opName = truncate(s.name, 512) || 'unknown';

          allSpans.push({
            id: spanId,
            trace_id: traceId,
            parent_span_id: parentSpanId,
            service_name: serviceName,
            operation_name: opName,
            span_type: spanType,
            start_time: startTimeMs,
            end_time: endTimeMs,
            status,
            status_message: s.status?.message || null,
            attributes: redactedAttrs,
            depth: 0, // Computed later
            order: 0  // Computed later
          });

          const summaryPriority =
            !parentSpanId && spanType === 'server' ? 3 : spanType === 'server' ? 2 : !parentSpanId ? 1 : 0;
          const trace = tracesMap.get(traceId) ?? {
            id: traceId,
            start_time: startTimeMs,
            end_time: endTimeMs,
            status: 'ok',
            services: new Set<string>(),
            summary_priority: -1
          };
          if (startTimeMs > 0) {
            trace.start_time = trace.start_time > 0 ? Math.min(trace.start_time, startTimeMs) : startTimeMs;
          }
          trace.end_time = Math.max(trace.end_time, endTimeMs);
          trace.services.add(serviceName);
          if (status === 'error') trace.status = 'error';
          if (summaryPriority > trace.summary_priority) {
            Object.assign(trace, {
              summary_priority: summaryPriority,
              name: truncate(s.name, 255) || 'unknown',
              root_service: serviceName,
              method,
              path,
              status_code: statusCode,
              request_headers: redactHeaders(attributes['custom.http.request.headers']),
              request_body: redactBody(attributes['custom.http.request.body']),
              response_headers: redactHeaders(attributes['custom.http.response.headers']),
              response_body: redactBody(attributes['custom.http.response.body']),
              response_size: 0
            });
          }
          tracesMap.set(traceId, trace);

          if (spanType === 'client') {
            rawClientSpans.push({
              id: spanId,
              trace_id: traceId,
              service_name: serviceName,
              operation_name: opName,
              attributes
            });
          }

          for (const event of s.events || []) {
            if (event.name === 'log' || event.name === 'exception') {
               const logAttrs: any = {};
               for (const attr of event.attributes || []) {
                 logAttrs[attr.key] = extractAttrValue(attr.value);
               }
               const logTimeMs = nanosToMillis(event.timeUnixNano);
               allLogs.push({
                 trace_id: traceId,
                 span_id: spanId,
                 service_name: serviceName,
                 level: logAttrs['level'] || (event.name === 'exception' ? 'error' : 'info'),
                 message: logAttrs['message'] || event.name,
                 attributes: redactSpanAttributes(logAttrs),
                 timestamp: logTimeMs
               });
            }
          }
        }
      }
    }

    if (tracesMap.size === 0) return;
    requireDb();

    const inferDbName = buildDbNameContext(allSpans);
    for (const cs of rawClientSpans) {
      if (isLowLevelNetSpan(cs.operation_name)) continue;
      const child = childServerByClientId.get(cs.id);
      const childServiceName =
        child && child.service_name !== cs.service_name ? child.service_name : undefined;
      if (!childServiceName && !hasMeaningfulPeerAttr(cs.attributes)) continue;

      const db = extractDbIdentity(cs.attributes);
      const inferredDbName = db && !db.dbName ? inferDbName(cs.trace_id, cs.service_name, db.dbSystem) : '';
      const resolved = resolveSpanTarget(cs.attributes, childServiceName, inferredDbName);
      const peerTarget = resolved.target;
      if (peerTarget === cs.service_name) continue;

      const targetKind = resolved.kind === 'external' ? 'http' : resolved.kind;
      const depType = String(db?.dbSystem || cs.attributes['messaging.system'] || 'http');
      const depKey = `${cs.service_name}->${peerTarget}`;
      if (!dependencies.has(depKey)) {
        dependencies.set(depKey, { source: cs.service_name, target: peerTarget, type: depType, targetKind });
      }
    }

    // Register ALL services (including dependency targets) BEFORE inserting traces/spans,
    // otherwise service_dependencies FK constraints can fail and drop the whole batch.
    // A service that emits a root span is the entry point; one we only ever see as a
    // call target and never as an instrumented resource is external to the system.
    const serviceKinds = new Map<string, string>();
    for (const name of serviceNames) {
      serviceKinds.set(name, rootServices.has(name) ? 'gateway' : 'service');
    }
    for (const dep of dependencies.values()) {
      if (!serviceKinds.has(dep.target)) {
        serviceKinds.set(dep.target, dep.targetKind === 'http' ? 'external' : dep.targetKind);
      }
    }
    const client = await pool.connect();
    const repo = new TraceRepository(client);
    const summaries: StoredTraceSummary[] = [];
    try {
      await client.query('BEGIN');
      // Acquire overlapping locks in a consistent order across concurrent exports.
      await repo.upsertServices([...serviceKinds.keys()].sort().map(name => ({ name, kind: serviceKinds.get(name) })));
      const orderedTraces = [...tracesMap.keys()].sort().map(id => {
        const trace = tracesMap.get(id);
        return { ...trace, services: [...trace.services] };
      });
      summaries.push(...await repo.insertTraces(orderedTraces));
      await repo.insertSpans(allSpans);
      await repo.insertLogEvents(allLogs);
      await repo.upsertDependencies([...dependencies.keys()].sort().map(key => dependencies.get(key)!));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    await recordObservedEndpoints(observedEndpoints);
    for (const summary of summaries) {
      wsHandler.broadcastNewRequest(summary);
      wsHandler.broadcastTraceUpdate(summary);
    }
  }
}
