import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { NavLink, useLocation } from "react-router-dom";
import { createPortal } from "react-dom";
import { usePresence } from "../lib/motion";
import { LooseFeather } from "./drawings";

/* Shared Avora primitives. Generic by design: every component here takes its
   data via props so it can be reused across Students, Lessons, Homework,
   Assessments, Readiness, Reports and future organization-level pages. */

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function InitialsAvatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const sizing = size === "sm" ? "h-7 w-7 text-[11px]" : "h-9 w-9 text-xs";
  return (
    <span
      aria-hidden
      className={`grid ${sizing} shrink-0 place-items-center rounded-full border border-line bg-surface font-medium text-ink-700`}
    >
      {initials(name)}
    </span>
  );
}

export function SectionHeader({
  title,
  description,
  action,
  level: Heading = "h3",
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  /** The heading level, for a page whose sections sit directly under its h1. */
  level?: "h2" | "h3";
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <div>
        <Heading className="font-serif text-xl leading-snug font-medium text-ink-900">
          {title}
        </Heading>
        {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
      </div>
      {action && <div className="shrink-0 text-sm">{action}</div>}
    </div>
  );
}

/** One section of a page, set off by a single line above it. Not a box: a box is
    for something you can open or pick up (T-100). */
export function SectionCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`avora-enter border-t border-line-strong py-5 ${className}`}>
      {children}
    </section>
  );
}

export type TabItem = {
  id: string;
  label: string;
  /** Present on every item for link tabs (routes); absent for button tabs. */
  to?: string;
  /** A count shown beside the label, read aloud as "N to review". */
  badge?: number;
};

const TAB_BASE =
  "avora-press inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap border-b-2 px-1 text-sm transition";
const tabTone = (on: boolean) =>
  on
    ? "border-ink-900 font-medium text-ink-900"
    : "border-transparent text-ink-500 hover:text-ink-900 forced-colors:border-b-[Canvas]";

function TabBadge({ count }: Readonly<{ count: number }>) {
  return (
    <span title={`${count} to review`} className="text-xs font-semibold text-warn-700">
      {count}
      <span className="sr-only"> to review</span>
    </span>
  );
}

/** On a phone the bar is wider than the screen, so the tab you are on can be out of
 *  sight. Only the bar moves, never the page, and only when the tab changes: moving
 *  it on every render would fight a finger on it. */
function useTabInView(barRef: RefObject<HTMLElement>, open: string | undefined) {
  useEffect(() => {
    const bar = barRef.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-current="page"], [aria-selected="true"]');
    if (!bar || !tab || bar.scrollWidth <= bar.clientWidth) return;
    bar.scrollLeft = tab.offsetLeft - bar.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
  }, [barRef, open]);
}

