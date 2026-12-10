// scripts/demo.js — Cross-platform one-command demo runner
const { execSync, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

console.log('==============================================');
console.log('   BackendBhai — One-Command Demo Launcher    ');
console.log('==============================================\n');

function checkHealth(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForServices(urls, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const results = await Promise.all(urls.map(checkHealth));
    if (results.every(Boolean)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

(async () => {
  try {
    const requiredDist = [
      'apps/devtools-core/dist/index.js',
      'apps/devtools-ui/dist/index.html',
      'apps/demo-store/api-gateway/dist/index.js'
    ];
    if (requiredDist.some((p) => !fs.existsSync(path.resolve(p)))) {
      console.log('[0/3] Build outputs missing — running `pnpm -r build` first...');
      execSync('pnpm -r build', { stdio: 'inherit' });
    }

    console.log('[1/3] Bringing up containers via Docker Compose...');
    execSync('docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build', { stdio: 'inherit' });

    console.log('\n[2/3] Waiting for devtools-core and api-gateway /health...');
    const ready = await waitForServices([
      'http://localhost:4001/health',
      'http://localhost:3000/health'
    ]);
    if (!ready) {
      throw new Error('Services did not become healthy within 60s');
    }

    console.log('\n[3/3] Seeding demo database with 50+ diverse requests...');
    execFileSync('node', [path.resolve(__dirname, 'seed.js')], { stdio: 'inherit' });
    console.log('\n==============================================');
    console.log('   Demo environment is READY to present!       ');
    console.log('   DevTools UI:       http://localhost:4001   ');
    console.log('   E-Commerce Demo:   http://localhost:4002   ');
    console.log('   Amazon Storefront: http://localhost:4003   ');
    console.log('   API Gateway:       http://localhost:3000   ');
    console.log('==============================================');
  } catch (err) {
    console.error('Demo launcher failed:', err.message);
    if (!process.argv.includes('--no-fallback')) {
      console.log('\nFalling back to local database initialization...');
      try {
        execFileSync('node', [path.resolve(__dirname, 'init-db.js')], { stdio: 'inherit' });
      } catch (fallbackErr) {
        console.error('Fallback DB init failed:', fallbackErr.message);
      }
    }
    process.exitCode = 1;
  }
})();

