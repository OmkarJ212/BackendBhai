/**
 * BackendBhai — Failure Scenario Validation Tests
 *
 * Verifies all 5 deliberate failure scenarios produce the expected
 * spans and behavior in the DevTools UI.
 *
 * Run against the live stack:
 *   BASE_URL=http://localhost:4001 pnpm test
 *
 * Triggers must be sent against the simulated backend (API Gateway :3000).
 */

import { describe, it, expect } from "vitest";

const DEVTOOLS_URL = process.env.BASE_URL || "http://localhost:4001";
const GATEWAY_URL = process.env.GATEWAY_URL || "http://localhost:3000";

// ─── Helper: wait for trace to be ingested ──────────────────────────

async function waitForTrace(
  traceId: string,
  maxWaitMs = 5000,
  pollIntervalMs = 200
): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const res = await fetch(`${DEVTOOLS_URL}/api/v1/requests/${traceId}`);
    if (res.status === 200) {
      return res.json();
    }
    await new Promise((r) => setTimeout(r, pollIntervalMs));
  }
  throw new Error(`Trace ${traceId} not found within ${maxWaitMs}ms`);
}

// ─── 1. Slow Payment (30% of requests → 5s delay) ──────────────────

describe("Failure: Slow Payment", () => {
  it("should capture a payment span with duration > 3000ms", async () => {
    const orderRes = await fetch(`${GATEWAY_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-42",
        "x-simulate-slow": "true",
      },
      body: JSON.stringify({
        userId: "user-42",
        items: [{ id: "item-1", qty: 1 }],
      }),
    });

    expect(orderRes.ok).toBe(true);
    const orderData = await orderRes.json();
    const traceId = orderData.trace_id || orderRes.headers.get("x-trace-id");
    expect(traceId).toBeTruthy();

    const traceData = await waitForTrace(traceId!, 10000);
    const paymentSpan = traceData.spans?.find(
      (s: any) =>
        s.service === "payment-service" ||
        s.operation?.includes("charges")
    );

    expect(paymentSpan).toBeDefined();
    expect(paymentSpan.durationMs).toBeGreaterThan(3000);
    expect(paymentSpan.status).toBe("ok");
  });
});

// ─── 2. Payment 503 ────────────────────────────────────────────────

describe("Failure: Payment 503", () => {
  it("should capture a payment span with status error and 503", async () => {
    const orderRes = await fetch(`${GATEWAY_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-42",
        "x-simulate-503": "true",
      },
      body: JSON.stringify({
        userId: "user-42",
        items: [{ id: "item-1", qty: 1 }],
      }),
    });

    const orderData = await orderRes.json().catch(() => ({}));
    const traceId = orderData.trace_id || orderRes.headers.get("x-trace-id");
    expect(traceId).toBeTruthy();

    const traceData = await waitForTrace(traceId!, 10000);
    const paymentSpan = traceData.spans?.find(
      (s: any) => s.service === "payment-service" && s.status === "error"
    );

    expect(paymentSpan).toBeDefined();
    expect(paymentSpan.status).toBe("error");
  });
});

// ─── 3. Auth Timeout (invalid token → 5s delay) ────────────────────

describe("Failure: Auth Timeout", () => {
  it("should capture an auth span with duration ~5000ms for invalid token", async () => {
    const orderRes = await fetch(`${GATEWAY_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer invalid-token-no-user-id",
      },
      body: JSON.stringify({
        userId: "user-42",
        items: [{ id: "item-1", qty: 1 }],
      }),
    });

    const traceId = orderRes.headers.get("x-trace-id");
    expect(traceId).toBeTruthy();

    const traceData = await waitForTrace(traceId!, 10000);
    const authSpan = traceData.spans?.find(
      (s: any) =>
        s.service === "auth-service" ||
        s.operation?.includes("auth")
    );

    expect(authSpan).toBeDefined();
    expect(authSpan.durationMs).toBeGreaterThan(4000);
    expect(authSpan.status).toBe("error");
  });
});

// ─── 4. Redis Failure (x-simulate-cache-miss) ───────────────────────

describe("Failure: Redis Cache Miss", () => {
  it("should show a Redis error span", async () => {
    const orderRes = await fetch(`${GATEWAY_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-42",
        "x-simulate-cache-miss": "true",
      },
      body: JSON.stringify({
        userId: "user-42",
        items: [{ id: "item-1", qty: 1 }],
      }),
    });

    const orderData = await orderRes.json().catch(() => ({}));
    const traceId = orderData.trace_id || orderRes.headers.get("x-trace-id");
    expect(traceId).toBeTruthy();

    const traceData = await waitForTrace(traceId!, 10000);
    const redisSpan = traceData.spans?.find(
      (s: any) =>
        s.attributes?.["db.system"] === "redis" && s.status === "error"
    );

    expect(redisSpan).toBeDefined();
    expect(redisSpan.status).toBe("error");
  });
});

// ─── 5. Slow DB (order with >10 items → 3s pg_sleep) ────────────────

describe("Failure: Slow Database", () => {
  it("should capture a DB span with duration > 3000ms for large orders", async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      id: `item-${i + 1}`,
      qty: 1,
    }));

    const orderRes = await fetch(`${GATEWAY_URL}/api/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer token-user-42",
      },
      body: JSON.stringify({ userId: "user-42", items }),
    });

    expect(orderRes.ok).toBe(true);
    const orderData = await orderRes.json();
    const traceId = orderData.trace_id || orderRes.headers.get("x-trace-id");
    expect(traceId).toBeTruthy();

    const traceData = await waitForTrace(traceId!, 10000);
    const dbSpan = traceData.spans?.find(
      (s: any) =>
        s.attributes?.["db.system"] === "postgresql" ||
        String(s.attributes?.["db.statement"] || "").includes("orders") ||
        String(s.attributes?.["db.statement"] || "").includes("pg_sleep")
    );

    expect(dbSpan).toBeDefined();
    expect(dbSpan.durationMs).toBeGreaterThan(2500);
  });
});
