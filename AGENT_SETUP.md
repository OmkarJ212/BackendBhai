# BackendBhai — AI Agent Setup Guide

> **Audience:** Coding agents (Claude Code, Cursor, Codex, Antigravity, Copilot, etc.) asked to set up BackendBhai in a user's repository.
> **Goal:** Install and wire BackendBhai cleanly without breaking the user's existing dev or production scripts.

---

## 1. Choose the Setup Mode

Inspect the target repository first and choose **one** mode (ask the user only if ambiguous):

- **Mode A — Local Node.js Request Inspector (Default for single Node.js apps)**
  - Zero Docker required. Starts a local System Topology Graph UI on loopback (`127.0.0.1` / `localhost`) and captures live incoming HTTP requests (`pending`, `completed`, `aborted`, status codes, timings).
  - Requires **Node.js >= 20**.
- **Mode B — Standalone OpenTelemetry Platform (Multi-service apps, DB/external call tracing, or non-Node languages)**
  - Uses Docker (`postgres`, `otel-collector`, `devtools-core`) at `http://localhost:4001`.
  - Any language/service exports OTLP HTTP to `http://localhost:4318/v1/traces` (or gRPC to `localhost:4317`).

---

## 2. Mode A — Zero-Config Local Inspector (Node.js)

### Step 1: Pre-flight Checks
1. Verify Node.js version:
   ```sh
   node -v
   ```
   Require `v20.0.0` or newer. If older, stop and ask the user to upgrade Node.js.
2. Detect the repository's package manager (`pnpm-lock.yaml` → `pnpm`, `yarn.lock` → `yarn`, otherwise `npm`).
3. Read the target app's `package.json` and identify its primary local dev/start script (e.g., `dev`, `start`, or `node server.js`).

### Step 2: Install `@backendbhai/instrument` as a `devDependency`
Run the matching install command in the target app's directory (next to its `package.json`):

- **npm:**
  ```sh
  npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
  ```
- **pnpm:**
  ```sh
  pnpm add -D "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
  ```
- **yarn:**
  ```sh
  yarn add -D "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
  ```

*(If installing from a local BackendBhai checkout instead of GitHub, run `cd packages/instrumentation && npm pack` in the BackendBhai repo and install the resulting `.tgz` path.)*

### Step 3: Auto-Configure with `backendbhai init`
Run the 1-command auto-setup in the target repository (non-destructive: adds `"dev:inspect"` to `package.json` without modifying `start` or `dev`, and detects Python/Go/Java/Docker projects too):

```sh
npx backendbhai init
```

Or add `"dev:inspect": "backendbhai --open --deep <pm> run <script>"` manually to `package.json` (replace `<pm> run <script>` with the repo's actual dev command, e.g., `pnpm dev`, `yarn dev`, or `node server.js`). You can also run `npx backendbhai --open` directly with zero edits.

#### Supported CLI Flags (pass before the target command)
| Flag | Purpose |
| --- | --- |
| `-p, --port <port>` | Fixed loopback port for the inspector (`0`–`65535`, default: random free port) |
| `-s, --service <name>` | Override the detected service name |
| `--open` | Automatically open the inspector URL in the browser |
| `-v, --version` | Print installed `@backendbhai/instrument` version |
| `-h, --help` | Print CLI usage |

#### Relevant Environment Variables
| Variable | Purpose |
| --- | --- |
| `BACKENDBHAI_PORT` | Same as `--port` |
| `BACKENDBHAI_SERVICE_NAME` | Same as `--service` |
| `BACKENDBHAI_EMBEDDED=true` | Force local inspector mode even if `OTEL_EXPORTER_OTLP_ENDPOINT` is set in the shell |

### Step 4: Verify Mode A
1. Confirm the CLI binary resolves:
   ```sh
   npx backendbhai --version
   ```
   *(Use `pnpm exec backendbhai --version` or `yarn backendbhai --version` for pnpm/yarn.)*
2. Start the app briefly via `dev:inspect` (or `npx backendbhai --port 4500 <command>`):
   - Confirm terminal prints `[BackendBhai] Inspector: http://127.0.0.1:<port>`.
   - Both `http://127.0.0.1:<port>` and `http://localhost:<port>` are accepted.
   - Send one HTTP request to the user's app on its normal port and confirm `http://127.0.0.1:<port>/api/v1/requests` returns the captured request.
   - Stop the process cleanly (`Ctrl+C` / `SIGTERM`).

---

## 3. Mode B — Standalone OpenTelemetry Platform (Multi-Service / Any Language)

### Step 1: Start the Platform (if not already running)
From a clone of BackendBhai (requires Docker Desktop, Node.js >= 20, pnpm >= 9):
```sh
pnpm install && pnpm -r build
docker compose up -d --build
```
Verify platform health:
```sh
curl http://localhost:4001/health
```
Expect `{"status":"ok",...}`.

### Step 2: Connect the User's Service(s)
Set these environment variables in the user's `.env.example` / local dev config (never commit real secrets):

```env
OTEL_SERVICE_NAME=<service-name>
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

- **For Node.js services using `@backendbhai/instrument`:**
  Set `BACKENDBHAI_EMBEDDED=false` alongside `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318` and launch with `npx backendbhai <command>`. Both CommonJS (`--require`) and ESM (`--import`) are hooked automatically.
- **For non-Node services (Python, Go, Java, .NET, Rust):**
  Install the official OpenTelemetry auto-instrumentation/SDK for that language and point its OTLP HTTP exporter to `http://localhost:4318/v1/traces` (or OTLP gRPC to `localhost:4317`).

### Step 3: Verify Mode B
1. Send a request to the instrumented service.
2. Wait ~5 seconds for the OTel batch processor, then verify traces arrived:
   ```sh
   curl http://localhost:4001/api/v1/requests
   ```
3. Confirm the user's service appears in the System Topology Graph at `http://localhost:4001`.

---

## 4. Guardrails for Agents

- **Never modify production `start` or `build` scripts** — add a separate `dev:inspect` script instead.
- **Never commit secrets** (`.env` credentials, API keys, tokens) when adding OTLP env examples; update `.env.example` instead.
- **Do not add hardcoded OS-specific shell syntax** (e.g., `VAR=val cmd` breaks Windows `cmd.exe`/`pwsh` — prefer CLI flags like `backendbhai --port 4500 --service api ...` over inline env prefixes).
- **Report back concisely** with the exact script added, the inspector/dashboard URL, and the command the user should run next.
