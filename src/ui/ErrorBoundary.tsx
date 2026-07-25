import { Component, type ErrorInfo, type ReactNode } from 'react';

/**
 * Last resort for a render that throws.
 *
 * Without one, any exception below the root unmounts the whole tree and the
 * visitor gets a white page with nothing to act on -- and because the config
 * is written to localStorage before the data arrives and the table first
 * renders, a bad value from a share link survives the crash and breaks every
 * later visit too, on a clean URL. That is a link someone else can send.
 *
 * The individual bad values are typed at the merge point in `useConfig`; this
 * is here for the *next* field that misses one. Recovery is deliberately
 * blunt: drop the saved search and the share param, since those are the only
 * inputs that can be poisoned, and reload into the defaults.
 */
interface Props {
  children: ReactNode;
  /** The key to clear; passed in rather than imported to keep this generic. */
  storageKey: string;
}

export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('render failed', error, info.componentStack);
  }

  private reset = () => {
    try {
      localStorage.removeItem(this.props.storageKey);
    } catch {
      /* storage may be unavailable; the URL reset below still helps */
    }
    const url = new URL(window.location.href);
    url.searchParams.delete('s');
    window.location.replace(url.toString());
  };

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="app">
        <div className="panel">
          <div className="empty">
            Something in this search could not be displayed — most likely a link that was edited or
            truncated.
            <br />
            <button className="share-link" onClick={this.reset}>
              Start from the default search
            </button>
          </div>
        </div>
      </div>
    );
  }
}
