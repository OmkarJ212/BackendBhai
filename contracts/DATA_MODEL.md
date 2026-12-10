# BackendBhai — Data Model Contract

> **Version:** v1  
> **Database Engine:** PostgreSQL 16 (host port `5433`, container port `5432`)  
> **Source of Truth:** `apps/devtools-core/src/db/migrations/001`–`005` (reference copy in `db/devtools/` and `infrastructure/db/`).

---

## 1. DevTools Database (`devtools`)

Applied automatically at startup by `apps/devtools-core/src/db/migrate.ts`:

### `traces` (`001_initial.sql`, `004_trace_summary_priority.sql`)
- `id VARCHAR(32) PRIMARY KEY` — 32-char hex OTel Trace ID
- `root_service VARCHAR(128)`, `method VARCHAR(16)`, `path VARCHAR(1024)`
- `status VARCHAR(16)` (`ok` | `error`), `status_code INTEGER`
- `start_time BIGINT`, `end_time BIGINT`, `duration_ms BIGINT`
- `services TEXT[]` — GIN-indexed array of participating services
- `request_headers JSONB`, `request_body TEXT`, `response_headers JSONB`, `response_body TEXT`
- `request_size INTEGER`, `response_size INTEGER`
- `summary_priority SMALLINT NOT NULL DEFAULT 1` (`004`) — prioritizes root server spans over client/child spans
- `created_at TIMESTAMPTZ DEFAULT NOW()`

### `spans` (`001_initial.sql`)
- `id VARCHAR(16) PRIMARY KEY`, `trace_id VARCHAR(32) REFERENCES traces(id) ON DELETE CASCADE`, `parent_span_id VARCHAR(16)`
- `service_name VARCHAR(128)`, `operation_name VARCHAR(512)`, `span_type VARCHAR(16)` (`server` | `client` | `internal` | `producer` | `consumer`)
- `start_time BIGINT`, `end_time BIGINT`, `duration_ms BIGINT`
- `status VARCHAR(16)`, `status_message TEXT`, `attributes JSONB` (GIN-indexed)
- `depth INTEGER`, `order_index INTEGER`

### `span_events` (`001_initial.sql`)
- `id SERIAL PRIMARY KEY`, `span_id VARCHAR(16) REFERENCES spans(id) ON DELETE CASCADE`, `name VARCHAR(256)`, `timestamp BIGINT`, `attributes JSONB`

### `log_events` (`001_initial.sql`)
- `id SERIAL PRIMARY KEY`, `trace_id VARCHAR(32)`, `span_id VARCHAR(16)`, `service_name VARCHAR(128)`
- `level VARCHAR(16)`, `message TEXT` (FTS GIN-indexed), `attributes JSONB`, `"timestamp" TIMESTAMPTZ`

### `services` (`001_initial.sql`, `002_service_kind.sql`)
- `name VARCHAR(128) PRIMARY KEY`, `kind VARCHAR(32)` (`002`: `gateway` | `service` | `database` | `cache` | `queue` | `external`)
- `first_seen TIMESTAMPTZ`, `last_seen TIMESTAMPTZ`

### `service_dependencies` (`001_initial.sql`)
- `source_service VARCHAR(128)`, `target_service VARCHAR(128)`, `dependency_type VARCHAR(32)`, `call_count INTEGER`, `last_seen TIMESTAMPTZ`

### `replay_sessions` (`001_initial.sql`)
- `id UUID PRIMARY KEY`, `original_trace_id VARCHAR(32)`, `new_trace_id VARCHAR(32)`
- `status VARCHAR(32)`, `overrides JSONB`, `result_status_code INTEGER`, `result_duration_ms INTEGER`, `result_body TEXT`, `error_message TEXT`, `created_at TIMESTAMPTZ`

### `discovered_endpoints` (`003_discovered_endpoints.sql`)
- `id SERIAL PRIMARY KEY`, `service_name VARCHAR(128)`, `method VARCHAR(16)`, `path VARCHAR(1024)` — `UNIQUE (service_name, method, path)`
- `source VARCHAR(16)` (`observed` | `spec` | `probe`), `base_url VARCHAR(1024)`
- `observation_count INTEGER`, `last_status_code INTEGER`, `last_duration_ms INTEGER`, `last_probed_at TIMESTAMPTZ`, `first_seen TIMESTAMPTZ`, `last_seen TIMESTAMPTZ`

### Key Performance Indexes (`005_performance_indexes.sql`)
- `idx_spans_type_service` on `spans(span_type, service_name)`
- `idx_spans_type_start_time` on `spans(span_type, start_time DESC)`
- `idx_log_events_trace_level` on `log_events(trace_id, level)`

---

## 2. Demo Ecommerce Database (`ecommerce`)

Initialized by `infrastructure/db/ecommerce/001_initial.sql` (used only by `apps/demo-store`):
- `users` (`id`, `email`, `name`, `created_at`)
- `products` (`id`, `name`, `price`, `stock`, `category`, `created_at`)
- `orders` (`id`, `user_id`, `status`, `total_amount`, `items`, `created_at`)
- `payments` (`id`, `order_id`, `amount`, `status`, `provider_ref`, `created_at`)
