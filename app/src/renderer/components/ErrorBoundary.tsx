import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  children: ReactNode;
  /** Compact inline fallback for panels/messages instead of a full-window banner. */
  compact?: boolean;
  /** Changing this key resets a caught error (e.g. when switching agent or preview path). */
  resetKey?: string;
}

interface State {
  error: Error | null;
}

/** Catches render-time exceptions so untrusted Markdown or panel errors never blank the whole window. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] render error:', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const msg = this.state.error.message || t('Something went wrong while rendering.');
    if (this.props.compact) {
      return (
        <div className="error-text pad" role="alert">
          {t('Could not render this section: {error}', { error: msg })}{' '}
          <button type="button" className="btn btn-sm" onClick={() => this.setState({ error: null })}>
            {t('Retry')}
          </button>
        </div>
      );
    }
    return (
      <div className="error-text pad" role="alert">
        <p>{t('Something went wrong while rendering.')}</p>
        <p className="mono small">{msg}</p>
        <button type="button" className="btn btn-sm" onClick={() => window.location.reload()}>
          {t('Reload')}
        </button>
      </div>
    );
  }
}
