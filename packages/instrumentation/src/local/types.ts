export type TargetKind = 'gateway' | 'service' | 'database' | 'cache' | 'queue' | 'external';
export type FailureRole = 'root_cause' | 'propagated' | 'recovered' | 'ok';

export interface OutboundObservation {
  id: string;
  target: string;
  targetKind: TargetKind;
  method: string;
  path: string;
  startedAt: number;
  durationMs: number;
  statusCode: number | null;
  status: 'ok' | 'error';
  errorMessage?: string | null;
}

export interface RequestObservation {
  id: string;
  service: string;
  method: string;
  path: string;
  startedAt: number;
  state: 'pending' | 'completed' | 'aborted';
  statusCode: number | null;
  durationMs: number | null;
  errorMessage?: string | null;
  hasServerSpan?: boolean;
  outbound?: OutboundObservation[];
}
