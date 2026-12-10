import { request } from 'node:http';
import { resolveConfig } from '../config';
import { captureRequests } from './capture';
import type { RequestObservation } from './types';

const endpoint = process.env.BACKENDBHAI_INSPECTOR_INGEST;
const token = process.env.BACKENDBHAI_INSPECTOR_TOKEN;
const port = Number(endpoint?.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/api\/local\/ingest$/)?.[1]);

if (endpoint && port > 0 && port <= 65535 &&
    token && /^[\da-f]{64}$/.test(token)) {
  captureRequests(createPublisher(endpoint, token), resolveConfig().serviceName, () => port);
}

function createPublisher(target: string, token: string) {
  const queue: RequestObservation[] = [];
  const trackedIds = new Set<string>();
  let sending = false;
  let consecutiveFailures = 0;

  const flush = () => {
    if (sending || queue.length === 0) return;
    sending = true;
    const batch = queue.splice(0, 16);
    const body = JSON.stringify(batch);
    let failed = false;
    const post = request(target, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      },
    }, response => {
      if (response.statusCode !== 204) {
        failed = true;
      } else {
        consecutiveFailures = 0;
      }
      response.on('error', () => { failed = true; });
      response.resume();
    });
    post.setTimeout(1000, () => {
      failed = true;
      post.destroy();
    });
    post.on('error', () => { failed = true; });
    post.on('close', () => {
      sending = false;
      if (failed) {
        consecutiveFailures++;
        if (consecutiveFailures < 5 && queue.length + batch.length <= 256) {
          queue.unshift(...batch);
        }
        return;
      }
      flush();
    });
    post.end(body);
  };

  process.on('beforeExit', () => {
    flush();
  });

  return (observation: RequestObservation) => {
    if (observation.state === 'pending') {
      if (queue.length >= 256) return;
      trackedIds.add(observation.id);
      queue.push(observation);
    } else if (trackedIds.has(observation.id)) {
      trackedIds.delete(observation.id);
      queue.push(observation);
    } else {
      if (queue.length >= 256) return;
      queue.push(observation);
    }
    queueMicrotask(flush);
  };
}
