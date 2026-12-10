# BackendBhai — Project Setup Guide

This guide walks you through attaching **BackendBhai** to **your own application codebase** — with **zero code changes** to your app — so you can see a live **API Call Graph**, inspect what API calls what, and pinpoint the exact failing node whenever a request breaks.

---

## Choose Your Setup Mode

| Your Project | Recommended Mode | Needs Docker? | What You Get |
| :--- | :--- | :---: | :--- |
| **Single Node.js app** (Express, Fastify, NestJS, Next.js, Koa, Hono, raw `http`) | **Local Mode** (`npx backendbhai`) | No | Live incoming routes + outbound `http`/`https`/`fetch` call graph + root-cause failure pinpointing (`<10ms` overhead) |
| **Node.js app + Postgres / MySQL / Redis / MongoDB / Prisma** | **Local Deep Mode** (`npx backendbhai --deep`) | No | Everything above **plus** automatic DB, cache, queue, and Prisma call tracing |
| **Multiple local microservices** (Node.js + any other language) | **Shared Local Mode** (`--port` + `--connect`) | No | Unified multi-service API call graph in one browser tab without Docker |
| **Any language (Python, Go, Java, .NET, Rust, Node.js) + Persistent History + Request Replay** | **Standalone Platform** (`docker compose up -d`) | Yes | Full PostgreSQL trace persistence, OTLP HTTP/gRPC collector, and Replay Console |

---

## Prerequisites

- **Node.js >= 20** (required for `@backendbhai/instrument`)
- **pnpm >= 9** (only needed if building `@backendbhai/instrument` from this repository)
- **Docker Desktop** (only needed for **Path 3 — Standalone Platform**)

---

## Path 1: Single Node.js Project (Fastest — Zero Docker)

### Step 1: Build and Install `@backendbhai/instrument` into Your Project

If you are installing from a local checkout of BackendBhai:

```sh
# 1. Inside the BackendBhai repository:
pnpm install
pnpm -r build
cd packages/instrumentation
npm pack
# Creates: backendbhai-instrument-0.1.1.tgz
```

Now switch to **your own project's directory** and install the tarball as a dev dependency:

```sh
# 2. Inside YOUR project directory:
npm install --save-dev /path/to/BackendBhai/packages/instrumentation/backendbhai-instrument-0.1.1.tgz
# (or with pnpm: pnpm add -D /path/to/BackendBhai/packages/instrumentation/backendbhai-instrument-0.1.1.tgz)
```

### Step 2: Run Your App (1 Command — Auto-Detected)

From your project directory, either auto-detect & run directly or save a reusable `dev:inspect` script:

```sh
# Option A: Auto-detect your package.json dev/start script & DBs immediately
npx backendbhai --open

# Option B: Auto-configure "dev:inspect" in package.json (or print exact command for Python/Go/Java)
npx backendbhai init

# Option C: Wrap an explicit start command
npx backendbhai --open npm run dev
npx backendbhai --open node server.js

# Give your service a custom label and fixed inspector port
npx backendbhai --port 4005 --service my-api --open npm run dev
```

BackendBhai starts on loopback (`127.0.0.1`) and prints two URLs:

```text
[BackendBhai] Inspector: http://127.0.0.1:4005
[BackendBhai] OTLP HTTP: http://127.0.0.1:4005/v1/traces
```

Send a few requests to your app on its normal port. BackendBhai automatically captures:
- Every incoming HTTP route (Express, Fastify, Next.js, Koa, Hono, raw `http`)
- Every outbound `http.request`, `https.request`, Axios, `got`, and native `fetch()` (`undici`) call made while handling each request
- Exact HTTP status codes, latencies, and network errors (`ECONNREFUSED`, `503`, timeouts)

### Step 3 (Optional): Turn On `--deep` for Databases, Redis & Prisma

If your app talks to **PostgreSQL, MySQL, MongoDB, Redis, Kafka, or Prisma**, add `--deep`:

```sh
npx backendbhai --deep --open npm run dev
```

`--deep` loads full OpenTelemetry auto-instrumentation (`@opentelemetry/auto-instrumentations-node` + `@prisma/instrumentation`) and exports traces straight into the embedded local inspector's `/v1/traces` endpoint — still with **no Docker and no external database**.

---

## Path 2: Multiple Local Services Without Docker

