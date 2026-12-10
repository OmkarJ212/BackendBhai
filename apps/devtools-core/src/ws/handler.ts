import { SocketStream } from '@fastify/websocket';
import { FastifyRequest } from 'fastify';
import type { StoredTraceSummary } from '../db/repositories/trace-repository.js';

export class WebSocketHandler {
  private clients = new Set<SocketStream>();
  private subscriptions = new Map<SocketStream, Set<string>>();

  private safeSend(socket: SocketStream['socket'], data: string) {
    try {
      socket.send(data);
    } catch {
      // Ignore send errors on closing or broken sockets
    }
  }

  private safeIsoTimestamp(val: unknown): string {
    const ms = Number(val);
    if (!Number.isFinite(ms)) return new Date().toISOString();
    try {
      return new Date(ms).toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  handleConnection(connection: SocketStream, _request: FastifyRequest) {
    this.clients.add(connection);
    this.subscriptions.set(connection, new Set());
    
    // 1. Send connected event
    this.safeSend(connection.socket, JSON.stringify({
      type: 'connected',
      data: {
        serverVersion: '0.1.0',
        activeConnections: this.clients.size
      },
      timestamp: new Date().toISOString()
    }));

    const cleanup = () => {
      this.clients.delete(connection);
      this.subscriptions.delete(connection);
    };
    connection.socket.on('close', cleanup);
    connection.socket.on('error', cleanup);
    
    connection.socket.on('message', (message: string) => {
      const text = message.toString();
      if (text === 'ping') {
        this.safeSend(connection.socket, 'pong');
        return;
      }
      try {
        const msg = JSON.parse(text);
        if (msg.type === 'subscribe_trace' && msg.data?.traceId) {
           this.subscriptions.get(connection)?.add(msg.data.traceId);
        } else if (msg.type === 'unsubscribe_trace' && msg.data?.traceId) {
           this.subscriptions.get(connection)?.delete(msg.data.traceId);
        }
      } catch {
        // Ignore invalid JSON
      }
    });
  }

  private buildSummary(trace: StoredTraceSummary) {
    return {
      traceId: trace.id,
      method: trace.method,
      path: trace.path,
      statusCode: trace.status_code,
      durationMs: Number(trace.duration_ms),
      timestamp: this.safeIsoTimestamp(trace.start_time),
      services: trace.services || [],
      rootService: trace.root_service,
      hasError: (trace.status_code ?? 0) >= 400 || trace.status === 'error'
    };
  }

  broadcastNewRequest(trace: StoredTraceSummary) {
    const payload = JSON.stringify({
      type: 'new_request',
      data: this.buildSummary(trace),
      timestamp: new Date().toISOString()
    });
    for (const client of this.clients) {
      if (client.socket.readyState === 1 /* WebSocket.OPEN */) {
        this.safeSend(client.socket, payload);
      }
    }
  }

  broadcastTraceUpdate(trace: StoredTraceSummary) {
    const payload = JSON.stringify({
      type: 'trace_update',
      data: this.buildSummary(trace),
      timestamp: new Date().toISOString()
    });
    for (const client of this.clients) {
      if (client.socket.readyState === 1 && this.subscriptions.get(client)?.has(trace.id)) {
        this.safeSend(client.socket, payload);
      }
    }
  }
}

export const wsHandler = new WebSocketHandler();
