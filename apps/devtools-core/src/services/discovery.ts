import { pool, requireDb } from '../db/connection.js';
import http from 'http';
import https from 'https';

export type EndpointSource = 'observed' | 'spec' | 'probe';

export interface DiscoveredEndpoint {
  serviceName: string;
  method: string;
  path: string;
  source: EndpointSource;
  baseUrl?: string | null;
}

// Methods that cannot change server state. Anything outside this set must be asked
// for explicitly, because this platform is meant to point at real products.
export const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const KNOWN_METHODS = ['GET', 'PUT', 'POST', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'];

export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10MB

export function validateOutboundUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error('Invalid outbound URL: ' + rawUrl), { code: 'INVALID_URL' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw Object.assign(new Error('Only http: and https: URLs are allowed'), { code: 'INVALID_URL' });
  }
  if (process.env.ALLOW_PRIVATE_URLS !== 'true') {
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isLinkLocalIpv4 = /^169\.254\.\d{1,3}\.\d{1,3}$/.test(host);
    const isMetadataHost =
      host === 'metadata.google.internal' ||
      host === 'metadata.goog' ||
      host === '169.254.169.254';
    if (isLinkLocalIpv4 || isMetadataHost) {
      throw Object.assign(new Error('Blocked outbound URL to metadata or link-local address'), {
        code: 'INVALID_URL'
      });
    }
  }
  return parsed;
}

/**
 * Records an endpoint learned from telemetry. Called during ingest, so simply using
 * the product teaches the platform its surface area at zero risk.
 */
export async function recordObservedEndpoints(
  endpoints: Array<{ serviceName: string; method: string; path: string }>
) {
  if (endpoints.length === 0) return;

  const deduped = new Map<string, { serviceName: string; method: string; path: string; count: number }>();
  for (const e of endpoints) {
    const key = `${e.serviceName}\0${e.method}\0${e.path}`;
    const existing = deduped.get(key);
    if (existing) existing.count += 1;
    else deduped.set(key, { ...e, count: 1 });
  }

  const unique = Array.from(deduped.values());
  const chunkSize = 500;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const values: any[] = [];
    const placeholders = chunk.map((e, idx) => {
      const base = idx * 4;
      values.push(e.serviceName, e.method, e.path, e.count);
      return `($${base + 1}, $${base + 2}, $${base + 3}, 'observed', $${base + 4}, NOW())`;
    });
    const query = `
      INSERT INTO discovered_endpoints (service_name, method, path, source, observation_count, last_seen)
      VALUES ${placeholders.join(', ')}
      ON CONFLICT (service_name, method, path) DO UPDATE SET
        observation_count = discovered_endpoints.observation_count + EXCLUDED.observation_count,
        last_seen = NOW()
    `;
    try {
      await pool.query(query, values);
    } catch (err: any) {
      // Endpoint bookkeeping must never break telemetry ingestion, but surface diagnostics.
      console.warn('[discovery] failed to record observed endpoints:', err?.message || err);
    }
  }
}

export async function listEndpoints(filter: { service?: string; source?: string } = {}) {
  requireDb();
  const where: string[] = [];
  const params: any[] = [];
  if (filter.service) {
    params.push(filter.service);
    where.push('service_name = $' + params.length);
  }
  if (filter.source) {
    params.push(filter.source);
    where.push('source = $' + params.length);
  }

  const sql =
    `SELECT service_name, method, path, source, base_url, observation_count,
            last_status_code, last_duration_ms, last_probed_at, first_seen, last_seen
     FROM discovered_endpoints ` +
    (where.length ? 'WHERE ' + where.join(' AND ') + ' ' : '') +
    'ORDER BY service_name, path, method LIMIT 500';

  const { rows } = await pool.query(sql, params);
  return rows.map((r: any) => ({
    serviceName: r.service_name,
    method: r.method,
    path: r.path,
    source: r.source,
    baseUrl: r.base_url,
    observationCount: r.observation_count,
    lastStatusCode: r.last_status_code,
    lastDurationMs: r.last_duration_ms,
    lastProbedAt: r.last_probed_at,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen
  }));
}

