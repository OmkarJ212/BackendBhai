import { FastifyInstance, FastifyReply } from 'fastify';
import { isDatabaseUnavailableError } from '../db/connection.js';

/**
 * Maps repository failures onto honest status codes. A missing telemetry store is a
 * 503 (the tool cannot answer yet), not a 500 and never fabricated sample data.
 */
export function sendRepositoryError(
  fastify: FastifyInstance,
  reply: FastifyReply,
  err: any,
  message: string
) {
  fastify.log.error(err);
  if (isDatabaseUnavailableError(err)) {
    return reply.status(503).send({
      error: 'Telemetry store unavailable',
      detail: 'The telemetry database is unavailable. Retry once the database is reachable.'
    });
  }
  return reply.status(500).send({
    error: message,
    ...(err?.message ? { detail: String(err.message) } : {})
  });
}
