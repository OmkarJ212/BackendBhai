import type { OutboundObservation, RequestObservation, TargetKind } from './types';

const VALID_KINDS = new Set<TargetKind>(['gateway', 'service', 'database', 'cache', 'queue', 'external']);

function parseOutbound(raw: unknown): OutboundObservation[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: OutboundObservation[] = [];
  for (const item of raw.slice(0, 64)) {
    if (!item || typeof item !== 'object') continue;
    const { id, target, targetKind, method, path, startedAt, durationMs, statusCode, status, errorMessage } =
      item as Record<string, unknown>;
    if (typeof id !== 'string' || id.length > 64) continue;
    if (typeof target !== 'string' || !target || target.length > 128) continue;
    if (typeof method !== 'string' || method.length > 20) continue;
    if (typeof path !== 'string' || path.length > 1024) continue;
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) continue;
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) continue;
    if (statusCode !== null && (typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 999)) {
      continue;
    }
    const kind: TargetKind = typeof targetKind === 'string' && VALID_KINDS.has(targetKind as TargetKind)
      ? (targetKind as TargetKind)
      : 'external';
    out.push({
      id,
      target,
      targetKind: kind,
      method,
      path: path.split(/[?#]/, 1)[0],
      startedAt,
      durationMs,
      statusCode,
      status: status === 'error' ? 'error' : 'ok',
      errorMessage: typeof errorMessage === 'string' ? errorMessage.slice(0, 512) : null,
    });
  }
  return out.length > 0 ? out : undefined;
}

export function parseObservation(value: unknown): RequestObservation | undefined {
  if (!value || typeof value !== 'object') return;
  const { id, service, method, path, startedAt, state, statusCode, durationMs, errorMessage, outbound } =
    value as Record<string, unknown>;
  if (typeof id !== 'string' || !/^[\da-f-]{16,64}$/i.test(id)) return;
  if (typeof service !== 'string' || service.length > 128) return;
  if (typeof method !== 'string' || method.length > 20) return;
  if (typeof path !== 'string' || path.length > 1024) return;
  if (typeof startedAt !== 'number' || !Number.isSafeInteger(startedAt) || startedAt < 0 || startedAt > 8.64e15) return;
  if (state !== 'pending' && state !== 'completed' && state !== 'aborted') return;
  if (statusCode !== null && (typeof statusCode !== 'number' || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 999)) return;
  if (durationMs !== null && (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)) return;
  if (state === 'pending' ? statusCode !== null || durationMs !== null : durationMs === null) return;

  const parsedOutbound = parseOutbound(outbound);
  return {
    id,
    service,
    method,
    path: path.split(/[?#]/, 1)[0],
    startedAt,
    state,
    statusCode,
    durationMs,
    ...(typeof errorMessage === 'string' && errorMessage ? { errorMessage: errorMessage.slice(0, 512) } : {}),
    ...(parsedOutbound ? { outbound: parsedOutbound } : {}),
  };
}

export class RequestStore {
  private readonly requests = new Map<string, RequestObservation>();

  constructor(private readonly limit = 500) {}

  accept(request: RequestObservation): boolean {
    const previous = this.requests.get(request.id);
    if (previous && (previous.state !== 'pending' || request.state === 'pending')) return false;
    if (!previous && request.state !== 'pending') return false;

    this.requests.set(request.id, request);
    if (this.requests.size > this.limit) this.requests.delete(this.requests.keys().next().value!);
    return true;
  }

  /**
   * Accepts completed traces arriving from OTLP `/v1/traces` (merging outbound hops if a
   * multi-batch trace arrives across multiple exports).
   */
  acceptOtlp(request: RequestObservation): boolean {
    const previous = this.requests.get(request.id);
    if (previous) {
      const mergedOutbound = [...(previous.outbound || []), ...(request.outbound || [])].slice(0, 64);
      const merged: RequestObservation = {
        ...previous,
        ...request,
        durationMs: Math.max(previous.durationMs ?? 0, request.durationMs ?? 0),
        errorMessage: previous.errorMessage || request.errorMessage || null,
        ...(mergedOutbound.length > 0 ? { outbound: mergedOutbound } : {}),
      };
      this.requests.set(request.id, merged);
      return true;
    }
    this.requests.set(request.id, request);
    if (this.requests.size > this.limit) this.requests.delete(this.requests.keys().next().value!);
    return true;
  }

  snapshot(): RequestObservation[] {
    return [...this.requests.values()].reverse();
  }

  get(id: string): RequestObservation | undefined {
    return this.requests.get(id);
  }
}
