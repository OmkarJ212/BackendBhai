import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import http, { type ClientRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import type { OutboundObservation, RequestObservation } from './types';

const requestStartChannel = 'http.server.request.start';
const clientStartChannel = 'http.client.request.start';
const clientErrorChannel = 'http.client.request.error';
const clientResponseFinishChannel = 'http.client.response.finish';
const undiciCreateChannel = 'undici:request:create';
const undiciHeadersChannel = 'undici:request:headers';
const undiciTrailersChannel = 'undici:request:trailers';
const undiciErrorChannel = 'undici:request:error';

const MAX_OUTBOUND_PER_REQUEST = 64;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID_RE = /^[0-9a-f]{16,}$/i;
const NUMERIC_RE = /^\d+$/;

interface ActiveRequestContext {
  id: string;
  service: string;
  outbound: OutboundObservation[];
}

interface PendingOutbound {
  id: string;
  ctx: ActiveRequestContext;
  target: string;
  method: string;
  path: string;
  startedAt: number;
  startedPerf: number;
  statusCode: number | null;
  finished: boolean;
}

export function normalizeLocalPath(rawPath: string): string {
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
  return (
    pathname
      .split('/')
      .map((seg) => {
        if (!seg) return seg;
        if (UUID_RE.test(seg)) return ':uuid';
        if (NUMERIC_RE.test(seg)) return ':id';
        if (HEX_ID_RE.test(seg)) return ':id';
        return seg;
      })
      .join('/') || '/'
  );
}

function formatPeerTarget(rawHost: string, rawPort?: string | number | null): string {
  let host = String(rawHost || '').trim();
  let port = rawPort !== undefined && rawPort !== null ? String(rawPort).trim() : '';
  if (!host) return 'external-service';

  const bracketed = host.match(/^(\[[^\]]+\])(?::(\d+))?$/);
  if (bracketed) {
    host = bracketed[1];
    if (!port && bracketed[2]) port = bracketed[2];
  } else if (host.includes(':') && !host.includes('::')) {
    const idx = host.lastIndexOf(':');
    if (!port) port = host.slice(idx + 1);
    host = host.slice(0, idx);
  }

  const lower = host.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(lower);
  const isDefaultPort = !port || port === '80' || port === '443';
  return port && (isLoopback || !isDefaultPort) ? `${host}:${port}` : host;
}

function isIgnoredTarget(rawHost: string, rawPort: string | number | null | undefined, ignoredPort?: () => number | undefined): boolean {
  const skip = ignoredPort?.();
  if (!skip) return false;
  const host = String(rawHost || '').split(':')[0].toLowerCase();
  const port = Number(rawPort || String(rawHost || '').split(':')[1]);
  return LOOPBACK_HOSTS.has(host) && port === skip;
}

function recordOutbound(pending: PendingOutbound, statusCode: number | null, errorMessage?: string | null) {
  if (pending.finished) return;
  pending.finished = true;
  if (pending.ctx.outbound.length >= MAX_OUTBOUND_PER_REQUEST) return;

  const isError = Boolean(errorMessage) || (statusCode !== null && statusCode >= 400);
  const finalError = errorMessage
    ? String(errorMessage).slice(0, 512)
    : statusCode !== null && statusCode >= 400
    ? `HTTP ${statusCode}`
    : null;

  pending.ctx.outbound.push({
    id: pending.id,
    target: pending.target.slice(0, 128),
    targetKind: 'external',
    method: pending.method.slice(0, 20),
    path: pending.path.slice(0, 1024),
    startedAt: pending.startedAt,
    durationMs: Math.round((performance.now() - pending.startedPerf) * 10) / 10,
    statusCode,
    status: isError ? 'error' : 'ok',
    errorMessage: finalError,
  });
}

