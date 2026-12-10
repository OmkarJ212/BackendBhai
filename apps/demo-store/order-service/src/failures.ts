import { trace, SpanStatusCode } from '@opentelemetry/api';

export interface OrderItem {
  id: string;
  name?: string;
  qty: number;
  price: number;
}

export interface Queryable {
  query(sql: string, params?: any[]): Promise<any>;
}

let requestCounter = 0;

/**
 * S-07: Injects a 3-second database delay for orders containing >10 items.
 * Generates a visible 3s DB span in the trace waterfall.
 */
export async function maybeInjectOrderDelay(
  items: OrderItem[],
  db?: Queryable,
  simulationHeaders: Record<string, string | undefined> = {}
): Promise<void> {
  const forceHeavy = simulationHeaders['x-simulate-heavy-order'] === 'true';
  if (forceHeavy || (items && items.length > 10)) {
    console.log(`[FailureInjection:OrderService] Order has ${items.length} items (> 10). Executing SELECT pg_sleep(3)...`);
    if (db && typeof db.query === 'function') {
      await db.query('SELECT pg_sleep(3)');
    } else {
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
  }
}

/**
 * S-07: Simulates a cache miss/failure on every 30th request.
 * Forces the caller to fallback to the database.
 */
export async function maybeInjectCacheMiss<T>(
  sessionId: string,
  fetchFromCache: () => Promise<T | null>,
  simulationHeaders: Record<string, string | undefined> = {}
): Promise<T | null> {
  requestCounter++;
  if (simulationHeaders['x-simulate-cache-miss'] === 'true' || requestCounter % 30 === 0) {
    console.warn(`[FailureInjection:OrderService] Request #${requestCounter}: Forcing Redis cache miss / error fallback.`);
    const tracer = trace.getTracer('order-service');
    return tracer.startActiveSpan('redis.get', (span) => {
      span.setAttribute('db.system', 'redis');
      span.setAttribute('db.operation', 'GET');
      span.setAttribute('db.redis.key', `cart:${sessionId}`);
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'Redis cache miss / fallback' });
      span.end();
      return null;
    });
  }
  return fetchFromCache();
}
