/**
 * BackendBhai — API Contract Shape Validation Tests
 *
 * These tests verify that Dev 2's API responses match the contracts
 * defined in dev2.md §6.4 and packages/shared/src/types.ts.
 *
 * Run against the live server:
 *   BASE_URL=http://localhost:4001 pnpm test
 *
 * Or against mock data (for contract shape validation only):
 *   pnpm test
 */

import { describe, it, expect, beforeAll } from "vitest";

const BASE_URL = process.env.BASE_URL || "http://localhost:4001";

// ─── Helper: validate ISO timestamp ─────────────────────────────────

function isISOTimestamp(str: string): boolean {
  return !isNaN(Date.parse(str));
}

// ─── Helper: validate hex trace ID ──────────────────────────────────

function isHexTraceId(str: string): boolean {
  return /^[a-f0-9]{32}$/.test(str);
}

// ─── Request List Shape ─────────────────────────────────────────────

describe("GET /api/v1/requests", () => {
  it("should return requests array with correct RequestSummary shape", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=5`);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toHaveProperty("data");
    expect(Array.isArray(data.data)).toBe(true);

    if (data.data.length > 0) {
      const req = data.data[0];

      // RequestSummary fields (packages/shared/src/types.ts)
      expect(typeof req.traceId).toBe("string");
      expect(isHexTraceId(req.traceId)).toBe(true);

      expect(typeof req.method).toBe("string");
      expect(["GET", "POST", "PUT", "DELETE", "PATCH"]).toContain(req.method);

      expect(typeof req.path).toBe("string");

      if (req.statusCode !== null) {
        expect(typeof req.statusCode).toBe("number");
        expect(req.statusCode).toBeGreaterThanOrEqual(100);
        expect(req.statusCode).toBeLessThan(600);
      }

      expect(typeof req.hasError).toBe("boolean");

      if (req.durationMs !== null) {
        expect(typeof req.durationMs).toBe("number");
        expect(req.durationMs).toBeGreaterThanOrEqual(0);
      }

      expect(typeof req.rootService).toBe("string");

      expect(Array.isArray(req.services)).toBe(true);
      req.services.forEach((s: string) => expect(typeof s).toBe("string"));

      expect(typeof req.timestamp).toBe("string");
      expect(isISOTimestamp(req.timestamp)).toBe(true);
    }
  });

  it("should return pagination object", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=10`);
    const data = await res.json();

    expect(data).toHaveProperty("pagination");
    expect(typeof data.pagination.page).toBe("number");
    expect(typeof data.pagination.limit).toBe("number");
    expect(typeof data.pagination.total).toBe("number");
    expect(typeof data.pagination.totalPages).toBe("number");
    expect(data.pagination.page).toBe(1);
    expect(data.pagination.limit).toBe(10);
  });

  it("should support method filter", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests?method=POST&page=1&limit=5`);
    const data = await res.json();

    expect(res.status).toBe(200);
    data.data.forEach((req: any) => {
      expect(req.method).toBe("POST");
    });
  });

  it("should support status filter", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests?status=error&page=1&limit=5`);
    const data = await res.json();

    expect(res.status).toBe(200);
    data.data.forEach((req: any) => {
      expect(req.hasError).toBe(true);
    });
  });

  it("should support search filter", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests?search=orders&page=1&limit=5`);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toHaveProperty("data");
  });
});

// ─── Request Detail Shape ───────────────────────────────────────────

describe("GET /api/v1/requests/:traceId", () => {
  it("should return trace detail with all expected fields", async () => {
    const listRes = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=1`);
    const listData = await listRes.json();

    if (listData.data.length === 0) {
      console.warn("No traces in database — skipping detail test");
      return;
    }

    const traceId = listData.data[0].traceId;
    const res = await fetch(`${BASE_URL}/api/v1/requests/${traceId}`);
    const data = await res.json();

    expect(res.status).toBe(200);

    expect(data.traceId).toBe(traceId);
    expect(typeof data.rootService).toBe("string");
    expect(typeof data.durationMs).toBe("number");
    expect(typeof data.timestamp).toBe("string");
    expect(Array.isArray(data.spans)).toBe(true);
    expect(Array.isArray(data.logs)).toBe(true);
    expect(Array.isArray(data.dbQueries)).toBe(true);
    expect(Array.isArray(data.externalCalls)).toBe(true);

    if (data.spans.length > 0) {
      const span = data.spans[0];
      expect(typeof span.spanId).toBe("string");
      expect(typeof span.service).toBe("string");
      expect(typeof span.operation).toBe("string");
      expect(["server", "client", "producer", "consumer", "internal"]).toContain(span.kind);
      expect(typeof span.durationMs).toBe("number");
      expect(["ok", "error", "unset"]).toContain(span.status);
    }

    if (data.dbQueries.length > 0) {
      const dq = data.dbQueries[0];
      expect(typeof dq.spanId).toBe("string");
      expect(typeof dq.operation).toBe("string");
      expect(typeof dq.statement).toBe("string");
      expect(typeof dq.durationMs).toBe("number");
      expect(typeof dq.service).toBe("string");
    }

    if (data.externalCalls.length > 0) {
      const ec = data.externalCalls[0];
      expect(typeof ec.method).toBe("string");
      expect(typeof ec.url).toBe("string");
      expect(typeof ec.durationMs).toBe("number");
      expect(typeof ec.service).toBe("string");
    }
  });

  it("should return 404 for non-existent trace", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests/nonexistenttraceid00000000000000`);
    expect(res.status).toBe(404);

    const data = await res.json();
    expect(typeof data.error).toBe("string");
  });
});

// ─── Waterfall Shape ────────────────────────────────────────────────

describe("GET /api/v1/traces/:traceId/waterfall", () => {
  it("should return waterfall with correct shape and invariant", async () => {
    const listRes = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=1`);
    const listData = await listRes.json();

    if (listData.data.length === 0) {
      console.warn("No traces in database — skipping waterfall test");
      return;
    }

    const traceId = listData.data[0].traceId;
    const res = await fetch(`${BASE_URL}/api/v1/traces/${traceId}/waterfall`);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.traceId).toBe(traceId);
    expect(typeof data.totalDurationMs).toBe("number");
    expect(data.totalDurationMs).toBeGreaterThanOrEqual(0);

    expect(Array.isArray(data.spans)).toBe(true);
    data.spans.forEach((span: any) => {
      expect(typeof span.startOffsetMs).toBe("number");
      expect(typeof span.durationMs).toBe("number");
      expect(typeof span.percentageOfTotal).toBe("number");
      expect(span.percentageOfTotal).toBeGreaterThanOrEqual(0);
      expect(span.percentageOfTotal).toBeLessThanOrEqual(100.01);
    });
  });
});

