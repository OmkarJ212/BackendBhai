# BackendBhai — AI Agent Setup Guide

> **Audience:** Coding agents (Claude Code, Cursor, Codex, Antigravity, Copilot) wiring BackendBhai into a user's repository.
> **Full reference (flags, env vars, multi-service, troubleshooting):** [SETUP_GUIDE.md](SETUP_GUIDE.md).

---

## 1. Pick One Mode

Inspect the repo first (ask the user only if ambiguous):

- **Mode A — Local Inspector (Default for Node.js apps):** No Docker. Captures live HTTP, outbound calls, and (with `--deep`) SQL/Redis/Prisma/gRPC on loopback `127.0.0.1`. Requires **Node.js >= 20**.
- **Mode B — Standalone Platform (Multi-service, non-Node languages, persistence, Replay):** Docker stack at `http://localhost:4001`, OTLP HTTP at `http://localhost:4318/v1/traces` (gRPC `:4317`).

---

## 2. Mode A — Local Inspector (Node.js)

1. **Pre-flight:** Run `node -v` (require `>= 20`), detect package manager (`pnpm-lock.yaml` → `pnpm`, `yarn.lock` → `yarn`, else `npm`), and check `package.json` for the primary dev/start script.
2. **Install as `devDependency`** next to the target app's `package.json`:
   ```sh
   # npm (swap for `pnpm add -D` or `yarn add -D`)
   npm install --save-dev "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"
   ```
   *(Local checkout alternative: run `cd packages/instrumentation && npm pack` in BackendBhai and install the `.tgz` path.)*
3. **Configure non-destructively:**
   ```sh
   npx backendbhai init
   ```
   Adds `"dev:inspect"` to `package.json` without editing `start` or `dev` (or prints the exact command for Python/Go/Java). Add `--deep` if the repo uses Postgres, MySQL, MongoDB, Redis, Prisma, or gRPC/Firestore.
4. **Verify:**
   - Run `npx backendbhai --version` (or `pnpm exec` / `yarn`).
   - Start briefly via `dev:inspect` (or `npx backendbhai --port 4500 <cmd>`).
   - Confirm `[BackendBhai] Inspector: http://127.0.0.1:<port>` prints, send 1 request to the app's normal port, verify `GET http://127.0.0.1:<port>/api/v1/requests` returns it, then stop cleanly.

---

## 3. Mode B — Standalone Platform

1. **Start platform** (from BackendBhai repo root, requires Docker Desktop + Node >= 20 + pnpm >= 9):
   ```sh
   pnpm install && pnpm -r build
   docker compose up -d --build
   curl http://localhost:4001/health
   ```
2. **Wire telemetry** (document in `.env.example`, never commit real secrets):
   ```env
   OTEL_SERVICE_NAME=<service-name>
   OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
   ```
   - **Node.js:** Set `BACKENDBHAI_EMBEDDED=false` + OTLP vars and run via `npx backendbhai <cmd>`.
   - **Python / Go / Java / .NET / Rust:** Use the language's official OTel auto-instrumentation/SDK pointing to `http://localhost:4318/v1/traces` (or gRPC `localhost:4317`).
3. **Verify:** Send 1 request, wait ~5s for batch export, confirm `GET http://localhost:4001/api/v1/requests` returns the trace and the service renders at `http://localhost:4001`.

---

## 4. Guardrails

- **Never modify production `start` or `build` scripts** — add a separate `dev:inspect` script.
- **Never commit secrets** — only update `.env.example` for OTLP env vars.
- **Keep commands cross-platform** — avoid Unix-only inline `VAR=val cmd` prefixes in `package.json` scripts (prefer CLI flags like `backendbhai --port 4500 --service api --deep ...`).
- **Report concisely:** script added, inspector/dashboard URL, and the exact command for the user to run.
