import fs from 'fs';
import path from 'path';

export interface BackendBhaiConfig {
  serviceName: string;
  port: number;
  collectorPort: number;
  embedded: boolean;
}

function detectServiceName(): string {
  // 1. Env vars
  if (process.env.BACKENDBHAI_SERVICE_NAME) return process.env.BACKENDBHAI_SERVICE_NAME;
  if (process.env.OTEL_SERVICE_NAME) return process.env.OTEL_SERVICE_NAME;

  // 2. Nearest package.json
  try {
    let currentDir = process.cwd();
    while (currentDir !== path.parse(currentDir).root) {
      const pkgPath = path.join(currentDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.name) return pkg.name;
      }
      currentDir = path.dirname(currentDir);
    }
  } catch (err) {
    // Ignore errors reading package.json
  }

  // 3. Fallback
  return 'unknown-service';
}

function parsePort(envName: string, defaultPort: number): number {
  const raw = process.env[envName];
  if (raw === undefined || raw === '') {
    return defaultPort;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    console.warn(`[BackendBhai] Invalid ${envName}="${raw}" (expected integer 0..65535). Falling back to ${defaultPort}.`);
    return defaultPort;
  }
  return parsed;
}

export function resolveConfig(): BackendBhaiConfig {
  const remoteEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const embedded = process.env.BACKENDBHAI_EMBEDDED === 'true' ||
    (process.env.BACKENDBHAI_EMBEDDED !== 'false' && !remoteEndpoint);

  return {
    serviceName: detectServiceName(),
    port: parsePort('BACKENDBHAI_PORT', 0),
    collectorPort: parsePort('BACKENDBHAI_COLLECTOR_PORT', 4318),
    embedded,
  };
}
