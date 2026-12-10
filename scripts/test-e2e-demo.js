const { spawn, execSync } = require('child_process');
const http = require('http');

console.log('=== BackendBhai Full Stack & Amazon Store E2E Test ===\n');

const LOCAL_DEMO_ENV = {
  DATABASE_URL: process.env.DATABASE_URL || 'postgresql://app:secret@localhost:5433/app',
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',
  OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces',
};

function startService(name, dir, port, extraArgs = []) {
  const proc = spawn('node', [...extraArgs, 'dist/index.js'], {
    cwd: dir,
    env: { ...LOCAL_DEMO_ENV, ...process.env, PORT: String(port) },
    stdio: 'pipe'
  });
  proc.stdout.on('data', d => console.log(`[${name}] ${d.toString().trim()}`));
  proc.stderr.on('data', d => console.error(`[${name} ERR] ${d.toString().trim()}`));
  return proc;
}

function waitPort(port, proc, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let settled = false;
    const onExit = (code) => {
      if (!settled) {
        settled = true;
        reject(new Error(`Service on port ${port} exited early with code ${code}`));
      }
    };
    proc?.once('exit', onExit);
    const check = () => {
      if (settled) return;
      if (Date.now() > deadline) {
        settled = true;
        proc?.off('exit', onExit);
        reject(new Error(`Timed out waiting for port ${port} after ${timeoutMs}ms`));
        return;
      }
      const req = http.get(`http://localhost:${port}/health`, (res) => {
        res.resume();
        if (!settled) {
          settled = true;
          proc?.off('exit', onExit);
          resolve();
        }
      });
      req.on('error', () => setTimeout(check, 100));
    };
    check();
  });
}

