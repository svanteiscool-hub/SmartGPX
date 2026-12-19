import { Capacitor } from '@capacitor/core';
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { breadcrumb } from '../lib/crashLog';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Keeps a MapLibre/WebView throw from wiping the whole app to a blank screen. */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    breadcrumb(`react error: ${error.message}`, true);
    console.error('AppErrorBoundary', error, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ error: null });
    window.location.reload();
  };

  private handleHome = () => {
    this.setState({ error: null });
    window.dispatchEvent(new CustomEvent('smartgpx-crash-report'));
    window.location.hash = '';
    window.location.reload();
  };

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <div className="ui-screen" style={{ padding: 24 }}>
        <h1 className="ui-large-title">Something went wrong</h1>
        <p className="ui-subtitle">{this.state.error.message}</p>
        <div className="home-actions" style={{ marginTop: 24 }}>
          <button
            type="button"
            className="ui-button ui-button-filled ui-button-large"
            onClick={this.handleReload}
          >
            Reload app
          </button>
          <button
            type="button"
            className="ui-button ui-button-tinted ui-button-large"
            onClick={this.handleHome}
          >
            {Capacitor.isNativePlatform() ? 'Reload to home' : 'Reload editor'}
          </button>
        </div>
      </div>
    );
  }
}
