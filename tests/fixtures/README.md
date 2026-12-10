# OTLP Mock Fixtures

Pre-built OTLP/JSON `ExportTraceServiceRequest` payloads for testing `devtools-core`'s OTLP receiver (`POST /v1/traces` or `POST /api/v1/telemetry/traces`) without running the demo services.

## Usage

```bash
# Successful order flow (4 services, PostgreSQL, Redis, external HTTP)
curl -X POST http://localhost:4001/v1/traces -H "Content-Type: application/json" -d @tests/fixtures/otlp-trace-successful-order.json

# Failed payment (503 from mock-payment-api)
curl -X POST http://localhost:4001/v1/traces -H "Content-Type: application/json" -d @tests/fixtures/otlp-trace-failed-payment.json

# Slow payment (5s delay from mock-payment-api)
curl -X POST http://localhost:4001/v1/traces -H "Content-Type: application/json" -d @tests/fixtures/otlp-trace-slow-payment.json

# Slow DB (3s pg_sleep)
curl -X POST http://localhost:4001/v1/traces -H "Content-Type: application/json" -d @tests/fixtures/otlp-trace-slow-db.json
```

## Fixture Coverage

| File | Trace ID | Services | Scenario |
| :--- | :--- | :--- | :--- |
| `otlp-trace-successful-order.json` | `5b8eff...` | `api-gateway`, `auth-service`, `order-service`, `payment-service` | Happy path + DB/Redis/external spans |
| `otlp-trace-failed-payment.json` | `aabbcc...` | `api-gateway`, `payment-service` | Downstream 503 failure |
| `otlp-trace-slow-payment.json` | `deadbe...` | `api-gateway`, `payment-service` | 5s slow external call |
| `otlp-trace-slow-db.json` | `cafeba...` | `order-service` | 3s slow DB query |
