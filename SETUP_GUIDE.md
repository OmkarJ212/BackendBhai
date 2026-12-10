# BackendBhai — Project Setup Guide

Attach **BackendBhai** to your own application with zero code changes to get a live **System Topology Graph**, per-call breakdown (HTTP, gRPC/Firestore, SQL, Redis, Prisma), and root-cause failure tracing.

> Using an AI coding agent? Point it to [AGENT_SETUP.md](AGENT_SETUP.md).

---

## Choose Your Mode

| Setup | Mode | Docker? | Captures |
| :--- | :--- | :---: | :--- |
| Single Node.js app | `npx backendbhai --open` | No | Incoming HTTP routes + outbound `http`/`https`/`fetch` calls |
| Node.js + DB / Redis / Prisma / gRPC | `npx backendbhai --deep --open` | No | Everything above + Postgres, MySQL, MongoDB, Redis, Prisma, gRPC/Firestore |
| Multiple local services | `--port` + `--connect` | No | Unified multi-service graph in one browser tab |
| Any language + history + Replay / Discovery | `docker compose up -d` | Yes | PostgreSQL persistence, OTLP HTTP/gRPC collector, Replay Studio, OpenAPI Discovery |

**Prerequisites:** Node.js >= 20 (always), pnpm >= 9 (if packing from source), Docker Desktop (Path 3 only).

---

## Path 1: Single Node.js App (No Docker)

### 1. Install `@backendbhai/instrument` as a devDependency

From the prebuilt release:
```sh
npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
```

Or pack from a local BackendBhai checkout:
```sh
# Inside BackendBhai repo
pnpm install && pnpm -r build
cd packages/instrumentation && npm pack

# Inside YOUR app directory
npm install --save-dev /path/to/BackendBhai/packages/instrumentation/backendbhai-instrument-0.1.1.tgz
```

### 2. Run

```sh
# Auto-detect dev/start script and DB/framework deps
npx backendbhai --open

# Or save a non-destructive "dev:inspect" script in package.json
npx backendbhai init

# Or wrap an explicit command
npx backendbhai --open npm run dev
npx backendbhai --port 4005 --service my-api --deep --open npm run dev
```

Terminal prints:
```text
[BackendBhai] Inspector: http://127.0.0.1:4005
[BackendBhai] OTLP HTTP: http://127.0.0.1:4005/v1/traces
```

Send requests to your app on its normal port and open the Inspector URL.

**Notes:**
- Add `--deep` to capture SQL, MongoDB, Redis, Prisma, and gRPC (e.g., Firestore) calls; `--lite` forces fast HTTP/fetch-only mode.
- TypeScript-only apps without a `dev`/`start` script should pass the command explicitly (e.g., `npx backendbhai tsx src/index.ts`).
- Avoid `dotenv.config({ override: true })` overwriting `OTEL_EXPORTER_OTLP_*`.

---

## Path 2: Multiple Local Services (No Docker)

Stream multiple local services into one inspector tab:

**Terminal 1 (starts inspector on a fixed port):**
```sh
npx backendbhai --port 4005 --service api-gateway --deep --open npm run dev:gateway
```

**Terminal 2 (connects another Node.js service):**
```sh
npx backendbhai --connect http://127.0.0.1:4005 --service order-service npm run dev:orders
```

**Terminal 3 (optional — Python / Go / Java / Rust via OTLP/JSON):**
```sh
# macOS / Linux
OTEL_SERVICE_NAME=billing-worker \
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4005/v1/traces \
OTEL_EXPORTER_OTLP_PROTOCOL=http/json \
<your-start-command>
```
```powershell
# Windows (PowerShell)
$env:OTEL_SERVICE_NAME = "billing-worker"
$env:OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4005/v1/traces"
$env:OTEL_EXPORTER_OTLP_PROTOCOL = "http/json"
<your-start-command>
```

---

## Path 3: Standalone Platform (Any Language + Persistence + Replay)

### 1. Start the platform
From the BackendBhai repo root (`docker-compose.yml` starts only Postgres `:5433`, OTel Collector `:4317`/`:4318`, and DevTools UI+API `:4001`):
```sh
pnpm install && pnpm -r build
docker compose up -d --build
```
Open `http://localhost:4001`.

### 2. Export traces from your app

