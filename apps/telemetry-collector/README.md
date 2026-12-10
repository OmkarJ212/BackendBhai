# `@backendbhai/telemetry-collector` (`apps/telemetry-collector`)

Shared OpenTelemetry instrumentation library for the demo services plus the OpenTelemetry Collector configuration.

## Contents

- `src/tracing.ts` — NodeSDK OTel setup exporting OTLP HTTP (`:4318/v1/traces`) with W3C Trace Context propagation.
- `src/logger.ts` — Trace-context-aware structured JSON logger (`trace_id`, `span_id`).
- `src/middleware/bodyCapture.ts` — Express middleware capturing redacted request/response headers and bodies onto span attributes (`custom.http.*`).
- `otel-collector-config.yaml` (mirrored in `infrastructure/otel-collector-config.yaml`) — OTel Collector Contrib pipeline:
  - **Receivers**: OTLP gRPC (`0.0.0.0:4317`) and OTLP HTTP (`0.0.0.0:4318`)
  - **Processors**: `memory_limiter`, `transform` (redacts `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-auth-token` to `**REDACTED**`), `batch` (`500ms`, `100` spans)
  - **Exporters**: `otlphttp/devtools` → `http://devtools-core:4001` (JSON, uncompressed) and `debug`

## Syncing Changes to Demo Services

After editing files in `src/`, rebuild and sync the compiled copies into all 7 demo services:

```sh
pnpm --filter @backendbhai/telemetry-collector build
node scripts/sync-telemetry.js
node scripts/sync-telemetry.js --check
```
