import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  children: ReactNode;
  /** Changing this value clears a caught error (e.g., switching agents or files). */
  resetKey?: unknown;
  /** Compact fallback for an inner pane rather than the whole app. */
  compact?: boolean;
}

interface State {
  error: Error | null;
}

/** Isolates unexpected render crashes so one malformed message or panel cannot blank the whole window. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { compact } = this.props;
    return (
      <div className={compact ? 'error-boundary error-boundary-compact' : 'error-boundary'} role="alert" data-testid="error-boundary" data-amw-protected="">
        <div className="error-boundary-title">{t('Something went wrong')}</div>
        {error.message ? <div className="error-text small mono">{error.message}</div> : null}
        <div className="row">
          <button type="button" className="btn btn-sm" onClick={() => this.setState({ error: null })}>
            {t('Try again')}
          </button>
          {!compact ? (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => window.location.reload()}>
              {t('Reload')}
            </button>
          ) : null}
        </div>
      </div>
    );
  }
}