/**
 * Imports an OpenAPI document. This is the complete-coverage path: it enumerates
 * endpoints the product has never served, without guessing at URLs.
 */
export async function importOpenApi(spec: any, serviceName: string, baseUrl?: string | null) {
  requireDb();
  if (!spec || typeof spec !== 'object' || !spec.paths) {
    throw Object.assign(new Error('Document has no "paths" object - not an OpenAPI spec'), {
      code: 'INVALID_SPEC'
    });
  }

  // Prefer an explicit base URL, else the first server the spec declares.
  const specServer =
    Array.isArray(spec.servers) && spec.servers[0] && spec.servers[0].url ? spec.servers[0].url : null;
  const effectiveBase = baseUrl || specServer || null;

  const importedMap = new Map<string, DiscoveredEndpoint>();
  for (const [path, item] of Object.entries<any>(spec.paths)) {
    for (const method of Object.keys(item || {})) {
      const upper = method.toUpperCase();
      if (!KNOWN_METHODS.includes(upper)) continue;
      importedMap.set(`${serviceName}\0${upper}\0${path}`, {
        serviceName,
        method: upper,
        path,
        source: 'spec',
        baseUrl: effectiveBase
      });
    }
  }

  const imported = Array.from(importedMap.values());
  const chunkSize = 500;
  for (let i = 0; i < imported.length; i += chunkSize) {
    const chunk = imported.slice(i, i + chunkSize);
    const values: any[] = [];
    const placeholders = chunk.map((e, idx) => {
      const base = idx * 4;
      values.push(e.serviceName, e.method, e.path, e.baseUrl);
      return `($${base + 1}, $${base + 2}, $${base + 3}, 'spec', $${base + 4}, NOW())`;
    });
    await pool.query(
      `INSERT INTO discovered_endpoints (service_name, method, path, source, base_url, last_seen)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (service_name, method, path) DO UPDATE SET
         base_url = COALESCE(EXCLUDED.base_url, discovered_endpoints.base_url),
         last_seen = NOW()`,
      values
    );
  }
  return { imported: imported.length, baseUrl: effectiveBase, endpoints: imported };
}

export function fetchJson(url: string, timeoutMs = 10000): Promise<any> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = validateOutboundUrl(url);
    } catch (err) {
      reject(err);
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const req = transport.get(parsed.toString(), (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      res.on('data', (c: Buffer | string) => {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        totalBytes += buf.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          req.destroy(new Error(`Response exceeded ${MAX_RESPONSE_BYTES} byte limit`));
          return;
        }
        chunks.push(buf);
      });
      res.on('error', (err) => {
        reject(Object.assign(new Error('Failed reading response from ' + url + ': ' + err.message), { code: 'FETCH_FAILED' }));
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(Object.assign(new Error('Response from ' + url + ' was not valid JSON'), { code: 'INVALID_SPEC' }));
        }
      });
    });
    req.on('error', (err) => {
      reject(Object.assign(new Error('Failed fetching ' + url + ': ' + err.message), { code: 'FETCH_FAILED' }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('Timed out fetching ' + url), { code: 'FETCH_FAILED' })));
  });
}

function request(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | null,
  timeoutMs: number
): Promise<{ statusCode: number; durationMs: number }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = validateOutboundUrl(url);
    } catch (err) {
      reject(err);
      return;
    }
    const transport = parsed.protocol === 'https:' ? https : http;
    const started = Date.now();
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers
      },
      (res) => {
        let totalBytes = 0;
        res.on('data', (c: Buffer | string) => {
          totalBytes += Buffer.isBuffer(c) ? c.length : Buffer.byteLength(c);
          if (totalBytes > MAX_RESPONSE_BYTES) {
            req.destroy(new Error(`Response exceeded ${MAX_RESPONSE_BYTES} byte limit`));
            return;
          }
        });
        res.on('error', reject);
        res.on('end', () =>
          resolve({ statusCode: res.statusCode || 0, durationMs: Date.now() - started })
        );
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timed out after ' + timeoutMs + 'ms')));
    if (body) req.write(body);
    req.end();
  });
}

