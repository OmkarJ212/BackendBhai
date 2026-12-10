# BackendBhai — Engineering Standards

> **Applies to:** All active packages (`apps/devtools-core`, `apps/devtools-ui`, `apps/telemetry-collector`, `apps/demo-store`, `packages/instrumentation`, `packages/shared`)

---

## Core Architecture

- **Contract-first wire types:** Keep `contracts/`, `packages/shared/src/types.ts`, `apps/devtools-core`, `apps/devtools-ui/src/api/client.ts`, and `packages/instrumentation/src/local/` aligned in `camelCase`.
- **Telemetry-driven discovery:** Never hardcode service names to infer node kinds or topology; derive `gateway`, `service`, `database`, `cache`, `queue`, and `external` from span attributes and call structure (`path-normalizer.ts` and `otlp-local.ts`).
- **No fabricated data:** Every displayed metric, hop, and call must come from real telemetry. Empty state is explicit; offline DB returns `503`.
- **Cross-platform:** All CLI scripts and tooling must run cleanly on Windows (`pwsh`/`cmd`), macOS, and Linux.

---

## Backend (`apps/devtools-core` & `packages/instrumentation`)

- **Runtime:** Node.js `>= 20`, TypeScript, pnpm `>= 9`.
- **Core API:** Fastify (`:4001`), PostgreSQL 16 (host `:5433`, migrations `001`–`005`), WebSocket (`/ws`), OTLP HTTP receiver (`/v1/traces`, JSON + Protobuf).
- **Local Inspector:** Zero-DB loopback server (`127.0.0.1` / `localhost` / `[::1]` Host & Origin check), SSE (`/api/local/events`), OTLP/JSON ingest (`/v1/traces`), strict CSP (`default-src 'self'; style-src 'self' 'unsafe-inline'`).
- **Security:**
  - Defense-in-depth redaction across `bodyCapture.ts`, `infrastructure/otel-collector-config.yaml` (`transform` processor), and `apps/devtools-core/src/services/redactor.ts`.
  - Block link-local / cloud metadata IPs (`169.254.0.0/16`, `metadata.google.internal`) in Replay & Discovery unless `ALLOW_PRIVATE_URLS=true`.
  - Block mutating Discovery probes (`POST`/`PUT`/`DELETE`/`PATCH`) unless `ALLOW_MUTATING_PROBES=true`.

---

## Frontend (`apps/devtools-ui`)

- **Stack:** React 18, TypeScript, Vite, Tailwind CSS v4 (`@theme` warm light `earth-*` palette in `src/index.css` — do not add a Tailwind v3 `tailwind.config.js`), `lucide-react` icons.
- **State & Fetching:** Typed `fetch` client (`src/api/client.ts`), custom hooks (`useFluidCamera`, `useDynamicTopology`, `useTraceData`, `usePanelResize`), and pure reducer state machines (`src/machines/` — tested by `apps/devtools-core/tests/ui-state-machines.test.ts`). No heavy external graph/state frameworks.
- **Fluid & Sharp UX:** 120fps on-demand RAF camera with integer 2D settle (`willChange: 'auto'` at rest so zoomed text/SVGs stay crisp), `prefers-reduced-motion` support, keyboard shortcuts, and clean adaptation for local inspector mode (`isLocalInspector`).
- **Existing test contracts:** Preserve the `"System Topology Graph"` heading and root `data-*` diagnostic attributes.

---

## Telemetry (`apps/telemetry-collector`)

- Export OTLP HTTP to `:4318/v1/traces` with W3C `traceparent` propagation.
- After modifying `apps/telemetry-collector/src/`, rebuild (`pnpm --filter @backendbhai/telemetry-collector build`) and sync (`node scripts/sync-telemetry.js`).

---

## Testing & Verification

- **Unit/Integration:** Vitest (`apps/devtools-core/tests/`) + Node test runner (`packages/instrumentation/tests/`).
- **Live Contract Tests:** `pnpm test:contract` (`tests/contract/`).
- Keep zero unused locals/parameters (`tsc --noEmit --noUnusedLocals --noUnusedParameters`).
