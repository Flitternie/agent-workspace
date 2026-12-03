// Dedicated protected ErrorBoundary wrapping any active Skin Module.
// If an external `.tsx`/`.mjs` skin throws during render or lifecycle, this immediately
// renders the safe `Standard` fallback and triggers automatic rollback + recovery notice.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  resetKey: string;
  fallback: ReactNode;
  onCrash: (message: string) => void;
  children: ReactNode;
}

interface State {
  crashed: boolean;
}

export class SkinErrorBoundary extends Component<Props, State> {
  state: State = { crashed: false };

  static getDerivedStateFromError(): State {
    return { crashed: true };
  }

  componentDidCatch(error: Error, _info: ErrorInfo): void {
    this.props.onCrash(error?.message || String(error));
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.crashed && prev.resetKey !== this.props.resetKey) {
      this.setState({ crashed: false });
    }
  }

  render(): ReactNode {
    return this.state.crashed ? this.props.fallback : this.props.children;
  }
}