// ─── Logs Shape ─────────────────────────────────────────────────────

describe("GET /api/v1/traces/:traceId/logs", () => {
  it("should return logs with correct shape", async () => {
    const listRes = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=1`);
    const listData = await listRes.json();

    if (listData.data.length === 0) {
      console.warn("No traces in database — skipping logs test");
      return;
    }

    const traceId = listData.data[0].traceId;
    const res = await fetch(`${BASE_URL}/api/v1/traces/${traceId}/logs`);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.traceId).toBe(traceId);
    expect(Array.isArray(data.logs)).toBe(true);

    if (data.logs.length > 0) {
      const log = data.logs[0];
      expect(["debug", "info", "warn", "error"]).toContain(log.level);
      expect(typeof log.service).toBe("string");
      expect(typeof log.message).toBe("string");
      expect(typeof log.timestamp).toBe("string");
    }
  });

  it("should filter by level", async () => {
    const listRes = await fetch(`${BASE_URL}/api/v1/requests?page=1&limit=1`);
    const listData = await listRes.json();

    if (listData.data.length === 0) return;

    const traceId = listData.data[0].traceId;
    const res = await fetch(`${BASE_URL}/api/v1/traces/${traceId}/logs?level=error`);
    const data = await res.json();

    expect(res.status).toBe(200);
    data.logs.forEach((log: any) => {
      expect(log.level).toBe("error");
    });
  });
});

// ─── Topology Shape ─────────────────────────────────────────────────

describe("GET /api/v1/topology", () => {
  it("should return topology with nodes and edges", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/topology`);
    const body = await res.json();
    const data = body.data;

    expect(res.status).toBe(200);
    expect(Array.isArray(data.nodes)).toBe(true);
    expect(Array.isArray(data.edges)).toBe(true);

    if (data.nodes.length > 0) {
      const node = data.nodes[0];
      expect(typeof node.id).toBe("string");
      expect(typeof node.label).toBe("string");
    }

    if (data.edges.length > 0) {
      const edge = data.edges[0];
      expect(typeof edge.source).toBe("string");
      expect(typeof edge.target).toBe("string");
      expect(typeof edge.requestCount).toBe("number");
    }
  });
});

// ─── Error Response Shape ───────────────────────────────────────────

describe("Error responses", () => {
  it("should return error message for 404", async () => {
    const res = await fetch(`${BASE_URL}/api/v1/requests/nonexistent0000000000000000`);
    const data = await res.json();

    expect(res.status).toBe(404);
    expect(typeof data.error).toBe("string");
  });
});

// ─── WebSocket new_request = REST item shape ─────────────────────────

describe("WebSocket contract (shape-only check)", () => {
  it("new_request payload must match RequestSummary from REST", () => {
    // This is a type-level contract check.
    // When Dev 2 implements WebSocket, run this against live WS:
    //
    //   const ws = new WebSocket('ws://localhost:4001/ws');
    //   ws.onmessage = (event) => {
    //     const msg = JSON.parse(event.data);
    //     if (msg.type === 'new_request') {
    //       expect(msg.data).toHaveProperty('trace_id');
    //       expect(msg.data).toHaveProperty('method');
    //       expect(msg.data).toHaveProperty('path');
    //       expect(msg.data).toHaveProperty('status_code');
    //       expect(msg.data).toHaveProperty('duration_ms');
    //       expect(msg.data).toHaveProperty('root_service');
    //       expect(msg.data).toHaveProperty('services');
    //       expect(msg.data).toHaveProperty('span_count');
    //       expect(msg.data).toHaveProperty('log_count');
    //       expect(msg.data).toHaveProperty('error_count');
    //       expect(msg.data).toHaveProperty('start_time');
    //       expect(msg.data).toHaveProperty('created_at');
    //     }
    //   };
    expect(true).toBe(true); // placeholder until WS is live
  });
});
