import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { PrismaInstrumentation } from '@prisma/instrumentation';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function getAutoInstrumentations(): any[] {
  return [
    getNodeAutoInstrumentations({
      '@opentelemetry/instrumentation-http': {
        ignoreIncomingRequestHook: (req) => {
          const rawUrl = req.url || '/';
          let pathname: string;
          try {
            pathname = new URL(rawUrl, 'http://localhost').pathname;
          } catch {
            pathname = rawUrl.split(/[?#]/, 1)[0] || '/';
          }
          return (
            pathname === '/health' ||
            pathname.startsWith('/health/') ||
            pathname === '/metrics' ||
            pathname.startsWith('/metrics/')
          );
        },
        ignoreOutgoingRequestHook: (req) => {
          const skipPort = process.env.BACKENDBHAI_INSPECTOR_PORT;
          if (!skipPort) return false;
          const host = String(req.hostname || req.host || '').split(':')[0].toLowerCase();
          const port = String(req.port || '');
          return LOOPBACK_HOSTS.has(host) && port === skipPort;
        },
      },
      '@opentelemetry/instrumentation-fs': {
        enabled: false,
      }
    }),
    new PrismaInstrumentation()
  ];
}
