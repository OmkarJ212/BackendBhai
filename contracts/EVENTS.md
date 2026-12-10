# BackendBhai — Real-Time Event Contract

> **Version:** v1  
> **Standalone Server:** WebSocket `ws://localhost:4001/ws` (`apps/devtools-core/src/ws/handler.ts`)  
> **Local Inspector (`@backendbhai/instrument`):** Server-Sent Events `GET /api/local/events` (`packages/instrumentation/src/local/server.ts`)

---

## 1. Standalone WebSocket (`GET /ws`)

### Envelope
```json
{
  "type": "connected | new_request | trace_update",
  "data": {},
  "timestamp": "2026-12-10T18:00:00.000Z"
}
```

### Server → Client Events

| Event | Payload (`data`) | When Emitted |
| :--- | :--- | :--- |
| `connected` | `{ serverVersion: "0.1.0", activeConnections: number }` | Immediately on connection |
| `new_request` | `RequestSummary` (`traceId`, `method`, `path`, `statusCode`, `durationMs`, `timestamp`, `services`, `rootService`, `hasError`) | When a new trace is ingested via OTLP |
| `trace_update` | `RequestSummary` (same shape as `new_request`) | When additional spans update a trace subscribed to by the client |

### Client → Server Messages

| Message | Format | Behavior |
| :--- | :--- | :--- |
| Heartbeat | Plain text `"ping"` | Server replies plain text `"pong"` |
| Subscribe | `{ "type": "subscribe_trace", "data": { "traceId": "..." } }` | Registers client for `trace_update` on that trace |
| Unsubscribe | `{ "type": "unsubscribe_trace", "data": { "traceId": "..." } }` | Removes subscription |

### Wire Compatibility
`new_request` and `trace_update` payloads share the exact `camelCase` `RequestSummary` shape returned by `GET /api/v1/requests`, so `apps/devtools-ui` merges live frames directly into the Traffic Rail without translation.

---

## 2. Local Inspector SSE (`GET /api/local/events`)

Used automatically when `apps/devtools-ui` runs inside `@backendbhai/instrument` (`<meta name="backendbhai-mode" content="local">`):

- Enforces loopback `Host`/`Origin` validation (`127.0.0.1`, `localhost`, `[::1]`).
- Emits JSON SSE `data:` frames:
  - `{ "type": "connected" }` on initial stream open
  - `{ "type": "request", "data": RequestSummary }` on every request state transition (`pending` → `completed` / `aborted`) or OTLP trace ingest (`POST /v1/traces`)
