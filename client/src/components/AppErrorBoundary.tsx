import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError, reloadOnceForChunkError } from "../lib/chunkReload";
import {
  DashboardAnchor,
  ErrorView,
  ReloadButton,
  describeError,
} from "./RouteError";

/**
 * Last-resort boundary around the whole app (providers and router), so a
 * crash above the router shows the branded logo card instead of a blank
 * white page. Route-level crashes never reach here: the router's
 * errorElement (RouteError) handles those with the rail still in place.
 *
 * It sits outside the router, so it uses a plain <a> rather than <Link>.
 */
export class AppErrorBoundary extends Component<
  { children: ReactNode },
  { error: unknown; hasError: boolean; reloading: boolean }
> {
  state = { error: null as unknown, hasError: false, reloading: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, hasError: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Solace crashed outside the router", error, info.componentStack);
    if (isChunkLoadError(error) && reloadOnceForChunkError()) {
      this.setState({ reloading: true });
    }
  }

  render() {
    const { error, hasError, reloading } = this.state;
    if (!hasError) return this.props.children;
    return (
      <ErrorView
        variant="screen"
        content={describeError(error, reloading)}
        busy={reloading}
        actions={
          <>
            <ReloadButton />
            <DashboardAnchor />
          </>
        }
      />
    );
  }
}
