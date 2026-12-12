/**
 * Shown the moment a link is tapped while the next screen is still on its
 * way (weak data can take seconds), so the tap never looks ignored.
 */
export function ScreenSkeleton({ label }: { label: string }) {
  return (
    <main className="safe-top mx-auto w-full max-w-[520px] px-4 pt-4" aria-busy="true" data-testid="route-loading">
      <div className="flex items-center gap-3" aria-hidden>
        <span className="skeleton size-11 rounded-full" />
        <span className="flex-1 space-y-2">
          <span className="skeleton block h-4 w-2/3 rounded-full" />
          <span className="skeleton block h-3 w-1/3 rounded-full" />
        </span>
      </div>
      <div className="mt-6 space-y-3" aria-hidden>
        <span className="skeleton block h-28 rounded-2xl" />
        <span className="skeleton block h-40 rounded-2xl" />
      </div>
      <p className="mt-6 flex items-center justify-center gap-2 font-semibold text-violet" role="status">
        <span className="spinner" aria-hidden /> {label}
      </p>
    </main>
  );
}
