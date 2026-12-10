# BackendBhai — Development Workflow

> Concise workflow for making verified changes across the BackendBhai monorepo.

---

## 1. Read Context First
1. Check `.agents/AGENTS.md` and `.agents/STANDARDS.md`.
2. Check relevant contracts in `contracts/` (`API.md`, `DATA_MODEL.md`, `EVENTS.md`, `TELEMETRY.md`, `VERSIONING.md`) if touching wire payloads, schemas, or telemetry.

## 2. Implement Cleanly
- Keep `packages/shared/src/types.ts`, `apps/devtools-core`, `apps/devtools-ui/src/api/client.ts`, and `packages/instrumentation/src/local/` in sync.
- Keep `path-normalizer.ts` (`devtools-core`) and `otlp-local.ts` (`packages/instrumentation`) aligned on target classification and operation formatting.
- If modifying `apps/telemetry-collector/src/`, rebuild and sync demo copies:
  ```sh
  pnpm --filter @backendbhai/telemetry-collector build
  node scripts/sync-telemetry.js
  ```

## 3. Verify Before Finishing
Run the full offline verification pipeline from the repo root:
```sh
pnpm -r build
pnpm --filter devtools-ui lint
node scripts/sync-telemetry.js --check
pnpm test
```
- `pnpm test` automatically rebuilds `packages/instrumentation/dist/public` (local inspector UI bundle) and runs all `devtools-core` Vitest suites and `@backendbhai/instrument` CLI/regression tests.
- If the full Docker demo stack is running (`pnpm demo`), optionally verify live integration with `pnpm test:contract`.

## 4. Keep Docs Current
Update `SETUP_GUIDE.md`, `AGENT_SETUP.md`, `README.md`, or `contracts/` whenever CLI flags, endpoints, env vars, or schemas change.
