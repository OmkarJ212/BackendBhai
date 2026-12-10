# BackendBhai

> **Inspect backend requests in your browser.**
>
> **Using an AI coding agent?** Point your agent to [AGENT_SETUP.md](AGENT_SETUP.md) and ask it to set up BackendBhai in your repository.

BackendBhai pairs a local Node.js request inspector with a standalone OpenTelemetry
platform. Both use the System Topology Graph dashboard. The local inspector shows
incoming requests as they happen. The standalone platform records traces and maps
dependencies from the spans your services export.

## Install the Node.js inspector

Use **Node.js 20 or newer** and npm. Open a terminal in your app's directory, next
to its `package.json`. Install the prebuilt package from the public GitHub release.
[BackendBhai v0.1.1 release](https://github.com/sameer-codes-ai/BackendBhai/releases/tag/maybeWorking)

```sh
npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
npx backendbhai --open
```

`npx backendbhai --open` auto-detects your `package.json` dev/start script and framework/DB dependencies (or run `npx backendbhai init` once to save a `"dev:inspect"` script). You can also wrap any explicit start command:

| Your usual command | With BackendBhai |
| --- | --- |
| `npm run dev` | `npx backendbhai npm run dev` |
| `npm start` | `npx backendbhai npm start` |
| `node server.js` | `npx backendbhai node server.js` |

**Requirements for 1-command auto-detect to work cleanly:**
- **Node.js >= 20** and `@backendbhai/instrument` installed (or built locally with `npm pack` in `packages/instrumentation`).
- **Runnable script or JS entry**: `package.json` needs a standard script (`dev`, `start:dev`, `develop`, `serve`, `start`) or a built `.js`/`.mjs`/`.cjs` entry file (`main`, `server.js`, `index.js`, `app.js`). TypeScript-only projects without a `dev`/`start` script should pass the command explicitly (e.g., `npx backendbhai tsx src/index.ts`).
- **ESM (`"type": "module"`)**: Default HTTP/fetch inspection works for both CommonJS and ESM. `--deep` mode instruments CommonJS packages (including `express`/`pg` imported from ESM); for pure ESM `node:http` servers without CJS frameworks, use `--lite` (default when no DB/framework deps are present).
- **No conflicting `.env` overrides**: `backendbhai` ignores stale shell `OTEL_EXPORTER_OTLP_ENDPOINT` values unless `BACKENDBHAI_EMBEDDED=false` or `--connect` is set, so avoid `dotenv.config({ override: true })` overwriting `OTEL_EXPORTER_OTLP_*`.
- **Non-Node apps (Python / Go / Java)**: `npx backendbhai <cmd>` automatically injects `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_PROTOCOL=http/json`, provided the OpenTelemetry agent/SDK is already installed in that project (e.g., `opentelemetry-instrument` for Python or `opentelemetry-javaagent.jar` for Java).

1. Open the **Inspector** URL printed in your terminal, such as `http://127.0.0.1:54321`.
2. Send a request to your app on **its usual port** through its frontend, browser, or API client.
3. Select the request in the dashboard sidebar to highlight its service and see its HTTP status and duration.

Version 0.1.1 shows pending, completed, and aborted requests and keeps the most recent
500 in memory for each session. The inspector captures request paths, methods, status
codes, and timings. Local graph nodes represent observed services. For downstream
HTTP and database dependencies, send instrumented spans to the
[standalone collector](#connecting-your-own-product).
See the [package configuration](packages/instrumentation/README.md#configuration)
to choose a port or set the service name.

If your terminal already has an OTLP endpoint configured, set `BACKENDBHAI_EMBEDDED=true`
before starting the app to open the local inspector.

---

## Table of contents

1. [How it works](#how-it-works)
2. [Prerequisites](#prerequisites)
3. [Standalone quick start](#standalone-quick-start)
4. [Step-by-step setup](#step-by-step-setup)
5. [Verifying your install](#verifying-your-install)
6. [Every port and URL](#every-port-and-url)
7. [Taking the demo for a spin](#taking-the-demo-for-a-spin)
8. [Connecting your own product](#connecting-your-own-product)
9. [API reference](#api-reference)
10. [Everyday commands](#everyday-commands)
11. [Troubleshooting](#troubleshooting)
12. [Developing on BackendBhai](#developing-on-backendbhai)
13. [Project structure](#project-structure)
14. [Design rules](#design-rules)

---

## How it works

For the standalone platform, instrumented services emit OpenTelemetry traces. A
collector forwards them to the BackendBhai server, which stores them in PostgreSQL
and serves the dashboard and API on a single port. The included ArrayMart demo lets
you explore a multi-service topology from your machine.

```
   YOUR PRODUCT (any language, anywhere)
   ┌──────────┐  ┌──────────┐  ┌──────────┐
   │ service  │  │ service  │  │ service  │
   └────┬─────┘  └────┬─────┘  └────┬─────┘
        └─────────────┼─────────────┘
                      │  OTLP (gRPC :4317 / HTTP :4318)
                      ▼
        ┌───────────────────────────┐
        │   OpenTelemetry Collector │
        └─────────────┬─────────────┘
                      │  OTLP HTTP (JSON or protobuf)
                      ▼
        ┌───────────────────────────┐        ┌──────────────┐
        │   BackendBhai server      │───────▶│  PostgreSQL  │
        │   REST + WebSocket + UI   │        │  :5433       │
        │   http://localhost:4001   │        └──────────────┘
        └───────────────────────────┘
                      │
                      ▼
              Your browser
```

The default Docker Compose stack runs on your machine.

---

## Prerequisites

Install these tools to build and run the standalone platform or ArrayMart demo.

| Tool | Version | How to check | Where to get it |
|------|---------|--------------|-----------------|
| **Docker Desktop** | any current | `docker --version` | <https://www.docker.com/products/docker-desktop/> |
| **Node.js** | 20 or newer | `node --version` | <https://nodejs.org/> |
| **pnpm** | 9 or newer | `pnpm --version` | `npm install -g pnpm` |

**Docker Desktop must actually be running** before you start — not just installed. On
Windows and macOS, launch it and wait for the whale icon to stop animating.

Verify all three at once:

```bash
docker --version && node --version && pnpm --version
```

---

## Standalone quick start

If you just want it running and you have the prerequisites above:

```bash
git clone https://github.com/Abhi-R459/BackendBhai.git
```

```bash
cd BackendBhai && pnpm install && pnpm -r build
```

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

Wait about 60 seconds for the first build, then open **<http://localhost:4001>**.

If anything goes wrong, follow the detailed steps below instead — they explain what each
command does and what to expect.

---

## Step-by-step setup

### Step 1 — Clone the repository

```bash
git clone https://github.com/Abhi-R459/BackendBhai.git
```

```bash
cd BackendBhai
```

### Step 2 — Install dependencies

From the BackendBhai repository root, `pnpm install` installs every workspace package.

```bash
pnpm install
```

Expect roughly 400 packages and 30–90 seconds. You should end with `Done in …`.

> If you see `ERR_PNPM_IGNORED_BUILDS`, your pnpm is refusing to run the postinstall
> scripts that `esbuild` and `protobufjs` need. The repository already approves these in
> `pnpm-workspace.yaml` under `allowBuilds`. Make sure you did not modify that file.

### Step 3 — Build the TypeScript

**This step is required and easy to miss.** Compiled output (`dist/`) is deliberately not
committed to git, so a fresh clone has none. The Docker images copy `dist/` in at build
time, so skipping this makes the next step fail with errors like
`"/dist": not found`.

```bash
pnpm -r build
```

This compiles all 14 packages — the platform server, the React UI, the shared types, the
instrumentation library and the ten demo services. Expect `Done` for each.

### Step 4 — Start everything with Docker

The platform and the demo product are separate compose files. To run **both** (what you
want the first time):

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

To run **only the platform**, with no demo product at all:

```bash
docker compose up -d --build
```

The first build pulls base images and compiles inside containers — budget 2–5 minutes.
Later starts take seconds.

### Step 5 — Confirm the containers are healthy

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml ps
```

You should see **14 containers**, all `Up`, with `postgres` and `redis` marked
`(healthy)`:

```
amazon-store, api-gateway, auth-service, catalog-service, demo-frontend,
devtools-core, mock-payment-api, order-service, otel-collector, payment-service,
postgres, recommendation-service, redis, review-service
```

If any container is `Exited` or `Restarting`, jump to
[Troubleshooting](#troubleshooting).

### Step 6 — Open the platform

**<http://localhost:4001>**

On a brand-new install the graph is intentionally **empty**, and the sidebar says
*"Waiting for telemetry."* That is correct behaviour — BackendBhai never invents sample
data. Generate some traffic in the next section and it will fill in.

---

## Verifying your install

Run these three checks in order.

**1. Is the platform alive?**

```bash
curl http://localhost:4001/health
```

Expect `{"status":"ok","version":"0.1.0"}`. If you get `database: disconnected`,
Postgres has not finished starting — wait 10 seconds and retry.

**2. Generate a real request through the demo product.**

```bash
curl -X POST http://localhost:3000/api/orders -H "Content-Type: application/json" -d "{\"userId\":\"demo\",\"items\":[{\"id\":\"p1\",\"name\":\"Keyboard\",\"price\":89.99,\"qty\":1}]}"
```

Expect HTTP 201 and an `orderId`.

**3. Confirm the trace was captured** (telemetry takes ~5 seconds to batch through the
collector):

```bash
curl "http://localhost:4001/api/v1/requests?limit=3"
```

You should see your request with a 32-character hex `traceId`. Now reload
<http://localhost:4001> — the request appears in the sidebar and the topology graph draws
itself from the services that actually took part.

---

## Every port and URL

### The platform

| Port | What | URL |
|------|------|-----|
| **4001** | **BackendBhai UI + REST API + WebSocket** | <http://localhost:4001> |
| 4318 | OTLP HTTP ingest — point your product here | `http://localhost:4318` |
| 4317 | OTLP gRPC ingest | `http://localhost:4317` |
| 5433 | PostgreSQL (telemetry storage) | `postgresql://app:secret@localhost:5433/devtools` |

> Postgres is on **5433** on your machine, not 5432, so it cannot clash with a local
> Postgres you already run. Inside Docker it is still `postgres:5432`.

### The demo product (only with `docker-compose.demo.yml`)

| Port | What | URL |
|------|------|-----|
| 4003 | **ArrayMart storefront** — browse, search, buy | <http://localhost:4003> |
| 4002 | **ArrayMart Ops Console** — load generator + fault injection | <http://localhost:4002> |
| 3000 | API Gateway (entry point) | <http://localhost:3000> |
| 3001 | Auth service | <http://localhost:3001> |
| 3002 | Order service | <http://localhost:3002> |
| 3003 | Payment service | <http://localhost:3003> |
| 3004 | Catalog service (Postgres + Redis cache) | <http://localhost:3004> |
| 3005 | Review service | <http://localhost:3005> |
| 3006 | Recommendation service (fans out to catalog + review) | <http://localhost:3006> |
| 4000 | Mock payment provider | <http://localhost:4000> |
| 6379 | Redis | `redis://localhost:6379` |

---

## Taking the demo for a spin

1. **Open the storefront** at <http://localhost:4003>, pick a product and click
   **Buy Now → Place your order**.
2. **Open BackendBhai** at <http://localhost:4001>. Your order is in the sidebar with its
   real duration.
3. **Click the request.** The graph highlights only the services that took part, and each
   one shows two numbers:
   - **self** — time that service actually spent working
   - **total** — wall-clock time including waiting on downstream calls

   A gateway showing `3ms self / 16ms total` was not slow; it was waiting. This is the
   distinction that tells you where a problem actually is.
4. **Click "Run Diagnostics"** in the Replay Console. BackendBhai re-issues the exact
   recorded request and shows the original versus the replay side by side.

### Breaking things on purpose

Open the **Failure Simulator** at <http://localhost:4002> and pick a mode. It is applied
globally, so it affects storefront orders too, not just the simulator's own test buttons.

| Mode | What happens | What you see in BackendBhai |
|------|--------------|------------------------------|
| Normal | Fast happy path | Green, ~20ms |
| Heavy Order DB | Large order triggers a slow query | Long database span |
| Auth Timeout | Auth rejects after 5s | Red 401, auth-service self-time ≈ 5s |
| Payment 503 | Payment provider unavailable | Red 503 on payment-service |
| Slow Payment | 5s payment delay | Payment self-time ≈ 5s |
| Random Chaos | A mix of the above | Realistic noise |

Set a mode, place an order at <http://localhost:4003>, then look at the trace in
BackendBhai. Reset with:

```bash
curl -X POST http://localhost:3000/api/simulation/reset
```

---

## Connecting your own product

Use the standalone platform to inspect traces from services that export OpenTelemetry.
It builds its topology from the dependencies recorded in those spans.

### Step 1 — Run the platform alone

```bash
docker compose up -d --build
```

### Step 2 — Point your application at the collector

Configure your OpenTelemetry trace exporter to send OTLP to `http://localhost:4318`
(HTTP) or `localhost:4317` (gRPC). Give each instrumented service a distinct
`OTEL_SERVICE_NAME` so its spans group under the right node. For an app running on
another machine, use a collector address it can reach.

For Node.js, [install the release package](#install-the-nodejs-inspector), then run
your app with the collector endpoint set. In Bash:

```bash
export BACKENDBHAI_EMBEDDED=false
export OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
export OTEL_SERVICE_NAME=my-service
npx backendbhai npm run dev
```

In PowerShell:

```powershell
$env:BACKENDBHAI_EMBEDDED = 'false'
$env:OTEL_EXPORTER_OTLP_ENDPOINT = 'http://localhost:4318'
$env:OTEL_SERVICE_NAME = 'my-service'
npx backendbhai npm run dev
```

For other runtimes, configure tracing with the official OpenTelemetry guide for your
language. [Python](https://opentelemetry.io/docs/languages/python/) · [Java agent](https://opentelemetry.io/docs/zero-code/java/agent/) · [Go](https://opentelemetry.io/docs/languages/go/)

Send traffic to your application, then open <http://localhost:4001> and select a trace
to inspect its recorded services, dependencies, and timing.

### Step 3 (optional) — Tell the platform where your product lives

Some features (request replay, endpoint probing) need to reach your product. Telemetry
records the *caller's* view of a URL, which the platform may not be able to resolve — a
recorded `localhost:3000` means something different inside a container. Set:

```bash
PRODUCT_NAME=My Product
PRODUCT_BASE_URL=http://my-gateway:3000
```

on the `devtools-core` service. `docker-compose.demo.yml` shows exactly this pattern.

### Step 4 (optional) — Explore the API surface

BackendBhai learns your endpoints three ways:

- **Observed** — every request you serve is recorded automatically. Free and zero risk.
- **From a spec** — import an OpenAPI document for complete coverage:

  ```bash
  curl -X POST http://localhost:4001/api/v1/discovery/openapi -H "Content-Type: application/json" -d "{\"serviceName\":\"my-service\",\"specUrl\":\"http://localhost:8080/openapi.json\"}"
  ```

- **By probing** — actively call the discovered endpoints so the resulting telemetry
  builds the graph:

  ```bash
  curl -X POST http://localhost:4001/api/v1/discovery/probe -H "Content-Type: application/json" -d "{\"baseUrl\":\"http://localhost:3000\",\"dryRun\":true}"
  ```

> **Safety.** Probing sends real traffic to a real product. Only `GET`, `HEAD` and
> `OPTIONS` run by default. Anything that could change data is refused with HTTP 403
> unless you explicitly pass `"allowMutating": true`. Always run `dryRun` first to see
> the plan. Endpoints with path parameters (`/orders/{id}`) are skipped, because guessing
> identifiers is not safe.

---

## API reference

Base URL `http://localhost:4001`.

### Requests and traces

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `GET` | `/health` | Liveness and database status |
| `GET` | `/api/v1/config` | Runtime config the UI reads at boot |
| `GET` | `/api/v1/requests?limit=50` | Recent captured requests |
| `GET` | `/api/v1/requests/:traceId` | Full detail for one request |
| `GET` | `/api/v1/traces/:traceId/waterfall` | Span waterfall |
| `GET` | `/api/v1/traces/:traceId/path` | Per-service hops with **self** and **total** time |
| `GET` | `/api/v1/traces/:traceId/summary` | Service count, error count, totals |
| `GET` | `/api/v1/traces/:traceId/node/:service` | Every span and log for one service |
| `GET` | `/api/v1/traces/:traceId/logs` | Logs correlated to that trace |

### Topology and discovery

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `GET` | `/api/v1/topology` | Services and dependencies with measured avg/p95 |
| `GET` | `/api/v1/discovery/endpoints` | Every endpoint the platform knows about |
| `POST` | `/api/v1/discovery/openapi` | Import an OpenAPI document |
| `POST` | `/api/v1/discovery/probe` | Execute discovered endpoints |

### Replay

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `POST` | `/api/v1/replay` | Re-issue a recorded request (`{"traceId":"..."}`) |
| `GET` | `/api/v1/replay/:replayId` | Fetch a replay result |
| `GET` | `/api/v1/compare/:replayId` | Measured diff: status, duration, body |

### Ingest

| Method | Endpoint | Purpose |
|--------|----------|---------|
| `POST` | `/v1/traces` | OTLP traces — JSON or protobuf |
| `WS` | `/ws` | Live `new_request` events |

---

## Everyday commands

All commands assume you are in the repository root.

**Follow the logs**

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml logs -f devtools-core
```

**Stop everything (data is kept)**

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml down
```

**Stop and wipe all captured telemetry**

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml down -v
```

**Clear captured traces without restarting**

```bash
docker compose exec postgres psql -U app -d devtools -c "TRUNCATE traces, spans, log_events, service_dependencies, services CASCADE;"
```

**Inspect the database directly**

```bash
docker compose exec postgres psql -U app -d devtools
```

**Generate continuous demo traffic**

```bash
node scripts/traffic-generator.js
```

---

## Troubleshooting

### `failed to compute cache key: "/dist": not found`

You skipped Step 3. Build first, then rebuild the images:

```bash
pnpm -r build && docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

### `ERR_PNPM_IGNORED_BUILDS` during install

pnpm is skipping postinstall scripts that Vite's `esbuild` needs. Confirm
`pnpm-workspace.yaml` still contains:

```yaml
allowBuilds:
  esbuild: true
  protobufjs: true
```

### Windows: `The system cannot find the path specified. (os error 3)` during build

Windows caps paths at 260 characters and pnpm writes deeply nested internal files.
Clone somewhere short — `C:\dev\BackendBhai` is fine, a folder buried under
`AppData\Local\Temp\...` is not.

### Port is already allocated

Another program holds one of the ports. Find it:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml ps
```

Then either stop that program or change the left-hand side of the port mapping in
`docker-compose.yml` (for example `"4005:4001"`).

### The UI loads but stays empty

This is normal until telemetry arrives. Check, in order:

1. Send a request: `curl http://localhost:3000/api/products`
2. Wait ~5 seconds — the collector batches before exporting.
3. Look for export failures: `docker compose logs otel-collector | grep -i "exporting failed"`
4. Look for ingest errors: `docker compose logs devtools-core | grep -i error`

### The API returns 503

The platform cannot reach Postgres. BackendBhai deliberately reports 503 rather than
showing fabricated data. Check `docker compose ps` — `postgres` must be `(healthy)`.

### I changed source code and nothing happened

Demo service images copy the compiled `dist/` at build time, so you must recompile and
rebuild that image:

```bash
pnpm -r build
```

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build <service-name>
```

The platform server (`devtools-core`) compiles inside its own image, so for it a
`--build` alone is enough.

### Start completely fresh

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml down -v --remove-orphans
```

```bash
pnpm install && pnpm -r build && docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

---

## Developing on BackendBhai

### Run the UI with hot reload

Keep the stack running, then:

```bash
cd apps/devtools-ui && pnpm dev
```

Vite serves on <http://localhost:5173> and proxies `/api` and `/ws` to port 4001.

### Run the platform server locally

```bash
docker compose up -d postgres otel-collector
```

```bash
cd apps/devtools-core && pnpm dev
```

### Run the tests

```bash
cd apps/devtools-core && pnpm test
```

### Type-check without emitting

```bash
cd apps/devtools-core && npx tsc --noEmit
```

### Editing telemetry code

`apps/telemetry-collector/src` is the single source of truth for service
instrumentation. After changing it, sync the compiled copies into each demo service:

```bash
node scripts/sync-telemetry.js
```

Check for drift in CI with `node scripts/sync-telemetry.js --check`.

---

## Project structure

```
backendbhai/
├── docker-compose.yml          # THE PLATFORM (postgres + collector + server)
├── docker-compose.demo.yml     # The demo product, as an overlay
├── apps/
│   ├── devtools-core/          # Platform server: ingest, REST, WebSocket, migrations
│   ├── devtools-ui/            # React UI, served by devtools-core on :4001
│   ├── telemetry-collector/    # OpenTelemetry instrumentation library
│   └── demo-store/             # Example product being monitored
│       ├── api-gateway/            # :3000  entry point
│       ├── auth-service/           # :3001
│       ├── order-service/          # :3002
│       ├── payment-service/        # :3003
│       ├── catalog-service/        # :3004  products, search, Redis cache
│       ├── review-service/         # :3005  product reviews
│       ├── recommendation-service/ # :3006  fans out to catalog + review
│       ├── mock-payment-api/       # :4000  external provider
│       ├── frontend/               # :4002  ArrayMart Ops Console
│       └── amazon-store/           # :4003  ArrayMart storefront
├── packages/shared/            # Shared TypeScript types
├── infrastructure/             # Collector config, database init
├── scripts/                    # Seeding, traffic generation, verification
├── contracts/                  # API, events, telemetry, data-model contracts
└── docs/                       # Additional documentation
```

---

## Design rules

These are enforced, not aspirational. They are why you can trust what the UI shows.

1. **No fabricated data, ever.** There are no seed fixtures and no sample traces. If
   there is no telemetry, the UI says so and the API returns 503. A number on screen was
   measured.
2. **The graph is discovered, not declared.** Services, dependencies and node types
   (database, cache, queue, external) are derived from span attributes at ingest —
   never from service names.
3. **Latency is per hop.** Every service reports its own **self** time separately from
   **total** time, so a service that is merely waiting is never blamed.
4. **The platform is product-agnostic.** No product URL, service name or port is compiled
   into the build. The UI resolves its own origin at runtime; anything product-specific
   comes from the environment.
5. **Destructive actions are opt-in.** Endpoint probing sends real traffic, so mutating
   HTTP verbs are refused unless explicitly enabled.

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS v4 |
| Backend | Node.js 20, Fastify, TypeScript |
| Storage | PostgreSQL 16 |
| Telemetry | OpenTelemetry, OTLP (HTTP + gRPC), W3C Trace Context |
| Infrastructure | Docker Compose |
| Testing | Vitest |

---

## License

Hackathon project — not licensed for production use.
