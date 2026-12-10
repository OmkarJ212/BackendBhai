const { execSync } = require('child_process');
console.log('=== Resetting BackendBhai Databases ===');

const COMPOSE = 'docker compose -f docker-compose.yml -f docker-compose.demo.yml';
const pgUser = process.env.POSTGRES_USER || 'app';

function waitForPostgres(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      execSync(`${COMPOSE} exec -T postgres pg_isready -U ${pgUser} -d devtools`, { stdio: 'ignore' });
      return true;
    } catch (_) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
  throw new Error('Timed out waiting for postgres to become ready');
}

try {
  console.log('Stopping containers and removing volumes...');
  execSync(`${COMPOSE} down -v`, { stdio: 'inherit' });
  console.log('Starting postgres...');
  execSync(`${COMPOSE} up -d postgres`, { stdio: 'inherit' });
  console.log('Waiting for postgres to become healthy...');
  waitForPostgres();
  require('./init-db.js');
} catch (e) {
  console.log('Docker reset encountered:', e.message);
  console.log('Falling back to local init-db.js...');
  require('./init-db.js');
}
