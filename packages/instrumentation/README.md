# `@backendbhai/instrument` — Local Request Inspector & OTel Wrapper

Zero-config local request inspector and OpenTelemetry wrapper for Node.js (`>= 20`). Starts the **System Topology Graph** on loopback (`127.0.0.1`), captures live requests and outbound calls, and requires no Docker or database.

> Full multi-service and standalone setup guide: [../../SETUP_GUIDE.md](../../SETUP_GUIDE.md)

## Install

From the prebuilt release:
```sh
npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
```

Or pack from a local BackendBhai checkout:
```sh
pnpm -r build
cd packages/instrumentation && npm pack
npm install --save-dev /path/to/backendbhai-instrument-0.1.1.tgz
```

## Usage

```sh
npx backendbhai --open                          # Auto-detect dev/start script & DB deps
npx backendbhai init                            # Add non-destructive "dev:inspect" script
npx backendbhai --open npm run dev              # Wrap an explicit command
npx backendbhai --deep --open npm run dev       # Include SQL, Redis, MongoDB, Prisma, gRPC/Firestore
npx backendbhai --port 4005 --service api --open node server.js
npx backendbhai --connect http://127.0.0.1:4005 --service worker npm run dev:worker
```

- **Default (`--lite`)**: Captures incoming HTTP routes (`pending`, `completed`, `aborted`) and outbound `http`/`https`/`fetch` calls (keeps latest 500 traces in memory; strips query strings, headers, and bodies).
- **Deep (`--deep`)**: Loads `@opentelemetry/auto-instrumentations-node` + `@prisma/instrumentation` and streams OTLP/JSON traces into the local inspector's `/v1/traces` endpoint, capturing Postgres, MySQL, MongoDB, Redis, Prisma, and gRPC (including cloud DBs like Firestore).
- **Local endpoints**: `GET /api/v1/requests`, `GET /api/v1/topology`, `GET /api/v1/traces/:id/path`, `GET /api/v1/traces/:id/node/:nodeId`, `GET /api/local/events` (SSE), `POST /v1/traces` (OTLP/JSON). Accepts `127.0.0.1`, `localhost`, and `[::1]` Host/Origin headers.

## Configuration

### CLI Flags (pass before your command)

| Flag | Purpose |
| --- | --- |
| `-p, --port <port>` | Loopback port (`0`–`65535`, default: random free port) |
| `-s, --service <name>` | Override detected service name |
| `--deep` | Enable full OTel auto-instrumentation into the local inspector |
| `--lite` | Force fast HTTP/fetch-only mode |
| `--connect <url>` | Stream OTLP traces into an already-running local inspector |
| `--open` | Open the inspector URL in the default browser |
| `-v, --version` / `-h, --help` | Print version or usage |

### Environment Variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `BACKENDBHAI_PORT` | Loopback port for the local inspector | Random free port (`0`) |
| `BACKENDBHAI_SERVICE_NAME` | Override service label | `OTEL_SERVICE_NAME` or `package.json` `name` |
| `BACKENDBHAI_DEEP` | Set to `true` to default to `--deep` | `false` |
| `BACKENDBHAI_EMBEDDED` | `true` = local inspector; `false` = export OTLP to external collector | `true` unless OTLP endpoint is set |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Target OTLP collector URL when `BACKENDBHAI_EMBEDDED=false` | `http://localhost:4318/v1/traces` |

You can also `require('@backendbhai/instrument')` at the top of a CommonJS entrypoint to run the inspector in-process.

## Development & Tests

```sh
cd packages/instrumentation
npm test   # Rebuilds dist + inspector UI bundle, runs local-inspector.test.cjs & regression.test.cjs
```
