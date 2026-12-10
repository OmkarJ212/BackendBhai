const { spawn, execSync } = require('child_process');
const http = require('http');

console.log('=== BackendBhai Full Stack Local Development ===\n');

const children = [];
let shuttingDown = false;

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
  children.push(proc);
  return proc;
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, stopping all services...`);
  for (const proc of children) {
    if (!proc.pid || proc.killed) continue;
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
      } else {
        proc.kill('SIGTERM');
      }
    } catch (_) {}
  }
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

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
      req.on('error', () => setTimeout(check, 300));
    };
    check();
  });
}

(async () => {
  try {
    console.log('Booting all 10 microservices & web storefronts...');
    const p4000 = startService('MockPaymentAPI', 'apps/demo-store/mock-payment-api', 4000);
    const p3003 = startService('PaymentService', 'apps/demo-store/payment-service', 3003);
    const p3001 = startService('AuthService', 'apps/demo-store/auth-service', 3001);
    const p3002 = startService('OrderService', 'apps/demo-store/order-service', 3002);
    const p3004 = startService('CatalogService', 'apps/demo-store/catalog-service', 3004);
    const p3005 = startService('ReviewService', 'apps/demo-store/review-service', 3005);
    const p3006 = startService('RecommendationService', 'apps/demo-store/recommendation-service', 3006);
    const p3000 = startService('APIGateway', 'apps/demo-store/api-gateway', 3000, ['--import', './lib/telemetry/preload.mjs']);
    const p4002 = startService('MasterErrorInjector', 'apps/demo-store/frontend', 4002);
    const p4003 = startService('AmazonStorefront', 'apps/demo-store/amazon-store', 4003);

    console.log('\nWaiting for all services to come online...');
    await Promise.all([
      waitPort(4000, p4000),
      waitPort(3003, p3003),
      waitPort(3001, p3001),
      waitPort(3002, p3002),
      waitPort(3004, p3004),
      waitPort(3005, p3005),
      waitPort(3006, p3006),
      waitPort(3000, p3000),
      waitPort(4002, p4002),
      waitPort(4003, p4003)
    ]);
    
    console.log('\n======================================================');
    console.log('   ALL SERVICES ONLINE AND RUNNING');
    console.log('======================================================');
    console.log('   Master Error Injector UI: http://localhost:4002');
    console.log('   Amazon Storefront UI:     http://localhost:4003');
    console.log('   API Gateway:              http://localhost:3000');
    console.log('======================================================');
    console.log('Press Ctrl+C to stop all services.\n');
    
  } catch (err) {
    console.error('Startup failed:', err);
    process.exitCode = 1;
  }
})();
