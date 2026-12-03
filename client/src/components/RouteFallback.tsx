import { PageFrame, PageHeader } from "./ui";

/**
 * Static fallback shell for lazy route boundaries: the same PageFrame and
 * PageHeader the real page renders, plus quiet placeholder panels, so
 * loading a route chunk never flashes a different layout. Never a spinner
 * or a blank page. Motion/three-free (eager chain).
 */
export function RouteFallback({
  eyebrow,
  title,
  tagline,
  status,
}: {
  /** Optional small context line above the title (rarely needed). */
  eyebrow?: string;
  title: string;
  tagline: string;
  /** Optional one-line status under the tagline (e.g. "Connecting…"). */
  status?: string;
}) {
  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <PageHeader eyebrow={eyebrow} title={title} description={tagline} />
        {status ? (
          <p role="status" aria-live="polite" className="text-sm text-muted">
            {status}
          </p>
        ) : null}
        <div aria-hidden="true" className="flex flex-col gap-4">
          <div className="h-28 rounded-[var(--radius-panel)] border border-line bg-surface" />
          <div className="h-48 rounded-[var(--radius-panel)] border border-line bg-surface/60" />
        </div>
      </PageFrame>
    </main>
  );
}

export const CONNECTING_MESSAGE = "Connecting…";
export const RECONNECTING_MESSAGE = "Can't reach the server, retrying…";

/**
 * Shown while the session is unknown (first probe, or retrying). There is
 * no rail yet at this point, so it is a calm centred brand card, the same
 * card position the login form takes, rather than a framed page.
 */
export function SessionFallback({ reconnecting }: { reconnecting: boolean }) {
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
        <h1 className="sr-only">Solace</h1>
        <p className="text-sm text-muted">Warm espresso, quiet room.</p>
        <p role="status" aria-live="polite" className="text-sm font-medium text-ink">
          {reconnecting ? RECONNECTING_MESSAGE : CONNECTING_MESSAGE}
        </p>
      </div>
    </main>
  );
}
