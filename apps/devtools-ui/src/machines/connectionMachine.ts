import { useEffect, useReducer, useRef, useCallback } from 'react';
import { RequestSummary } from '../api/client';

export type ConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface ConnectionState {
  status: ConnectionStatus;
  url: string | null;
  connectedAt: number | null;
  disconnectedAt: number | null;
  reconnectAttempts: number;
  nextRetryMs: number;
  lastPingLatencyMs: number | null;
  lastHeartbeatAt: number | null;
  error?: string;
}

export type ConnectionEvent =
  | { type: 'CONNECT'; url: string }
  | { type: 'CONNECTED'; timestamp: number }
  | { type: 'DISCONNECTED'; code?: number; reason?: string }
  | { type: 'RECONNECT_SCHEDULED'; attempt: number; delayMs: number }
  | { type: 'PING_SENT'; sentAt: number }
  | { type: 'PONG_RECEIVED'; receivedAt: number; latencyMs: number }
  | { type: 'ERROR'; error: string }
  | { type: 'MANUAL_DISCONNECT' };

export const initialConnectionState: ConnectionState = {
  status: 'idle',
  url: null,
  connectedAt: null,
  disconnectedAt: null,
  reconnectAttempts: 0,
  nextRetryMs: 0,
  lastPingLatencyMs: null,
  lastHeartbeatAt: null,
};

export function connectionReducer(
  state: ConnectionState,
  event: ConnectionEvent
): ConnectionState {
  switch (event.type) {
    case 'CONNECT':
      return {
        ...state,
        status: 'connecting',
        url: event.url,
        error: undefined,
      };

    case 'CONNECTED':
      return {
        ...state,
        status: 'connected',
        connectedAt: event.timestamp,
        reconnectAttempts: 0,
        nextRetryMs: 0,
        error: undefined,
      };

    case 'DISCONNECTED':
      return {
        ...state,
        status: 'disconnected',
        disconnectedAt: Date.now(),
      };

    case 'RECONNECT_SCHEDULED':
      return {
        ...state,
        status: 'reconnecting',
        reconnectAttempts: event.attempt,
        nextRetryMs: event.delayMs,
        error: undefined,
      };

    case 'PING_SENT':
      return {
        ...state,
        lastHeartbeatAt: event.sentAt,
      };

    case 'PONG_RECEIVED':
      return {
        ...state,
        lastPingLatencyMs: event.latencyMs,
        lastHeartbeatAt: event.receivedAt,
      };

    case 'ERROR':
      return {
        ...state,
        status: 'error',
        error: event.error,
      };

    case 'MANUAL_DISCONNECT':
      return {
        ...state,
        status: 'disconnected',
        reconnectAttempts: 0,
        nextRetryMs: 0,
      };

    default:
      return state;
  }
}

interface UseConnectionMachineProps {
  url: string;
  transport?: 'websocket' | 'event-stream';
  onOpen?: () => void;
  onNewRequest?: (req: RequestSummary) => void;
  onRefresh?: () => void;
  autoReconnect?: boolean;
  pingIntervalMs?: number;
}

