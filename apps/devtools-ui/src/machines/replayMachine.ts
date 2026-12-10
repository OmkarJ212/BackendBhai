import { useReducer, useCallback, useRef } from 'react';
import { replayTrace, ReplayOverrides, ReplayResult, RequestSummary } from '../api/client';

export type ReplayStatus =
  | 'idle'
  | 'ready'
  | 'validating'
  | 'executing'
  | 'comparing'
  | 'completed'
  | 'failed';

export interface ReplayComparison {
  statusMatch: boolean | null;
  originalStatusCode: number | null;
  replayStatusCode: number | null;
  originalDurationMs: number | null;
  replayDurationMs: number | null;
  durationDeltaMs: number | null;
  durationPercentageDelta: number | null;
  bodyMatch: boolean | null;
}

export interface ReplayState {
  status: ReplayStatus;
  runId: number;
  activeTraceId: string | null;
  target: { method: string; path: string } | null;
  startedAt: number | null;
  completedAt: number | null;
  currentStepMessage: string | null;
  result: ReplayResult | null;
  comparison: ReplayComparison | null;
  log: string | null;
  error: string | null;
  detail?: string;
}

export type ReplayEvent =
  | { type: 'SELECT_TARGET'; trace: RequestSummary }
  | { type: 'DESELECT_TARGET' }
  | { type: 'START_REPLAY'; traceId: string; runId?: number }
  | { type: 'STEP'; runId?: number; status: 'executing' | 'comparing'; message: string }
  | { type: 'REPLAY_RESULT'; runId?: number; result: ReplayResult; comparison: ReplayComparison; log: string }
  | { type: 'REPLAY_FAILURE'; runId?: number; error: string; detail?: string; log: string }
  | { type: 'CLEAR_CONSOLE' };

export const initialReplayState: ReplayState = {
  status: 'idle',
  runId: 0,
  activeTraceId: null,
  target: null,
  startedAt: null,
  completedAt: null,
  currentStepMessage: null,
  result: null,
  comparison: null,
  log: null,
  error: null,
};

function formatDuration(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '—' : `${ms}ms`;
}

function isReplayRunning(status: ReplayStatus): boolean {
  return status === 'validating' || status === 'executing' || status === 'comparing';
}

export function replayReducer(state: ReplayState, event: ReplayEvent): ReplayState {
  switch (event.type) {
    case 'SELECT_TARGET': {
      return {
        ...state,
        status: 'ready',
        runId: state.runId + 1,
        activeTraceId: event.trace.traceId,
        target: { method: event.trace.method, path: event.trace.path },
        currentStepMessage: null,
        result: null,
        comparison: null,
        log: null,
        error: null,
        detail: undefined,
      };
    }

    case 'DESELECT_TARGET': {
      return {
        ...state,
        status: 'idle',
        runId: state.runId + 1,
        activeTraceId: null,
        target: null,
        currentStepMessage: null,
        result: null,
        comparison: null,
        log: null,
        error: null,
        detail: undefined,
      };
    }

    case 'START_REPLAY':
      return {
        ...state,
        status: 'validating',
        runId: event.runId ?? state.runId + 1,
        activeTraceId: event.traceId,
        startedAt: Date.now(),
        completedAt: null,
        currentStepMessage: 'Validating target endpoint and headers...',
        log: null,
        error: null,
        detail: undefined,
        result: null,
        comparison: null,
      };

    case 'STEP':
      if ((event.runId !== undefined && event.runId !== state.runId) || !isReplayRunning(state.status)) return state;
      return {
        ...state,
        status: event.status,
        currentStepMessage: event.message,
      };

    case 'REPLAY_RESULT':
      if (
        (event.runId !== undefined && event.runId !== state.runId) ||
        (state.activeTraceId && state.activeTraceId !== event.result.originalTraceId)
      ) {
        return state;
      }
      return {
        ...state,
        status: event.result.status,
        completedAt: Date.now(),
        currentStepMessage: null,
        result: event.result,
        comparison: event.comparison,
        log: event.log,
        error: event.result.error ?? null,
      };

    case 'REPLAY_FAILURE':
      if ((event.runId !== undefined && event.runId !== state.runId) || !isReplayRunning(state.status)) return state;
      return {
        ...state,
        status: 'failed',
        completedAt: Date.now(),
        currentStepMessage: null,
        error: event.error,
        detail: event.detail,
        log: event.log,
      };

    case 'CLEAR_CONSOLE':
      return {
        ...state,
        log: null,
        error: null,
        result: null,
        comparison: null,
        status: isReplayRunning(state.status) ? state.status : state.target ? 'ready' : 'idle',
      };

    default:
      return state;
  }
}

