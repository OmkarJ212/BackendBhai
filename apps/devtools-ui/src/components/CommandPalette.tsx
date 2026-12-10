import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Box,
  Compass,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Search,
  TerminalSquare,
  Zap
} from 'lucide-react';
import { RequestSummary, TopologyGranularity } from '../api/client';
import { GraphNode } from '../hooks/useDynamicTopology';
import { isLocalInspector } from '../config';

interface PaletteItem {
  id: string;
  group: 'Actions' | 'Services' | 'Requests';
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: 'ok' | 'error' | 'neutral';
  icon: typeof Box;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  nodes: GraphNode[];
  requests: RequestSummary[];
  granularity: TopologyGranularity;
  isPaused: boolean;
  onClose: () => void;
  onFocusNode: (nodeId: string) => void;
  onSelectRequest: (traceId: string) => void;
  onFitView: () => void;
  onToggleGranularity: () => void;
  onToggleWorkbench: () => void;
  onOpenDiscovery: () => void;
  onTogglePause: () => void;
  onRefresh: () => void;
}

export function CommandPalette({
  open,
  nodes,
  requests,
  granularity,
  isPaused,
  onClose,
  onFocusNode,
  onSelectRequest,
  onFitView,
  onToggleGranularity,
  onToggleWorkbench,
  onOpenDiscovery,
  onTogglePause,
  onRefresh
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      {
        id: 'act-fit',
        group: 'Actions',
        title: 'Fit topology to view',
        subtitle: 'Reset camera framing to show all nodes',
        badge: 'F',
        badgeTone: 'neutral',
        icon: Maximize2,
        run: onFitView
      },
      {
        id: 'act-granularity',
        group: 'Actions',
        title:
          granularity === 'service'
            ? 'Switch graph to API Calls view'
            : 'Switch graph to Services view',
        subtitle: 'Toggle topology granularity',
        badge: 'G',
        badgeTone: 'neutral',
        icon: Zap,
        run: onToggleGranularity
      },
      {
        id: 'act-workbench',
        group: 'Actions',
        title: 'Toggle Trace Workbench',
        subtitle: 'Waterfall, payloads, logs, and replay',
        badge: 'J',
        badgeTone: 'neutral',
        icon: TerminalSquare,
        run: onToggleWorkbench
      },
      {
        id: 'act-pause',
        group: 'Actions',
        title: isPaused ? 'Resume live traffic stream' : 'Pause live traffic stream',
        subtitle: 'Buffer incoming requests without shifting the list',
        icon: isPaused ? Play : Pause,
        run: onTogglePause
      },
      {
        id: 'act-refresh',
        group: 'Actions',
        title: 'Refresh topology and requests',
        icon: RefreshCw,
        run: onRefresh
      }
    ];

    if (!isLocalInspector) {
      actions.splice(3, 0, {
        id: 'act-discovery',
        group: 'Actions',
        title: 'Open API Discovery & Safe Probing',
        subtitle: 'Inspect endpoints, import OpenAPI, or run dry-run probes',
        icon: Compass,
        run: onOpenDiscovery
      });
    }

    const nodeItems: PaletteItem[] = nodes.map((n) => ({
      id: `node-${n.id}`,
      group: 'Services',
      title: n.label,
      subtitle: `${n.kind || 'service'} · ${n.spanCount > 0 ? `${n.avgDurationMs}ms avg` : `${n.inboundCalls} inbound`}`,
      badge: n.errorCount > 0 ? `${n.errorCount} err` : undefined,
      badgeTone: n.errorCount > 0 ? 'error' : 'neutral',
      icon: n.icon || Box,
      run: () => onFocusNode(n.id)
    }));

    const requestItems: PaletteItem[] = requests.slice(0, 25).map((r) => ({
      id: `req-${r.traceId}`,
      group: 'Requests',
      title: `${r.method} ${r.path}`,
      subtitle: `${r.rootService} · ${r.durationMs !== null ? `${r.durationMs}ms` : 'pending'}`,
      badge: r.statusCode !== null ? String(r.statusCode) : undefined,
      badgeTone: r.hasError ? 'error' : 'ok',
      icon: Activity,
      run: () => onSelectRequest(r.traceId)
    }));

    const all = [...actions, ...nodeItems, ...requestItems];
    const q = query.trim().toLowerCase();
    if (!q) return all.slice(0, 14);
    return all
      .filter((item) =>
        `${item.title} ${item.subtitle || ''} ${item.group}`.toLowerCase().includes(q)
      )
      .slice(0, 16);
  }, [
    nodes,
    requests,
    granularity,
    isPaused,
    query,
    onFitView,
    onToggleGranularity,
    onToggleWorkbench,
    onOpenDiscovery,
    onTogglePause,
    onRefresh,
    onFocusNode,
    onSelectRequest
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      } else if (e.key === 'Enter' && items[activeIndex]) {
        e.preventDefault();
        items[activeIndex].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, activeIndex, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4">
      <div
        onClick={onClose}
        className="backdrop-enter absolute inset-0 bg-earth-text/22"
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-label="Command palette"
        className="modal-enter relative w-full max-w-lg rounded-2xl bg-earth-surface border border-earth-border shadow-[0_20px_60px_rgba(45,36,27,0.18)] overflow-hidden"
      >
        <div className="px-4 h-12 border-b border-earth-border flex items-center gap-2.5">
          <Search className="w-4 h-4 text-earth-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a service, request, or command…"
            className="flex-1 h-full text-sm text-earth-text placeholder:text-earth-muted bg-transparent outline-none"
          />
          <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-earth-subtle border border-earth-border text-earth-muted">
            Esc
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto py-2 px-2">
          {items.length === 0 ? (
            <div className="py-8 text-center text-xs text-earth-muted">No matching results.</div>
          ) : (
            items.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIndex;
              const prevGroup = idx > 0 ? items[idx - 1].group : null;
              return (
                <React.Fragment key={item.id}>
                  {item.group !== prevGroup && (
                    <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold text-earth-muted">
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => {
                      item.run();
                      onClose();
                    }}
                    className={`w-full px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 text-left cursor-pointer transition-colors ${
                      active ? 'bg-earth-accent text-white' : 'text-earth-text hover:bg-earth-subtle'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 stroke-[1.75] ${
                          active ? 'text-white/90' : 'text-earth-secondary'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{item.title}</div>
                        {item.subtitle && (
                          <div
                            className={`text-[11px] truncate ${
                              active ? 'text-white/75' : 'text-earth-muted'
                            }`}
                          >
                            {item.subtitle}
                          </div>
                        )}
                      </div>
                    </div>
                    {item.badge && (
                      <span
                        className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold shrink-0 ${
                          active
                            ? 'bg-white/20 text-white'
                            : item.badgeTone === 'error'
                            ? 'bg-earth-error/10 text-earth-error'
                            : item.badgeTone === 'ok'
                            ? 'bg-earth-success/10 text-earth-success'
                            : 'bg-earth-subtle border border-earth-border text-earth-muted'
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