**Node.js:**
```sh
# macOS / Linux
BACKENDBHAI_EMBEDDED=false OTEL_SERVICE_NAME=my-service OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318/v1/traces npx backendbhai npm run dev
```
```powershell
# Windows (PowerShell)
$env:BACKENDBHAI_EMBEDDED = "false"
$env:OTEL_SERVICE_NAME = "my-service"
$env:OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318/v1/traces"
npx backendbhai npm run dev
```

**Python (FastAPI / Flask / Django):**
```sh
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install
OTEL_SERVICE_NAME=my-python-api OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
  opentelemetry-instrument uvicorn main:app --port 8000
```

**Java (Spring Boot / Quarkus):**
```sh
OTEL_SERVICE_NAME=my-java-api OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
  java -javaagent:opentelemetry-javaagent.jar -jar app.jar
```

**Go / .NET / Rust / any OTel SDK:** export OTLP HTTP to `http://localhost:4318/v1/traces` (or gRPC to `localhost:4317`) with `OTEL_SERVICE_NAME` set.

### 3. Optional: Replay & API Discovery for Host Apps
Inside Docker, `localhost` refers to the container. To replay or probe an app running on your host, set `PRODUCT_BASE_URL` on `devtools-core` in `docker-compose.yml`:
```yaml
environment:
  PRODUCT_NAME: My App
  PRODUCT_BASE_URL: http://host.docker.internal:3000
```
Then run `docker compose up -d devtools-core`.

You can also import an OpenAPI spec or run a safe dry-run probe from the **Discovery** drawer in the UI (or via `POST /api/v1/discovery/openapi` and `POST /api/v1/discovery/probe`; mutating probes are blocked unless `ALLOW_MUTATING_PROBES=true`).

---

## Using the Graph

- **Services vs. API Calls:** `Services` shows service/DB/external architecture; `API Calls` splits nodes by normalized route or gRPC method (e.g., `Firestore/RunQuery`).
- **Root-Cause Badges:** Red (`Root cause`) marks where a failure originated; rose (`Propagated`) marks upstream callers; amber (`Recovered`) marks downstream errors caught by a `2xx` response.
- **Inspect Calls:** Click any node or multi-call edge chip to open the **Node Inspector** (individual calls, spans, error reason) or open the bottom **Trace Workbench** for the per-call Waterfall, Payloads, Logs, and Replay Studio.

---

## CLI Flags & Environment Variables

Pass flags **before** your command (e.g., `npx backendbhai --port 4005 --deep --open npm run dev`).

| Flag | Purpose |
| :--- | :--- |
| `-p, --port <port>` | Loopback port (`0`–`65535`, default: random free port) |
| `-s, --service <name>` | Override detected service name |
| `--deep` | Enable full OTel auto-instrumentation (DB, Redis, Prisma, gRPC) |
| `--lite` | Force lightweight HTTP/fetch-only mode |
| `--connect <url>` | Stream OTLP traces into an existing local inspector |
| `--open` | Open the inspector in your default browser |
| `-v, --version` / `-h, --help` | Print version or help |

| Env Variable | Scope | Purpose |
| :--- | :--- | :--- |
| `BACKENDBHAI_PORT` | CLI / Local | Same as `--port` |
| `BACKENDBHAI_SERVICE_NAME` | CLI / SDK | Same as `--service` |
| `BACKENDBHAI_DEEP` | CLI | `true` enables `--deep` by default |
| `BACKENDBHAI_EMBEDDED` | CLI / SDK | `true` = local inspector; `false` = export OTLP |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Any OTel SDK | OTLP URL (`http://localhost:4318/v1/traces` or local inspector URL) |
| `PRODUCT_BASE_URL` | `devtools-core` | Target origin for Replay Studio / Discovery probes |
| `CORS_ORIGIN` | `devtools-core` | Allowed browser origins (default: localhost / `127.0.0.1`) |
| `ALLOW_MUTATING_PROBES` | `devtools-core` | Must be `true` to allow non-GET/HEAD/OPTIONS probes |

---

## Troubleshooting

- **Graph stays empty:** Send a request *after* starting the app. `/health` and `/metrics` are ignored in OTel mode. In Path 3, confirm `http://localhost:4001/health` returns `200`.
- **No DB / Redis / gRPC calls in Local Mode:** Add `--deep` (`npx backendbhai --deep npm run dev`).
- **`EADDRINUSE` on `--port`:** Pick another port or omit `--port` for an auto-picked free port.
- **Replay connection refused in Docker:** Set `PRODUCT_BASE_URL=http://host.docker.internal:<port>` on `devtools-core`.
