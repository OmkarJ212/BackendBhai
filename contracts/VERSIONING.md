# BackendBhai — Versioning Policy

> **Contract Version:** `v1`  
> **Wire Types Source of Truth:** `packages/shared/src/types.ts` (`@backendbhai/shared`)

---

## Compatibility Rules

- **Non-Breaking (Minor):** Adding optional response fields, new endpoints, new query parameters with defaults, new optional span/log attributes, or additive nullable DB migrations.
- **Breaking (Major):** Renaming/removing wire fields, changing field types, changing endpoint URLs, modifying WebSocket event shapes, or non-additive DB schema changes.

When updating a contract:
1. Update the corresponding spec in `contracts/`.
2. Update TypeScript interfaces in `packages/shared/src/types.ts` and keep `apps/devtools-core`, `apps/devtools-ui/src/api/client.ts`, and `packages/instrumentation/src/local/` aligned.
3. Run `pnpm -r build`, `pnpm --filter devtools-ui lint`, and `pnpm test`.

---

## Package Versions

| Package | Path | Version |
| :--- | :--- | :--- |
| `@backendbhai/devtools-core` | `apps/devtools-core/package.json` | `0.1.0` |
| `devtools-ui` | `apps/devtools-ui/package.json` | `0.1.0` |
| `@backendbhai/instrument` | `packages/instrumentation/package.json` | `0.1.1` |
| `@backendbhai/shared` | `packages/shared/package.json` | `0.1.0` |
| `@backendbhai/telemetry-collector` | `apps/telemetry-collector/package.json` | `1.0.0` |
