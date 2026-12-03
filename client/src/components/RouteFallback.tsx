import { PageFrame } from "./ui";

/**
 * Static brand fallback shell: lazy route boundaries and the session gate
 * render meaningful brand content, never a spinner or a blank page.
 * Motion/three-free (eager chain).
 */
export function RouteFallback({
  eyebrow,
  title,
  tagline,
  status,
}: {
  eyebrow: string;
  title: string;
  tagline: string;
  /** Optional one-line status under the tagline (e.g. "Connecting…"). */
  status?: string;
}) {
  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <div className="flex flex-col gap-3">
          <p className="label text-xs text-muted">{eyebrow}</p>
          <h1 className="text-4xl font-semibold">{title}</h1>
          <p className="text-sm text-muted">{tagline}</p>
          {status ? (
            <p role="status" aria-live="polite" className="text-xs text-muted">
              {status}
            </p>
          ) : null}
        </div>
      </PageFrame>
    </main>
  );
}

export const CONNECTING_MESSAGE = "Connecting…";
export const RECONNECTING_MESSAGE = "Can't reach the server, retrying…";

/** Shown while the session is unknown (first probe, or retrying). */
export function SessionFallback({ reconnecting }: { reconnecting: boolean }) {
  return (
    <RouteFallback
      eyebrow="Cafe"
      title="Solace"
      tagline="Warm espresso, quiet room."
      status={reconnecting ? RECONNECTING_MESSAGE : CONNECTING_MESSAGE}
    />
  );
}