export function computeComparison(result: ReplayResult): ReplayComparison {
  const origDuration = result.original.durationMs;
  const replayDuration = result.durationMs;
  const delta = result.status === 'failed' || origDuration === null ? null : replayDuration - origDuration;
  const percentDelta =
    delta !== null && origDuration && origDuration > 0
      ? Math.round((delta / origDuration) * 100)
      : null;

  const statusMatch =
    result.original.statusCode !== null && result.statusCode !== null
      ? result.original.statusCode === result.statusCode
      : null;

  const bodyMatch =
    result.original.body !== null && result.responseBody !== null
      ? result.original.body === result.responseBody
      : null;

  return {
    statusMatch,
    originalStatusCode: result.original.statusCode,
    replayStatusCode: result.statusCode,
    originalDurationMs: origDuration,
    replayDurationMs: replayDuration,
    durationDeltaMs: delta,
    durationPercentageDelta: percentDelta,
    bodyMatch,
  };
}

export function generateReplayLog(
  result: ReplayResult,
  comparison: ReplayComparison
): string {
  const delta = comparison.durationDeltaMs;
  const percent = comparison.durationPercentageDelta;
  const deltaStr =
    delta === null
      ? null
      : `  Delta:   ${delta >= 0 ? '+' : ''}${delta}ms${percent !== null ? ` (${delta >= 0 ? '+' : ''}${percent}%)` : ''}`;

  return [
    `[${new Date().toLocaleTimeString()}] REPLAY ${result.method} ${result.url}`,
    '',
    '── ORIGINAL ─────────────────────────────',
    `  Status:  ${result.original.statusCode ?? '—'}`,
    `  Latency: ${formatDuration(result.original.durationMs)}`,
    '',
    '── REPLAY ───────────────────────────────',
    `  Status:  ${result.statusCode ?? '—'}`,
    `  Latency: ${formatDuration(result.durationMs)}`,
    deltaStr,
    result.error ? `  Error:   ${result.error}` : null,
    '',
    '── RESPONSE BODY ────────────────────────',
    result.responseBody ?? '(empty)',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function useReplayMachine() {
  const [state, dispatch] = useReducer(replayReducer, initialReplayState);
  const runIdRef = useRef(0);

  const selectTarget = useCallback((trace: RequestSummary | null) => {
    runIdRef.current += 1;
    if (trace) {
      dispatch({ type: 'SELECT_TARGET', trace });
    } else {
      dispatch({ type: 'DESELECT_TARGET' });
    }
  }, []);

  const runReplay = useCallback(async (trace: RequestSummary, overrides?: ReplayOverrides) => {
    const runId = ++runIdRef.current;
    dispatch({ type: 'START_REPLAY', traceId: trace.traceId, runId });

    try {
      dispatch({ type: 'STEP', runId, status: 'executing', message: 'Dispatching request to upstream service...' });
      const result = await replayTrace(trace.traceId, overrides);

      dispatch({ type: 'STEP', runId, status: 'comparing', message: 'Comparing runtime execution telemetry...' });
      const comparison = computeComparison(result);
      const log = generateReplayLog(result, comparison);

      dispatch({ type: 'REPLAY_RESULT', runId, result, comparison, log });
      return result;
    } catch (err: any) {
      const errorMsg = err?.message || 'Replay execution failed';
      const detail = err?.detail;
      const failedLog =
        `[${new Date().toLocaleTimeString()}] REPLAY FAILED\n  ${errorMsg}` +
        (detail ? `\n  ${detail}` : '');

      dispatch({ type: 'REPLAY_FAILURE', runId, error: errorMsg, detail, log: failedLog });
      throw err;
    }
  }, []);

  const clearConsole = useCallback(() => {
    dispatch({ type: 'CLEAR_CONSOLE' });
  }, []);

  return {
    state,
    status: state.status,
    isExecuting: isReplayRunning(state.status),
    isCompleted: state.status === 'completed',
    isFailed: state.status === 'failed',
    canReplay: !isReplayRunning(state.status),
    currentStepMessage: state.currentStepMessage,
    replayLog: state.log,
    comparison: state.comparison,
    result: state.result,
    selectTarget,
    runReplay,
    clearConsole,
  };
}