export function useConnectionMachine({
  url,
  transport = 'websocket',
  onOpen,
  onNewRequest,
  onRefresh,
  autoReconnect = true,
  pingIntervalMs = 15000,
}: UseConnectionMachineProps) {
  const [state, dispatch] = useReducer(connectionReducer, initialConnectionState);
  const connectionRef = useRef<WebSocket | EventSource | null>(null);
  const reconnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const refreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingSentTimeRef = useRef<number>(0);
  const isMountedRef = useRef(true);
  const attemptsRef = useRef(0);
  const onOpenRef = useRef(onOpen);
  const onNewRequestRef = useRef(onNewRequest);
  const onRefreshRef = useRef(onRefresh);
  onOpenRef.current = onOpen;
  onNewRequestRef.current = onNewRequest;
  onRefreshRef.current = onRefresh;

  const clearTimers = useCallback(() => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (refreshDebounceRef.current) {
      clearTimeout(refreshDebounceRef.current);
      refreshDebounceRef.current = null;
    }
  }, []);

  const closeConnection = useCallback(() => {
    clearTimers();
    const previous = connectionRef.current;
    connectionRef.current = null;
    previous?.close();
  }, [clearTimers]);

  const connect = useCallback(() => {
    if (!isMountedRef.current) return;
    closeConnection();

    dispatch({ type: 'CONNECT', url });

    try {
      const connection = transport === 'event-stream' ? new EventSource(url) : new WebSocket(url);
      connectionRef.current = connection;

      const onConnected = () => {
        if (connectionRef.current !== connection) return;
        attemptsRef.current = 0;
        dispatch({ type: 'CONNECTED', timestamp: Date.now() });
        onOpenRef.current?.();
      };

      connection.onmessage = event => {
        if (connectionRef.current !== connection) return;

        // Handle pong heartbeat
        if (event.data === 'pong') {
          const latency = Date.now() - (pingSentTimeRef.current || Date.now());
          dispatch({ type: 'PONG_RECEIVED', receivedAt: Date.now(), latencyMs: latency });
          return;
        }

        try {
          const payload = JSON.parse(event.data);
          if (payload.type === 'new_request' && payload.data) {
            onNewRequestRef.current?.(payload.data as RequestSummary);
            if (!refreshDebounceRef.current) {
              refreshDebounceRef.current = setTimeout(() => {
                refreshDebounceRef.current = null;
                if (isMountedRef.current) onRefreshRef.current?.();
              }, 600);
            }
          }
        } catch {
          // ignore unparsable messages
        }
      };

      const onDisconnected = (event?: CloseEvent) => {
        if (connectionRef.current !== connection) return;
        closeConnection();

        if (autoReconnect && !(event?.wasClean && event.code === 1000)) {
          attemptsRef.current += 1;
          // Exponential backoff capped at 10s with 10% jitter
          const baseDelay = Math.min(1500 * Math.pow(1.4, attemptsRef.current - 1), 10000);
          const jitter = Math.random() * 500;
          const delayMs = Math.round(baseDelay + jitter);

          dispatch({ type: 'RECONNECT_SCHEDULED', attempt: attemptsRef.current, delayMs });

          reconnectTimeoutRef.current = setTimeout(() => {
            if (isMountedRef.current) {
              connect();
            }
          }, delayMs);
        } else {
          dispatch({ type: 'DISCONNECTED', code: event?.code, reason: event?.reason });
        }
      };

      if (connection instanceof EventSource) {
        connection.onopen = onConnected;
        connection.onerror = () => onDisconnected();
      } else {
        connection.onopen = () => {
          onConnected();
          if (connectionRef.current !== connection) return;
          pingIntervalRef.current = setInterval(() => {
            if (connection.readyState === WebSocket.OPEN) {
              pingSentTimeRef.current = Date.now();
              dispatch({ type: 'PING_SENT', sentAt: pingSentTimeRef.current });
              connection.send('ping');
            }
          }, pingIntervalMs);
        };
        connection.onerror = () => {
          if (connectionRef.current !== connection) return;
          dispatch({ type: 'ERROR', error: 'WebSocket connection encountered an error' });
        };
        connection.onclose = onDisconnected;
      }
    } catch (err: any) {
      dispatch({ type: 'ERROR', error: err?.message || 'Failed to connect to telemetry' });
    }
  }, [url, transport, autoReconnect, pingIntervalMs, closeConnection]);

  const disconnect = useCallback(() => {
    closeConnection();
    dispatch({ type: 'MANUAL_DISCONNECT' });
  }, [closeConnection]);

  const reconnectNow = useCallback(() => {
    attemptsRef.current = 0;
    connect();
  }, [connect]);

  useEffect(() => {
    isMountedRef.current = true;
    connect();

    return () => {
      isMountedRef.current = false;
      closeConnection();
    };
  }, [connect, closeConnection]);

  return {
    state,
    status: state.status,
    isConnected: state.status === 'connected',
    isReconnecting: state.status === 'reconnecting',
    latencyMs: state.lastPingLatencyMs,
    reconnectAttempts: state.reconnectAttempts,
    connect,
    disconnect,
    reconnectNow,
  };
}