If your codebase has multiple local services (e.g., an API gateway + an orders service + a Python worker), stream them all into **one** local BackendBhai graph:

**Terminal 1 — Start your first service and pin the inspector port:**
```sh
npx backendbhai --port 4005 --service api-gateway --deep --open npm run dev:gateway
```

**Terminal 2 — Connect another Node.js service to Terminal 1's inspector:**
```sh
npx backendbhai --connect http://127.0.0.1:4005 --service order-service npm run dev:orders
```

**Terminal 3 (Optional) — Connect any Python / Go / Java / Rust service via standard OTLP:**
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

All connected services propagate trace context automatically and appear together in the same live graph at `http://127.0.0.1:4005`.

---

## Path 3: Standalone Platform (Any Language + Persistence + Replay)

Use this mode when you want **PostgreSQL trace history**, **high-volume OTLP HTTP/gRPC ingestion**, **polyglot apps** (Python, Go, Java, .NET, Rust, Node.js), or the **Replay Console**.

### Step 1: Start the BackendBhai Platform

From the BackendBhai repository root:

```sh
pnpm install
pnpm -r build
docker compose up -d --build
```

> [!NOTE]
> `docker-compose.yml` starts **only** the monitoring platform (PostgreSQL on `:5433`, OpenTelemetry Collector on `:4317` gRPC / `:4318` HTTP, and DevTools UI + API on `http://localhost:4001`) — it does not start any demo apps.

Open **http://localhost:4001** in your browser.

### Step 2: Point Your Project's Telemetry at the Collector

#### Node.js (Zero Code Changes)
Install `@backendbhai/instrument` (see Path 1, Step 1) and run your app with `BACKENDBHAI_EMBEDDED=false`:

```sh
# macOS / Linux
BACKENDBHAI_EMBEDDED=false \
OTEL_SERVICE_NAME=my-service \
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318/v1/traces \
npx backendbhai npm run dev
```

```powershell
# Windows (PowerShell)
$env:BACKENDBHAI_EMBEDDED = "false"
$env:OTEL_SERVICE_NAME = "my-service"
$env:OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318/v1/traces"
npx backendbhai npm run dev
```

#### Python (FastAPI, Flask, Django — Zero Code Changes)
```sh
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install

OTEL_SERVICE_NAME=my-python-api \
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
opentelemetry-instrument uvicorn main:app --port 8000
```

