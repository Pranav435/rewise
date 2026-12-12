import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * The last line of defence: a screen that throws, or a part of the app that fails to download (a dropped connection
 * on a first visit, before the service worker holds it), shows a way back instead of a blank page. Reloading fetches
 * the app again; a session cut short is offered back at launch ("Your last session didn't finish").
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("Rewise could not show this screen", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page">
        <main className="page-main">
          <section className="card stack" role="alert">
            <h1>Something went wrong</h1>
            <p>Rewise couldn't show this screen. Reloading usually fixes it.</p>
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
              Reload Rewise
            </button>
          </section>
        </main>
      </div>
    );
  }
}
