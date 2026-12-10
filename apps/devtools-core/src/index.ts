import fastifyWebsocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import { runMigrations } from './db/migrate.js';
import { pool, isDbAvailable, isStandalone, setDbAvailable } from './db/connection.js';

// Deployment details belong in the environment, not in the bundle.
const PORT = Number(process.env.PORT || 4001);
const HOST = process.env.HOST || '0.0.0.0';

import { fileURLToPath } from 'url';
import { existsSync } from 'node:fs';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export { runMigrations } from './db/migrate.js';

export async function initializeDatabase(server: FastifyInstance) {
  if (isStandalone) return;

  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  server.addHook('onClose', async () => {
    closed = true;
    clearTimeout(retry);
  });

  const migrate = async () => {
    try {
      await runMigrations();
      setDbAvailable(true);
    } catch (err) {
      setDbAvailable(false);
      if (!closed) {
        server.log.warn({ err }, 'Telemetry database initialization failed. Retrying in 5 seconds.');
        retry = setTimeout(migrate, 5000);
        retry.unref();
      }
    }
  };
  await migrate();
}

export async function buildServer(options: Pick<FastifyServerOptions, 'serverFactory'> = {}) {
  const fastify = Fastify({ logger: true, ...options });
  const corsOrigin = process.env.CORS_ORIGIN;
  await fastify.register(cors, {
    origin:
      corsOrigin === '*'
        ? true
        : corsOrigin
          ? corsOrigin.split(',').map((s) => s.trim())
          : [/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]
  });

  fastify.get('/health', async (_request, reply) => {
    if (isStandalone) {
      return { status: 'ok', version: '0.1.0', mode: 'standalone', database: 'unavailable' };
    }
    if (!isDbAvailable()) {
      return reply.status(503).send({ status: 'error', database: 'unavailable' });
    }
    try {
      await pool.query('SELECT 1');
      return { status: 'ok', version: '0.1.0' };
    } catch (error) {
      fastify.log.error(error);
      return reply.status(503).send({ status: 'error', database: 'disconnected' });
    }
  });

  await fastify.register(fastifyWebsocket);
  fastify.register(import('./routes/websocket.js'));
  fastify.register(import('./routes/otlp.js'));
  fastify.register(import('./routes/requests.js'));
  fastify.register(import('./routes/topology.js'));
  fastify.register(import('./routes/replay.js'));
  fastify.register(import('./routes/discovery.js'));
  fastify.register(import('./routes/config.js'));

  const workspaceUi = path.join(__dirname, '../../devtools-ui/dist');
  const uiRoot = existsSync(workspaceUi) ? workspaceUi : path.join(__dirname, 'public');
  if (existsSync(uiRoot)) {
    fastify.register(import('@fastify/static').then(m => m.default), { root: uiRoot });
  }

  return fastify;
}

const start = async () => {
  try {
    const server = await buildServer();
    await initializeDatabase(server);
    await server.listen({ port: PORT, host: HOST });
    console.log(`BackendBhai platform listening on http://${HOST}:${PORT}`);
  } catch (err) {
    console.error(err);
    process.exit(1);
  }
};

const isDirectRun =
  import.meta.url.startsWith('file:') &&
  Boolean(process.argv[1]) &&
  (process.platform === 'win32'
    ? path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
    : path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)));

if (isDirectRun) {
  start();
}