export interface ProbeOptions {
  baseUrl: string;
  service?: string;
  /** Mutating verbs stay off unless the caller opts in for a non-production target. */
  allowMutating?: boolean;
  methods?: string[];
  /** Report what would run without sending anything. */
  dryRun?: boolean;
  delayMs?: number;
  timeoutMs?: number;
  maxEndpoints?: number;
  headers?: Record<string, string>;
}

/**
 * Executes discovered endpoints against a target so the resulting telemetry builds the
 * dependency graph. Skips endpoints whose path still contains unfilled parameters,
 * since guessing identifiers produces noise at best and damage at worst.
 */
export async function probeEndpoints(options: ProbeOptions) {
  requireDb();
  const {
    baseUrl,
    service,
    allowMutating = false,
    dryRun = false,
    delayMs = 150,
    timeoutMs = 10000,
    maxEndpoints = 100,
    headers = {}
  } = options;

  if (!baseUrl) {
    throw Object.assign(new Error('baseUrl is required'), { code: 'INVALID_PROBE' });
  }
  validateOutboundUrl(baseUrl);

  const requested = (options.methods || Array.from(SAFE_METHODS)).map((m) => m.toUpperCase());
  const unsafeRequested = requested.filter((m) => !SAFE_METHODS.has(m));
  if (unsafeRequested.length > 0) {
    if (process.env.ALLOW_MUTATING_PROBES !== 'true') {
      throw Object.assign(
        new Error('Mutating probes are disabled on this server (ALLOW_MUTATING_PROBES is not true).'),
        { code: 'MUTATING_NOT_ALLOWED' }
      );
    }
    if (!allowMutating) {
      throw Object.assign(
        new Error(
          'Refusing to send ' +
            unsafeRequested.join(', ') +
            ' without allowMutating: true. These can change or destroy data in the target product.'
        ),
        { code: 'MUTATING_NOT_ALLOWED' }
      );
    }
  }

  const all = await listEndpoints(service ? { service } : {});
  const candidates = all
    .filter((e: any) => requested.includes(e.method))
    // A templated path ({id}, :id) needs a real identifier we do not have.
    .filter((e: any) => !/[{:]/.test(e.path))
    .slice(0, maxEndpoints);

  const planned = candidates.map((e: any) => ({
    method: e.method,
    path: e.path,
    url: new URL(e.path, baseUrl).toString()
  }));

  if (dryRun) {
    return { dryRun: true, target: baseUrl, plannedCount: planned.length, planned, results: [] };
  }

  const results: any[] = [];
  for (const endpoint of candidates) {
    const url = new URL(endpoint.path, baseUrl).toString();
    try {
      const res = await request(
        url,
        endpoint.method,
        // Tagged so probe traffic can be told apart from organic requests.
        Object.assign({ 'x-backendbhai-probe': 'true' }, headers),
        null,
        timeoutMs
      );
      results.push({
        method: endpoint.method,
        path: endpoint.path,
        url,
        statusCode: res.statusCode,
        durationMs: res.durationMs
      });
      await pool.query(
        `UPDATE discovered_endpoints
         SET last_status_code = $1, last_duration_ms = $2, last_probed_at = NOW(), base_url = $3
         WHERE service_name = $4 AND method = $5 AND path = $6`,
        [res.statusCode, res.durationMs, baseUrl, endpoint.serviceName, endpoint.method, endpoint.path]
      );
    } catch (err: any) {
      results.push({
        method: endpoint.method,
        path: endpoint.path,
        url,
        error: err && err.message ? err.message : String(err)
      });
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }

  return {
    dryRun: false,
    target: baseUrl,
    plannedCount: planned.length,
    executedCount: results.length,
    results
  };
}