#### Java (Spring Boot / Quarkus — Zero Code Changes)
Download the [OpenTelemetry Java Agent](https://github.com/open-telemetry/opentelemetry-java-instrumentation/releases) and launch:
```sh
OTEL_SERVICE_NAME=my-java-api \
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 \
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
java -javaagent:opentelemetry-javaagent.jar -jar app.jar
```

#### Go / .NET / Rust / Any OTel SDK
Configure your OTLP trace exporter with:
- **HTTP endpoint:** `http://localhost:4318/v1/traces` (recommended; accepts JSON or Protobuf)
- **gRPC endpoint:** `http://localhost:4317`
- **Service name:** `OTEL_SERVICE_NAME=<your-service-name>`

### Step 3 (Optional): Enable Request Replay for Host Apps

If your app runs directly on your machine (not inside Docker) and you want to use the **Replay Console** inside `devtools-core`, set `PRODUCT_BASE_URL` on the `devtools-core` service in `docker-compose.yml`:

```yaml
environment:
  PRODUCT_BASE_URL: http://host.docker.internal:3000 # replace 3000 with your app's port
```

Then restart `devtools-core`:
```sh
docker compose up -d devtools-core
```

---

## How to Use the API Call Graph & Failure Root-Cause Tracing

Once traffic hits your app:

1. **Switch Graph Granularity (`Services` | `API Calls`):**
   - **`Services`** gives a bird's-eye architecture map of your services, external APIs, databases, and caches.
   - **`API Calls`** breaks the graph down into **normalized routes and downstream endpoints** (e.g., `POST /api/checkout/:uuid` → `POST /v1/charges`), automatically collapsing dynamic IDs and UUIDs so graphs stay clean.
2. **Filter & Select Any Failing Request:**
   - Click **Failed** in the left sidebar (or search by path, HTTP status code, service name, or `traceId`) and click a trace.
3. **Trace the Exact Failing Node Back:**
   - Look at the **Root-Cause Failure Breadcrumb** right below the trace pill:
     `Failed at <root-cause-node> (<operation> · <status>) ← <caller> ← <entry-service>`
   - Look at the node badges on the graph:
     - **`FAILED HERE`** (bold red ring): The exact node where the error originated (including uninstrumented external APIs, Postgres, or Redis).
     - **`PROPAGATED`** (muted rose tag): Upstream callers that only failed because a downstream call failed.
     - **`RECOVERED`** (amber dashed ring): A downstream error that your app caught and recovered from (overall request returned `2xx`).
4. **Inspect the Exact Error & Outbound Calls:**
   - Click any node in the graph (or click the root-cause pill in the breadcrumb) to open the **Node Inspector** showing the **Error Reason**, clickable **Outbound API Calls**, and collapsible **Error Logs**.

---

## Reference: CLI Flags & Environment Variables

### `backendbhai` CLI Flags
Pass flags **before** your application command (e.g., `npx backendbhai --port 4005 --deep --open npm run dev`):

| Flag | Description |
| :--- | :--- |
| `-p, --port <port>` | Loopback port (`0`–`65535`) for the local inspector (default: random free port) |
| `-s, --service <name>` | Override the auto-detected service name (defaults to nearest `package.json` `name`) |
| `--deep` | Enable full OpenTelemetry auto-instrumentation (DB, Redis, Prisma, gRPC) into the local inspector |
| `--connect <url>` | Stream OTLP traces into an already-running inspector (e.g., `http://127.0.0.1:4005`) |
| `--open` | Automatically open the inspector dashboard in your default browser |
| `-v, --version` | Print the `@backendbhai/instrument` version |
| `-h, --help` | Print CLI usage help |

### Environment Variables

| Variable | Applies To | Description | Default |
| :--- | :--- | :--- | :--- |
| `BACKENDBHAI_PORT` | CLI / Local | Loopback port for the local inspector | Random free port (`0`) |
| `BACKENDBHAI_SERVICE_NAME` | CLI / SDK | Override detected service name | `OTEL_SERVICE_NAME` or `package.json` `name` |
| `BACKENDBHAI_DEEP` | CLI | Set to `true` to enable `--deep` mode by default | `false` |
| `BACKENDBHAI_EMBEDDED` | CLI / SDK | `true` = local in-memory inspector; `false` = OTLP export | `true` unless OTLP endpoint is set |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Any OTel SDK | OTLP collector URL (`http://localhost:4318/v1/traces` or `http://127.0.0.1:<port>/v1/traces`) | `http://localhost:4318/v1/traces` |
| `PRODUCT_BASE_URL` | `devtools-core` | Base URL used by Replay Console to reach your app | Recorded request origin |
| `CORS_ORIGIN` | `devtools-core` | Comma-separated allowed browser origins | Localhost / `127.0.0.1` |

---

## Troubleshooting

- **My app runs, but the graph stays empty:**
  - Make sure you actually sent an HTTP request to your app *after* starting it.
  - Check that your app isn't only hitting `/health` or `/metrics` (those are ignored by default in OTel mode to avoid noise).
  - If using **Path 3**, verify `http://localhost:4001/health` returns `200` and that `OTEL_EXPORTER_OTLP_ENDPOINT` points to `http://localhost:4318/v1/traces` (or `http://localhost:4001/v1/traces` directly).
- **Database/Redis calls aren't showing up in Local Mode:**
  - Default `npx backendbhai` captures incoming HTTP + outbound `http`/`https`/`fetch` calls for ultra-fast startup. Add `--deep` (`npx backendbhai --deep npm run dev`) to capture Postgres, MySQL, MongoDB, Redis, and Prisma calls.
- **`EADDRINUSE` when passing `--port`:**
  - Another process is using that port. Omit `--port` to auto-pick a free port, or choose a different port.
- **Replay Console fails with connection refused in Docker:**
  - Inside Docker, `localhost` refers to the container itself, not your host machine. Set `PRODUCT_BASE_URL=http://host.docker.internal:<your-app-port>` on `devtools-core`.
- **Want to try BackendBhai on the built-in 10-service demo first?**
  - Run `pnpm demo` from this repository root (requires Docker Desktop), then open `http://localhost:4001`.
