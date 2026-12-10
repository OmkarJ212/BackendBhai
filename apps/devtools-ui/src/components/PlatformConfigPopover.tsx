import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Info, Server, X } from 'lucide-react';
import { PlatformConfig } from '../config';

interface PlatformConfigPopoverProps {
  config: PlatformConfig | null;
  loading: boolean;
  onClose: () => void;
}

export function PlatformConfigPopover({ config, loading, onClose }: PlatformConfigPopoverProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      // clipboard blocked
    }
  };

  const directUrl =
    typeof window !== 'undefined' && config?.ingest?.directOtlpPath
      ? `${window.location.origin}${config.ingest.directOtlpPath}`
      : config?.ingest?.directOtlpPath || '/v1/traces';

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Platform telemetry configuration"
      className="modal-enter absolute left-4 top-14 z-50 w-80 rounded-xl bg-earth-surface border border-earth-border shadow-[0_14px_40px_rgba(45,36,27,0.14)] overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-earth-border bg-earth-subtle flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-earth-text">
          <Server className="w-3.5 h-3.5 text-earth-accent stroke-[1.75]" />
          <span>Platform Runtime</span>
          {config?.version && (
            <span className="font-mono text-[10px] font-normal text-earth-muted">
              v{config.version}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close platform runtime info"
          className="p-1 rounded-md text-earth-muted hover:text-earth-text hover:bg-earth-hover cursor-pointer transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="p-4 space-y-3 text-xs">
        {loading && !config ? (
          <div className="text-earth-muted py-2">Loading runtime configuration…</div>
        ) : !config ? (
          <div className="text-earth-muted py-2 flex items-start gap-2">
            <Info className="w-4 h-4 shrink-0 text-earth-muted mt-0.5" />
            <span>Platform configuration unavailable. Ensure devtools-core is reachable.</span>
          </div>
        ) : (
          <>
            {(config.product.name || config.product.baseUrl) && (
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-earth-muted">Connected Product</div>
                <div className="px-2.5 py-2 rounded-lg bg-earth-subtle border border-earth-border font-mono text-[11px] text-earth-text space-y-0.5">
                  {config.product.name && <div className="font-semibold">{config.product.name}</div>}
                  {config.product.baseUrl && (
                    <div className="text-earth-secondary truncate" title={config.product.baseUrl}>
                      {config.product.baseUrl}
                    </div>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-earth-muted">OTLP Ingest Endpoints</div>
              {[
                { key: 'direct', label: 'Direct HTTP', value: directUrl },
                ...(config.ingest.otlpHttpUrl
                  ? [{ key: 'http', label: 'Collector HTTP', value: config.ingest.otlpHttpUrl }]
                  : []),
                ...(config.ingest.otlpGrpcUrl
                  ? [{ key: 'grpc', label: 'Collector gRPC', value: config.ingest.otlpGrpcUrl }]
                  : [])
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-earth-subtle border border-earth-border"
                >
                  <div className="min-w-0">
                    <div className="text-[10px] text-earth-muted">{item.label}</div>
                    <div className="font-mono text-[11px] text-earth-text truncate" title={item.value}>
                      {item.value}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyValue(item.key, item.value)}
                    title="Copy endpoint URL"
                    className="btn-tactile p-1.5 rounded-md text-earth-secondary hover:text-earth-text hover:bg-earth-hover shrink-0 cursor-pointer"
                  >
                    {copiedKey === item.key ? (
                      <Check className="w-3.5 h-3.5 text-earth-success" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-earth-border text-[11px]">
              <span className="text-earth-muted">Mutating active probes</span>
              <span
                className={`font-mono font-medium ${
                  config.features.allowMutatingProbes ? 'text-earth-warning' : 'text-earth-secondary'
                }`}
              >
                {config.features.allowMutatingProbes ? 'Allowed' : 'Safe methods only'}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
