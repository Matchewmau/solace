import {
  Component,
  Suspense,
  lazy,
  useMemo,
  type ComponentType,
  type ReactNode,
} from "react";
import { PageFrame, PageHeader } from "../components/ui";

/**
 * /showcase — isolated 3D showcase. Static brand hero always renders
 * (meaningful content with JS disabled or WebGL absent); the three.js
 * scene loads lazily in its own chunk and never touches the POS chain.
 */

type SceneModule = { default: ComponentType };

function defaultSceneLoader(): Promise<SceneModule> {
  return import("../three/ShowcaseScene");
}

/** WebGL presence probe — canvas context or nothing. */
export function isWebGLAvailable(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    return gl !== null && gl !== undefined;
  } catch {
    return false;
  }
}

/** Static brand hero — real content, shown on every path. */
export function ShowcaseHero() {
  return (
    <PageHeader
      title="Showcase"
      description="Warm espresso, quiet room. A slow-turning mark in brand ink and accent."
    />
  );
}

/** Meaningful static fallback — brand content, never a spinner. */
export function ShowcaseFallback() {
  return (
    <div
      aria-label="3D showcase fallback"
      className="flex flex-col gap-4 rounded-[var(--radius-panel)] border border-line bg-surface p-4 sm:p-5"
    >
      <div
        aria-hidden="true"
        className="flex h-40 items-center justify-center rounded-box bg-ink text-paper sm:h-56"
      >
        <span className="font-display text-6xl font-semibold">
          S
        </span>
      </div>
      <p className="text-sm text-muted">
        Solace in still form. The turning mark needs WebGL, but the coffee
        doesn&apos;t.
      </p>
    </div>
  );
}

export class ShowcaseErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <ShowcaseFallback />;
    return this.props.children;
  }
}

export default function ShowcasePage({
  sceneLoader = defaultSceneLoader,
}: {
  /** Injectable for tests (e.g. a rejecting loader). */
  sceneLoader?: () => Promise<SceneModule>;
}) {
  const webgl = isWebGLAvailable();
  const Scene = useMemo(() => lazy(sceneLoader), [sceneLoader]);

  return (
    <main className="min-h-screen bg-paper text-ink">
      <PageFrame>
        <ShowcaseHero />
        {webgl ? (
          <ShowcaseErrorBoundary>
            <Suspense fallback={<ShowcaseFallback />}>
              <Scene />
            </Suspense>
          </ShowcaseErrorBoundary>
        ) : (
          <ShowcaseFallback />
        )}
      </PageFrame>
    </main>
  );
}
