import path from 'node:path';
import { isMainThread } from 'node:worker_threads';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { Resource } from '@opentelemetry/resources';
import { SemanticResourceAttributes } from '@opentelemetry/semantic-conventions';
import { getAutoInstrumentations } from './instrumentations';
import { createExporter } from './exporter';
import { resolveConfig } from './config';
import { startEmbeddedBackend } from './embedded';

const SDK_GUARD_SYMBOL = Symbol.for('backendbhai.sdk.started');
const WRAPPER_ENTRY_SCRIPTS = new Set([
  'npm-cli.js',
  'npx-cli.js',
  'pnpm.cjs',
  'pnpm.js',
  'yarn.js',
  'yarnpkg.js',
  'corepack.js',
  'tsc.js',
  'nodemon.js',
  'concurrently.js',
]);

function isPackageManagerWrapper(): boolean {
  if (process.env.BACKENDBHAI_CLI !== '1') return false;
  const entry = process.argv[1] ? path.basename(process.argv[1]).toLowerCase() : '';
  return WRAPPER_ENTRY_SCRIPTS.has(entry);
}

let sdkInstance: NodeSDK | null = null;

export function startInstrumentation() {
  if (!isMainThread || sdkInstance || (globalThis as any)[SDK_GUARD_SYMBOL]) {
    return;
  }
  if (isPackageManagerWrapper()) {
    return;
  }
  (globalThis as any)[SDK_GUARD_SYMBOL] = true;

  const config = resolveConfig();

  if (config.embedded) {
    if (process.env.BACKENDBHAI_INSPECTOR_INGEST && process.env.BACKENDBHAI_INSPECTOR_TOKEN) return;
    startEmbeddedBackend(config).catch((err: Error) => {
      console.warn(`[BackendBhai] Local inspector unavailable: ${err.message}`);
    });
    return;
  }

  console.log(`[BackendBhai] Instrumentation starting for "${config.serviceName}"`);
  const exporter = createExporter(config);
  
  sdkInstance = new NodeSDK({
    resource: new Resource({
      [SemanticResourceAttributes.SERVICE_NAME]: config.serviceName,
    }),
    traceExporter: exporter,
    instrumentations: getAutoInstrumentations(),
  });

  try {
    sdkInstance.start();
    console.log('[BackendBhai] Auto-instrumentation activated');
  } catch (err) {
    console.error('[BackendBhai] Error starting instrumentation:', err);
  }

  // Graceful shutdown
  let isShuttingDown = false;
  const shutdown = (signal: NodeJS.Signals, listener: () => void) => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;
    const hasOtherListeners = process.listenerCount(signal) > 1;
    const finish = () => {
      if (!hasOtherListeners) {
        process.removeListener(signal, listener);
        if (process.platform === 'win32') {
          process.exit(signal === 'SIGINT' ? 130 : 143);
        }
        try {
          process.kill(process.pid, signal);
        } catch {
          process.exit(signal === 'SIGINT' ? 130 : 143);
        }
      }
    };
    if (sdkInstance) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          console.warn('[BackendBhai] Telemetry shutdown timed out after 3000ms');
          resolve();
        }, 3000);
        timer.unref?.();
      });
      Promise.race([
        sdkInstance.shutdown()
          .then(() => console.log('[BackendBhai] Instrumentation shut down successfully'))
          .catch((err) => console.error('[BackendBhai] Error shutting down instrumentation', err)),
        timeout
      ]).finally(() => {
        if (timer) clearTimeout(timer);
        finish();
      });
    } else {
      finish();
    }
  };

  const onSigterm = () => shutdown('SIGTERM', onSigterm);
  const onSigint = () => shutdown('SIGINT', onSigint);

  process.on('SIGTERM', onSigterm);
  process.on('SIGINT', onSigint);
}
