# BackendBhai — Telemetry Contract

> **Version:** v1  
> **Protocol:** OpenTelemetry OTLP (HTTP `:4318`, gRPC `:4317`) + W3C Trace Context (`traceparent`)

---

## 1. Ingestion Pipelines

### Standalone Platform
```text
App / Service ──(OTLP HTTP :4318 or gRPC :4317)──► OTel Collector ──(otlphttp JSON)──► devtools-core (:4001/v1/traces) ──► PostgreSQL
```
- `apps/devtools-core` accepts both **OTLP/JSON** (`application/json`) and **OTLP/Protobuf** (`application/x-protobuf`) on `POST /v1/traces` and `POST /api/v1/telemetry/traces`.
- Demo services export OTLP HTTP directly to `http://otel-collector:4318/v1/traces`.

### Local Inspector (`@backendbhai/instrument`)
- **Lite mode (default)**: Intercepts Node.js `http`/`https` servers and outbound `http`/`https`/`fetch` (`undici`) calls directly into the loopback inspector (in-memory ring buffer, latest 500 traces).
- **Deep mode (`--deep`) / Multi-service (`--connect <url>`)**: Runs `@opentelemetry/auto-instrumentations-node` + `@prisma/instrumentation` and exports OTLP/JSON directly to `http://127.0.0.1:<port>/v1/traces`.

---

## 2. Span Classification & Target Resolution

Shared rules implemented in `apps/devtools-core/src/services/path-normalizer.ts` and `packages/instrumentation/src/local/otlp-local.ts`:

- **Low-level network noise excluded**: `dns.*`, `tcp.connect`, `tls.connect`, `net.connect`, `ipc.connect`, and unattributed client spans.
- **Node kinds (`gateway` | `service` | `database` | `cache` | `queue` | `external`)** are derived solely from span attributes & call graph structure (never hardcoded service names):
  - `db.system` / `db.system.name` → `cache` (`redis`, `memcached`, `valkey`, `hazelcast`) or `database` (with DB name inferred across sibling spans and bare DB nodes coalesced).
  - `messaging.system` → `queue`.
  - Cloud database hosts/RPCs (`firestore.googleapis.com`, `spanner.googleapis.com`, `datastore.googleapis.com`, `bigtable.googleapis.com`, `*.firebaseio.com`, `dynamodb.*.amazonaws.com`, `*.documents.azure.com`, `*.mongodb.net`) → `database`.
  - Loopback peers preserve `host:port` so local services don't collide.
- **Operation formatting**:
  - HTTP: `<METHOD> <normalized-route>` (UUIDs → `:uuid`, numeric/hex IDs → `:id`).
  - SQL/DB: `<OP> <table>` or `<db.system> <op>`.
  - gRPC/RPC: `GRPC <ShortService>/<Method>` (e.g., `GRPC Firestore/RunQuery`).

---

## 3. Body Capture & Trace-Aware Logging (`apps/telemetry-collector`)

- `bodyCapture.ts` captures request/response headers and bodies (up to 64 KB) into `custom.http.request.headers`, `custom.http.request.body`, `custom.http.response.headers`, `custom.http.response.body`.
- `logger.ts` emits structured JSON logs with active `trace_id` and `span_id` from `@opentelemetry/api`.
- Rebuild and sync after edits: `pnpm --filter @backendbhai/telemetry-collector build && node scripts/sync-telemetry.js`.

---

## 4. Defense-in-Depth Redaction

Sensitive data is redacted across all three layers:

1. **Middleware (`apps/telemetry-collector/src/middleware/bodyCapture.ts`)**: Strips sensitive headers and body keys before attaching span attributes.
2. **OTel Collector (`infrastructure/otel-collector-config.yaml`)**: `transform` processor replaces `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, and `x-auth-token` span attributes with `**REDACTED**`.
3. **DevTools Core (`apps/devtools-core/src/services/redactor.ts`)**: Redacts sensitive headers, JSON/text/Buffer request & response bodies (`password`, `token`, `secret`, `credit_card`, `ssn`), URL query parameters (`token`, `api_key`, `password`, `secret`, `access_token`, `refresh_token`, etc.), and span attributes before PostgreSQL storage.