export function captureRequests(
  publish: (observation: RequestObservation) => void,
  service: string,
  ignoredPort?: () => number | undefined
) {
  const als = new AsyncLocalStorage<ActiveRequestContext>();
  const ctxByRequest = new WeakMap<IncomingMessage, ActiveRequestContext>();
  const pendingHttpClient = new WeakMap<object, PendingOutbound>();
  const pendingUndici = new WeakMap<object, PendingOutbound>();

  // Wrap http.Server.prototype.emit('request', req, res) with als.run() so
  // concurrent and HTTP/1.1 keep-alive requests never bleed context into each other.
  const originalEmit = http.Server.prototype.emit;
  let emitPatched = false;
  try {
    http.Server.prototype.emit = function wrappedServerEmit(this: http.Server, event: string | symbol, ...args: any[]) {
      if (event === 'request' && args[0]) {
        const ctx = ctxByRequest.get(args[0] as IncomingMessage);
        if (ctx) {
          return als.run(ctx, () => originalEmit.apply(this, [event, ...args] as any));
        }
      }
      return originalEmit.apply(this, [event, ...args] as any);
    };
    emitPatched = true;
  } catch {
    // Fallback gracefully if http.Server.prototype is frozen
  }

  const onRequest = (message: unknown) => {
    try {
      const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
      if (ignoredPort && request.socket?.localPort === ignoredPort()) return;

      const started = performance.now();
      const target = request.url || '/';
      let path = target.split(/[?#]/, 1)[0] || '/';
      if (/^https?:\/\//i.test(target)) {
        try { path = new URL(target).pathname || '/'; } catch { path = '/'; }
      }
      const id = randomUUID();
      const ctx: ActiveRequestContext = {
        id,
        service: service.slice(0, 128),
        outbound: [],
      };
      ctxByRequest.set(request, ctx);

      const observation: RequestObservation = {
        id,
        service: ctx.service,
        method: (request.method || 'UNKNOWN').slice(0, 20),
        path: path.slice(0, 1024),
        startedAt: Date.now(),
        state: 'pending',
        statusCode: null,
        durationMs: null,
      };

      const finish = () => {
        response.off('finish', finish);
        response.off('close', finish);
        const completed = response.writableFinished;
        const statusCode = response.headersSent ? response.statusCode : null;
        let errorMessage: string | null = null;
        if (!completed) {
          errorMessage = 'Request aborted before response completed';
        } else if (statusCode !== null && statusCode >= 400) {
          errorMessage = response.statusMessage ? `HTTP ${statusCode} ${response.statusMessage}` : `HTTP ${statusCode}`;
        }

        publish({
          ...observation,
          state: completed ? 'completed' : 'aborted',
          statusCode,
          durationMs: Math.round((performance.now() - started) * 10) / 10,
          ...(errorMessage ? { errorMessage: errorMessage.slice(0, 512) } : {}),
          ...(ctx.outbound.length > 0 ? { outbound: ctx.outbound.slice(0, MAX_OUTBOUND_PER_REQUEST) } : {}),
        });
      };

      response.once('finish', finish);
      response.once('close', finish);
      publish(observation);
    } catch {
      // Never throw into user request handling
    }
  };

  const onClientStart = (message: unknown) => {
    try {
      const ctx = als.getStore();
      if (!ctx) return;
      const { request: clientReq } = message as { request: ClientRequest & { port?: number; host?: string } };
      if (!clientReq) return;

      const hostHeader = String(clientReq.getHeader?.('host') || (clientReq as any).host || '');
      const port = (clientReq as any).port ?? (clientReq as any).socket?.remotePort;
      if (isIgnoredTarget(hostHeader, port, ignoredPort)) return;

      const rawPath = String(clientReq.path || '/');
      const target = formatPeerTarget(hostHeader || 'external-service', port);
      const pending: PendingOutbound = {
        id: randomUUID(),
        ctx,
        target,
        method: String(clientReq.method || 'GET').toUpperCase(),
        path: rawPath.split(/[?#]/, 1)[0] || '/',
        startedAt: Date.now(),
        startedPerf: performance.now(),
        statusCode: null,
        finished: false,
      };
      pendingHttpClient.set(clientReq, pending);

      // Capture response status code when response arrives
      clientReq.once('response', (res: IncomingMessage) => {
        pending.statusCode = res.statusCode ?? null;
      });
    } catch {
      // Ignore capture errors
    }
  };

  const onClientError = (message: unknown) => {
    try {
      const { request: clientReq, error } = message as { request: ClientRequest; error?: Error & { code?: string } };
      const pending = clientReq ? pendingHttpClient.get(clientReq) : undefined;
      if (!pending) return;
      const msg = error?.code ? `${error.code}: ${error.message}` : (error?.message || 'Outbound request failed');
      recordOutbound(pending, pending.statusCode, msg);
    } catch {
      // Ignore capture errors
    }
  };

  const onClientResponseFinish = (message: unknown) => {
    try {
      const { request: clientReq, response: clientRes } = message as {
        request: ClientRequest;
        response?: IncomingMessage;
      };
      const pending = clientReq ? pendingHttpClient.get(clientReq) : undefined;
      if (!pending) return;
      const statusCode = clientRes?.statusCode ?? pending.statusCode;
      recordOutbound(pending, statusCode, null);
    } catch {
      // Ignore capture errors
    }
  };

  const onUndiciCreate = (message: unknown) => {
    try {
      const ctx = als.getStore();
      if (!ctx) return;
      const { request: undiciReq } = message as {
        request?: { origin?: string; path?: string; method?: string };
      };
      if (!undiciReq) return;

      let host = 'external-service';
      let port: string | undefined;
      if (undiciReq.origin) {
        try {
          const parsed = new URL(undiciReq.origin);
          host = parsed.hostname;
          port = parsed.port || undefined;
        } catch {
          host = undiciReq.origin;
        }
      }
      if (isIgnoredTarget(host, port, ignoredPort)) return;

      const rawPath = String(undiciReq.path || '/');
      const pending: PendingOutbound = {
        id: randomUUID(),
        ctx,
        target: formatPeerTarget(host, port),
        method: String(undiciReq.method || 'GET').toUpperCase(),
        path: rawPath.split(/[?#]/, 1)[0] || '/',
        startedAt: Date.now(),
        startedPerf: performance.now(),
        statusCode: null,
        finished: false,
      };
      pendingUndici.set(undiciReq, pending);
    } catch {
      // Ignore capture errors
    }
  };

  const onUndiciHeaders = (message: unknown) => {
    try {
      const { request: undiciReq, response } = message as {
        request?: object;
        response?: { statusCode?: number };
      };
      const pending = undiciReq ? pendingUndici.get(undiciReq) : undefined;
      if (!pending) return;
      pending.statusCode = response?.statusCode ?? null;
    } catch {
      // Ignore capture errors
    }
  };

  const onUndiciTrailers = (message: unknown) => {
    try {
      const { request: undiciReq } = message as { request?: object };
      const pending = undiciReq ? pendingUndici.get(undiciReq) : undefined;
      if (!pending) return;
      recordOutbound(pending, pending.statusCode, null);
    } catch {
      // Ignore capture errors
    }
  };

  const onUndiciError = (message: unknown) => {
    try {
      const { request: undiciReq, error } = message as {
        request?: object;
        error?: Error & { code?: string; cause?: { code?: string; message?: string } };
      };
      const pending = undiciReq ? pendingUndici.get(undiciReq) : undefined;
      if (!pending) return;
      const code = error?.code || error?.cause?.code;
      const detail = error?.cause?.message || error?.message || 'Fetch failed';
      const msg = code ? `${code}: ${detail}` : detail;
      recordOutbound(pending, pending.statusCode, msg);
    } catch {
      // Ignore capture errors
    }
  };

  subscribe(requestStartChannel, onRequest);
  subscribe(clientStartChannel, onClientStart);
  subscribe(clientErrorChannel, onClientError);
  subscribe(clientResponseFinishChannel, onClientResponseFinish);
  subscribe(undiciCreateChannel, onUndiciCreate);
  subscribe(undiciHeadersChannel, onUndiciHeaders);
  subscribe(undiciTrailersChannel, onUndiciTrailers);
  subscribe(undiciErrorChannel, onUndiciError);

  return () => {
    unsubscribe(requestStartChannel, onRequest);
    unsubscribe(clientStartChannel, onClientStart);
    unsubscribe(clientErrorChannel, onClientError);
    unsubscribe(clientResponseFinishChannel, onClientResponseFinish);
    unsubscribe(undiciCreateChannel, onUndiciCreate);
    unsubscribe(undiciHeadersChannel, onUndiciHeaders);
    unsubscribe(undiciTrailersChannel, onUndiciTrailers);
    unsubscribe(undiciErrorChannel, onUndiciError);
    if (emitPatched) {
      http.Server.prototype.emit = originalEmit;
    }
  };
}
