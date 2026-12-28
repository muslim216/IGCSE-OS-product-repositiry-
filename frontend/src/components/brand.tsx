/* Avora brand motifs. Reusable, decorative, and — except where a wordmark
   carries the product name as real text — non-interactive and aria-hidden, so
   they add art direction without touching the accessibility tree (UX-14). Every
   graphic inherits `currentColor`, so a caller sets the colour with a token
   class (`text-brand-600`, `text-ink-900`) rather than a hex (UX-3). */

/**
 * avora's mark: a pointed Ottoman arch, a way in. Drawn in `currentColor`, and
 * the same shape as the public site's header and `public/favicon.svg`.
 */
export function AvoraMark({ className = "h-8 w-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 30" aria-hidden className={`${className} shrink-0`}>
      <path
        d="M2 28V13C2 8 7 4 12 1.5 17 4 22 8 22 13v15z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The compact lockup used in navigation and page chrome: the mark beside the
 * "avora" name.
 */
export function AvoraLockup({ className = "" }: { className?: string }) {
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <AvoraMark className="h-7 w-6 shrink-0 text-brand-600" />
      <span className="font-serif text-[27px] leading-none lowercase text-ink-900">avora</span>
    </div>
  );
}

/**
 * The full-screen state while the session is being restored on first load: the
 * mark, gently breathing, rather than a line of grey "Loading…" text.
 */
export function BrandedLoading() {
  return (
    <div
      role="status"
      aria-label="Loading avora"
      className="flex h-screen items-center justify-center bg-canvas"
    >
      <AvoraMark className="h-10 w-10 animate-pulse text-brand-600" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}
