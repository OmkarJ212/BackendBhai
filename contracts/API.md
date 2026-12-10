# BackendBhai — REST API Contract

> **Version:** v1  
> **Base URL (Standalone):** `http://localhost:4001`  
> **Wire Convention:** JSON payloads use `camelCase` (`traceId`, `durationMs`, `p95DurationMs`, `hasError`). TypeScript types live in `packages/shared/src/types.ts`.

---

## Health & Runtime Config

| Method | Path | Response |
| :--- | :--- | :--- |
| `GET` | `/health` | `200` `{ status: "ok", version, mode?, database? }` or `503` when DB unavailable |
| `GET` | `/api/v1/config` | `{ version, product: { name, baseUrl }, ingest: { otlpHttpUrl, otlpGrpcUrl, directOtlpPath }, features: { allowMutatingProbes }, serverTime }` |

---

## Requests, Traces & Waterfall

| Method | Path | Query Params / Notes |
| :--- | :--- | :--- |
| `GET` | `/api/v1/requests` | `page` (default `1`), `limit` (`1`–`100`, default `50`), `method`, `status` (`ok`, `error`, `2xx`–`5xx`, or exact code), `service`, `search`, `minDuration`, `maxDuration`, `sort` (`timestamp`\|`duration`\|`status`), `order` (`asc`\|`desc`). Returns `{ data: RequestSummary[], pagination: { page, limit, total, totalPages } }`. |
| `GET` | `/api/v1/requests/:id` | Full trace detail: `traceId`, `method`, `path`, `statusCode`, `durationMs`, `timestamp`, `rootService`, `services`, `requestHeaders`, `requestBody`, `responseHeaders`, `responseBody`, `spans`, `logs`, `dbQueries`, `externalCalls`. |
| `GET` | `/api/v1/traces/:id/waterfall` | Ordered waterfall timeline: `{ traceId, totalDurationMs, startTimestamp, spans[] }` with `spanId`, `parentSpanId`, `service`, `operation`, `kind`, `startOffsetMs`, `durationMs`, `percentageOfTotal`, `depth`, `order`, `status`, `statusCode`, `attributes`. |
| `GET` | `/api/v1/traces/:id/logs` | Correlated trace logs (`?level=`, `?service=`, `?search=`). Returns `{ traceId, logs[], total }`. |

---

## Topology, Trace Path & Node Inspection

| Method | Path | Query Params / Notes |
| :--- | :--- | :--- |
| `GET` | `/api/v1/topology` | `granularity=service\|endpoint` (default `service`), `window=<hours>` (e.g. `1`, `6`, `24`, `168`). Returns `{ data: { granularity?, nodes[], edges[] } }`. Nodes carry `id`, `label`, `kind` (`gateway`\|`service`\|`database`\|`cache`\|`queue`\|`external`), `serviceName?`, `spanCount`, `errorCount`, `avgDurationMs`, `p95DurationMs`. |
| `GET` | `/api/v1/traces/:traceId/path` | Per-service hops with `totalDurationMs`, `selfTimeMs`, `failureRole` (`root_cause`\|`propagated`\|`recovered`\|`ok`), `edges[]` (`source`, `target`, `operation`, `status`, `statusCode`, `durationMs`, `startOffsetMs?`, `errorMessage?`), `rootCauseNodeIds`, and `failureChain`. |
| `GET` | `/api/v1/traces/:traceId/node/:nodeId` | `?type=service\|endpoint`. Returns node summary, `outboundCalls[]`, `spans[]`, and `logs[]`. Supports uninstrumented leaf targets (DBs, caches, external APIs, gRPC services) and `service::operation` endpoint IDs. |
| `GET` | `/api/v1/traces/:traceId/summary` | Compact trace summary: service count, error count, duration totals, and per-service breakdown. |

---

## Discovery & Active Probing

| Method | Path | Body / Notes |
| :--- | :--- | :--- |
| `GET` | `/api/v1/discovery/endpoints` | Lists all `observed`, `spec`, and `probe` endpoints stored in `discovered_endpoints`. |
| `POST` | `/api/v1/discovery/openapi` | `{ serviceName, specUrl? \| spec? }` — imports OpenAPI 3 / Swagger endpoints (`source: "spec"`). |
| `POST` | `/api/v1/discovery/probe` | `{ baseUrl?, serviceName?, dryRun?, allowMutating? }` — executes safe (`GET`/`HEAD`/`OPTIONS`) probes by default. Non-safe methods return `403` unless server sets `ALLOW_MUTATING_PROBES=true` and request passes `allowMutating: true`. Link-local/metadata IPs are blocked unless `ALLOW_PRIVATE_URLS=true`. |

---

## Replay & Comparison

| Method | Path | Body / Notes |
| :--- | :--- | :--- |
| `POST` | `/api/v1/replay` | `{ traceId, overrides?: { path?, headers?, body? } }` — re-executes the captured HTTP request against the target origin (`PRODUCT_BASE_URL` fallback). Returns replay execution record (`replayId`, `status`, `statusCode`, `durationMs`, `responseBody`, `newTraceId`). |
| `GET` | `/api/v1/replay/:id` | Fetches a stored replay session by ID. |
| `GET` | `/api/v1/compare/:replayId` | Returns structured diff between original trace and replay (`statusCode`, `durationMs`, response headers/body). |

---

## Telemetry Ingestion

| Method | Path | Notes |
| :--- | :--- | :--- |
| `POST` | `/v1/traces` | OTLP HTTP trace receiver — accepts `application/json` and `application/x-protobuf`. |
| `POST` | `/api/v1/telemetry/traces` | Alias for `POST /v1/traces`. |
| `POST` | `/v1/logs` | OTLP HTTP log receiver stub (`{ partialSuccess: null }`). |

---

## Local Inspector Subset (`@backendbhai/instrument`)

When running in zero-DB local mode (`npx backendbhai`), the loopback server exposes:
- `GET /api/v1/requests`
- `GET /api/v1/topology?granularity=service|endpoint`
- `GET /api/v1/traces/:traceId/path`
- `GET /api/v1/traces/:traceId/node/:nodeId`
- `GET /api/local/events` (SSE stream)
- `POST /v1/traces` (OTLP/JSON ingest for `--deep` and `--connect`)
- `POST /api/local/ingest` (internal loopback token-authenticated capture endpoint)

---

## Error Format

Errors return structured JSON (`{ error: { code, message } }` or `{ error: string }`):
- `400` Bad Request · `403` Forbidden (origin/SSRF/mutating-probe guard) · `404` Not Found · `500` Internal Error · `503` Service Unavailable (database offline)
