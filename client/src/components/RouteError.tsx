import { useEffect, useState, type ReactNode } from "react";
import { Link, isRouteErrorResponse, useRouteError } from "react-router-dom";
import { PageFrame, PageHeader } from "./ui";
import { isChunkLoadError, reloadOnceForChunkError } from "../lib/chunkReload";

/**
 * Branded error pages. Motion/three-free (eager chain).
 *
 * - RouteError: the router's errorElement (render crashes, stale lazy chunks).
 * - NotFoundPage: unknown addresses inside the app.
 * - ErrorView + describeError are shared with AppErrorBoundary, which catches
 *   crashes above the router and so cannot use router hooks or <Link>.
 *
 * `variant="page"` renders inside the app rail (nav stays usable);
 * `variant="screen"` is the full-screen logo card used above the layout.
 */

export type ErrorVariant = "page" | "screen";

export type ErrorContent = {
  title: string;
  message: string;
  detail?: string;
};

const PRIMARY_ACTION =
  "press inline-flex min-h-11 items-center justify-center rounded-box bg-ink px-4 py-2 text-sm font-semibold text-paper hover:bg-ink/90";
const SECONDARY_ACTION =
  "press inline-flex min-h-11 items-center justify-center rounded-box border border-ink/15 bg-surface px-4 py-2 text-sm font-semibold hover:border-ink/45 hover:bg-ink/[0.03]";

/**
 * Router errorElement. Stale deploy (a lazy page chunk is gone): reload once
 * automatically; if that already happened, offer a Reload button. Anything
 * else: a calm "something went wrong" with the error text under Details.
 */
export function RouteError({ variant = "page" }: { variant?: ErrorVariant }) {
  const error = useRouteError();
  const reloading = useChunkReload(error);
  const chunkError = isChunkLoadError(error);

  return (
    <ErrorView
      variant={variant}
      content={describeError(error, reloading)}
      busy={reloading}
      actions={
        <>
          <ReloadButton />
          <Link
            to="/dashboard"
            reloadDocument={chunkError}
            className={SECONDARY_ACTION}
          >
            Go to dashboard
          </Link>
        </>
      }
    />
  );
}

/** Unknown address inside the app: say so instead of silently redirecting. */
export function NotFoundPage() {
  return (
    <ErrorView
      variant="page"
      content={{
        title: "Page not found",
        message:
          "There's nothing at this address. It may have been mistyped or moved.",
      }}
      actions={
        <Link to="/dashboard" className={PRIMARY_ACTION}>
          Go to dashboard
        </Link>
      }
    />
  );
}

/** Starts the one-time stale-chunk reload; true while it is underway. */
export function useChunkReload(error: unknown): boolean {
  const chunkError = isChunkLoadError(error);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    if (chunkError && reloadOnceForChunkError()) setReloading(true);
  }, [chunkError]);
  return reloading;
}

export function ReloadButton({ primary = true }: { primary?: boolean }) {
  return (
    <button
      type="button"
      onClick={() => window.location.reload()}
      className={primary ? PRIMARY_ACTION : SECONDARY_ACTION}
    >
      Reload
    </button>
  );
}

/** Plain-anchor dashboard link for places outside the router. */
export function DashboardAnchor() {
  return (
    <a href="/dashboard" className={SECONDARY_ACTION}>
      Go to dashboard
    </a>
  );
}

export function ErrorView({
  variant,
  content,
  busy = false,
  actions,
}: {
  variant: ErrorVariant;
  content: ErrorContent;
  /** True while an automatic reload is underway: hides actions and details. */
  busy?: boolean;
  actions?: ReactNode;
}) {
  const message = (
    <p
      role={busy ? "status" : "alert"}
      aria-live="polite"
      className="max-w-prose text-sm text-muted"
    >
      {content.message}
    </p>
  );
  const actionRow =
    !busy && actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null;
  const details =
    !busy && content.detail ? (
      <details className="w-full text-left text-xs text-muted">
        <summary className="cursor-pointer select-none font-medium">
          Details
        </summary>
        <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-box bg-ink/[0.04] p-3 font-mono">
          {content.detail}
        </pre>
      </details>
    ) : null;

  if (variant === "screen") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-paper px-4 py-10 text-ink">
        <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-[var(--radius-panel)] border border-line bg-surface px-6 py-8 text-center sm:px-8">
          <img
            src="/solace-logo.png"
            alt=""
            width={480}
            height={244}
            className="h-auto w-32"
          />
          <h1 className="font-display text-xl font-semibold">{content.title}</h1>
          {message}
          {actionRow ? <div className="flex justify-center">{actionRow}</div> : null}
          {details}
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader title={content.title} />
        <section className="flex flex-col items-start gap-4 rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-6">
          {message}
          {actionRow}
          {details}
        </section>
      </PageFrame>
    </main>
  );
}

export function describeError(error: unknown, reloading: boolean): ErrorContent {
  if (isChunkLoadError(error)) {
    return reloading
      ? {
          title: "Updating Solace",
          message: "A new version is out. Loading it now…",
        }
      : {
          title: "Solace was updated",
          message:
            "This page belongs to an older version of the app. Reload to get the latest one. Nothing you saved is lost.",
          detail: errorText(error),
        };
  }

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      return {
        title: "Page not found",
        message:
          "There's nothing at this address. It may have been mistyped or moved.",
      };
    }
    return {
      title: "Something went wrong",
      message: "The server couldn't load this page. Try reloading.",
      detail: `${error.status} ${error.statusText}`.trim(),
    };
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return {
      title: "You're offline",
      message:
        "This page couldn't load without a connection. Reconnect and reload.",
      detail: errorText(error),
    };
  }

  return {
    title: "Something went wrong",
    message:
      "This page hit an unexpected error. Reloading usually fixes it. Everything already saved is safe.",
    detail: errorText(error),
  };
}

function errorText(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return undefined;
}
