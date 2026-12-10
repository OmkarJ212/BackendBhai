import React, { Component, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props { children: ReactNode; }
interface State { hasError: boolean; error: Error | null; }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col h-screen w-screen bg-earth-base text-earth-text items-center justify-center p-8">
          <AlertTriangle className="w-12 h-12 text-earth-error mb-4" />
          <h2 className="text-xl font-bold mb-2">Something went wrong</h2>
          <pre className="text-sm text-earth-error bg-white border border-earth-border p-4 rounded-lg max-w-2xl overflow-auto mb-4">
            {this.state.error?.message}
          </pre>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, error: null })}
              className="flex items-center gap-2 px-4 py-2 border border-earth-border bg-white text-earth-text rounded-lg hover:bg-earth-border/40 transition-colors"
            >
              Try again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex items-center gap-2 px-4 py-2 bg-earth-accent text-earth-base rounded-lg hover:opacity-90 transition-opacity"
            >
              <RefreshCw className="w-4 h-4" /> Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
