import {
  Component,
  Fragment,
  createContext,
  useContext,
  useEffect,
  useRef,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { EmbeddedPageContext, ErrorState } from "../components/page";

/**
 * The machinery shared by the tutor's sectioned pages (Settings and Subjects):
 * the list of sections with one open beside it, a crash boundary per section,
 * and the labelled section wrapper. It lived in SettingsPage until Subjects
 * became the second page built this way. Both were one long page with an index
 * at the top until T-138 opened one section at a time.
 *
 * A class's own Settings tab still shows all of its sections, one under another;
 * `useFollowHash` is for that shape.
 */

/** How long after arriving the page keeps correcting its scroll position. The
 *  sections above the target load and grow after first paint, so the spot the
 *  browser scrolled to at mount is not where the section ends up. */
export const SETTLE_MS = 1500;
const POLL_MS = 100;
const USER_INPUT = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** Scroll the hash target into view and keep doing so while it moves, until the
 *  settle window passes or the reader takes over by scrolling, touching or
 *  typing. Focus goes to the section once, so keyboard and screen-reader users
 *  land where the page scrolled to (WCAG 2.4.3). Returns a cleanup. */
export function followTarget(id: string): () => void {
  let lastTop: number | null = null;
  let focused = false;
  const started = Date.now();

  const stop = () => {
    window.clearInterval(timer);
    for (const type of USER_INPUT) window.removeEventListener(type, stop);
  };
  const align = () => {
    const el = document.getElementById(id);
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    if (top !== lastTop) {
      lastTop = top;
      el.scrollIntoView?.();
    }
    if (!focused) {
      focused = true;
      el.focus({ preventScroll: true });
    }
  };
  const tick = () => {
    align();
    if (Date.now() - started >= SETTLE_MS) stop();
  };

  const timer = window.setInterval(tick, POLL_MS);
  for (const type of USER_INPUT) window.addEventListener(type, stop, { passive: true });
  align();
  return stop;
}

/** The section a hash names, or "" for none. A malformed escape (`#%E0%A4%A`)
 *  names nothing rather than throwing: a mistyped link must not blank the page. */
export function hashTarget(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/** Follow the URL's hash to its section for as long as the page is on it. */
export function useFollowHash() {
  const { hash } = useLocation();
  useEffect(() => {
    const target = hashTarget(hash);
    if (!target) return;
    return followTarget(target);
  }, [hash]);
}

/** The one section open, inside a `SectionedLayout`. Null where every section of
 *  the page is shown. */
const OpenSection = createContext<string | null>(null);

/** Focus a section that has just been opened, so keyboard and screen-reader users
 *  land in it (WCAG 2.4.3). The page moves only when its top is out of sight:
 *  otherwise the title and the list of sections stay where they are. */
export function focusSection(id: string) {
  const el = document.getElementById(id);
  if (!el) return;
  el.focus({ preventScroll: true });
  const top = el.getBoundingClientRect().top;
  if (top < 0 || top > window.innerHeight / 2) el.scrollIntoView?.();
}

export interface SectionItem {
  id: string;
  label: string;
  /** How it stands, in a few words ("9 chapters", "Not set"). Left out while
   *  that is not known: no words are better than wrong ones. */
  state?: string;
}

/**
 * A list of sections, down the left on a laptop and across the top on a phone,
 * with one of them open. The address says which (`#boundaries`), so a link can
 * open one and Back returns to the last; with none named, the first is open.
 *
 * The sections not open are hidden, never unmounted: text typed in one and not
 * saved must still be there after a look at another.
 */
export function SectionedLayout({
  label,
  sections,
  children,
}: Readonly<{ label: string; sections: readonly SectionItem[]; children: ReactNode }>) {
  const { search, hash } = useLocation();
  const how = useNavigationType();
  const target = hashTarget(hash);
  const named = sections.some((s) => s.id === target);
  const open = named ? target : sections[0].id;

  const last = useRef<string | null>(null);
  useEffect(() => {
    const arriving = last.current === null;
    if (last.current === open) return;
    last.current = open;
    if (arriving) {
      // An ordinary visit starts at the top, like any other page.
      if (!named) return;
      // The app leaves the scroll alone for an address with a hash
      // (`usePageScroll`), so it would still be where the last page was. Back is
      // that code's to place.
      if (how !== "POP") window.scrollTo(0, 0);
    }
    focusSection(open);
  }, [open, named, how]);

  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-10">
      <nav aria-label={label} className="mb-8 lg:sticky lg:top-6 lg:mb-0">
        <ul className="grid grid-cols-2 gap-x-5 text-sm lg:grid-cols-1">
          {sections.map((section) => (
            <li key={section.id}>
              <Link
                // `search` is kept, so opening a section does not drop `?subject=`.
                to={{ search, hash: `#${section.id}` }}
                aria-current={section.id === open ? "true" : undefined}
                className={`flex h-full min-h-11 flex-col justify-center border-b-2 py-1 lg:flex-row lg:items-center lg:justify-between lg:gap-2 lg:border-b-0 lg:border-l-2 lg:pl-3 ${
                  section.id === open
                    ? "border-ink-900 font-medium text-ink-900"
                    : "border-line text-ink-700 hover:text-ink-900"
                }`}
                // The open one changes nothing, so nothing above runs: without
                // this a press of it would do nothing at all.
                onClick={() => {
                  if (section.id === open) focusSection(section.id);
                }}
              >
                {section.label}
                {section.state && (
                  <span className="text-[13px] font-normal text-ink-500">
                    <span className="sr-only"> </span>
                    {section.state}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 max-w-3xl">
        <OpenSection.Provider value={open}>{children}</OpenSection.Provider>
      </div>
    </div>
  );
}

/** One section crashing must not take the others down with it: they used to
 *  be separate pages, each with the page boundary to itself. The fallback keeps
 *  the section's heading (the section is labelled by it) and offers a retry that
 *  remounts only this section. */
export class SectionBoundary extends Component<
  { headingId?: string; label: string; children: ReactNode },
  { failed: boolean; attempt: number }
> {
  state = { failed: false, attempt: 0 };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(error, info.componentStack);
  }

  render() {
    if (this.state.failed) {
      return (
        <>
          {this.props.headingId ? (
            <h2 id={this.props.headingId} className="mb-6 text-xl leading-tight text-ink-900">
              {this.props.label}
            </h2>
          ) : null}
          <ErrorState
            title="This section didn't load"
            onRetry={() => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }))}
          />
        </>
      );
    }
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

/** One of several shown together has a line above it; the only one on screen
 *  needs none. */
function SectionFrame({
  id,
  headingId,
  children,
}: Readonly<{ id: string; headingId: string; children: ReactNode }>) {
  const open = useContext(OpenSection);
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={headingId}
      hidden={open !== null && open !== id}
      className={`scroll-mt-6 focus:outline-none ${open === null ? "border-t border-line pt-8" : ""}`}
    >
      {children}
    </section>
  );
}

/** A section labelled by its own heading, which the embedded page's PageHeader
 *  renders with the id given through context. */
export function Section({
  id,
  label,
  children,
}: Readonly<{ id: string; label: string; children: ReactNode }>) {
  const headingId = `${id}-heading`;
  return (
    <SectionFrame id={id} headingId={headingId}>
      <SectionBoundary headingId={headingId} label={label}>
        <EmbeddedPageContext.Provider value={headingId}>{children}</EmbeddedPageContext.Provider>
      </SectionBoundary>
    </SectionFrame>
  );
}

/** A section whose body is not a former page, so the wrapper draws its heading. */
export function PlainSection({
  id,
  label,
  children,
}: Readonly<{ id: string; label: string; children: ReactNode }>) {
  const headingId = `${id}-heading`;
  return (
    <SectionFrame id={id} headingId={headingId}>
      <h2 id={headingId} className="mb-6 text-xl leading-tight text-ink-900">
        {label}
      </h2>
      <SectionBoundary label={label}>{children}</SectionBoundary>
    </SectionFrame>
  );
}