/** Its own component because only a bar of links may ask the router where it is. */
function LinkTabs({
  label,
  items,
  bar,
}: Readonly<{ label: string; items: TabItem[]; bar: string }>) {
  const barRef = useRef<HTMLElement>(null);
  useTabInView(barRef, useLocation().pathname);
  return (
    <nav ref={barRef} aria-label={label} className={bar}>
      {items.map((t) => (
        <NavLink
          key={t.id}
          to={t.to as string}
          className={({ isActive }) => `${TAB_BASE} ${tabTone(isActive)}`}
        >
          {t.label}
          {t.badge ? <TabBadge count={t.badge} /> : null}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * The page's section tabs. Items with `to` are links to routes (a nav landmark,
 * `aria-current` on the open one); without it they are buttons in a tablist
 * (`selected`/`onSelect`), where the arrow keys only move focus and Enter or
 * Space opens the tab, because each panel loads over the network. The open tab
 * is shown by weight and an underline as well as colour.
 */
export function Tabs({
  label,
  items,
  selected,
  onSelect,
  idPrefix,
  className = "",
}: Readonly<{
  label: string;
  items: TabItem[];
  selected?: string;
  onSelect?: (id: string) => void;
  /** Ties each tab to its panel: `${idPrefix}-tab-${id}`, `${idPrefix}-panel-${id}`. */
  idPrefix?: string;
  className?: string;
}>) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const barRef = useRef<HTMLDivElement>(null);
  useTabInView(barRef, selected);
  // No negative margin on the tabs: inside an overflow container it made the bar
  // scroll by 1px and clipped the underline. Each tab's own 2px underline sits
  // directly on the bar's rule instead.
  // On a phone the bar scrolls: the fade at its right edge is the hint that more
  // tabs are there, and the padding keeps the last one clear of it.
  const bar = `flex gap-6 overflow-x-auto border-b border-line max-sm:pr-8 max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] ${className}`;
  if (items.every((t) => t.to)) return <LinkTabs label={label} items={items} bar={bar} />;
  function onKey(e: ReactKeyboardEvent<HTMLButtonElement>, i: number) {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    refs.current[items[(to + items.length) % items.length].id]?.focus();
  }
  return (
    <div ref={barRef} role="tablist" aria-label={label} className={bar}>
      {items.map((t, i) => {
        const on = selected === t.id;
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={idPrefix ? `${idPrefix}-tab-${t.id}` : undefined}
            aria-selected={on}
            aria-controls={idPrefix && on ? `${idPrefix}-panel-${t.id}` : undefined}
            tabIndex={on ? 0 : -1}
            onClick={() => {
              onSelect?.(t.id);
              refs.current[t.id]?.focus();
            }}
            onKeyDown={(e) => onKey(e, i)}
            className={`${TAB_BASE} ${tabTone(on)}`}
          >
            {t.label}
            {t.badge ? <TabBadge count={t.badge} /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** One figure with its label. No value renders a dash and says "No data yet":
    a missing measurement is never shown as 0 (PROD-2). A real 0 still shows. */
export function Kpi({
  label,
  value,
  suffix,
}: Readonly<{
  label: string;
  value?: string | number | null;
  suffix?: string;
}>) {
  const missing = value === undefined || value === null || value === "" || Number.isNaN(value);
  return (
    <div className="min-w-0 border-t border-line-strong pt-3">
      <p className="text-xs font-medium text-ink-500">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums tracking-tight text-ink-900">
        {missing ? (
          <>
            <span aria-hidden>–</span>{" "}
            <small className="text-xs font-medium text-ink-500">No data yet</small>
          </>
        ) : (
          value
        )}
        {!missing && suffix && (
          <small className="ml-1 text-xs font-medium text-ink-500">{suffix}</small>
        )}
      </p>
    </div>
  );
}

export type ReadinessStatus = "on_track" | "needs_attention" | "at_risk";

const STATUS_STYLES: Record<ReadinessStatus, { label: string; classes: string }> = {
  on_track: { label: "On track", classes: "text-ok-700" },
  needs_attention: { label: "Needs attention", classes: "text-warn-700" },
  at_risk: { label: "At risk", classes: "text-risk-600" },
};

export function StatusBadge({ status }: { status: ReadinessStatus }) {
  const { label, classes } = STATUS_STYLES[status];
  return <span className={`text-sm font-medium ${classes}`}>{label}</span>;
}

/**
 * Direction of travel, or nothing at all.
 *
 * `null` renders no arrow: one readiness point is not a trend, and "→" would
 * claim a movement that was never measured (UX-31, PROD-2). Shared because
 * three surfaces now pair a value with its direction — the class page, the
 * student's home and the parent screen — and a fourth copy of this rule is a
 * fourth chance for one of them to default `null` to "flat".
 */
export function DirectionMark({ direction }: { direction?: string | null }) {
  // The wire types direction as a string; anything but the three known values
  // renders nothing rather than defaulting to "flat" (PROD-2).
  if (direction !== "up" && direction !== "flat" && direction !== "down") return null;
  const glyph = direction === "up" ? "↑" : direction === "down" ? "↓" : "→";
  const tone =
    direction === "up" ? "text-ok-700" : direction === "down" ? "text-risk-600" : "text-ink-500";
  // role="img" with an aria-label makes assistive technology announce the label
  // and ignore the glyph, which a screen reader would otherwise read as a symbol
  // name or skip entirely (CodeRabbit). The glyph is hidden as decorative.
  return (
    <span role="img" className={tone} aria-label={`Trending ${direction}`}>
      <span aria-hidden>{glyph}</span>
    </span>
  );
}

export function EmptyState({
  title,
  hint,
  action,
  art = <LooseFeather className="h-12" />,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  /** The drawing above the words. Missing readiness passes the dotted feather
      that means it everywhere else; something that failed to load passes null. */
  art?: ReactNode;
}) {
  return (
    <div className="py-6 text-center">
      {art && <div className="mb-3 flex justify-center">{art}</div>}
      <p className="text-sm font-medium text-ink-700">{title}</p>
      {hint && <p className="mx-auto mt-1 max-w-sm text-sm text-ink-500">{hint}</p>}
      {action && <div className="mt-3 text-sm">{action}</div>}
    </div>
  );
}

/**
 * Holds its last render while `frozen`. Something animating out has usually
 * been closed by clearing the very state its contents were drawn from, so for
 * the length of the exit its parent is handing it "Remove undefined?" — this
 * keeps what was on screen when it started to leave.
 */
/* Something on its way out must not be operable. `pointer-events: none` in
   index.css stops the mouse, but focus is still inside: a second Enter on a
   dialog's confirm button during the exit would fire it again. `inert` takes
   the whole subtree out of focus and the accessibility tree. Spread rather
   than written as a prop because React 18 has no typed `inert`. */
const INERT = { inert: "" };
const FOCUSABLE =
  'a[href]:not([tabindex="-1"]),button:not([tabindex="-1"]),input:not([type="hidden"]):not([tabindex="-1"]),select:not([tabindex="-1"]),textarea:not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])';

const Freeze = memo(
  function Freeze({ children }: { frozen: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (_previous, next) => next.frozen,
);

/**
 * A panel that folds open and shut under a disclosure button. Its children are
 * mounted only while it is open (or folding shut), so a query inside one still
 * waits for the panel to be opened. `className` goes on the content itself,
 * inside the fold, so a top margin collapses with the panel instead of
 * lingering as a gap.
 */
export function Reveal({
  open,
  id,
  className = "",
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const { mounted, closing } = usePresence(open);
  if (!mounted) return null;
  return (
    <div
      id={id}
      className="avora-reveal"
      data-closing={closing || undefined}
      {...(closing ? INERT : null)}
    >
      <div>
        <div className={className}>
          <Freeze frozen={closing}>{children}</Freeze>
        </div>
      </div>
    </div>
  );
}

type OpenModal = { overlay: () => HTMLElement | null };
/** Open dialogs, innermost last. */
const openModals: OpenModal[] = [];
/** The last few elements to take focus, so a dialog can find its opener even
    after a child with autoFocus has moved focus on. */
const recentFocus: HTMLElement[] = [];
if (typeof document !== "undefined") {
  const remember = (el: HTMLElement | null) => {
    if (!el) return;
    recentFocus.push(el);
    if (recentFocus.length > 8) recentFocus.shift();
  };
  document.addEventListener("focusin", (e) => {
    if (e.target instanceof HTMLElement) remember(e.target);
  });
  // A press counts as the newest "focus" too: Safari does not focus a clicked
  // button, and a menu item or div trigger is never focusable, so without this
  // the opener would be an unrelated control focused earlier.
  for (const type of ["pointerdown", "mousedown"]) {
    document.addEventListener(type, (e) => {
      if (e.target instanceof Element)
        remember(e.target.closest<HTMLElement>("button,[role=button],a,[tabindex]"));
    });
  }
}

const MODAL_INERT = "data-modal-inert";

/** Inert for everything in <body> except the top dialog and live regions
    (toasts), which must stay announceable. Recomputed on every open and close
    so a non-top dialog closing never un-inerts the page under another. */
function syncInert() {
  const top = openModals.at(-1)?.overlay() ?? null;
  for (const el of Array.from(document.body.children)) {
    const ours = el.hasAttribute(MODAL_INERT);
    const keep = !top || el === top || (el as HTMLElement).dataset.liveRegion !== undefined;
    if (keep) {
      if (ours) {
        el.removeAttribute("inert");
        el.removeAttribute(MODAL_INERT);
      }
    } else if (!el.hasAttribute("inert")) {
      el.setAttribute("inert", "");
      el.setAttribute(MODAL_INERT, "");
    }
  }
}

function focusables(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) =>
      !el.hasAttribute("disabled") &&
      !el.closest('fieldset[disabled],[hidden],[inert],[aria-hidden="true"]') &&
      (el.checkVisibility?.({ visibilityProperty: true }) ?? true),
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  // The latest onClose, read through a ref so the effect below runs once per
  // opening. Callers pass an inline function, so it is a new one on every
  // parent render; with it in the effect's deps, any background refetch above
  // the dialog re-ran the effect and pulled focus off the button the user was
  // on, back to the panel.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const overlayRef = useRef<HTMLDivElement>(null);

  // Focus is held inside the panel while it is open (Tab and Shift+Tab wrap),
  // everything else in <body> is made inert so a screen reader cannot wander
  // behind it, and focus goes back to the opener on close. Native <dialog>
  // would do this but changes the stacking/animation the overlay relies on.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    // From the focusin history, not activeElement: a child with autoFocus has
    // already taken focus by now, and would be mistaken for the opener.
    const opener =
      [...recentFocus].reverse().find((el) => el.isConnected && !panel.contains(el)) ?? null;
    const entry: OpenModal = { overlay: () => overlayRef.current };
    openModals.push(entry);
    syncInert();
    if (!panel.contains(document.activeElement)) (focusables(panel)[0] ?? panel).focus();

    function onKey(e: KeyboardEvent) {
      // Only the top dialog reacts, so Escape closes one at a time and an
      // outer dialog cannot pull focus out of an inner one.
      if (openModals.at(-1) !== entry || !panel) return;
      if (e.key === "Escape") onCloseRef.current();
      if (e.key !== "Tab") return;
      const items = focusables(panel);
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) {
        e.preventDefault();
        panel.focus();
      } else if (!panel.contains(document.activeElement) || document.activeElement === panel) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const wasTop = openModals.at(-1) === entry;
      openModals.splice(openModals.indexOf(entry), 1);
      syncInert();
      if (!wasTop) return;
      // Safari does not focus a clicked button, and the opener may be gone
      // (a deleted row): fall back to the main landmark rather than <body>.
      const target =
        opener && opener !== document.body && opener.isConnected
          ? opener
          : document.getElementById("main");
      target?.focus();
    };
  }, [open]);

  const { mounted, closing } = usePresence(open);
  // Per dialog, not one shared id: a dialog that opens while another is still
  // fading out would otherwise be labelled by the outgoing one's title.
  const titleId = useId();
  if (!mounted) return null;
  // Rendered into <body>, not where it is written. Cards lift on hover with a
  // transform, and a transformed ancestor becomes the containing block for a
  // `fixed` descendant: a dialog left inside a card would shrink to that card
  // the moment the pointer — which is over the dialog, so over the card —
  // counted as hovering it.
  return createPortal(
    <div
      ref={overlayRef}
      className="avora-overlay fixed inset-0 z-50 grid place-items-center p-4"
      data-closing={closing || undefined}
      {...(closing ? INERT : null)}
    >
      <button
        type="button"
        aria-label="Close dialog"
        className="avora-backdrop absolute inset-0 bg-ink-900/45"
        onClick={onClose}
        tabIndex={-1}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative w-full max-w-md rounded-xl border border-line bg-surface p-6 shadow-lg outline-none"
      >
        <Freeze frozen={closing}>
          <h2 id={titleId} className="text-xl text-ink-900">
            {title}
          </h2>
          <div className="mt-4">{children}</div>
        </Freeze>
      </div>
    </div>,
    document.body,
  );
}

/** Long enough to read: four seconds, and one more for every fifteen words past
    ten. */
export const toastMs = (message: string) =>
  4000 + (Math.max(0, message.split(/\s+/).length - 10) / 15) * 1000;

/** Subtle success confirmation: a small self-dismissing toast, never a banner. */
export function useToast(): { toast: ReactNode; showToast: (message: string) => void } {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const showToast = useCallback((next: string) => {
    setMessage(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), toastMs(next));
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  const { mounted, closing } = usePresence(message !== null);

  // In <body> for the same reason as Modal: a page may place `toast` inside a
  // card, and a hovered card would otherwise capture a `fixed` child.
  const toast = createPortal(
    <div
      aria-live="polite"
      data-live-region
      className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4 max-md:bottom-[calc(5rem+env(safe-area-inset-bottom))]"
    >
      {mounted && (
        <p
          data-closing={closing || undefined}
          className="avora-toast rounded-lg border border-line bg-surface-muted px-4 py-2 text-sm text-ink-900 shadow-lg"
        >
          <Freeze frozen={closing}>{message}</Freeze>
        </p>
      )}
    </div>,
    document.body,
  );
  return { toast, showToast };
}
