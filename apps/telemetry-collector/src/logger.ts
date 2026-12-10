import { trace } from '@opentelemetry/api';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

let patched = false;

const originalConsoleLog = console.log.bind(console);
const originalConsoleWarn = console.warn.bind(console);
const originalConsoleError = console.error.bind(console);
const originalConsoleDebug = console.debug.bind(console);

function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    const result = JSON.stringify(value, (_key, val: unknown) => {
      if (typeof val === 'bigint') {
        return val.toString();
      }
      if (typeof val === 'object' && val !== null) {
        if (seen.has(val)) {
          return '[Circular]';
        }
        seen.add(val);
      }
      return val;
    });
    return result ?? String(value);
  } catch {
    return '"[Unserializable]"';
  }
}

/**
 * Creates a trace-context aware logger function object matching dev1.md §6.4.
 */
export function createLogger(serviceName: string = process.env.SERVICE_NAME || 'unknown-service') {
  return {
    info(message: string, meta?: Record<string, unknown>) {
      const spanContext = trace.getActiveSpan()?.spanContext();
      const logPayload = {
        ...meta,
        level: 'info',
        message,
        service: serviceName,
        service_name: serviceName,
        trace_id: spanContext?.traceId ?? null,
        span_id: spanContext?.spanId ?? null,
        timestamp: new Date().toISOString(),
      };
      originalConsoleLog(safeStringify(logPayload));
    },
    error(message: string, error?: Error, meta?: Record<string, unknown>) {
      const spanContext = trace.getActiveSpan()?.spanContext();
      const logPayload = {
        ...meta,
        level: 'error',
        message,
        service: serviceName,
        service_name: serviceName,
        trace_id: spanContext?.traceId ?? null,
        span_id: spanContext?.spanId ?? null,
        timestamp: new Date().toISOString(),
        error: error ? { name: error.name, message: error.message, stack: error.stack } : undefined,
      };
      originalConsoleError(safeStringify(logPayload));
    },
    warn(message: string, meta?: Record<string, unknown>) {
      const spanContext = trace.getActiveSpan()?.spanContext();
      const logPayload = {
        ...meta,
        level: 'warn',
        message,
        service: serviceName,
        service_name: serviceName,
        trace_id: spanContext?.traceId ?? null,
        span_id: spanContext?.spanId ?? null,
        timestamp: new Date().toISOString(),
      };
      originalConsoleWarn(safeStringify(logPayload));
    },
    debug(message: string, meta?: Record<string, unknown>) {
      const spanContext = trace.getActiveSpan()?.spanContext();
      const logPayload = {
        ...meta,
        level: 'debug',
        message,
        service: serviceName,
        service_name: serviceName,
        trace_id: spanContext?.traceId ?? null,
        span_id: spanContext?.spanId ?? null,
        timestamp: new Date().toISOString(),
      };
      originalConsoleDebug(safeStringify(logPayload));
    }
  };
}

/**
 * Monkey-patches native console logging methods (log, info, warn, error)
 * to output structured JSON logs injected with active OpenTelemetry trace_id and span_id.
 */
export function patchConsoleLogs(serviceName: string = process.env.SERVICE_NAME || 'unknown-service'): void {
  if (patched) {
    return;
  }

  const logger = createLogger(serviceName);

  console.log = (...args: unknown[]) => {
    const msg = args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ');
    logger.info(msg);
  };

  console.info = (...args: unknown[]) => {
    const msg = args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ');
    logger.info(msg);
  };

  console.warn = (...args: unknown[]) => {
    const msg = args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ');
    logger.warn(msg);
  };

  console.error = (...args: unknown[]) => {
    const errArg = args.find((a) => a instanceof Error) as Error | undefined;
    const msg = args.map((arg) => (arg instanceof Error ? arg.message : typeof arg === 'string' ? arg : safeStringify(arg))).join(' ');
    logger.error(msg, errArg);
  };

  console.debug = (...args: unknown[]) => {
    const msg = args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ');
    logger.debug(msg);
  };

  patched = true;
  originalConsoleLog(safeStringify({
    timestamp: new Date().toISOString(),
    service: serviceName,
    service_name: serviceName,
    level: 'info',
    message: `[Logger] Console monkey-patching initialized for service "${serviceName}"`,
    trace_id: null,
    span_id: null,
  }));
}
