import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Compass,
  Play,
  RefreshCw,
  Search,
  Upload,
  X
} from 'lucide-react';
import {
  ApiError,
  DiscoveredEndpoint,
  fetchEndpoints,
  importOpenApiSpec,
  probeEndpoints,
  ProbeResult
} from '../api/client';
import { PlatformConfig } from '../config';
import { SegmentedControl } from './SegmentedControl';

type DiscoveryTab = 'endpoints' | 'openapi' | 'probe';

interface DiscoveryDrawerProps {
  open: boolean;
  platformConfig: PlatformConfig | null;
  onClose: () => void;
  onEndpointsChanged: (count: number) => void;
  onProbeCompleted: () => void;
}

export function DiscoveryDrawer({
  open,
  platformConfig,
  onClose,
  onEndpointsChanged,
  onProbeCompleted
}: DiscoveryDrawerProps) {
  const [tab, setTab] = useState<DiscoveryTab>('endpoints');
  const [endpoints, setEndpoints] = useState<DiscoveredEndpoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'observed' | 'spec' | 'probe'>('all');
  const [search, setSearch] = useState('');

  // OpenAPI import state
  const [specServiceName, setSpecServiceName] = useState('');
  const [specMode, setSpecMode] = useState<'url' | 'json'>('url');
  const [specUrl, setSpecUrl] = useState('');
  const [specJson, setSpecJson] = useState('');
  const [specBaseUrl, setSpecBaseUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Active probe state
  const [probeBaseUrl, setProbeBaseUrl] = useState('');
  const [probeService, setProbeService] = useState('');
  const [allowMutating, setAllowMutating] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);

  useEffect(() => {
    if (platformConfig?.product?.baseUrl && !probeBaseUrl) {
      setProbeBaseUrl(platformConfig.product.baseUrl);
    }
  }, [platformConfig?.product?.baseUrl, probeBaseUrl]);

  const loadEndpoints = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchEndpoints();
      setEndpoints(res.data);
      onEndpointsChanged(res.meta.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail || err.message : 'Failed to load discovered endpoints');
    } finally {
      setLoading(false);
    }
  }, [onEndpointsChanged]);

  useEffect(() => {
    if (open) {
      void loadEndpoints();
    }
  }, [open, loadEndpoints]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const services = useMemo(
    () => Array.from(new Set(endpoints.map((e) => e.serviceName))).sort(),
    [endpoints]
  );

  const filteredEndpoints = useMemo(() => {
    const q = search.trim().toLowerCase();
    return endpoints.filter((ep) => {
      if (sourceFilter !== 'all' && ep.source !== sourceFilter) return false;
      if (q) {
        const hay = `${ep.method} ${ep.path} ${ep.serviceName} ${ep.source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [endpoints, sourceFilter, search]);

  const handleImportSpec = async (e: React.FormEvent) => {
    e.preventDefault();
    setImportFeedback(null);
    if (!specServiceName.trim()) {
      setImportFeedback({ kind: 'err', text: 'Service name is required.' });
      return;
    }
    let parsedSpec: unknown;
    if (specMode === 'json') {
      try {
        parsedSpec = JSON.parse(specJson);
      } catch (err: any) {
        setImportFeedback({ kind: 'err', text: `Invalid OpenAPI JSON: ${err.message}` });
        return;
      }
    } else if (!specUrl.trim()) {
      setImportFeedback({ kind: 'err', text: 'Provide an OpenAPI JSON URL.' });
      return;
    }

    setImporting(true);
    try {
      const res = await importOpenApiSpec({
        serviceName: specServiceName.trim(),
        ...(specMode === 'url' ? { specUrl: specUrl.trim() } : { spec: parsedSpec }),
        ...(specBaseUrl.trim() ? { baseUrl: specBaseUrl.trim() } : {})
      });
      setImportFeedback({
        kind: 'ok',
        text: `Imported ${res.imported} endpoints for ${res.serviceName}.`
      });
      await loadEndpoints();
    } catch (err) {
      setImportFeedback({
        kind: 'err',
        text: err instanceof ApiError ? err.detail || err.message : 'OpenAPI import failed'
      });
    } finally {
      setImporting(false);
    }
  };

  const handleRunProbe = async (dryRun: boolean) => {
    setProbeError(null);
    if (!probeBaseUrl.trim()) {
      setProbeError('Target base URL is required (e.g. http://localhost:3000).');
      return;
    }
    setProbing(true);
    try {
      const res = await probeEndpoints(probeBaseUrl.trim(), {
        dryRun,
        service: probeService || undefined,
        allowMutating: allowMutating && Boolean(platformConfig?.features?.allowMutatingProbes)
      });
      setProbeResult(res);
      if (!dryRun) {
        await loadEndpoints();
        onProbeCompleted();
      }
    } catch (err) {
      setProbeError(err instanceof ApiError ? err.detail || err.message : 'Probe execution failed');
    } finally {
      setProbing(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Subtle scrim */}
      <div
        onClick={onClose}
        className="backdrop-enter absolute inset-0 bg-earth-text/20"
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-label="API Discovery and Safe Probing"
        className="panel-enter-right relative w-[540px] max-w-[95vw] h-full bg-earth-surface border-l border-earth-border shadow-[-12px_0_40px_rgba(45,36,27,0.12)] flex flex-col"
      >
        {/* Header */}
        <div className="px-5 h-14 border-b border-earth-border flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Compass className="w-4 h-4 text-earth-accent stroke-[1.75]" />
            <h2 className="text-sm font-semibold text-earth-text">API Discovery &amp; Probing</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadEndpoints}
              title="Reload discovered endpoints"
              className="btn-tactile p-1.5 rounded-lg text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-earth-accent' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close discovery drawer"
              className="btn-tactile p-1.5 rounded-lg text-earth-secondary hover:text-earth-text hover:bg-earth-subtle cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 py-3 border-b border-earth-border bg-earth-base/60 shrink-0">
          <SegmentedControl<DiscoveryTab>
            ariaLabel="Discovery sections"
            size="sm"
            fullWidth
            value={tab}
            onChange={setTab}
            options={[
              { value: 'endpoints', label: 'Endpoints', count: endpoints.length },
              { value: 'openapi', label: 'Import OpenAPI' },
              { value: 'probe', label: 'Active Probe' }
            ]}
          />
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {tab === 'endpoints' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[180px] flex items-center h-8 rounded-lg border border-earth-border bg-earth-base px-2.5 focus-within:border-earth-accent focus-within:bg-earth-surface">
                  <Search className="w-3.5 h-3.5 text-earth-muted shrink-0" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter endpoints or services"
                    className="w-full h-full px-2 text-xs text-earth-text placeholder:text-earth-muted bg-transparent outline-none"
                  />
                </div>
                <SegmentedControl<'all' | 'observed' | 'spec' | 'probe'>
                  ariaLabel="Filter endpoints by discovery source"
                  size="xs"
                  value={sourceFilter}
                  onChange={setSourceFilter}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'observed', label: 'Observed' },
                    { value: 'spec', label: 'Spec' },
                    { value: 'probe', label: 'Probe' }
                  ]}
                />
              </div>

              {error && (
                <div className="p-3 rounded-lg bg-earth-error/8 border border-earth-error/25 text-xs text-earth-error flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {error}
                </div>
              )}

              {filteredEndpoints.length === 0 ? (
                <div className="py-10 text-center text-xs text-earth-muted">
                  {endpoints.length === 0
                    ? 'No endpoints discovered yet. Send traffic or import an OpenAPI spec.'
                    : 'No endpoints match the active filter.'}
                </div>
              ) : (
                <div className="rounded-xl border border-earth-border overflow-hidden divide-y divide-earth-border/70">
                  {filteredEndpoints.map((ep) => (
                    <div
                      key={`${ep.serviceName}:${ep.method}:${ep.path}`}
                      className="px-3.5 py-2.5 bg-earth-surface hover:bg-earth-base flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-earth-subtle border border-earth-border text-earth-accent shrink-0">
                            {ep.method}
                          </span>
                          <span className="font-mono text-earth-text truncate" title={ep.path}>
                            {ep.path}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-[11px] text-earth-muted">
                          <span>{ep.serviceName}</span>
                          <span>·</span>
                          <span className="capitalize">{ep.source}</span>
                          <span>·</span>
                          <span className="font-mono tabular-nums">{ep.observationCount} hits</span>
                        </div>
                      </div>
                      <div className="text-right font-mono text-[11px] shrink-0 tabular-nums">
                        {ep.lastStatusCode !== null && (
                          <div
                            className={`font-semibold ${
                              ep.lastStatusCode >= 400 ? 'text-earth-error' : 'text-earth-success'
                            }`}
                          >
                            {ep.lastStatusCode}
                          </div>
                        )}
                        {ep.lastDurationMs !== null && (
                          <div className="text-earth-muted">{ep.lastDurationMs}ms</div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'openapi' && (
            <form onSubmit={handleImportSpec} className="space-y-4 text-xs">
              <p className="text-earth-secondary leading-relaxed">
                Register an OpenAPI 3.x or Swagger 2.0 specification to map endpoints before traffic hits them.
              </p>

              <div className="space-y-1.5">
                <label className="block font-medium text-earth-text">Service name</label>
                <input
                  type="text"
                  required
                  value={specServiceName}
                  onChange={(e) => setSpecServiceName(e.target.value)}
                  placeholder="e.g. api-gateway"
                  className="w-full h-9 px-3 rounded-lg border border-earth-border bg-earth-base focus:bg-earth-surface focus:border-earth-accent outline-none font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-medium text-earth-text">Spec source</label>
                <SegmentedControl<'url' | 'json'>
                  ariaLabel="OpenAPI input mode"
                  size="xs"
                  value={specMode}
                  onChange={setSpecMode}
                  options={[
                    { value: 'url', label: 'Fetch from URL' },
                    { value: 'json', label: 'Paste JSON' }
                  ]}
                />
              </div>

              {specMode === 'url' ? (
                <div className="space-y-1.5">
                  <label className="block font-medium text-earth-text">OpenAPI JSON URL</label>
                  <input
                    type="url"
                    value={specUrl}
                    onChange={(e) => setSpecUrl(e.target.value)}
                    placeholder="http://localhost:3000/openapi.json"
                    className="w-full h-9 px-3 rounded-lg border border-earth-border bg-earth-base focus:bg-earth-surface focus:border-earth-accent outline-none font-mono"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="block font-medium text-earth-text">OpenAPI JSON document</label>
                  <textarea
                    rows={8}
                    value={specJson}
                    onChange={(e) => setSpecJson(e.target.value)}
                    placeholder='{"openapi":"3.0.0","paths":{"/health":{"get":{}}}}'
                    spellCheck={false}
                    className="w-full p-2.5 rounded-lg border border-earth-border bg-earth-base focus:bg-earth-surface focus:border-earth-accent outline-none font-mono text-[11px]"
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block font-medium text-earth-text">
                  Base URL <span className="text-earth-muted font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={specBaseUrl}
                  onChange={(e) => setSpecBaseUrl(e.target.value)}
                  placeholder="http://localhost:3000"
                  className="w-full h-9 px-3 rounded-lg border border-earth-border bg-earth-base focus:bg-earth-surface focus:border-earth-accent outline-none font-mono"
                />
              </div>

              {importFeedback && (
                <div
                  className={`p-3 rounded-lg border flex items-center gap-2 ${
                    importFeedback.kind === 'ok'
                      ? 'bg-earth-success/10 border-earth-success/30 text-earth-success'
                      : 'bg-earth-error/8 border-earth-error/25 text-earth-error'
                  }`}
                >
                  {importFeedback.kind === 'ok' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{importFeedback.text}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={importing}
                className="btn-tactile h-9 px-4 rounded-lg bg-earth-accent text-white font-semibold hover:bg-earth-accent/92 disabled:opacity-50 inline-flex items-center gap-2 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{importing ? 'Importing…' : 'Import Specification'}</span>
              </button>
            </form>
          )}

          {tab === 'probe' && (
            <div className="space-y-4 text-xs">
              <p className="text-earth-secondary leading-relaxed">
                Send safe read-only requests against discovered endpoints to verify health and populate live topology. Always preview with Dry Run first.
              </p>

              <div className="space-y-1.5">
                <label className="block font-medium text-earth-text">Target base URL</label>
                <input
                  type="url"
                  value={probeBaseUrl}
                  onChange={(e) => setProbeBaseUrl(e.target.value)}
                  placeholder="http://localhost:3000"
                  className="w-full h-9 px-3 rounded-lg border border-earth-border bg-earth-base focus:bg-earth-surface focus:border-earth-accent outline-none font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-medium text-earth-text">Scope to service</label>
                <select
                  value={probeService}
                  onChange={(e) => setProbeService(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-earth-border bg-earth-base outline-none cursor-pointer"
                >
                  <option value="">All discovered services</option>
                  {services.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              {platformConfig?.features?.allowMutatingProbes && (
                <label className="flex items-center gap-2 text-earth-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowMutating}
                    onChange={(e) => setAllowMutating(e.target.checked)}
                    className="accent-earth-accent"
                  />
                  <span>Include mutating HTTP methods (POST/PUT/DELETE)</span>
                </label>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={probing}
                  onClick={() => handleRunProbe(true)}
                  className="btn-tactile h-9 px-3.5 rounded-lg border border-earth-border bg-earth-subtle hover:bg-earth-hover text-earth-text font-medium cursor-pointer disabled:opacity-50"
                >
                  Dry Run Preview
                </button>
                <button
                  type="button"
                  disabled={probing}
                  onClick={() => handleRunProbe(false)}
                  className="btn-tactile h-9 px-4 rounded-lg bg-earth-accent text-white font-semibold hover:bg-earth-accent/92 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {probing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                  <span>{probing ? 'Probing…' : 'Execute Probe'}</span>
                </button>
              </div>

              {probeError && (
                <div className="p-3 rounded-lg bg-earth-error/8 border border-earth-error/25 text-earth-error flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {probeError}
                </div>
              )}

              {probeResult && (
                <div className="rounded-xl border border-earth-border bg-earth-base overflow-hidden">
                  <div className="px-3.5 py-2 border-b border-earth-border bg-earth-subtle flex items-center justify-between font-mono text-[11px]">
                    <span className="font-semibold text-earth-text">
                      {probeResult.dryRun ? 'Dry Run Plan' : 'Probe Results'}
                    </span>
                    <span className="text-earth-muted tabular-nums">
                      {probeResult.dryRun
                        ? `${probeResult.plannedCount} planned`
                        : `${probeResult.executedCount ?? probeResult.results.length} executed`}
                    </span>
                  </div>
                  <div className="divide-y divide-earth-border/60 font-mono text-[11px] max-h-72 overflow-y-auto">
                    {probeResult.dryRun
                      ? (probeResult.planned || []).map((item, i) => (
                          <div key={i} className="px-3.5 py-2 flex items-center gap-2">
                            <span className="font-semibold text-earth-accent">{item.method}</span>
                            <span className="truncate text-earth-text">{item.url}</span>
                          </div>
                        ))
                      : probeResult.results.map((item, i) => (
                          <div key={i} className="px-3.5 py-2 flex items-center justify-between gap-2">
                            <div className="min-w-0 flex items-center gap-2">
                              <span className="font-semibold text-earth-accent shrink-0">{item.method}</span>
                              <span className="truncate text-earth-text">{item.path}</span>
                            </div>
                            <span
                              className={`shrink-0 font-semibold tabular-nums ${
                                item.error || (item.statusCode && item.statusCode >= 400)
                                  ? 'text-earth-error'
                                  : 'text-earth-success'
                              }`}
                            >
                              {item.error
                                ? item.error
                                : `${item.statusCode ?? '—'} · ${item.durationMs ?? 0}ms`}
                            </span>
                          </div>
                        ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