function httpJson(urlStr, method = 'GET', body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        'content-type': 'application/json',
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        ...extraHeaders
      }
    }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        let json = data;
        try { json = JSON.parse(data); } catch (_) {}
        resolve({ statusCode: res.statusCode, data: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

(async () => {
  const services = [];
  try {
    console.log('[1/5] Booting all 10 microservices & web storefronts...');
    services.push(startService('MockPaymentAPI', 'apps/demo-store/mock-payment-api', 4000));
    services.push(startService('PaymentService', 'apps/demo-store/payment-service', 3003));
    services.push(startService('AuthService', 'apps/demo-store/auth-service', 3001));
    services.push(startService('OrderService', 'apps/demo-store/order-service', 3002));
    services.push(startService('CatalogService', 'apps/demo-store/catalog-service', 3004));
    services.push(startService('ReviewService', 'apps/demo-store/review-service', 3005));
    services.push(startService('RecommendationService', 'apps/demo-store/recommendation-service', 3006));
    services.push(startService('APIGateway', 'apps/demo-store/api-gateway', 3000, ['--import', './lib/telemetry/preload.mjs']));
    services.push(startService('MasterErrorInjector', 'apps/demo-store/frontend', 4002));
    services.push(startService('AmazonStorefront', 'apps/demo-store/amazon-store', 4003));

    console.log('[2/5] Waiting for all 10 health checks to pass...');
    await Promise.all([
      waitPort(4000),
      waitPort(3003),
      waitPort(3001),
      waitPort(3002),
      waitPort(3004),
      waitPort(3005),
      waitPort(3006),
      waitPort(3000),
      waitPort(4002),
      waitPort(4003)
    ]);
    console.log('✔ All 10 services are online and responding!\n');

    console.log('[3/5] Verifying UI servers:');
    // Check Master Error Injector (:4002)
    const masterRes = await new Promise((res, rej) => {
      http.get('http://localhost:4002/', r => {
        let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
      }).on('error', rej);
    });
    if (!masterRes.includes('Master Error Injector')) {
      throw new Error('Master Error Injector UI (:4002) verification failed');
    }
    console.log('  ✔ Master Error Injector UI (:4002) verified.');

    // Check Amazon Storefront (:4003)
    const amzRes = await new Promise((res, rej) => {
      http.get('http://localhost:4003/', r => {
        let d = ''; r.on('data', c => d += c); r.on('end', () => res(d));
      }).on('error', rej);
    });
    if (!amzRes.includes('amazon.com') || !amzRes.includes('Featured Developer Gear')) {
      throw new Error('Amazon Storefront UI (:4003) verification failed');
    }
    console.log('  ✔ Amazon Storefront UI (:4003) verified.');

    console.log('\n[4/5] Testing Per-Request Failure Simulation (headers):');

    // Scenario A: Normal order
    console.log('  -> Placing NORMAL order (no simulation headers)...');
    const normalOrderStart = Date.now();
    const normalOrder = await httpJson('http://localhost:3000/api/orders', 'POST', {
      userId: 'user-42',
      items: [{ id: 'item-1', name: 'Mechanical Keyboard', qty: 1, price: 89.99 }]
    });
    const normalElapsed = Date.now() - normalOrderStart;
    console.log(`     Order Result: HTTP ${normalOrder.statusCode} in ${normalElapsed}ms`);
    if (normalOrder.statusCode !== 201 || normalElapsed > 1500) {
      throw new Error(`Normal order expected ~200ms 201, got ${normalOrder.statusCode} in ${normalElapsed}ms`);
    }

    // Scenario B: Heavy Order (>10 items → 3s DB delay)
    console.log('  -> Placing HEAVY order (>10 items, expecting 3s DB delay)...');
    const heavyItems = [];
    for (let i = 1; i <= 12; i++) {
      heavyItems.push({ id: `item-${i}`, name: `Bulk Item #${i}`, qty: 1, price: 10.00 });
    }
    const heavyOrderStart = Date.now();
    const heavyOrder = await httpJson('http://localhost:3000/api/orders', 'POST', {
      userId: 'user-42',
      items: heavyItems
    });
    const heavyElapsed = Date.now() - heavyOrderStart;
    console.log(`     Order Result: HTTP ${heavyOrder.statusCode} in ${heavyElapsed}ms`);
    if (heavyElapsed < 2800) {
      throw new Error(`Heavy order expected >= 3000ms delay, got ${heavyElapsed}ms`);
    }

    // Scenario C: Auth Timeout (invalid token)
    console.log('  -> Placing order with INVALID AUTH (expecting 5s timeout error)...');
    const authOrderStart = Date.now();
    const authOrder = await httpJson('http://localhost:3000/api/orders', 'POST', {
      userId: 'user-42',
      items: [{ id: 'item-1', name: 'Mechanical Keyboard', qty: 1, price: 89.99 }]
    }, { Authorization: 'Bearer invalid' });
    const authElapsed = Date.now() - authOrderStart;
    console.log(`     Order Result: HTTP ${authOrder.statusCode} in ${authElapsed}ms (Error: ${authOrder.data.error})`);
    if (authOrder.statusCode !== 401 || authElapsed < 4800) {
      throw new Error(`Auth timeout expected 401 in >= 5000ms, got ${authOrder.statusCode} in ${authElapsed}ms`);
    }

    // Scenario D: Payment 503 (header-based simulation)
    console.log('  -> Placing order with x-simulate-503 (expecting 503 failure)...');
    const payOrder = await httpJson('http://localhost:3000/api/orders', 'POST', {
      userId: 'user-42',
      items: [{ id: 'item-1', name: 'Mechanical Keyboard', qty: 1, price: 89.99 }]
    }, { 'x-simulate-503': 'true' });
    console.log(`     Order Result: HTTP ${payOrder.statusCode} (Error: ${payOrder.data.error})`);
    if (payOrder.statusCode !== 503) {
      throw new Error(`Payment 503 expected HTTP 503, got ${payOrder.statusCode}`);
    }

    console.log('\n======================================================');
    console.log('   PER-REQUEST FAILURE SIMULATION 100% VERIFIED!       ');
    console.log('======================================================\n');
  } catch (err) {
    console.error('Test failed:', err);
    process.exitCode = 1;
  } finally {
    console.log('Shutting down services...');
    services.forEach(p => {
      if (!p.pid || p.killed) return;
      try {
        if (process.platform === 'win32') {
          execSync(`taskkill /pid ${p.pid} /T /F`, { stdio: 'ignore' });
        } else {
          p.kill();
        }
      } catch (_) {}
    });
    setTimeout(() => process.exit(process.exitCode || 0), 1000);
  }
})();
